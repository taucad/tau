/**
 * The project asset store (blueprint R2, R3, R17, R18). Every URL names a synthetic model on the admitted host, and
 * every response comes from a stub `fetch`: no vendor model enters the repository (R19) and no test reaches the network.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  acquisitionLimits,
  assetRecordPath,
  assetRecordPathsIn,
  assetStoreRoot,
  createAssetStore,
  isAdmittedModelUrl,
} from '#asset-store.js';
import type { AssetFileSystem } from '#asset-store.js';

const cdn = 'https://modelcdn.tscircuit.com/synthetic';
const triangle = new TextEncoder().encode('v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n');
const defaults = { ...acquisitionLimits };

/** An in-memory project filesystem. */
const memoryFilesystem = (): AssetFileSystem & { files: Map<string, Uint8Array<ArrayBuffer>> } => {
  const files = new Map<string, Uint8Array<ArrayBuffer>>();
  return {
    files,
    exists: async (path) => files.has(path),
    readFile: async (path) => {
      const bytes = files.get(path);
      if (!bytes) {
        throw new Error(`ENOENT: ${path}`);
      }
      return bytes;
    },
    writeFile: async (path, content) => {
      files.set(path, typeof content === 'string' ? new TextEncoder().encode(content) : content);
    },
    ensureDir: async () => undefined,
  };
};

const urlOf = (input: string | URL | Request): string =>
  typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;

/** A stub host answering every request with `body`. */
const answering = (body: Uint8Array<ArrayBuffer> = triangle, init?: ResponseInit) =>
  vi.fn(async (_input: string | URL | Request, _init?: RequestInit) => new Response(body, init));

/** A stub host that never answers, but stops, as `fetch` does, when its signal aborts. */
const silent = () =>
  vi.fn(
    async (_input: string | URL | Request, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(new DOMException('The operation was aborted.', 'AbortError'));
        });
      }),
  );

const storeOf = (
  filesystem: AssetFileSystem,
  fetch: typeof globalThis.fetch,
  { acquire = true, signal = new AbortController().signal } = {},
) => {
  const tracer = { startSpan: vi.fn(() => ({ end: vi.fn() })) };
  return { store: createAssetStore({ filesystem, acquire, fetch, signal, tracer }), tracer };
};

afterEach(() => {
  Object.assign(acquisitionLimits, defaults);
});

describe('admitted hosts', () => {
  it('should admit only https URLs on tscircuit model CDN, without credentials or a port', () => {
    expect(isAdmittedModelUrl(`${cdn}/part.obj?uuid=1`)).toBe(true);
    expect(isAdmittedModelUrl('http://modelcdn.tscircuit.com/part.obj')).toBe(false);
    expect(isAdmittedModelUrl('https://user:secret@modelcdn.tscircuit.com/part.obj')).toBe(false);
    expect(isAdmittedModelUrl('https://modelcdn.tscircuit.com:8443/part.obj')).toBe(false);
    expect(isAdmittedModelUrl('https://kicad-mod-cache.tscircuit.com/Lib/Part.step')).toBe(false);
    expect(isAdmittedModelUrl('https://parts.example.com/part.obj')).toBe(false);
    expect(isAdmittedModelUrl('not a url')).toBe(false);
  });

  it('should list the record of each admitted model URL a bundle names, canonical and once', async () => {
    const code = [
      `const a = { objUrl: "${cdn}/a.obj?uuid=1" };`,
      `const b = '${cdn}/a.obj?uuid=1';`,
      `const c = \`${cdn}/b.step\`;`,
      `const d = "https://parts.example.com/c.obj";`,
    ].join('\n');

    const paths = await assetRecordPathsIn(code);

    expect(paths).toEqual(
      [await assetRecordPath(`${cdn}/a.obj?uuid=1`), await assetRecordPath(`${cdn}/b.step`)].sort(),
    );
    expect(paths.every((path) => path.startsWith(`${assetStoreRoot}/requests/`) && path.endsWith('.json'))).toBe(true);
  });
});

describe('createAssetStore', () => {
  it('should download a model once, without cachebust_origin, credentials, referrer or redirects, and keep it by content', async () => {
    const filesystem = memoryFilesystem();
    const fetch = answering(triangle, { headers: { 'content-type': 'model/obj' } });
    const { store, tracer } = storeOf(filesystem, fetch);

    const first = await store.lookup(`${cdn}/part.obj?uuid=1&cachebust_origin=https%3A%2F%2Ftau.example`);
    const again = await store.lookup(`${cdn}/part.obj?uuid=1`);
    store.report();

    expect(first).toEqual({ kind: 'stored', bytes: triangle, mediaType: 'model/obj' });
    expect(again).toBe(first);
    expect(fetch).toHaveBeenCalledTimes(1);
    const [input, init] = fetch.mock.calls[0]!;
    expect(urlOf(input)).toBe(`${cdn}/part.obj?uuid=1`);
    expect(init).toMatchObject({ credentials: 'omit', referrer: '', referrerPolicy: 'no-referrer', redirect: 'error' });
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    // One object named by its digest, one record naming it.
    const record: unknown = JSON.parse(
      new TextDecoder().decode(filesystem.files.get(await assetRecordPath(`${cdn}/part.obj?uuid=1`))),
    );
    expect(record).toMatchObject({
      schemaVersion: 1,
      kind: 'model',
      url: `${cdn}/part.obj?uuid=1`,
      size: triangle.byteLength,
    });
    const objects = [...filesystem.files.keys()].filter((path) => path.startsWith(`${assetStoreRoot}/objects/`));
    expect(objects).toEqual([`${assetStoreRoot}/objects/${(record as { sha256: string }).sha256}`]);
    // Telemetry counts and hosts, never URLs.
    const spans = tracer.startSpan.mock.calls as unknown as Array<[string, Record<string, unknown>]>;
    expect(spans.map(([name]) => name)).toEqual(['tscircuit.asset.download', 'tscircuit.assets']);
    expect(JSON.stringify(spans)).not.toContain('part.obj');
  });

  it('should serve a later render and a fresh store over the same project from the store without a request', async () => {
    const filesystem = memoryFilesystem();
    await storeOf(filesystem, answering()).store.lookup(`${cdn}/part.obj`);
    const fetch = answering();

    const outcome = await storeOf(filesystem, fetch).store.lookup(`${cdn}/part.obj`);
    const locked = await storeOf(filesystem, fetch, { acquire: false }).store.lookup(`${cdn}/part.obj`);

    expect(outcome).toMatchObject({ kind: 'stored', bytes: triangle });
    expect(locked).toMatchObject({ kind: 'stored', bytes: triangle });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('should answer a miss without a request when it may not download, and never request another host', async () => {
    const fetch = answering();
    const { store } = storeOf(memoryFilesystem(), fetch, { acquire: false });
    const open = storeOf(memoryFilesystem(), fetch).store;

    expect(await store.lookup(`${cdn}/part.obj`)).toEqual({ kind: 'missing' });
    expect(await open.lookup('https://parts.example.com/part.obj')).toEqual({ kind: 'missing' });
    expect(await open.lookup('http://modelcdn.tscircuit.com/part.obj')).toEqual({ kind: 'missing' });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('should take a record whose bytes no longer match as a miss and download again', async () => {
    const filesystem = memoryFilesystem();
    await storeOf(filesystem, answering()).store.lookup(`${cdn}/part.obj`);
    for (const path of filesystem.files.keys()) {
      if (path.includes('/objects/')) {
        filesystem.files.set(path, new TextEncoder().encode('tampered'));
      }
    }

    expect(await storeOf(filesystem, answering(), { acquire: false }).store.lookup(`${cdn}/part.obj`)).toEqual({
      kind: 'missing',
    });
    const fetch = answering();
    expect(await storeOf(filesystem, fetch).store.lookup(`${cdn}/part.obj`)).toMatchObject({ kind: 'stored' });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('should report a host error, a redirect and an oversized model as failures and store nothing', async () => {
    acquisitionLimits.maximumBytes = 16;
    const filesystem = memoryFilesystem();
    const fetch = vi.fn(async (input: string | URL | Request) => {
      const url = urlOf(input);
      if (url.endsWith('missing.obj')) {
        return new Response('not found', { status: 404 });
      }
      if (url.endsWith('moved.obj')) {
        return new Response(null, { status: 301, headers: { location: 'https://parts.example.com/x.obj' } });
      }
      return new Response(triangle);
    });
    const { store } = storeOf(filesystem, fetch);

    expect(await store.lookup(`${cdn}/missing.obj`)).toEqual({ kind: 'failed', reason: 'http-404' });
    expect(await store.lookup(`${cdn}/moved.obj`)).toEqual({ kind: 'failed', reason: 'redirect' });
    expect(await store.lookup(`${cdn}/large.obj`)).toEqual({ kind: 'failed', reason: 'too-large' });
    expect([...filesystem.files.keys()]).toEqual([]);
  });

  it('should give up on a host that never answers within the timeout', async () => {
    acquisitionLimits.timeoutMilliseconds = 50;
    const fetch = silent();
    const { store } = storeOf(memoryFilesystem(), fetch);

    const started = performance.now();
    const outcome = await store.lookup(`${cdn}/slow.obj`);

    expect(outcome).toEqual({ kind: 'failed', reason: 'timeout' });
    expect(performance.now() - started).toBeLessThan(2000);
    expect(fetch.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
  });

  it('should abort the request when the operation is cancelled', async () => {
    const controller = new AbortController();
    const fetch = silent();
    const { store } = storeOf(memoryFilesystem(), fetch, { signal: controller.signal });

    const outcome = store.lookup(`${cdn}/slow.obj`);
    await vi.waitFor(() => {
      expect(fetch).toHaveBeenCalledTimes(1);
    });
    controller.abort(new DOMException('cancelled', 'AbortError'));

    await expect(outcome).rejects.toThrow('cancelled');
    expect(fetch.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
  });

  it('should share one download between renders of a project and bound how many run at once', async () => {
    acquisitionLimits.concurrency = 2;
    const filesystem = memoryFilesystem();
    let active = 0;
    let peak = 0;
    const fetch = vi.fn(async () => {
      active++;
      peak = Math.max(peak, active);
      await new Promise((resolve) => {
        setTimeout(resolve, 10);
      });
      active--;
      return new Response(triangle);
    });
    const first = storeOf(filesystem, fetch).store;
    const second = storeOf(filesystem, fetch).store;
    const urls = ['a', 'b', 'c', 'd', 'e'].map((name) => `${cdn}/${name}.obj`);

    const outcomes = await Promise.all([...urls.map(async (url) => first.lookup(url)), second.lookup(urls[0]!)]);

    expect(outcomes.every((outcome) => outcome.kind === 'stored')).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(urls.length);
    expect(peak).toBe(2);
  });
});
