/**
 * SPIKE (offline-first course review R3). Not for merge.
 *
 * Serves a built UI as the e2e harness does (`apps/ui-e2e/src/service-worker.test.ts`: cross-origin isolation headers
 * on every response, the client output as static files, everything else to the server build), with three additions:
 *
 * - CDN-like compression: a compressible file is answered with brotli (quality 5, the course review's estimate) or gzip
 *   when the request accepts it, so the bytes on the wire match a CDN's rather than loopback's uncompressed ones;
 * - `/service-worker.js` is the spike worker variant the `tau-spike-sw` cookie names (`build/spike-workers/`, written
 *   by `build-spike-worker.mts`; default `whole-c6`);
 * - the phone run page at `/__spike/` (`phone/`), and `POST /__spike/report`, which saves a run's JSON beside the build.
 *
 * Plain HTTP by default (for a tunnel, which gives the phone HTTPS); `--tls <cert.pem> <key.pem>` serves HTTP/2 over
 * TLS as a CDN does, for the desktop measurements.
 *
 * Usage (from the Tau root, after `pnpm nx run ui:build` and `node apps/ui/scripts/spike/build-spike-worker.mts`):
 *   node apps/ui/scripts/spike/serve-spike.mts [--port 4173] [--host 0.0.0.0] [--tls cert.pem key.pem]
 */
import { createReadStream, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createServer, request as httpRequest, Agent } from 'node:http';
import type { IncomingHttpHeaders, Server } from 'node:http';
import { createSecureServer } from 'node:http2';
import type { Http2SecureServer } from 'node:http2';
import type { AddressInfo } from 'node:net';
import { dirname, extname, join, normalize, resolve } from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
if (process.env['NODE_ENV'] !== 'production') {
  throw new Error('Run with NODE_ENV=production: the server build needs React\'s production build.');
}
import { brotliCompress, constants, gzip } from 'node:zlib';
import { promisify } from 'node:util';
import express from 'express';
import type { Request, Response, NextFunction } from 'express';
import { createRequestHandler } from '@react-router/express';
import { coiMiddleware } from '@taucad/runtime/cross-origin-isolation/express';
import { isCompressible } from './whole-catalogue.mts';

type ServerBuild = Parameters<typeof createRequestHandler>[0]['build'];

const uiRoot = resolve(import.meta.dirname, '../..');
const phoneRoot = join(import.meta.dirname, 'phone');

const mime: Readonly<Record<string, string>> = {
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.jpg': 'image/jpeg',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.glb': 'model/gltf-binary',
  '.md': 'text/markdown; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml',
};

const brotli = promisify(brotliCompress);
const gzipAsync = promisify(gzip);

export type SpikeServer = { readonly port: number; readonly origin: string; close(): Promise<void> };

/**
 * Start the spike server.
 *
 * @param options - The build directory, the port (0 for any), the host, TLS files, and where reports go.
 * @returns The server.
 */
export const startSpikeServer = async (
  options: Readonly<{
    buildDirectory?: string;
    port?: number;
    host?: string;
    tls?: Readonly<{ cert: string; key: string }>;
    reportDirectory?: string;
    log?: boolean;
    /** Paths to compress before listening, so no measured request waits on the server's compression. */
    prewarm?: readonly string[];
  }> = {},
): Promise<SpikeServer> => {
  const buildDirectory = options.buildDirectory ?? join(uiRoot, 'build');
  const clientRoot = join(buildDirectory, 'client');
  const workers = join(buildDirectory, 'spike-workers');
  const reportDirectory = options.reportDirectory ?? join(buildDirectory, 'spike-reports');
  // The e2e harness's values (`apps/ui-e2e/project.json`): no API is reached in these runs.
  process.env['TAU_API_URL'] ??= 'http://localhost:4000';
  process.env['TAU_WEBSOCKET_URL'] ??= 'ws://localhost:4001';
  process.env['TAU_FRONTEND_URL'] ??= 'http://localhost:3000';
  process.env['NODE_ENV'] ??= 'production';
  const build = (await import(pathToFileURL(join(buildDirectory, 'server/index.js')).href)) as ServerBuild;
  const encoded = new Map<string, Promise<Buffer>>();

  /** A compressed copy, from memory, from the disk cache (`build/spike-encoded/`), or made now and kept in both. */
  const encodedDirectory = join(buildDirectory, 'spike-encoded');
  const encode = (path: string, encoding: 'br' | 'gzip'): Promise<Buffer> => {
    const key = `${encoding}:${path}`;
    let body = encoded.get(key);
    if (body === undefined) {
      const cached = join(encodedDirectory, `${path}.${encoding}`);
      body = existsSync(cached)
        ? Promise.resolve(readFileSync(cached))
        : (async () => {
            const raw = readFileSync(join(clientRoot, path));
            const buffer =
              encoding === 'br'
                ? await brotli(raw, { params: { [constants.BROTLI_PARAM_QUALITY]: 5, [constants.BROTLI_PARAM_SIZE_HINT]: raw.length } })
                : await gzipAsync(raw, { level: 6 });
            mkdirSync(dirname(cached), { recursive: true });
            writeFileSync(cached, buffer);
            return buffer;
          })();
      encoded.set(key, body);
    }
    return body;
  };
  if (options.prewarm !== undefined) {
    const paths = options.prewarm.filter((path) => isCompressible(path) && existsSync(join(clientRoot, path)));
    let next = 0;
    await Promise.all(
      Array.from({ length: 4 }, async () => {
        while (next < paths.length) {
          const path = paths[next++] ?? '';
          await encode(path, 'br');
          await encode(path, 'gzip');
        }
      }),
    );
  }

  const app = express();
  app.disable('x-powered-by');
  app.use(coiMiddleware());
  if (options.log === true) {
    app.use((request, _response, next) => {
      console.log(new Date().toISOString(), request.method, request.url);
      next();
    });
  }

  // The worker variant this browser asked for.
  app.get('/service-worker.js', (request, response) => {
    const cookie = /(?:^|;\s*)tau-spike-sw=([\w-]+)/u.exec(request.headers.cookie ?? '')?.[1] ?? 'whole-c6';
    const file = join(workers, `${cookie}.js`);
    if (!existsSync(file)) {
      response.status(404).type('text/plain').send(`No spike worker variant ${cookie}`);
      return;
    }
    response.setHeader('cache-control', 'no-cache');
    response.setHeader('x-tau-spike-sw', cookie);
    response.type('text/javascript').send(readFileSync(file));
  });

  // The phone run page.
  app.post('/__spike/report', express.json({ limit: '5mb' }), (request, response) => {
    mkdirSync(reportDirectory, { recursive: true });
    const body = request.body as { label?: string };
    const label = String(body.label ?? 'run').replaceAll(/[^\w-]/gu, '_').slice(0, 60);
    const file = join(reportDirectory, `${new Date().toISOString().replaceAll(':', '-')}-${label}.json`);
    writeFileSync(file, `${JSON.stringify(request.body, undefined, 1)}\n`);
    response.json({ saved: file });
  });
  app.use('/__spike', express.static(phoneRoot, { maxAge: 0 }));

  // Static files with CDN-like compression.
  app.use((request: Request, response: Response, next: NextFunction) => {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      next();
      return;
    }
    let path: string;
    try {
      path = normalize(decodeURIComponent(request.path));
    } catch {
      next();
      return;
    }
    if (path.includes('..') || path.endsWith('/')) {
      next();
      return;
    }
    const file = join(clientRoot, path);
    let size: number;
    try {
      const stat = statSync(file);
      if (!stat.isFile()) {
        next();
        return;
      }
      size = stat.size;
    } catch {
      next();
      return;
    }
    const accept = String(request.headers['accept-encoding'] ?? '');
    const encoding = !isCompressible(path) ? undefined : /\bbr\b/u.test(accept) ? 'br' : /\bgzip\b/u.test(accept) ? 'gzip' : undefined;
    response.setHeader('content-type', mime[extname(path)] ?? 'application/octet-stream');
    response.setHeader(
      'cache-control',
      path.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'public, max-age=3600',
    );
    response.setHeader('vary', 'Accept-Encoding');
    if (encoding === undefined) {
      response.setHeader('content-length', String(size));
      if (request.method === 'HEAD') {
        response.end();
        return;
      }
      createReadStream(file).pipe(response);
      return;
    }
    encode(path, encoding).then(
      (buffer) => {
        response.setHeader('content-encoding', encoding);
        response.setHeader('content-length', String(buffer.length));
        response.end(request.method === 'HEAD' ? undefined : buffer);
      },
      (error: unknown) => {
        next(error);
      },
    );
  });
  app.use('/assets', express.static(join(clientRoot, 'assets'), { immutable: true, maxAge: '1y' }));
  app.use(express.static(clientRoot, { maxAge: '1h' }));
  app.all('*splat', createRequestHandler({ build }));

  const internal: Server = createServer(app);
  if (options.tls === undefined) {
    await new Promise<void>((resolve) => {
      internal.listen(options.port ?? 0, options.host ?? '127.0.0.1', resolve);
    });
    const { port } = internal.address() as AddressInfo;
    return {
      port,
      origin: `http://${options.host === '0.0.0.0' || options.host === undefined ? '127.0.0.1' : options.host}:${String(port)}`,
      async close() {
        internal.closeAllConnections();
        await new Promise<void>((resolve) => {
          internal.close(() => {
            resolve();
          });
        });
      },
    };
  }

  // HTTP/2 over TLS in front of the same app, as a CDN serves it.
  await new Promise<void>((resolve) => {
    internal.listen(0, '127.0.0.1', resolve);
  });
  const internalPort = (internal.address() as AddressInfo).port;
  const agent = new Agent({ keepAlive: true, maxSockets: 256 });
  const hopByHop = new Set(['connection', 'keep-alive', 'transfer-encoding', 'upgrade', 'http2-settings', 'proxy-connection', 'te']);
  const secure: Http2SecureServer = createSecureServer(
    { cert: readFileSync(options.tls.cert), key: readFileSync(options.tls.key), allowHTTP1: true },
    (request, response) => {
      const headers: IncomingHttpHeaders = {};
      for (const [name, value] of Object.entries(request.headers)) {
        if (!name.startsWith(':') && !hopByHop.has(name)) {
          headers[name] = value;
        }
      }
      headers.host = String(request.headers[':authority'] ?? request.headers.host ?? '');
      const upstream = httpRequest(
        { host: '127.0.0.1', port: internalPort, method: request.method, path: request.url, headers, agent },
        (answer) => {
          const out: Record<string, string | string[]> = {};
          for (const [name, value] of Object.entries(answer.headers)) {
            if (value !== undefined && !hopByHop.has(name)) {
              out[name] = value;
            }
          }
          response.writeHead(answer.statusCode ?? 502, out);
          answer.pipe(response);
        },
      );
      upstream.on('error', () => {
        if (!response.headersSent) {
          response.writeHead(502);
        }
        response.end();
      });
      request.pipe(upstream);
    },
  );
  await new Promise<void>((resolve) => {
    secure.listen(options.port ?? 0, options.host ?? '127.0.0.1', resolve);
  });
  const { port } = secure.address() as AddressInfo;
  return {
    port,
    origin: `https://127.0.0.1:${String(port)}`,
    async close() {
      internal.closeAllConnections();
      agent.destroy();
      await Promise.all([
        new Promise<void>((resolve) => {
          secure.close(() => {
            resolve();
          });
        }),
        new Promise<void>((resolve) => {
          internal.close(() => {
            resolve();
          });
        }),
      ]);
    },
  };
};

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const argument = (name: string): string | undefined => {
    const index = process.argv.indexOf(name);
    return index === -1 ? undefined : process.argv[index + 1];
  };
  const tlsIndex = process.argv.indexOf('--tls');
  const server = await startSpikeServer({
    port: Number(argument('--port') ?? '4173'),
    host: argument('--host') ?? '0.0.0.0',
    buildDirectory: argument('--build') === undefined ? undefined : resolve(argument('--build') ?? ''),
    tls:
      tlsIndex === -1
        ? undefined
        : { cert: resolve(process.argv[tlsIndex + 1] ?? ''), key: resolve(process.argv[tlsIndex + 2] ?? '') },
    log: process.argv.includes('--log'),
    prewarm: (() => {
      const list = join(argument('--build') ?? join(uiRoot, 'build'), 'spike-whole-catalogue.json');
      return existsSync(list) ? (JSON.parse(readFileSync(list, 'utf8')) as { ordered: string[] }).ordered : undefined;
    })(),
  });
  const reports = join(argument('--build') ?? join(uiRoot, 'build'), 'spike-reports');
  console.log(`Spike server on port ${String(server.port)} (${server.origin.split(':')[0] ?? ''}).`);
  console.log(`Phone run page: <origin>/__spike/run.html   Reports saved to ${dirname(join(reports, 'x'))}`);
}
