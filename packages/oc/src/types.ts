import type { IncomingHttpHeaders } from 'node:http';
import type { NextFunction, Request, Response } from 'express';
import type { MetadataStore as MetadataStoreType } from 'oc-metadata-adapters-utils';
import type { StorageAdapter } from 'oc-storage-adapters-utils';
import type { PackageJson } from 'type-fest';
import type {
  HttpServerAdapterFactory,
  HttpServerAdapterOptions
} from './registry/domain/http-server/types';

export type { ComponentRow, MetadataStore } from 'oc-metadata-adapters-utils';

type Middleware = (req: Request, res: Response, next: NextFunction) => void;

export interface RegistryErrorEvent {
  /**
   * Stable registry error category. Server adapter failures use
   * `SERVER_ERROR`, regardless of the configured adapter.
   */
  code: string;
  /** The original error message reported by the failing registry operation. */
  message: string;
}

export interface CorsConfig {
  origin: string;
  credentials: boolean;
  allowedHeaders: string;
  methods: string;
}

export interface CorsOptions {
  origin?: string;
  credentials?: boolean;
  allowedHeaders?: string | string[];
  methods?: string | string[];
}

export interface Author {
  email?: string;
  name?: string;
  url?: string;
}

interface ComponentList {
  author: Author;
  name: string;
  state: string;
}

export interface TemplateInfo {
  externals: Array<{
    name: string;
    global: string | string[];
    url: string;
    devUrl?: string;
  }>;
  type: string;
  version: string;
}

export type ComponentDetail = {
  [componentVersion: string]: {
    publishDate: number;
    templateSize?: number;
  };
};

export interface ComponentsDetails {
  components: {
    [componentName: string]: ComponentDetail;
  };
  lastEdit: number;
}

export interface ComponentsList {
  components: Record<string, string[]>;
  lastEdit: number;
}

export interface MetadataConfig<T = any> {
  /**
   * Factory for the metadata store. It must be side-effect free because config
   * validation may instantiate a throwaway store before registry startup.
   */
  adapter: (options: T) => MetadataStoreType;
  options: T;
  /**
   * Controls whether OC asks the metadata adapter to manage its schema/table.
   * When omitted, OC behaves as `true` and passes that default to adapter
   * validation/startup/migration paths.
   *
   * @default true
   */
  manageSchema?: boolean;
  /**
   * When true, startup scans storage and inserts any missing metadata rows
   * before cache hydration. Existing rows are skipped.
   *
   * @default false
   */
  reconcileFromStorage?: boolean;
  /**
   * When true, startup exports DB-derived `components.json` and
   * `components-details.json` projections to storage. This is a one-way export
   * from metadata to storage and is not triggered on each publish.
   *
   * @default false
   */
  exportLegacyFiles?: boolean;
  /**
   * Interval, in seconds, at which the DB→`components.json` legacy export runs
   * in the background. Only used when `exportLegacyFiles` is true. When omitted,
   * the export runs once at startup only (no background refresh). The export is
   * never coupled to the publish path.
   */
  exportLegacyFilesInterval?: number;
}

export interface OcParameter {
  default?: string | boolean | number;
  description?: string;
  example?: string | boolean | number;
  mandatory?: boolean;
  /**
   * You can optionally restrict the values of the parameter to a specific set of values.
   * @example
   * ```ts
   * {
   *   type: 'string',
   *   enum: ['foo', 'bar', 'baz']
   * }
   */
  enum?: string[] | number[] | boolean[];
  type: 'string' | 'boolean' | 'number';
}

interface OcConfiguration {
  container?: boolean;
  date: number;
  files: {
    imports?: Record<string, string>;
    dataProvider: {
      hashKey: string;
      src: string;
      type: string;
      size?: number;
    };
    static: string[];
    template: {
      hashKey: string;
      src: string;
      type: string;
      version: string;
      minOcVersion?: string;
      size?: number;
    };
    env?: string;
  };
  packaged: boolean;
  parameters: Record<string, OcParameter>;
  plugins?: string[];
  renderInfo?: boolean;
  state?: 'deprecated' | 'experimental';
  stringifiedDate: string;
  publisher?: string;
  version: string;
}

export interface Component extends PackageJson {
  allVersions: string[];
  name: string;
  oc: OcConfiguration;
  version: string;
}

/** package.json of a published component, as stored by the registry. */
export type ComponentInfo = Component;

export type TransformInfo = (
  info: Readonly<ComponentInfo>
) => object | Promise<object>;

export interface ComponentRequestContext {
  /** Name of the requested component. */
  name: string;
  /** Version requested by the consumer (exact, semver range or empty for latest). */
  requestedVersion: string;
  /** Version the registry resolved the request to and is about to serve. */
  version: string;
  /** Latest published version of the component, as resolved for an unversioned request. */
  latestVersion: string;
  /** package.json of the resolved component, including `allVersions`. */
  component: Readonly<Component>;
  headers: IncomingHttpHeaders;
  parameters: Record<string, string>;
  /** Name of the action being invoked, if any. */
  action?: string;
}

export interface ComponentRequestRejection {
  /** @default 403 */
  status?: number;
  /** @default "COMPONENT_REQUEST_REJECTED" */
  code?: string;
  error?: string;
}

export type ComponentRequestHook = (
  context: ComponentRequestContext
) =>
  | ComponentRequestRejection
  | undefined
  | Promise<ComponentRequestRejection | undefined>;

export interface ParsedComponent extends Omit<Component, 'author'> {
  author: Author;
}

export interface VM {
  availableDependencies: Array<{
    core: boolean;
    name: string;
    version: string;
    link: string;
  }>;
  availablePlugins: Plugins;
  components: ParsedComponent[];
  componentsList: ComponentList[];
  componentsReleases: number;
  href: string;
  ocVersion: string;
  q: string;
  stateCounts: {
    deprecated?: number;
    experimental?: number;
  };
  templates: TemplateInfo[];
  title: string;
  theme: 'light' | 'dark';
  type: 'oc-registry' | 'oc-registry-local';
  robots: boolean;
}

export type Authentication<T = any> = {
  validate: (config: T) => {
    isValid: boolean;
    message: string;
  };
  middleware: (config: T) => Middleware;
};

export type PublishAuthConfig =
  | {
      type: 'basic';
      username: string;
      password: string;
    }
  | {
      type: 'basic';
      logins: Array<{ username: string; password: string }>;
    }
  | ({ type: string | Authentication } & Record<string, any>);

export interface PublishValidationContext {
  user?: string;
  /**
   * Absolute path of the extracted package (the `_package` folder) that will
   * be uploaded to storage: `package.json`, the compiled template, `server.js`
   * and the static files. Set on publish (including dry runs), not on the
   * `/validate` route, which only receives the `package.json`. The folder is
   * deleted once the publish request ends.
   */
  componentFolder?: string;
}

export type PublishValidationResult =
  | {
      isValid: boolean;
      error?: string;
    }
  | boolean;

export interface Config<
  T = any,
  TServerAdapter extends HttpServerAdapterFactory = HttpServerAdapterFactory
> {
  /**
   * Public base URL where the registry is reachable by consumers.
   *
   * The value **must** include the configured {@link prefix} at the end
   * (e.g. `https://components.mycompany.com/` if `prefix` is `/`).
   *
   * When it doesn't, the sanitiser will automatically append it.
   *
   * @example "https://components.mycompany.com/"
   */
  baseUrl: string;
  /**
   * CORS response headers sent by the registry.
   *
   * @default Existing registry CORS headers
   */
  cors?: CorsConfig;
  /**
   * Pre-compiled version of the `oc-client` library generated automatically
   * at runtime when `compileClient` is enabled (default).
   *
   * This is filled in by the framework – you normally don't set it yourself.
   * Declared here to keep the type complete.
   *
   * @internal
   */
  compiledClient?: {
    imports?: Record<string, string>;
    code: { gzip: Buffer; brotli: Buffer; minified: string };
    map: string;
    dev: string;
  };
  /**
   * Dynamically compute the `baseUrl` for the incoming request.
   * If provided, it overrides the static `baseUrl`.
   */
  baseUrlFunc?: (opts: { host?: string; secure: boolean }) => string;
  /**
   * Express-compatible hook executed before a component is published.
   * Defaults to a no-op or the authentication middleware specified in
   * {@link publishAuth}.
   */
  beforePublish: (req: Request, res: Response, next: NextFunction) => void;
  /**
   * List of header names (lower-case) to omit from the response when a
   * fallback/weak component version is served.
   *
   * @default []
   */
  customHeadersToSkipOnWeakVersion: string[];
  /**
   * Names of npm packages that components can `require` at runtime.
   *
   * @default []
   * @example ["lodash", "moment"]
   */
  dependencies: string[];
  /**
   * Configuration for the data provider step, i.e. the component's `server.js`
   * that produces the model consumed by the view.
   */
  dataProvider: {
    /**
     * Executes the component's own data provider (`server.js`) when it has one.
     *
     * When `false` the registry never fetches nor runs a component's data
     * provider, even if one exists in the storage: every component is served
     * through the same path used by components that ship no `server.js`, i.e.
     * the request parameters are passed straight through as the view model.
     *
     * @default true
     */
    enabled: boolean;
  };
  /**
   * Configuration object to enable/disable the HTML discovery page and the API
   */
  discovery: {
    /**
     * Appends a <meta name="robots" content="index, follow" /> to the HTML head
     * False to append a <meta name="robots" content="noindex, nofollow" />
     * @default true
     */
    robots: boolean;
    /**
     * Enables API discovery endpoints
     * @default true
     */
    api: boolean;
    /**
     * Enables the HTML discovery page
     * @default true
     */
    ui: boolean;
    /**
     * Enables validation for the discovery API
     * @default false
     */
    validate: boolean;
    /**
     * Shows experimental components from the API
     * @default true
     */
    experimental: boolean;
    /**
     * Transforms the component info returned by the discovery API
     * (`GET /:name/~info` as JSON and `GET /?meta=...`). The returned object
     * is what gets sent, so fields can be removed or added. It does not apply
     * to the HTML UI nor to internal consumers like the `component-published`
     * event. Throwing or rejecting responds with a 500 error.
     *
     * `GET /` JSON responses are cached until the components list changes, so
     * the transform should be deterministic for a given component.
     *
     * @example
     * transformInfo: ({ author, owners, ...info }) => info
     */
    transformInfo?: TransformInfo;
  };
  /**
   * Function invoked to decide whether discovery should be enabled for the
   * current request.
   */
  discoveryFunc?: (opts: { host?: string; secure: boolean }) => boolean;
  /**
   * Environment values passed to components in `context.env` and the data
   * provider's `process.env` shim.
   *
   * @default {}
   */
  env: Record<string, any>;
  /**
   * Maximum execution time of a component’s server-side logic, expressed in
   * seconds. When the timeout elapses the registry returns a 500 error.
   *
   * If omitted there is no execution timeout.
   */
  executionTimeout?: number;
  /**
   * JavaScript code to be included in the preview HTML's <head> section.
   * Can be either a filepath to a JS script or inline JavaScript code.
   *
   * @example "path/to/script.js"
   * @example "console.log('Hello from preload script');"
   */
  preload?: string;
  /**
   * URL of a secondary registry that will be queried if a component cannot
   * be found on this instance. A trailing slash is appended automatically.
   */
  fallbackRegistryUrl: string;
  /**
   * Enables the fallback client to be used
   *
   * @default false
   */
  fallbackClient: boolean;
  /**
   * Enables hot-reloading of component code (always `true` when `local` is).
   *
   * @default !!local
   */
  hotReloading: boolean;
  /**
   * Milliseconds the HTTP server keeps idle connections alive.
   *
   * @default 5000
   */
  keepAliveTimeout?: number;
  /**
   * TCP port of the LiveReload server used by the preview page.
   */
  liveReloadPort: number;
  /**
   * Restricts the registry to serve only the specified component names.
   */
  components?: string[];
  /**
   * Indicates whether the registry serves components from the local file
   * system (`true`) or from the remote storage (`false`).
   */
  local: boolean;
  /**
   * Console exposed to components' server-side code. Pass `console`, a
   * console-like object that forwards logs to a monitoring provider, or a
   * function that receives the component and returns one.
   *
   * @default console when `local` is true, otherwise a no-op console
   */
  componentConsole?:
    | Partial<Console>
    | ((component: { name: string; version: string }) => Partial<Console>);
  /**
   * File and directory mode (octal) applied when extracting tarballs during
   * publishing.
   *
   * @default 0o766
   */
  tarExtractMode: number;
  /**
   * Absolute path where local components are stored.
   */
  path: string;
  /**
   * Collection of plugins initialised for this registry instance.
   * Populated via `registry.register(...)`.
   */
  plugins: Plugins;
  /**
   * Seconds between each poll of the storage adapter for changes.
   *
   * @default 5
   */
  pollingInterval: number;
  /**
   * Port the HTTP server listens on.
   *
   * @default process.env.PORT ?? 3000
   */
  port: number | string;
  /**
   * Maximum allowed `Content-Length` for *publish* requests.
   * Accepts any value supported by the `bytes` module (e.g. "10mb").
   */
  postRequestPayloadSize?: string | number;
  /**
   * URL path prefix appended to every registry endpoint.
   * It **must** start and end with a slash (e.g. `/`, `/components/`).
   *
   * @default "/"
   */
  prefix: string;
  metadata?: MetadataConfig;
  /**
   * Authentication strategy for component publishing.
   */
  publishAuth?: PublishAuthConfig;
  /**
   * Custom validation logic executed during component publishing.
   * It may return a promise, so it can run asynchronous checks such as
   * scanning the extracted package for secrets before it is stored.
   *
   * @example
   * publishValidation: async (pkgJson, { componentFolder }) => {
   *   if (!componentFolder) return true;
   *   const leaks = await scanForSecrets(componentFolder);
   *   return leaks.length ? { isValid: false, error: 'Secrets found' } : true;
   * }
   */
  publishValidation: (
    pkgJson: unknown,
    context: PublishValidationContext
  ) => PublishValidationResult | Promise<PublishValidationResult>;
  /**
   * Hook executed for every component request once the requested version has
   * been resolved, before the component is rendered or its info returned.
   * Return (or resolve to) a {@link ComponentRequestRejection} to reject the
   * request, or nothing to let it through. Throwing or rejecting responds with
   * a 500 error.
   *
   * @example
   * onComponentRequest: ({ version, latestVersion }) => {
   *   if (semver.major(version) < semver.major(latestVersion)) {
   *     return { status: 410, code: 'VERSION_TOO_OLD', error: `Use ${latestVersion}` };
   *   }
   * }
   */
  onComponentRequest?: ComponentRequestHook;
  /**
   * Seconds between each refresh of the internal component list cache.
   */
  refreshInterval?: number;
  /**
   * Additional Express routes to mount on the registry application.
   */
  routes?: Array<{
    route: string;
    method: string;
    handler: string | ((req: Request, res: Response) => void);
  }>;
  /**
   * Convenience S3 configuration – if present the registry will create
   * a storage adapter automatically.
   */
  s3?: {
    bucket: string;
    region: string;
    key?: string;
    secret?: string;
    componentsDir: string;
  };
  /**
   * Low-level storage adapter used by the registry.
   */
  storage: {
    adapter: (options: T) => StorageAdapter;
    options: T & { componentsDir: string };
  };
  /**
   * Low-level HTTP server adapter used by the registry.
   */
  server: {
    adapter: TServerAdapter;
    options?: HttpServerAdapterOptions<TServerAdapter>;
  };
  /**
   * Directory used by the registry for temporary files.
   */
  tempDir: string;
  /**
   * List of template engines available for rendering components.
   */
  templates: Template[];
  /**
   * HTTP request timeout in **milliseconds**.
   *
   * @default 120000
   */
  timeout: number;
  /**
   * Verbosity level of the console logger (0 = silent).
   *
   * @default 0
   */
  verbosity: number;
}

type CompiledTemplate = (model: unknown) => string;

interface CompilerOptions {
  componentPackage: PackageJson & {
    oc: OcConfiguration;
  };
  componentPath: string;
  minify: boolean;
  ocPackage: PackageJson;
  production: boolean;
  publishPath: string;
  verbose: boolean;
  watch: boolean;
}

export interface Template {
  compile?: (options: CompilerOptions, cb: (err: Error | null) => void) => void;
  getCompiledTemplate: (
    templateString: string,
    key: string,
    context?: Record<string, unknown>
  ) => CompiledTemplate;
  getInfo: () => TemplateInfo;
  render: (options: any, cb: (err: Error | null, data: string) => void) => void;
}

export type PluginRegistration<T = any> = (
  options: T,
  dependencies: any,
  next: (error?: Error) => void
) => void | Promise<void>;

interface BasePLugin<T = any> {
  description?: string;
  name: string;
  options?: T;
  register: {
    register: PluginRegistration<T>;
    dependencies?: string[];
  };
}

/**
 * The context object passed to the plugin's execute function
 */
export type PluginContext = {
  /**
   * The name of the component calling the plugin
   */
  name: string;
  /**
   * The version of the component calling the plugin
   */
  version: string;
};

export type Plugin<T = any> = BasePLugin<T> &
  (
    | {
        /**
         * When false or undefined, the plugin's execute function will be called directly.
         * The execute function should accept any parameters and return any value.
         */
        context?: false | undefined;
        register: {
          register: PluginRegistration<T>;
          execute: (...args: any[]) => any;
          dependencies?: string[];
        };
      }
    | {
        /**
         * When true, the plugin's execute function will be called with a context object containing
         * the component name and version. It should return a function that accepts parameters and returns any value.
         * @example
         * ```ts
         * {
         *   register: {
         *     execute: (...args: any[]) => any
         *   }
         * }
         * ```
         */
        context: true;
        register: {
          register: PluginRegistration<T>;
          execute: (context: PluginContext) => (params: any) => any;
          dependencies?: string[];
        };
      }
  );

export interface Plugins {
  [pluginName: string]: {
    handler: (...args: unknown[]) => void;
    description: string;
    context: boolean;
  };
}

declare global {
  namespace Express {
    interface Request {
      user?: string;
    }
    interface Response {
      conf: Config;
      errorCode?: string;
      errorDetails?: string;
    }
  }
}
