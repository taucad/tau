/**
 * Cloudflare Workers staging spike: the Worker that serves the UI's server build (`TAU_UI_TARGET=cloudflare`).
 *
 * Static files (`build/client`, prerendered shells included) are answered by Workers static assets before this runs
 * (`wrangler.jsonc`), as Netlify answers them before its function. Every other request goes to React Router with a
 * fresh context, as `@netlify/vite-plugin-react-router` does. `wrangler deploy` bundles `build/server/index.js` and
 * its dependencies with workerd conditions; the deploy workflow builds it first (`ui-worker-staging.yml`).
 */
import { createRequestHandler, RouterContextProvider } from 'react-router';
import type { ServerBuild } from 'react-router';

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

const worker = {
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/assets/')) {
      return fetch(new Request(`${largeAssetOrigin}${url.pathname}${url.search}`, request));
    }
    try {
      return await (handler ?? (await loadHandler()))(request, new RouterContextProvider());
    } catch (error) {
      console.error(error);
      return new Response('Internal Error', { status: 500 });
    }
  },
};

export default worker;
