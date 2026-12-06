import type { IncomingHttpHeaders } from 'node:http';
import { type Dispatcher, request } from 'undici';
import type { Component, Config } from '../../../types';
import type { OcRequest, OcResponse } from '../../domain/http-server/types';
import * as urlBuilder from '../../domain/url-builder';
import { validateComponentName } from '../../domain/validators';
import type { GetComponentResult } from './get-component';

function urlWithinRegistry(url: string, registryUrl: string): string | null {
  try {
    const target = new URL(url);
    const registryDir = new URL('.', registryUrl);
    return target.origin === registryDir.origin &&
      target.pathname.startsWith(registryDir.pathname)
      ? target.toString()
      : null;
  } catch {
    return null;
  }
}

type ComponentCallback = (
  err: { registryError: any; fallbackError: any } | null,
  data: Component
) => void;

function getComponentFallbackForViewType(
  buildUrl: (
    component: {
      name: string;
      version?: string;
      parameters?: Record<string, string>;
    },
    baseUrl: string
  ) => string,
  conf: Config,
  req: OcRequest,
  res: OcResponse,
  registryError: string | null,
  callback: ComponentCallback
) {
  const name = req.params['componentName'];
  const path = validateComponentName(name)
    ? urlWithinRegistry(
        buildUrl(
          { name, version: req.params['componentVersion'] },
          conf.fallbackRegistryUrl
        ),
        conf.fallbackRegistryUrl
      )
    : null;

  if (!path) {
    return callback(
      { registryError, fallbackError: 'Invalid component name or version' },
      undefined as any
    );
  }

  return request(path, {
    method: 'GET',
    headers: {
      ...req.headers,
      host: new URL(conf.fallbackRegistryUrl).host,
      accept: 'application/json'
    }
  })
    .then((response) => {
      if (response.statusCode !== 200) {
        throw response;
      }
      return response.body.text();
    })
    .then((fallbackResponse) => {
      try {
        return callback(null, JSON.parse(fallbackResponse));
      } catch {
        return callback(
          {
            registryError: registryError,
            fallbackError: `Could not parse fallback response: ${fallbackResponse}`
          },
          undefined as any
        );
      }
    })
    .catch(async (response: Dispatcher.ResponseData | Error) => {
      if ('statusCode' in response && response.statusCode === 304) {
        return res.status(304).send('');
      }

      return callback(
        {
          registryError: registryError,
          fallbackError:
            'body' in response
              ? await response.body.text().catch(() => response.statusCode)
              : String(response)
        },
        undefined as any
      );
    });
}

export function getComponent(
  fallbackRegistryUrl: string,
  headers: IncomingHttpHeaders,
  component: { name: string; version: string; parameters: IncomingHttpHeaders },
  callback: (result: GetComponentResult) => void
): void {
  // Avoid forwarding body/content negotiation headers that break fallback parsing.
  const { 'content-type': _, 'accept-encoding': __, ...restHeaders } = headers;
  request(fallbackRegistryUrl, {
    method: 'POST',
    headers: {
      ...restHeaders,
      host: new URL(fallbackRegistryUrl).host,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ components: [component] })
  })
    .then((response) => {
      if (response.statusCode !== 200) {
        throw response;
      }
      return response.body.json() as any;
    })
    .then((res: GetComponentResult[]) => {
      if (!res || res.length === 0) {
        return callback({
          status: 404,
          response: {
            code: 'NOT_FOUND',
            error: 'Component not found'
          }
        });
      }

      return callback(res[0]);
    })
    .catch(async (err: Dispatcher.ResponseData) => {
      return callback({
        status: 404,
        response: {
          code: 'NOT_FOUND',
          error:
            (await err?.body?.text?.().catch(() => err?.statusCode)) ||
            String(err)
        }
      });
    });
}

export function getComponentPreview(
  conf: Config,
  req: OcRequest,
  res: OcResponse,
  registryError: string | null,
  callback: ComponentCallback
): void {
  getComponentFallbackForViewType(
    urlBuilder.componentPreview,
    conf,
    req,
    res,
    registryError,
    callback
  );
}

export function getComponentInfo(
  conf: Config,
  req: OcRequest,
  res: OcResponse,
  registryError: string | null,
  callback: ComponentCallback
): void {
  getComponentFallbackForViewType(
    urlBuilder.componentInfo,
    conf,
    req,
    res,
    registryError,
    callback
  );
}
