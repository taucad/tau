/**
 * Serve mode (rung 5′): the daemon hands the browser a prebuilt Tau UI from its
 * own origin, so the chat socket is same-origin and no Local Network Access
 * prompt exists on any browser — including Safari, which never fires `close`
 * for a blocked request and therefore cannot be probed.
 *
 * The isolation headers are the second reason this exists: Tau's UI wants
 * `SharedArrayBuffer` (wasm threads), which requires cross-origin isolation.
 *
 * OQ-T1 (origin/auth hand-off) is answered the minimal way: the daemon proxies
 * gateway auth with its own paired credential, so the served UI never needs a
 * tau.new session for a daemon-placed run. The one secret the page does need —
 * admission to `${pathPrefix}/agent` — rides an `HttpOnly` cookie set on this
 * response, which the browser replays on the same-origin upgrade. No token is
 * ever written into the page, so the UI build stays byte-identical to the one
 * the cloud serves.
 */

import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { join, normalize, resolve, sep } from 'node:path';

/** Extension → content type. Anything unlisted is served as a byte stream. */
const contentTypes: Readonly<Record<string, string>> = {
  '.css': 'text/css; charset=utf-8',
  '.gif': 'image/gif',
  '.glb': 'model/gltf-binary',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
  '.wasm': 'application/wasm',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

/**
 * Cross-origin isolation, so the served page may use `SharedArrayBuffer`.
 * `require-corp` only constrains *cross-origin* subresources; a self-contained
 * build has none, and every same-origin asset still needs the explicit CORP.
 *
 * @public
 */
export const isolationHeaders: Readonly<Record<string, string>> = {
  'cross-origin-opener-policy': 'same-origin',
  'cross-origin-embedder-policy': 'require-corp',
  'cross-origin-resource-policy': 'same-origin',
  'x-content-type-options': 'nosniff',
};

/** A mount's URL path: one lowercase segment between slashes. */
const wasmMountPath = /^\/[\da-z][\d_a-z-]*\/$/u;

/** The one name shape a wasm mount answers: a plain file name ending in `.wasm`. */
const wasmFileName = /^[\w-]+\.wasm$/u;

const extensionOf = (pathname: string): string => {
  const dot = pathname.lastIndexOf('.');
  const slash = pathname.lastIndexOf('/');
  return dot > slash ? pathname.slice(dot).toLowerCase() : '';
};

/**
 * A read-only directory of WebAssembly modules served beside the UI, such as the installed `cadmpeg-ts` engines the
 * `tau serve` build fetches same-origin (cadmpeg engine delivery charter D12, W6). Only a direct child named
 * `<name>.wasm` is answered, as `application/wasm` with the isolation headers; any other path under `path` is
 * refused, and never falls back to the UI.
 *
 * @public
 */
export type StaticUiWasmMount = {
  /** URL path the directory is served at: absolute, ending in `/`, such as `/cadmpeg-engines/`. */
  readonly path: string;
  /** Absolute directory of the modules. */
  readonly root: string;
};

/** Options for {@link serveStaticUi}. @public */
export type StaticUiOptions = {
  /** Absolute directory of the prebuilt UI. */
  readonly root: string;
  /** Session cookie name handed to the page. */
  readonly cookieName: string;
  /** Session cookie value: the daemon's channel admission secret. */
  readonly cookieValue: string;
  /** WebAssembly directories served beside the UI, answered ahead of it. */
  readonly wasmMounts?: readonly StaticUiWasmMount[] | undefined;
  /**
   * Name of a second, script-readable cookie the shell sets beside the session cookie, so the page knows at
   * boot that this daemon served it. Its value is the `Host` the shell was requested on (`location.host` to the
   * page). No secret, no admission. Omitted, no marker is set.
   */
  readonly markerCookieName?: string | undefined;
};

/**
 * A `Host` header safe to echo as a cookie value: a name or IPv4 address, or a bracketed IPv6 address, with an
 * optional port. Anything else sets no marker.
 */
const markerHost = /^(?:[\w.-]{1,253}|\[[\d.:a-f]{2,45}\])(?::\d{1,5})?$/iu;

/** A request handler for the daemon's static UI. @public */
export type StaticUiHandler = {
  handle(request: IncomingMessage, response: ServerResponse): void;
};

/**
 * Build the daemon's static UI handler.
 *
 * @param options - Build root and the session cookie handed to the page.
 * @returns A request handler answering `GET`/`HEAD` under the root.
 * @public
 *
 * @example <caption>Serve a prebuilt UI</caption>
 * ```typescript
 * import { serveStaticUi } from '@taucad/host';
 *
 * const ui = serveStaticUi({ root: '/opt/tau/ui', cookieName: 'tau_host_session', cookieValue: 'secret' });
 * ```
 */
export const serveStaticUi = (options: StaticUiOptions): StaticUiHandler => {
  const root = resolve(options.root);
  const wasmMounts = (options.wasmMounts ?? []).map((mount) => {
    if (!wasmMountPath.test(mount.path)) {
      throw new TypeError(`serveStaticUi: wasm mount path ${JSON.stringify(mount.path)} is not /<segment>/`);
    }
    return { path: mount.path, root: resolve(mount.root) };
  });
  /* `HttpOnly` keeps the secret out of script reach, `SameSite=Strict` keeps a
   * foreign page from driving the daemon through the user's browser, and the
   * absence of `Secure` is deliberate: a loopback origin is plain http. */
  const sessionCookie = `${options.cookieName}=${options.cookieValue}; Path=/; HttpOnly; SameSite=Strict`;

  const refuse = (response: ServerResponse, status: 403 | 404): void => {
    response.writeHead(status, { ...isolationHeaders, 'content-type': 'text/plain; charset=utf-8' });
    response.end(status === 403 ? 'Forbidden\n' : 'Not found\n');
  };

  const sendFile = (
    request: IncomingMessage,
    response: ServerResponse,
    found: { readonly file: string; readonly headers: Record<string, string | string[]> },
  ): void => {
    response.writeHead(200, found.headers);
    if (request.method === 'HEAD') {
      response.end();
      return;
    }
    createReadStream(found.file).pipe(response);
  };

  /* A mount answers one file name, decoded, with no separator and no dot segment: anything else under the mount is a
   * traversal or a request for a file the mount does not hold, and is refused rather than handed to the SPA. */
  const sendWasm = async (
    request: IncomingMessage,
    response: ServerResponse,
    wanted: { readonly root: string; readonly name: string },
  ): Promise<void> => {
    if (!wasmFileName.test(wanted.name)) {
      refuse(response, 403);
      return;
    }
    const file = join(wanted.root, wanted.name);
    const fileStat = await stat(file).catch(() => undefined);
    if (!fileStat?.isFile()) {
      refuse(response, 404);
      return;
    }
    sendFile(request, response, {
      file,
      headers: { ...isolationHeaders, 'content-type': 'application/wasm', 'content-length': String(fileStat.size) },
    });
  };

  const send = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const rawPathname = new URL(request.url ?? '/', 'http://localhost').pathname;
    const mount = wasmMounts.find(({ path }) => rawPathname.startsWith(path) || `${rawPathname}/` === path);
    if (mount) {
      await sendWasm(request, response, {
        root: mount.root,
        name: decodeURIComponent(rawPathname.slice(mount.path.length)),
      });
      return;
    }
    const pathname = decodeURIComponent(rawPathname);
    /* Normalize *then* contain: a `..` segment that escapes the root is a
     * traversal attempt, and a normalized prefix check is the only honest test. */
    const requested = resolve(join(root, normalize(pathname)));
    if (requested !== root && !requested.startsWith(root + sep)) {
      refuse(response, 403);
      return;
    }
    const candidate = await stat(requested).catch(() => undefined);
    /* A directory, or a client-routed path with no extension, is the SPA shell.
     * A missing *asset* is a real 404 — answering it with HTML would turn a
     * stale build reference into a silent MIME error in the console. */
    const target =
      candidate?.isFile() === true
        ? requested
        : (candidate?.isDirectory() ?? true) && extensionOf(pathname) === ''
          ? join(root, 'index.html')
          : undefined;
    const targetStat = target ? await stat(target).catch(() => undefined) : undefined;
    if (!target || !targetStat?.isFile()) {
      refuse(response, 404);
      return;
    }
    const extension = extensionOf(target);
    const headers: Record<string, string | string[]> = {
      ...isolationHeaders,
      'content-type': contentTypes[extension] ?? 'application/octet-stream',
      'content-length': String(targetStat.size),
    };
    if (extension === '.html') {
      /* Only the shell hands out the session: an asset response would re-set it
       * on every request for no gain, and the shell is what the user navigates. */
      const { host } = request.headers;
      /* The marker is for script: no `HttpOnly`. It names the host it was set on because a cookie is shared by
       * every port of a host name, and a page must not take another daemon's marker for its own. */
      headers['set-cookie'] =
        options.markerCookieName !== undefined && host !== undefined && markerHost.test(host)
          ? [sessionCookie, `${options.markerCookieName}=${host}; Path=/; SameSite=Strict`]
          : sessionCookie;
      headers['cache-control'] = 'no-store';
    }
    sendFile(request, response, { file: target, headers });
  };

  return {
    handle(request, response) {
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        response.writeHead(405, { ...isolationHeaders, allow: 'GET, HEAD' });
        response.end();
        return;
      }
      // async-iife: bootstrap -- node's request listener is synchronous; this is the only place the async send can be fired.
      void (async (): Promise<void> => {
        try {
          await send(request, response);
        } catch {
          if (!response.headersSent) {
            response.writeHead(500, { ...isolationHeaders, 'content-type': 'text/plain; charset=utf-8' });
          }
          response.end();
        }
      })();
    },
  };
};
