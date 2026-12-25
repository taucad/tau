import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, it, expect, vi, afterAll, afterEach, beforeAll, beforeEach } from 'vitest';
import { loadWasmBinary, compileWasmStreaming } from '#framework/wasm-loader.js';
import type { RuntimeSpanTracer } from '#types/runtime-tracer.types.js';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('loadWasmBinary', () => {
  it('should load WASM binary via fetch when available', async () => {
    const wasmBytes = new ArrayBuffer(8);
    const mockResponse = {
      ok: true,
      arrayBuffer: vi.fn().mockResolvedValue(wasmBytes),
    };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(mockResponse));

    try {
      const result = await loadWasmBinary('https://example.com/module.wasm');
      expect(fetch).toHaveBeenCalledWith('https://example.com/module.wasm');
      expect(result).toBe(wasmBytes);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('should throw when fetch returns non-ok status for non-file URL', async () => {
    const mockResponse = {
      ok: false,
      status: 404,
      statusText: 'Not Found',
    };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(mockResponse));

    try {
      await expect(loadWasmBinary('https://example.com/missing.wasm')).rejects.toThrow('Failed to fetch WASM binary');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('should fall back to Node fs readFile for file:// URLs when fetch fails', async () => {
    const { writeFile, unlink } = await import('node:fs/promises');
    const { pathToFileURL } = await import('node:url');
    const path = await import('node:path');
    const os = await import('node:os');

    const temporaryFile = path.join(os.tmpdir(), `wasm-loader-test-${Date.now()}.wasm`);
    const wasmBytes = Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);
    await writeFile(temporaryFile, wasmBytes);

    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('fetch not supported')));

    try {
      const result = await loadWasmBinary(pathToFileURL(temporaryFile).href);
      expect(result).toBeInstanceOf(ArrayBuffer);
      expect(new Uint8Array(result)).toEqual(new Uint8Array(wasmBytes));
    } finally {
      vi.unstubAllGlobals();
      await unlink(temporaryFile).catch(() => undefined);
    }
  });

  it('should read file:// URLs directly without probing fetch', async () => {
    const { writeFile, unlink } = await import('node:fs/promises');
    const { pathToFileURL } = await import('node:url');
    const path = await import('node:path');
    const os = await import('node:os');

    const temporaryFile = path.join(os.tmpdir(), `wasm-loader-direct-file-test-${Date.now()}.wasm`);
    const wasmBytes = Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);
    await writeFile(temporaryFile, wasmBytes);

    const fetchSpy = vi.fn().mockRejectedValue(new Error('file fetch must not run'));
    vi.stubGlobal('fetch', fetchSpy);

    try {
      const result = await loadWasmBinary(pathToFileURL(temporaryFile).href);
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(new Uint8Array(result)).toEqual(new Uint8Array(wasmBytes));
    } finally {
      vi.unstubAllGlobals();
      await unlink(temporaryFile).catch(() => undefined);
    }
  });
});

describe('compileWasmStreaming', () => {
  it('should use WebAssembly.compileStreaming when available', async () => {
    // oxlint-disable-next-line consistent-type-assertions -- WebAssembly.Module is opaque; empty object suffices for mock
    const mockModule = {} as WebAssembly.Module;
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response()));
    vi.spyOn(WebAssembly, 'compileStreaming').mockResolvedValue(mockModule);

    try {
      const result = await compileWasmStreaming('https://example.com/streaming.wasm');
      expect(result).toBe(mockModule);
      expect(WebAssembly.compileStreaming).toHaveBeenCalledOnce();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('should fall back to compile when streaming fails', async () => {
    // oxlint-disable-next-line consistent-type-assertions -- WebAssembly.Module is opaque; empty object suffices for mock
    const mockModule = {} as WebAssembly.Module;
    const wasmBytes = new ArrayBuffer(8);

    vi.spyOn(WebAssembly, 'compileStreaming').mockRejectedValue(new Error('streaming not supported'));
    vi.spyOn(WebAssembly, 'compile').mockResolvedValue(mockModule);

    const mockResponse = {
      ok: true,
      arrayBuffer: vi.fn().mockResolvedValue(wasmBytes),
    };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(mockResponse));

    try {
      const result = await compileWasmStreaming('https://example.com/fallback.wasm');
      expect(result).toBe(mockModule);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('should compile file:// URLs directly without compileStreaming or fetch', async () => {
    const { writeFile, unlink } = await import('node:fs/promises');
    const { pathToFileURL } = await import('node:url');
    const path = await import('node:path');
    const os = await import('node:os');

    const temporaryFile = path.join(os.tmpdir(), `wasm-compile-direct-file-test-${Date.now()}.wasm`);
    const wasmBytes = Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);
    await writeFile(temporaryFile, wasmBytes);

    // oxlint-disable-next-line consistent-type-assertions -- WebAssembly.Module is opaque; empty object suffices for mock
    const mockModule = {} as WebAssembly.Module;
    const fetchSpy = vi.fn().mockRejectedValue(new Error('file fetch must not run'));
    vi.stubGlobal('fetch', fetchSpy);
    const streamingSpy = vi.spyOn(WebAssembly, 'compileStreaming');
    vi.spyOn(WebAssembly, 'compile').mockResolvedValue(mockModule);

    try {
      const result = await compileWasmStreaming(pathToFileURL(temporaryFile).href);
      expect(result).toBe(mockModule);
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(streamingSpy).not.toHaveBeenCalled();
      expect(WebAssembly.compile).toHaveBeenCalledWith(expect.any(ArrayBuffer));
    } finally {
      vi.unstubAllGlobals();
      await unlink(temporaryFile).catch(() => undefined);
    }
  });

  it('should attach tracer span when tracer provided', async () => {
    // oxlint-disable-next-line consistent-type-assertions -- WebAssembly.Module is opaque; empty object suffices for mock
    const mockModule = {} as WebAssembly.Module;
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response()));
    vi.spyOn(WebAssembly, 'compileStreaming').mockResolvedValue(mockModule);

    const endSpy = vi.fn();
    const tracer = {
      startSpan: vi.fn().mockReturnValue({ end: endSpy }),
    };

    try {
      // oxlint-disable-next-line @typescript-eslint/consistent-type-assertions -- tracer mock only implements startSpan
      await compileWasmStreaming('https://example.com/traced.wasm', tracer as unknown as RuntimeSpanTracer);
      expect(tracer.startSpan).toHaveBeenCalledWith('wasm.compile', { url: 'https://example.com/traced.wasm' });
      expect(endSpy).toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('should throw combined error when both streaming and fallback fail', async () => {
    vi.spyOn(WebAssembly, 'compileStreaming').mockRejectedValue(new Error('streaming failed'));

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: false,
        status: 500,
        statusText: 'Server Error',
      }),
    );

    vi.spyOn(WebAssembly, 'compile').mockRejectedValue(new Error('compile failed'));

    try {
      await expect(compileWasmStreaming('https://example.com/broken.wasm')).rejects.toThrow(
        /Failed to compile WASM module/,
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('coalesces concurrent compilation by canonical URL', async () => {
    // oxlint-disable-next-line consistent-type-assertions -- WebAssembly.Module is opaque; empty object suffices for mock
    const mockModule = {} as WebAssembly.Module;
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response()));
    const compileSpy = vi.spyOn(WebAssembly, 'compileStreaming').mockResolvedValue(mockModule);

    try {
      const [first, second] = await Promise.all([
        compileWasmStreaming('https://example.com/shared.wasm'),
        compileWasmStreaming('https://example.com/./shared.wasm'),
      ]);

      expect(first).toBe(mockModule);
      expect(second).toBe(mockModule);
      expect(compileSpy).toHaveBeenCalledOnce();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('evicts rejected compilation so the same URL can be retried', async () => {
    // oxlint-disable-next-line consistent-type-assertions -- WebAssembly.Module is opaque; empty object suffices for mock
    const mockModule = {} as WebAssembly.Module;
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500, statusText: 'Server Error' }));
    const streamingSpy = vi
      .spyOn(WebAssembly, 'compileStreaming')
      .mockRejectedValueOnce(new Error('compile failed'))
      .mockResolvedValueOnce(mockModule);

    try {
      await expect(compileWasmStreaming('https://example.com/retry.wasm')).rejects.toThrow(/Failed to compile/u);
      await expect(compileWasmStreaming('https://example.com/retry.wasm')).resolves.toBe(mockModule);
      expect(streamingSpy).toHaveBeenCalledTimes(2);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('asset integrity', () => {
  /* The registry an application build fills: absolute URL → Subresource Integrity value. */
  const registryKey = Symbol.for('taucad.assetIntegrity');
  /* An empty module with one custom section, whose payload byte any tamper may change and still compile. */
  const moduleBytes = Uint8Array.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00, 0x00, 0x03, 0x01, 0x78, 0x61]);
  const integrityOf = (bytes: Uint8Array<ArrayBuffer>): string =>
    `sha384-${createHash('sha384').update(bytes).digest('base64')}`;
  let server: Server;
  let origin: string;
  let served: Uint8Array<ArrayBuffer>;

  beforeAll(async () => {
    server = createServer((_request, response) => {
      response.writeHead(200, { 'content-type': 'application/wasm' });
      response.end(served);
    });
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', resolve);
    });
    origin = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => {
      server.close(() => {
        resolve();
      });
    });
  });

  beforeEach(() => {
    // `vitest.setup.ts` stubs `fetch` with an empty mock; these rows fetch from the local server, so each starts from
    // the platform's own `fetch` rather than relying on an earlier row having unstubbed it.
    vi.unstubAllGlobals();
  });

  afterEach(() => {
    Reflect.deleteProperty(globalThis, registryKey);
  });

  const register = (url: string, integrity: string): void => {
    Reflect.set(globalThis, registryKey, new Map([[url, integrity]]));
  };

  it('compiles a module whose bytes match its registered integrity', async () => {
    served = moduleBytes;
    const url = `${origin}/intact.wasm`;
    register(url, integrityOf(moduleBytes));

    await expect(compileWasmStreaming(url)).resolves.toBeInstanceOf(WebAssembly.Module);
  });

  it('refuses a tampered module on both the streaming and the fallback path', async () => {
    const tampered = Uint8Array.from(moduleBytes);
    tampered[12] = 0x62;
    served = tampered;
    // Compile validation alone accepts the tampered bytes (research lane S31).
    await expect(compileWasmStreaming(`${origin}/unregistered.wasm`)).resolves.toBeInstanceOf(WebAssembly.Module);
    const url = `${origin}/tampered.wasm`;
    register(url, integrityOf(moduleBytes));
    const compileSpy = vi.spyOn(WebAssembly, 'compile');

    await expect(compileWasmStreaming(url)).rejects.toThrow(
      /Streaming error: fetch failed\. Fallback error: fetch failed/u,
    );
    await expect(loadWasmBinary(url)).rejects.toThrow('fetch failed');
    expect(compileSpy).not.toHaveBeenCalled();
  });

  it('retries a rejected fetch once with `cache: reload` when an integrity is registered (OW11, PK6)', async () => {
    // A stored copy that fails its integrity is refused as a network error; the retry asks past every cache, so a
    // service worker steps aside and the network's copy loads on the same page load.
    const wasmBytes = new ArrayBuffer(8);
    const fetchSpy = vi
      .fn()
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValue({ ok: true, arrayBuffer: vi.fn().mockResolvedValue(wasmBytes) });
    vi.stubGlobal('fetch', fetchSpy);
    register('https://example.com/assets/draco.wasm', 'sha384-expected');

    try {
      await expect(loadWasmBinary('https://example.com/assets/draco.wasm')).resolves.toBe(wasmBytes);
      expect(fetchSpy.mock.calls).toEqual([
        ['https://example.com/assets/draco.wasm', { integrity: 'sha384-expected' }],
        ['https://example.com/assets/draco.wasm', { integrity: 'sha384-expected', cache: 'reload' }],
      ]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('retries the streaming fetch once with `cache: reload`, and compiles the second answer (OW11, PK6)', async () => {
    // oxlint-disable-next-line consistent-type-assertions -- WebAssembly.Module is opaque; empty object suffices for mock
    const mockModule = {} as WebAssembly.Module;
    const answer = { ok: true, arrayBuffer: vi.fn().mockResolvedValue(new ArrayBuffer(8)) };
    const fetchSpy = vi.fn().mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValue(answer);
    vi.stubGlobal('fetch', fetchSpy);
    const streamingSpy = vi
      .spyOn(WebAssembly, 'compileStreaming')
      .mockImplementation(async (source) =>
        (await source) === (answer as unknown as Response) ? mockModule : expect.fail(),
      );
    const compileSpy = vi.spyOn(WebAssembly, 'compile');
    register('https://example.com/assets/streamed.wasm', 'sha384-expected');

    try {
      await expect(compileWasmStreaming('https://example.com/assets/streamed.wasm')).resolves.toBe(mockModule);
      expect(fetchSpy.mock.calls).toEqual([
        ['https://example.com/assets/streamed.wasm', { integrity: 'sha384-expected' }],
        ['https://example.com/assets/streamed.wasm', { integrity: 'sha384-expected', cache: 'reload' }],
      ]);
      expect(streamingSpy).toHaveBeenCalledTimes(1);
      expect(compileSpy).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('does not retry a rejected fetch when no integrity is registered (OW11)', async () => {
    const fetchSpy = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'));
    vi.stubGlobal('fetch', fetchSpy);

    try {
      await expect(loadWasmBinary('https://example.com/assets/plain.wasm')).rejects.toThrow('Failed to fetch');
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('passes the registered integrity to every fetch of that URL', async () => {
    // oxlint-disable-next-line consistent-type-assertions -- WebAssembly.Module is opaque; empty object suffices for mock
    const mockModule = {} as WebAssembly.Module;
    const fetchSpy = vi
      .fn()
      .mockResolvedValue({ ok: true, arrayBuffer: vi.fn().mockResolvedValue(new ArrayBuffer(8)) });
    vi.stubGlobal('fetch', fetchSpy);
    vi.spyOn(WebAssembly, 'compileStreaming').mockRejectedValue(new Error('streaming not supported'));
    vi.spyOn(WebAssembly, 'compile').mockResolvedValue(mockModule);
    register('https://example.com/assets/kernel.wasm', 'sha384-expected');

    try {
      await expect(compileWasmStreaming('https://example.com/assets/./kernel.wasm')).resolves.toBe(mockModule);
      expect(fetchSpy).toHaveBeenCalledTimes(2);
      for (const call of fetchSpy.mock.calls) {
        expect(call).toEqual(['https://example.com/assets/kernel.wasm', { integrity: 'sha384-expected' }]);
      }
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
