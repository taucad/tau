/**
 * Cloudflare Workers spike (`TAU_UI_TARGET=cloudflare`): the document renderer for workerd, swapped in for
 * `entry.server.tsx` by `cloudflare-spike.vite-plugin.ts`. Same headers, bot/all-ready choice, preload cap and timing as
 * the Node renderer, but `renderToReadableStream` (Web streams) in place of `renderToPipeableStream`, and no Netlify
 * skew cookie (Workers has no deploy token). Spike only: the Netlify build never loads this file.
 */
import { isbot } from 'isbot';
import { renderToReadableStream } from 'react-dom/server';
import { ServerRouter } from 'react-router';
import type { EntryContext, HandleErrorFunction, RouterContextProvider } from 'react-router';
import { isCanonicalProductionUrl } from '#lib/canonical-url.js';
import { capModulePreloads, criticalModuleHrefs, isNotFoundRender } from '@taucad/ui-core/lib/module-preload-cap';
import {
  claimSsrErrors,
  leafRouteId,
  queueSsrError,
  reportSsrError,
  routeErrorInstrumentation,
} from '#lib/sentry.server.js';
import { startDocumentTiming } from '#lib/server-timing.server.js';
import { createAppRuntime } from '#runtime/app-runtime.js';
import { parseDeploymentSeed } from '#cloud/deployment-seed.js';
import { AppRuntimeProvider } from '#runtime/app-runtime-provider.js';

/* The Node entry's exports, repeated: React Router reads them from the entry module itself. */
export const streamTimeout = 5000;

export const instrumentations = [routeErrorInstrumentation];

export const handleError: HandleErrorFunction = (error, { request }) => {
  if (request.signal.aborted) {
    return;
  }
  console.error(error);
  queueSsrError(error, request);
};

const headClose = '</head>';

/** The Web-stream twin of `createModulePreloadCap`: holds text until the head closes, caps it, then passes through. */
const modulePreloadCap = (
  keep: ReadonlySet<string>,
): TransformStream<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>> => {
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let head: string | undefined = '';
  return new TransformStream({
    transform(chunk, controller) {
      if (head === undefined) {
        controller.enqueue(chunk);
        return;
      }
      head += decoder.decode(chunk, { stream: true });
      const end = head.indexOf(headClose);
      if (end === -1) {
        return;
      }
      const capped = capModulePreloads(head.slice(0, end + headClose.length), keep);
      const rest = head.slice(end + headClose.length);
      head = undefined;
      controller.enqueue(encoder.encode(capped + rest));
    },
    flush(controller) {
      const tail = `${head ?? ''}${decoder.decode()}`;
      if (tail !== '') {
        controller.enqueue(encoder.encode(tail));
      }
    },
  });
};

// oxlint-disable-next-line max-params -- match React Router's handleRequest contract
export default async function handleRequest(
  request: Request,
  responseStatusCode: number,
  responseHeaders: Headers,
  routerContext: EntryContext,
  loadContext: RouterContextProvider,
): Promise<Response> {
  const timing = startDocumentTiming(loadContext);
  const routeId = leafRouteId(routerContext);
  claimSsrErrors(request, routeId, responseStatusCode);
  if (!responseHeaders.has('Cache-Control')) {
    responseHeaders.set(
      'Cache-Control',
      new URL(request.url).pathname === '/' ? 'private, no-store' : 'private, no-cache',
    );
  }
  if (!isCanonicalProductionUrl(request.url)) {
    responseHeaders.set('Document-Policy', 'js-profiling');
  }
  if (responseStatusCode === 200 && isNotFoundRender(routerContext)) {
    responseStatusCode = 404;
  }
  if (request.method.toUpperCase() === 'HEAD') {
    responseHeaders.append('Server-Timing', timing.withoutRender());
    return new Response(null, { status: responseStatusCode, headers: responseHeaders });
  }

  const userAgent = request.headers.get('user-agent');
  // A prerender (Vite preview, `User-Agent: node`) is not a bot, as in the Node renderer.
  const isBuildRequest = process.env['IS_RR_BUILD_REQUEST'] === 'yes';
  const isBotAgent = userAgent && !isBuildRequest ? isbot(userAgent) : false;
  const waitForAll = isBotAgent || routerContext.isSpaMode;
  const deploymentSeed = parseDeploymentSeed(
    (routerContext.staticHandlerContext.loaderData as Readonly<Record<string, { deployment?: unknown } | undefined>>)[
      'root'
    ]?.deployment,
  );
  let shellRendered = false;
  const body = await renderToReadableStream(
    <AppRuntimeProvider runtime={createAppRuntime({ deploymentSeed })}>
      <ServerRouter context={routerContext} url={request.url} />
    </AppRuntimeProvider>,
    {
      signal: AbortSignal.timeout(streamTimeout + 1000),
      onError(error: unknown) {
        responseStatusCode = 500;
        if (shellRendered) {
          console.error(error);
          reportSsrError(error, { request, routeId, status: responseStatusCode, channel: 'stream' });
        }
      },
    },
  );
  shellRendered = true;
  if (waitForAll) {
    await body.allReady;
  }
  responseHeaders.set('Content-Type', 'text/html');
  responseHeaders.append('Server-Timing', timing.atReady(waitForAll ? 'onAllReady' : 'onShellReady'));
  return new Response(body.pipeThrough(modulePreloadCap(criticalModuleHrefs(routerContext))), {
    headers: responseHeaders,
    status: responseStatusCode,
  });
}
