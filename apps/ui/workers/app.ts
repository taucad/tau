/**
 * Cloudflare Workers staging spike: the Worker that serves the UI's server build (`TAU_UI_TARGET=cloudflare`).
 *
 * Static files (`build/client`, prerendered shells included) are answered by Workers static assets before this runs
 * (`wrangler.jsonc`), as Netlify answers them before its function. Every other request goes to React Router with a
 * fresh context, as `@netlify/vite-plugin-react-router` does. `wrangler deploy` bundles `build/server/index.js` and
 * its dependencies with workerd conditions; the deploy workflow builds it first (`ui-worker-staging.yml`).
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { createRequestHandler, RouterContextProvider } from 'react-router';
import type { ServerBuild } from 'react-router';

/**
 * The two public, sessionless API answers a document waits on: the model catalog (`#lib/model-catalog.server`) and
 * the deployment answer (`#lib/deployment-seed.server`). The app caches both per process, which on Netlify is one
 * long-lived function instance; a Worker spreads requests over many short-lived isolates, each of which would wait on
 * the API again (0.6–1.5 s from Virginia, measured 2026-12-09). They are cached at the edge instead, per data
 * centre, for {@link edgeCacheSeconds}: never with a cookie or an authorization header, never a server error.
 */
const edgeCachedApiPaths = new Set(['/v1/models', '/v1/deployment']);
const edgeCacheSeconds = 60;

/** Per request: how each edge-cached subrequest was answered (`cf-cache-status`), for `Server-Timing`. */
const edgeCacheLog = new AsyncLocalStorage<string[]>();

let apiOrigin: string | undefined;
const originFetch = globalThis.fetch.bind(globalThis);
globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
  const request = new Request(input, init);
  const url = new URL(request.url);
  if (
    request.method !== 'GET' ||
    url.origin !== apiOrigin ||
    !edgeCachedApiPaths.has(url.pathname) ||
    request.headers.has('authorization') ||
    request.headers.has('cookie')
  ) {
    return originFetch(request);
  }
  const cacheOptions = {
    cf: {
      cacheEverything: true,
      cacheTtlByStatus: {
        '200-299': edgeCacheSeconds,
        '404': edgeCacheSeconds,
        '500-599': 0,
      },
    },
  };
  const response = await originFetch(request, cacheOptions as RequestInit);
  edgeCacheLog
    .getStore()
    ?.push(`${url.pathname.replace('/v1/', '')}=${response.headers.get('cf-cache-status') ?? 'none'}`);
  return response;
};

const originOf = (url: string | undefined): string | undefined => {
  try {
    return url === undefined ? undefined : new URL(url).origin;
  } catch {
    return undefined;
  }
};

/**
 * The server build is evaluated on the first request, not at Worker startup: modules of the app mint ids at load
 * (`sessionEpoch` in `#services/sessions-store`, among others), and workerd refuses random values, timers and I/O in
 * global scope. The bundle is still parsed at startup; only its evaluation moves into the first request.
 */
let handler: ((request: Request, context: RouterContextProvider) => Promise<Response>) | undefined;
const loadHandler = async (): Promise<NonNullable<typeof handler>> => {
  // oxlint-disable-next-line import/no-unresolved -- the server build exists once `ui:build` has run.
  const build = (await import('../build/server/index.js')) as unknown as ServerBuild;
  handler = createRequestHandler(build, 'production');
  return handler;
};

/**
 * Workers static assets refuse files over 25 MiB, and the two OpenCascade WASM builds are about 41 MiB, so the deploy
 * leaves every such file out (`.assetsignore`, written by `ui-worker-staging.yml`). An `/assets/*` request that reaches
 * this Worker is one of those, or a miss: it is fetched from the Netlify staging origin, which serves the same
 * content-hashed file when both hosts run the same commit.
 */
const largeAssetOrigin = 'https://taucad.dev';

/**
 * @param response - The app's response.
 * @param log - The request's edge-cached subrequests.
 * @returns The response with an `edge-cache` `Server-Timing` entry when any ran.
 */
const withEdgeCacheTiming = (response: Response, log: readonly string[]): Response => {
  if (log.length === 0) {
    return response;
  }
  const headers = new Headers(response.headers);
  headers.append('Server-Timing', `edge-cache;desc="${log.join(' ')}"`);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
};

/** The Worker's plain variables (`wrangler.jsonc` `vars`). */
type WorkerEnvironment = { readonly TAU_API_URL?: string };

const worker = {
  async fetch(request: Request, env: WorkerEnvironment): Promise<Response> {
    apiOrigin ??= originOf(env.TAU_API_URL);
    const url = new URL(request.url);
    if (url.pathname.startsWith('/assets/')) {
      return fetch(new Request(`${largeAssetOrigin}${url.pathname}${url.search}`, request));
    }
    const log: string[] = [];
    try {
      const response = await edgeCacheLog.run(log, async () =>
        (handler ?? (await loadHandler()))(request, new RouterContextProvider()),
      );
      return withEdgeCacheTiming(response, log);
    } catch (error) {
      console.error(error);
      return new Response('Internal Error', { status: 500 });
    }
  },
};

export default worker;
