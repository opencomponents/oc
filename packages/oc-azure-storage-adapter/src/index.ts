import type fs from 'node:fs';
import path from 'node:path';
import { DefaultAzureCredential, type TokenCredential } from '@azure/identity';
import {
  type AnonymousCredential,
  type BlobHTTPHeaders,
  BlobServiceClient,
  type BlobUploadCommonResponse,
  type BlockBlobClient,
  type BlockBlobParallelUploadOptions,
  type ContainerClient,
  StorageSharedKeyCredential
} from '@azure/storage-blob';
import {
  getFileInfo,
  type IsPrivateFile,
  listFiles,
  type StorageAdapter,
  type StorageAdapterBaseConfig,
  strings
} from 'oc-storage-adapters-utils';

// [Node.js only] A helper method used to read a Node.js readable stream into a Buffer
async function streamToBuffer(readableStream: NodeJS.ReadableStream) {
  return new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = [];
    readableStream.on('data', (data) => {
      chunks.push(data instanceof Buffer ? data : Buffer.from(data));
    });
    readableStream.on('end', () => {
      resolve(Buffer.concat(chunks));
    });
    readableStream.on('error', reject);
  });
}

const DEFAULT_MAX_CONCURRENT_UPLOADS = 64;

const isPositiveInteger = (value: unknown): value is number =>
  Number.isInteger(value) && (value as number) > 0;

type Schedule = <T>(
  task: (abortSignal: AbortSignal) => Promise<T>
) => Promise<T>;

function createLimiter(limit: number) {
  let active = 0;
  const waiting: Array<() => void> = [];

  return async <T>(task: () => Promise<T>): Promise<T> => {
    if (active >= limit) {
      await new Promise<void>((resolve) => waiting.push(resolve));
    } else {
      active++;
    }
    try {
      return await task();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else active--;
    }
  };
}

async function withUploads<T>(
  limit: number,
  run: (schedule: Schedule) => Promise<T>
): Promise<T> {
  const controller = new AbortController();
  const runLimited = createLimiter(limit);
  const uploads: Promise<unknown>[] = [];
  let failure: { error: unknown } | undefined;

  const schedule: Schedule = (task) => {
    const upload = runLimited(async () => {
      controller.signal.throwIfAborted();
      try {
        return await task(controller.signal);
      } catch (error) {
        failure ??= { error };
        controller.abort();
        throw error;
      }
    });
    uploads.push(upload);
    return upload;
  };

  try {
    return await run(schedule);
  } catch (err) {
    controller.abort();
    await Promise.allSettled(uploads);
    throw failure ? failure.error : err;
  }
}

export interface AzureConfig extends StorageAdapterBaseConfig {
  /**
   * Name of the **public** Azure Blob container that will host the static,
   * publicly accessible files of a component (css, js, templates, etc.).
   */
  publicContainerName: string;

  /**
   * Name of the **private** Azure Blob container that will host files that must
   * not be publicly accessible (e.g. `server.js`, dot-files, etc.).
   */
  privateContainerName: string;

  /**
   * Azure Storage account name that owns the containers.
   */
  accountName: string;

  /**
   * Access key for the storage account. If **omitted**, the adapter falls back
   * to Azure's default credential chain (`DefaultAzureCredential`). Optional.
   */
  accountKey?: string;

  credential?:
    | StorageSharedKeyCredential
    | AnonymousCredential
    | TokenCredential;

  /**
   * Maximum number of blob uploads that `putDir` runs at the same time. A
   * public file needs two uploads (private and public container). Files are
   * streamed from disk, so memory use grows with this value, not with the size
   * of the component. Optional, defaults to 64.
   */
  maxConcurrentUploads?: number;
}

export default function azureAdapter(conf: AzureConfig): StorageAdapter {
  const isValid = () => {
    if (
      !conf.publicContainerName ||
      !conf.privateContainerName ||
      !conf.accountName ||
      (conf.maxConcurrentUploads !== undefined &&
        !isPositiveInteger(conf.maxConcurrentUploads))
    ) {
      return false;
    }
    return true;
  };

  const maxConcurrentUploads = isPositiveInteger(conf.maxConcurrentUploads)
    ? conf.maxConcurrentUploads
    : DEFAULT_MAX_CONCURRENT_UPLOADS;

  const cache = new Map<string, string>();

  let privateClient: ContainerClient | undefined;
  let publicClient: ContainerClient | undefined;

  const getClient = () => {
    if (!privateClient || !publicClient) {
      const client = new BlobServiceClient(
        `https://${conf.accountName}.blob.core.windows.net`,
        conf.accountName && conf.accountKey
          ? new StorageSharedKeyCredential(conf.accountName, conf.accountKey)
          : conf.credential
            ? conf.credential
            : new DefaultAzureCredential()
      );
      publicClient = client.getContainerClient(conf.publicContainerName);
      privateClient = client.getContainerClient(conf.privateContainerName);

      return { publicClient, privateClient };
    }
    return { publicClient, privateClient };
  };

  const getFile = async (filePath: string, force = false) => {
    const getFromAzure = async () => {
      const { privateClient } = getClient();
      const blobClient = privateClient.getBlobClient(filePath);
      try {
        const downloadBlockBlobResponse = await blobClient.download();
        const fileContent = (
          await streamToBuffer(downloadBlockBlobResponse.readableStreamBody!)
        ).toString();

        return fileContent;
      } catch (err) {
        if ((err as any).statusCode === 404) {
          throw {
            code: strings.errors.STORAGE.FILE_NOT_FOUND_CODE,
            msg: strings.errors.STORAGE.FILE_NOT_FOUND(filePath)
          };
        }
        throw err;
      }
    };

    if (force) {
      return getFromAzure();
    }

    const cached = cache.get(filePath);

    if (cached) {
      return cached;
    }

    const result = await getFromAzure();
    cache.set(filePath, result);

    return result;
  };

  const getJson = async (filePath: string, force = false) => {
    const file = await getFile(filePath, force);

    try {
      return JSON.parse(file);
    } catch (_er) {
      throw {
        code: strings.errors.STORAGE.FILE_NOT_VALID_CODE,
        msg: strings.errors.STORAGE.FILE_NOT_VALID(filePath)
      };
    }
  };

  const getUrl = (componentName: string, version: string, fileName: string) =>
    `${conf.path}${componentName}/${version}/${fileName}`;

  const listSubDirectories = async (dir: string) => {
    const normalisedPath =
      dir.lastIndexOf('/') === dir.length - 1 && dir.length > 0
        ? dir
        : `${dir}/`;

    const { privateClient } = getClient();
    const subDirectories = [];

    for await (const item of privateClient.listBlobsByHierarchy('/', {
      prefix: normalisedPath
    })) {
      if (item.kind === 'prefix') {
        const subDirectory = item.name
          .replace(normalisedPath, '')
          .replace(/\/$/, '');

        subDirectories.push(subDirectory);
      }
    }

    return subDirectories;
  };

  const uploadToContainers = async (
    fileName: string,
    isPrivate: boolean,
    upload: (
      client: BlockBlobClient,
      options: BlockBlobParallelUploadOptions
    ) => Promise<BlobUploadCommonResponse>,
    schedule: Schedule
  ) => {
    const fileInfo = getFileInfo(fileName);
    const blobHTTPHeaders: BlobHTTPHeaders = {
      blobCacheControl: 'public, max-age=31556926'
    };

    if (fileInfo.mimeType) {
      blobHTTPHeaders.blobContentType = fileInfo.mimeType;
    }

    if (fileInfo.gzip) {
      blobHTTPHeaders.blobContentEncoding = 'gzip';
    }

    const { publicClient, privateClient } = getClient();
    const containers = isPrivate
      ? [privateClient]
      : [privateClient, publicClient];
    const results = await Promise.all(
      containers.map((client) =>
        schedule((abortSignal) =>
          upload(client.getBlockBlobClient(fileName), {
            blobHTTPHeaders,
            abortSignal
          })
        )
      )
    );

    return results[results.length - 1];
  };

  const putDir = async (
    dirInput: string,
    dirOutput: string,
    isPrivateFile: IsPrivateFile = () => false
  ) => {
    const packageJsonFile = path.join(dirInput, 'package.json');
    const files = (await listFiles(dirInput)).filter(
      (file) => file !== packageJsonFile
    );

    return withUploads(maxConcurrentUploads, async (schedule) => {
      const put = (file: string, fileName: string) =>
        uploadToContainers(
          fileName,
          isPrivateFile(file.slice(dirInput.length)),
          (client, options) => client.uploadFile(file, options),
          schedule
        );

      const filesResults = await Promise.all(
        files.map((file: string) =>
          put(
            file,
            (dirOutput + file.slice(dirInput.length)).replace(/\\/g, '/')
          )
        )
      );
      // Ensuring package.json is uploaded last so we can verify that a component
      // was properly uploaded by checking if package.json exists
      const packageJsonFileResult = await put(
        packageJsonFile,
        `${dirOutput}/package.json`.replace(/\\/g, '/')
      );

      return [...filesResults, packageJsonFileResult];
    });
  };

  const putFileContent = async (
    fileContent: string | fs.ReadStream,
    fileName: string,
    isPrivate: boolean
  ) => {
    const content =
      typeof fileContent === 'string'
        ? Buffer.from(fileContent)
        : await streamToBuffer(fileContent);

    return withUploads(1, (schedule) =>
      uploadToContainers(
        fileName,
        isPrivate,
        (client, options) => client.uploadData(content, options),
        schedule
      )
    );
  };

  const putFile = (filePath: string, fileName: string, isPrivate: boolean) =>
    withUploads(1, (schedule) =>
      uploadToContainers(
        fileName,
        isPrivate,
        (client, options) => client.uploadFile(filePath, options),
        schedule
      )
    );

  const removeDir = async (dir: string) => {
    const removeFromContainer = async (isPrivate: boolean) => {
      const { publicClient, privateClient } = getClient();
      const client = isPrivate ? privateClient : publicClient;
      const files: string[] = [];
      const normalisedPath =
        dir.lastIndexOf('/') === dir.length - 1 && dir.length > 0
          ? dir
          : `${dir}/`;

      for await (const blob of client.listBlobsFlat({
        prefix: normalisedPath
      })) {
        files.push(blob.name);
      }

      return Promise.all(files.map((file) => removeFile(file, isPrivate)));
    };

    return Promise.all([removeFromContainer(true), removeFromContainer(false)]);
  };

  const removeFile = async (filePath: string, isPrivate: boolean) => {
    const { publicClient, privateClient } = getClient();
    if (!isPrivate) {
      const blockBlobClient = publicClient.getBlockBlobClient(filePath);
      await blockBlobClient.delete();
    }

    const blockBlobClient = privateClient.getBlockBlobClient(filePath);
    return blockBlobClient.delete();
  };

  return {
    getFile,
    getJson,
    getUrl,
    listSubDirectories,
    maxConcurrentRequests: 20,
    putDir,
    putFile,
    putFileContent,
    removeFile,
    removeDir,
    adapterType: 'azure-blob-storage',
    isValid
  };
}

module.exports = azureAdapter;
