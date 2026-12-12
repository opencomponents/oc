const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const stream = require('node:stream');
const { after, test } = require('node:test');
const requireWithMocks = require('../../../test-helpers/require-with-mocks');
const { rejection } = require('./mocks');

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function createAzure(settle = () => wait(1)) {
  const uploads = [];
  const running = { now: 0, max: 0 };

  const upload = (method) =>
    async function (source, options) {
      const call = {
        method,
        container: this.container,
        fileName: this.fileName,
        source,
        options,
        pendingAtStart: uploads.filter((u) => !u.done).map((u) => u.fileName),
        done: false
      };
      uploads.push(call);
      running.now++;
      running.max = Math.max(running.max, running.now);
      try {
        await settle(call, uploads.length - 1);
        return { container: call.container, fileName: call.fileName };
      } finally {
        running.now--;
        call.done = true;
      }
    };

  class BlockBlobClient {
    constructor(container, fileName) {
      this.container = container;
      this.fileName = fileName;
    }
  }
  BlockBlobClient.prototype.uploadData = upload('uploadData');
  BlockBlobClient.prototype.uploadFile = upload('uploadFile');

  function BlobServiceClient() {
    return {
      getContainerClient: (container) => ({
        getBlockBlobClient: (fileName) =>
          new BlockBlobClient(container, fileName)
      })
    };
  }

  const azure = requireWithMocks(require.resolve('../dist'), {
    '@azure/identity': { DefaultAzureCredential: class {} },
    '@azure/storage-blob': {
      BlobServiceClient,
      StorageSharedKeyCredential: function StorageSharedKeyCredential() {}
    }
  });

  return { azure, uploads, running };
}

const options = (extra) => ({
  publicContainerName: 'pubcon',
  privateContainerName: 'privcon',
  accountName: 'name',
  accountKey: 'key',
  path: '/',
  componentsDir: 'components',
  ...extra
});

const isPrivate = (filePath) =>
  [/(\\|\/)server\.js/, /(\\|\/)\..+/].some((pattern) =>
    pattern.test(filePath)
  );

const dirs = [];
after(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
});

function createComponent(staticFiles) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-azure-adapter-'));
  dirs.push(dir);
  const files = {
    'package.json': '{"name":"component"}',
    'server.js': 'module.exports.data = () => {};',
    '.env': 'SECRET=1',
    'template.js': 'function template() {}',
    'static/bundle.js.gz': 'gzipped'
  };
  for (let i = 0; i < staticFiles; i++) {
    files[`static/file-${i}.css`] = `body { order: ${i}; }`;
  }
  for (const [file, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), content);
  }
  return { dir, fileCount: Object.keys(files).length };
}

const dirOutput = 'components/component/1.0.0';
const isPackageJson = (fileName) => fileName.endsWith('/package.json');

test('putDir runs at most maxConcurrentUploads uploads at a time', async () => {
  const { azure, uploads, running } = createAzure();
  const { dir, fileCount } = createComponent(20);

  await azure(options({ maxConcurrentUploads: 3 })).putDir(
    dir,
    dirOutput,
    isPrivate
  );

  const privateFiles = ['server.js', '.env'];
  assert.equal(running.max, 3);
  assert.equal(uploads.length, fileCount * 2 - privateFiles.length);
});

for (const maxConcurrentUploads of [undefined, 0, -1, 2.5, '8']) {
  test(`putDir runs up to 64 uploads at a time when maxConcurrentUploads is ${maxConcurrentUploads}`, async () => {
    const { azure, running } = createAzure();
    const { dir } = createComponent(60);

    await azure(options({ maxConcurrentUploads })).putDir(
      dir,
      dirOutput,
      isPrivate
    );

    assert.equal(running.max, 64);
  });
}

test('maxConcurrentUploads must be a positive integer', () => {
  const { azure } = createAzure();

  for (const value of [undefined, 1, 64]) {
    assert.equal(
      azure(options({ maxConcurrentUploads: value })).isValid(),
      true
    );
  }
  for (const value of [0, -1, 2.5, '8', Number.NaN]) {
    assert.equal(
      azure(options({ maxConcurrentUploads: value })).isValid(),
      false
    );
  }
});

test('putDir uploads package.json only after every other upload has finished', async () => {
  const { azure, uploads } = createAzure((call) =>
    wait(call.fileName.endsWith('file-0.css') ? 30 : 1)
  );
  const { dir } = createComponent(10);

  const results = await azure(options({ maxConcurrentUploads: 4 })).putDir(
    dir,
    dirOutput,
    isPrivate
  );

  const packageJsonUploads = uploads.filter((u) => isPackageJson(u.fileName));
  assert.deepEqual(packageJsonUploads.map((u) => u.container).sort(), [
    'privcon',
    'pubcon'
  ]);
  for (const upload of packageJsonUploads) {
    assert.deepEqual(
      upload.pendingAtStart.filter((fileName) => !isPackageJson(fileName)),
      []
    );
  }
  assert.equal(results.pop().fileName, `${dirOutput}/package.json`);
});

test('putDir streams every file from disk instead of buffering it', async () => {
  const { azure, uploads } = createAzure();
  const { dir } = createComponent(5);

  await azure(options()).putDir(dir, dirOutput, isPrivate);

  assert.ok(uploads.length > 0);
  for (const upload of uploads) {
    assert.equal(upload.method, 'uploadFile');
    assert.equal(
      upload.source,
      path.join(dir, upload.fileName.slice(dirOutput.length + 1))
    );
    assert.ok(fs.statSync(upload.source).isFile());
  }
});

test('putDir keeps private files out of the public container and sets the blob headers', async () => {
  const { azure, uploads } = createAzure();
  const { dir } = createComponent(2);

  const results = await azure(options()).putDir(dir, dirOutput, isPrivate);

  const containersOf = (file) =>
    uploads
      .filter((u) => u.fileName === `${dirOutput}/${file}`)
      .map((u) => u.container)
      .sort();
  assert.deepEqual(containersOf('server.js'), ['privcon']);
  assert.deepEqual(containersOf('.env'), ['privcon']);
  for (const file of [
    'package.json',
    'template.js',
    'static/file-0.css',
    'static/bundle.js.gz'
  ]) {
    assert.deepEqual(containersOf(file), ['privcon', 'pubcon']);
  }

  const resultOf = (file) =>
    results.find((r) => r.fileName === `${dirOutput}/${file}`);
  assert.equal(resultOf('server.js').container, 'privcon');
  assert.equal(resultOf('template.js').container, 'pubcon');

  const headersOf = (file) =>
    uploads
      .filter((u) => u.fileName === `${dirOutput}/${file}`)
      .map((u) => u.options.blobHTTPHeaders);
  for (const headers of headersOf('template.js')) {
    assert.deepEqual(headers, {
      blobCacheControl: 'public, max-age=31556926',
      blobContentType: 'application/javascript'
    });
  }
  for (const headers of headersOf('static/file-0.css')) {
    assert.equal(headers.blobContentType, 'text/css');
  }
  for (const headers of headersOf('static/bundle.js.gz')) {
    assert.deepEqual(headers, {
      blobCacheControl: 'public, max-age=31556926',
      blobContentType: 'application/javascript',
      blobContentEncoding: 'gzip'
    });
  }
});

test('putDir stops at the first failed upload, aborts the running ones and waits for them', async () => {
  const failure = new Error('upload failed');
  const { azure, uploads, running } = createAzure(
    (call, index) =>
      new Promise((resolve, reject) => {
        if (index === 1) {
          setImmediate(() => reject(failure));
          return;
        }
        const timer = setTimeout(resolve, 5000);
        call.options.abortSignal.addEventListener(
          'abort',
          () => {
            clearTimeout(timer);
            setTimeout(() => reject(call.options.abortSignal.reason), 20);
          },
          { once: true }
        );
      })
  );
  const { dir } = createComponent(20);

  const error = await rejection(
    azure(options({ maxConcurrentUploads: 4 })).putDir(
      dir,
      dirOutput,
      isPrivate
    )
  );

  assert.equal(error, failure);
  assert.equal(uploads.length, 4);
  assert.equal(running.now, 0);
  assert.ok(uploads.every((u) => u.options.abortSignal.aborted));
  assert.ok(!uploads.some((u) => isPackageJson(u.fileName)));
});

test('putFile uploads the private copy first and stops if it fails', async () => {
  const failure = new Error('private upload failed');
  const { azure, uploads } = createAzure((call) =>
    call.container === 'privcon' && call.fileName === 'fail.js'
      ? Promise.reject(failure)
      : wait(1)
  );
  const client = azure(options());

  const result = await client.putFile('/tmp/file.js', 'file.js', false);

  assert.equal(result.container, 'pubcon');
  assert.deepEqual(
    uploads.map((u) => [u.method, u.container, u.source]),
    [
      ['uploadFile', 'privcon', '/tmp/file.js'],
      ['uploadFile', 'pubcon', '/tmp/file.js']
    ]
  );
  assert.deepEqual(uploads[1].pendingAtStart, []);

  assert.equal(
    await rejection(client.putFile('/tmp/fail.js', 'fail.js', false)),
    failure
  );
  assert.equal(uploads.filter((u) => u.fileName === 'fail.js').length, 1);
});

test('putFileContent reads a stream once and uploads the same content to both containers', async () => {
  const { azure, uploads } = createAzure();

  const result = await azure(options()).putFileContent(
    stream.Readable.from([Buffer.from('a'), Buffer.from('bc')]),
    'file.js',
    false
  );

  assert.equal(result.container, 'pubcon');
  assert.deepEqual(
    uploads.map((u) => [u.method, u.container, u.source.toString()]),
    [
      ['uploadData', 'privcon', 'abc'],
      ['uploadData', 'pubcon', 'abc']
    ]
  );
  assert.equal(uploads[0].source, uploads[1].source);
});
