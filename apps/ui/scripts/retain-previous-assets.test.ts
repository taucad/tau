// @vitest-environment node
import { createHash } from 'node:crypto';
import { access, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Server, ServerResponse } from 'node:http';
import { dirname, join, resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  isServableAssetPath,
  isServableRuntimePath,
  mapWithConcurrency,
  parseServedAssetsIndex,
  planBuildRetention,
  planRetention,
  readOwnBuildId,
  LiveAssetUnavailableError,
  LiveIndexUnreachableError,
  retainOrShipWithout,
  retainPreviousAssets,
  retainedGenerationsCap,
  retentionWindow,
  servedAssetsIndexFileName,
  servedAssetsIndexSchema,
  servedRuntimesIndexFileName,
  stampRetainedBuildFloor,
} from '#scripts/retain-previous-assets.mts';
import type { ServedAsset, ServedAssetsIndex, ServedBuild } from '#scripts/retain-previous-assets.mts';

const integrityOf = (bytes: string | Uint8Array<ArrayBuffer>): string =>
  `sha384-${createHash('sha384').update(bytes).digest('base64')}`;

/** This deploy's time, and a retirement older than the window: only the generation count keeps such an asset. */
const now = Date.UTC(2026, 10, 4);
const longAgo = now - retentionWindow - 1;

const indexOf = (assets: readonly ServedAsset[]): ServedAssetsIndex => ({ schema: servedAssetsIndexSchema, assets });

const fixtureRoot = resolve(import.meta.dirname, '../node_modules/.cache');
const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  await Promise.all(cleanups.splice(0).map(async (cleanup) => cleanup()));
});

/** A client build directory holding `files` (paths relative to it). */
const createClient = async (files: Readonly<Record<string, string>>): Promise<string> => {
  await mkdir(fixtureRoot, { recursive: true });
  const directory = await mkdtemp(join(fixtureRoot, 'tau-retain-'));
  cleanups.push(async () => rm(directory, { recursive: true, force: true }));
  await Promise.all(
    Object.entries(files).map(async ([path, content]) => {
      await mkdir(dirname(join(directory, path)), { recursive: true });
      await writeFile(join(directory, path), content);
    }),
  );
  return directory;
};

/** Resolves once `file` exists, so a test can hold an answer until a download has been written. */
const untilFile = async (file: string): Promise<void> => {
  try {
    await access(file);
  } catch {
    await new Promise((resolve) => {
      setTimeout(resolve, 2);
    });
    await untilFile(file);
  }
};

/** Every message in a failure, an `AggregateError`'s included. */
const messagesOf = (error: unknown): string[] =>
  error instanceof AggregateError
    ? error.errors.flatMap(messagesOf)
    : error instanceof Error
      ? [error.message]
      : [String(error)];

/** The live deploy: serves `files` by path and its index, and counts requests. */
const startLiveDeploy = async (
  files: Readonly<Record<string, string>>,
  index: ServedAssetsIndex | undefined,
  misbehave: (
    path: string,
    attempt: number,
  ) =>
    | 'hang'
    | 'unavailable'
    | {
        readonly status: number;
        readonly retryAfter?: string;
        readonly after?: Promise<unknown>;
        readonly onAnswered?: () => void;
      }
    | { readonly after: Promise<unknown> }
    | undefined = () => undefined,
): Promise<{ readonly origin: string; readonly requests: string[] }> => {
  const requests: string[] = [];
  // The answers held back by `after`, tracked rather than fired and forgotten.
  const held = new Set<Promise<void>>();
  const server: Server = createServer((request, response) => {
    const path = decodeURIComponent((request.url ?? '/').slice(1));
    requests.push(path);
    const fault = misbehave(path, requests.filter((requested) => requested === path).length);
    if (fault === 'hang') {
      return;
    }
    if (fault === 'unavailable') {
      response.writeHead(503).end();
      return;
    }
    // `after` holds the answer until an event the test names, and `onAnswered` reports one, so a test can order
    // the answers it races.
    const answer = (): void => {
      if (typeof fault === 'object' && 'status' in fault) {
        response
          .writeHead(fault.status, fault.retryAfter === undefined ? {} : { 'retry-after': fault.retryAfter })
          .end(fault.onAnswered);
        return;
      }
      serve(path, response);
    };
    if (typeof fault === 'object' && fault.after !== undefined) {
      const gate = fault.after;
      const answerAfterGate = async (): Promise<void> => {
        await gate;
        answer();
      };
      held.add(answerAfterGate());
      return;
    }
    answer();
  });
  function serve(path: string, response: ServerResponse): void {
    if (path === servedRuntimesIndexFileName && files[path] !== undefined) {
      response.writeHead(200, { 'content-type': 'application/json' }).end(files[path]);
      return;
    }
    if (path === servedAssetsIndexFileName && index) {
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(index));
      return;
    }
    const body = files[path];
    if (body === undefined) {
      response.writeHead(404, { 'content-type': 'text/html' }).end('<!DOCTYPE html>');
      return;
    }
    // A file named like the index but not served as one is an HTML page, as an app's catch-all answers.
    response.writeHead(200, path === servedAssetsIndexFileName ? { 'content-type': 'text/html' } : {}).end(body);
  }
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  cleanups.push(
    async () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => {
          resolve();
        });
      }),
  );
  return { origin: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`, requests };
};

/**
 * Make `fetch` throw the error a saturated runner's connect timeout gives (undici's happy-eyeballs
 * `ETIMEDOUT`) for the first `failures` requests of `path`; every other request reaches the server.
 */
const failConnectsTo = (path: string, failures: number): void => {
  const realFetch = globalThis.fetch;
  let attempts = 0;
  const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (new URL(url).pathname === `/${path}` && attempts < failures) {
      attempts += 1;
      throw new TypeError('fetch failed', {
        cause: Object.assign(new Error('connect ETIMEDOUT'), { code: 'ETIMEDOUT' }),
      });
    }
    return realFetch(input, init);
  });
  cleanups.push(async () => {
    spy.mockRestore();
  });
};

const readIndex = async (clientDirectory: string): Promise<ServedAssetsIndex> =>
  JSON.parse(await readFile(join(clientDirectory, servedAssetsIndexFileName), 'utf8')) as ServedAssetsIndex;

describe('mapWithConcurrency', () => {
  it('should keep at most the limit in flight and return results in input order', async () => {
    let inFlight = 0;
    let peak = 0;
    const results = await mapWithConcurrency(
      Array.from({ length: 20 }, (_, index) => index),
      3,
      async (value) => {
        inFlight += 1;
        peak = Math.max(peak, inFlight);
        await new Promise((resolve) => {
          setTimeout(resolve, 2);
        });
        inFlight -= 1;
        return value * 2;
      },
    );

    expect(peak).toBe(3);
    expect(results).toStrictEqual(Array.from({ length: 20 }, (_, index) => index * 2));
  });

  it('should start nothing after a failure, await the tasks in flight and report every failure', async () => {
    const started: number[] = [];
    let finished = 0;
    const run = mapWithConcurrency([0, 1, 2, 3, 4, 5], 2, async (value) => {
      started.push(value);
      if (value === 0) {
        throw new Error('fast');
      }
      await new Promise((resolve) => {
        setTimeout(resolve, 10);
      });
      finished += 1;
      throw new Error('slow');
    });

    await expect(run).rejects.toMatchObject({ errors: [{ message: 'fast' }, { message: 'slow' }] });
    expect(started).toStrictEqual([0, 1]);
    expect(finished).toBe(1);
  });
});

describe('planRetention', () => {
  const previous = indexOf([
    { path: 'assets/shared-AAAA.js', integrity: integrityOf('shared'), generation: 0 },
    { path: 'assets/route-OLD1.js', integrity: integrityOf('old1'), generation: 0 },
    { path: 'assets/route-OLD2.js', integrity: integrityOf('old2'), generation: 1, retiredAt: longAgo },
    { path: 'assets/route-OLD3.js', integrity: integrityOf('old3'), generation: 2, retiredAt: longAgo },
  ]);

  it('should keep the previous builds’ assets the new build lacks, one generation older', () => {
    expect(planRetention(previous, new Set(['assets/shared-AAAA.js']), { now, generations: 2 })).toStrictEqual([
      { path: 'assets/route-OLD1.js', integrity: integrityOf('old1'), generation: 1, retiredAt: now },
      { path: 'assets/route-OLD2.js', integrity: integrityOf('old2'), generation: 2, retiredAt: longAgo },
    ]);
  });

  it('should keep an asset past its generations while it left the live build within the window (TAU-UI-S)', () => {
    const recent = indexOf([
      { path: 'assets/route-OLD3.js', integrity: integrityOf('old3'), generation: 7, retiredAt: now - retentionWindow },
      { path: 'assets/route-OLD4.js', integrity: integrityOf('old4'), generation: 7, retiredAt: longAgo },
    ]);

    expect(planRetention(recent, new Set(), { now })).toStrictEqual([
      {
        path: 'assets/route-OLD3.js',
        integrity: integrityOf('old3'),
        generation: 8,
        retiredAt: now - retentionWindow,
      },
    ]);
  });

  it('should keep an entry an older index lists without a stamp only by its generations', () => {
    const legacy = indexOf([
      { path: 'assets/route-OLD2.js', integrity: integrityOf('old2'), generation: 1 },
      { path: 'assets/route-OLD3.js', integrity: integrityOf('old3'), generation: 2 },
    ]);

    expect(planRetention(legacy, new Set(), { now })).toStrictEqual([
      { path: 'assets/route-OLD2.js', integrity: integrityOf('old2'), generation: 2 },
    ]);
  });

  it('should drop an asset within the window once it is past the generation cap', () => {
    const many = indexOf([
      {
        path: 'assets/route-OLD3.js',
        integrity: integrityOf('old3'),
        generation: retainedGenerationsCap,
        retiredAt: now,
      },
    ]);

    expect(planRetention(many, new Set(), { now })).toStrictEqual([]);
  });

  it('should keep nothing when retention is off', () => {
    expect(planRetention(previous, new Set(), { now, generations: 0, window: -1 })).toStrictEqual([]);
  });

  it('should call a malformed retirement time malformed', () => {
    const entry = { path: 'assets/a-1.js', integrity: integrityOf('x'), generation: 1, retiredAt: -1 };
    expect(() => parseServedAssetsIndex(indexOf([entry]), 'the live index')).toThrow('malformed retirement time');
  });

  it.each([
    ['null', null],
    ['a string', 'assets/a-1.js'],
    ['an object without a path', { integrity: integrityOf('x'), generation: 0 }],
  ])('should call an index entry that is %s malformed', (_label, entry) => {
    expect(() => parseServedAssetsIndex(indexOf([entry as unknown as ServedAsset]), 'the live index')).toThrow(
      'The live asset index has a malformed entry',
    );
  });

  it.each([
    ['null', null],
    ['an index of another schema', { schema: 'other', assets: [] }],
    ['an index without assets', { schema: servedAssetsIndexSchema }],
  ])('should refuse a live index that is %s', (_label, value) => {
    expect(() => parseServedAssetsIndex(value, 'the live index')).toThrow(/is not a tau-ui-served-assets-v1 index/u);
  });

  it('should keep a path the index lists twice once, at its youngest generation', () => {
    const twice = parseServedAssetsIndex(
      indexOf([
        { path: 'assets/route-OLD1.js', integrity: integrityOf('old1'), generation: 1 },
        { path: 'assets/route-OLD1.js', integrity: integrityOf('old1'), generation: 0 },
      ]),
      'the live index',
    );

    expect(planRetention(twice, new Set(), { now, generations: 2 })).toStrictEqual([
      { path: 'assets/route-OLD1.js', integrity: integrityOf('old1'), generation: 1, retiredAt: now },
    ]);
  });

  it.each([
    ['escapes the asset directory', 'assets/../server/index.js'],
    ['is outside the asset directory', 'index.html'],
    ['is absolute', '/assets/a-1.js'],
    ['carries a query', 'assets/a-1.js?raw'],
    ['carries a backslash', String.raw`assets/a\b.js`],
  ])('should refuse an index whose path %s', (_label, path) => {
    expect(() =>
      parseServedAssetsIndex(indexOf([{ path, integrity: integrityOf('x'), generation: 0 }]), 'the live index'),
    ).toThrow(/refuses the path/u);
  });
});

describe('retainPreviousAssets', () => {
  it('should carry the live deploy’s assets into the new build, verified, and publish the new index', async () => {
    const live = await startLiveDeploy(
      { 'assets/route-OLD1.js': 'old1', 'assets/route-OLD2.js': 'old2' },
      indexOf([
        { path: 'assets/shared-AAAA.js', integrity: integrityOf('shared'), generation: 0 },
        { path: 'assets/route-OLD1.js', integrity: integrityOf('old1'), generation: 0 },
        { path: 'assets/route-OLD2.js', integrity: integrityOf('old2'), generation: 1, retiredAt: longAgo },
        { path: 'assets/route-OLD3.js', integrity: integrityOf('old3'), generation: 2, retiredAt: longAgo },
      ]),
    );
    const client = await createClient({ 'assets/shared-AAAA.js': 'shared', 'assets/route-NEW1.js': 'new1' });

    const result = await retainPreviousAssets({ clientDirectory: client, origin: live.origin, now });

    expect(await readFile(join(client, 'assets/route-OLD1.js'), 'utf8')).toBe('old1');
    expect(await readFile(join(client, 'assets/route-OLD2.js'), 'utf8')).toBe('old2');
    expect(live.requests).not.toContain('assets/route-OLD3.js');
    expect(live.requests).not.toContain('assets/shared-AAAA.js');
    expect(result.retained).toBe(2);
    expect(await readIndex(client)).toStrictEqual(
      indexOf([
        { path: 'assets/route-NEW1.js', integrity: integrityOf('new1'), generation: 0 },
        { path: 'assets/route-OLD1.js', integrity: integrityOf('old1'), generation: 1, retiredAt: now },
        { path: 'assets/route-OLD2.js', integrity: integrityOf('old2'), generation: 2, retiredAt: longAgo },
        { path: 'assets/shared-AAAA.js', integrity: integrityOf('shared'), generation: 0 },
      ]),
    );
  });

  it('should keep the generations unchanged when the same build is deployed again', async () => {
    const live = await startLiveDeploy(
      { 'assets/route-NEW1.js': 'new1', 'assets/route-OLD1.js': 'old1', 'assets/route-OLD2.js': 'old2' },
      indexOf([
        { path: 'assets/route-NEW1.js', integrity: integrityOf('new1'), generation: 0 },
        { path: 'assets/route-OLD1.js', integrity: integrityOf('old1'), generation: 1, retiredAt: longAgo },
        { path: 'assets/route-OLD2.js', integrity: integrityOf('old2'), generation: 2, retiredAt: longAgo },
      ]),
    );
    const client = await createClient({ 'assets/route-NEW1.js': 'new1' });

    await retainPreviousAssets({ clientDirectory: client, origin: live.origin, now });

    expect(await readIndex(client)).toStrictEqual(
      indexOf([
        { path: 'assets/route-NEW1.js', integrity: integrityOf('new1'), generation: 0 },
        { path: 'assets/route-OLD1.js', integrity: integrityOf('old1'), generation: 1, retiredAt: longAgo },
        { path: 'assets/route-OLD2.js', integrity: integrityOf('old2'), generation: 2, retiredAt: longAgo },
      ]),
    );
  });

  it('should recognise the same build by its hashed paths even when injection changed its bytes', async () => {
    const live = await startLiveDeploy(
      { 'assets/route-NEW1.js': 'new1 //# chunkId=run-1', 'assets/route-OLD2.js': 'old2' },
      indexOf([
        { path: 'assets/route-NEW1.js', integrity: integrityOf('new1 //# chunkId=run-1'), generation: 0 },
        { path: 'assets/route-OLD2.js', integrity: integrityOf('old2'), generation: 2, retiredAt: longAgo },
      ]),
    );
    const client = await createClient({ 'assets/route-NEW1.js': 'new1 //# chunkId=run-2' });

    await retainPreviousAssets({ clientDirectory: client, origin: live.origin, now });

    const { assets } = await readIndex(client);
    expect(assets).toContainEqual({
      path: 'assets/route-OLD2.js',
      integrity: integrityOf('old2'),
      generation: 2,
      retiredAt: longAgo,
    });
  });

  it('should age the generations when a different build is deployed', async () => {
    const live = await startLiveDeploy(
      { 'assets/route-NEW1.js': 'new1', 'assets/route-OLD1.js': 'old1', 'assets/route-OLD2.js': 'old2' },
      indexOf([
        { path: 'assets/route-NEW1.js', integrity: integrityOf('new1'), generation: 0 },
        { path: 'assets/route-OLD1.js', integrity: integrityOf('old1'), generation: 1, retiredAt: longAgo },
        { path: 'assets/route-OLD2.js', integrity: integrityOf('old2'), generation: 2, retiredAt: longAgo },
      ]),
    );
    const client = await createClient({ 'assets/route-NEW2.js': 'new2' });

    await retainPreviousAssets({ clientDirectory: client, origin: live.origin, now });

    expect(await readIndex(client)).toStrictEqual(
      indexOf([
        { path: 'assets/route-NEW1.js', integrity: integrityOf('new1'), generation: 1, retiredAt: now },
        { path: 'assets/route-NEW2.js', integrity: integrityOf('new2'), generation: 0 },
        { path: 'assets/route-OLD1.js', integrity: integrityOf('old1'), generation: 2, retiredAt: longAgo },
      ]),
    );
  });

  it('should refuse to publish an asset whose bytes do not match the live index', async () => {
    const live = await startLiveDeploy(
      { 'assets/route-OLD1.js': 'tampered' },
      indexOf([{ path: 'assets/route-OLD1.js', integrity: integrityOf('old1'), generation: 0 }]),
    );
    const client = await createClient({ 'assets/route-NEW1.js': 'new1' });

    await expect(retainPreviousAssets({ clientDirectory: client, origin: live.origin })).rejects.toThrow(
      'assets/route-OLD1.js does not match its integrity',
    );
    await expect(readFile(join(client, 'assets/route-OLD1.js'), 'utf8')).rejects.toThrow('ENOENT');
  });

  it('should fail when the live deploy no longer serves an asset its index lists', async () => {
    const live = await startLiveDeploy(
      {},
      indexOf([{ path: 'assets/route-OLD1.js', integrity: integrityOf('old1'), generation: 0 }]),
    );
    const client = await createClient({ 'assets/route-NEW1.js': 'new1' });

    await expect(retainPreviousAssets({ clientDirectory: client, origin: live.origin })).rejects.toThrow(
      'assets/route-OLD1.js answered 404',
    );
  });

  it('should publish an index of its own assets when the live deploy has none yet', async () => {
    const live = await startLiveDeploy({}, undefined);
    const client = await createClient({ 'assets/route-NEW1.js': 'new1' });

    const result = await retainPreviousAssets({ clientDirectory: client, origin: live.origin });

    expect(result.retained).toBe(0);
    expect(await readIndex(client)).toStrictEqual(
      indexOf([{ path: 'assets/route-NEW1.js', integrity: integrityOf('new1'), generation: 0 }]),
    );
  });

  it('should fail the deploy on an HTML page where the index should be (a catch-all or maintenance page)', async () => {
    const live = await startLiveDeploy({ [servedAssetsIndexFileName]: '<!DOCTYPE html><title>Tau</title>' }, undefined);
    const client = await createClient({ 'assets/route-NEW1.js': 'new1' });

    await expect(retainPreviousAssets({ clientDirectory: client, origin: live.origin })).rejects.toThrow(
      /answered 200 .*not the index.*TAU_RETAIN_ASSETS_SKIP/u,
    );
  });

  it('should ship past an HTML page where the index should be only when retention is skipped', async () => {
    const live = await startLiveDeploy({ [servedAssetsIndexFileName]: '<!DOCTYPE html><title>Tau</title>' }, undefined);
    const client = await createClient({ 'assets/route-NEW1.js': 'new1' });

    const result = await retainPreviousAssets({ clientDirectory: client, origin: live.origin, skip: true });

    expect(result.retained).toBe(0);
  });

  it.each<readonly [string, 'unavailable' | { readonly status: number }]>([
    ['keeps failing with a server error', 'unavailable'],
    ['refuses the request', { status: 403 }],
  ])(
    'should fail the deploy when the live index %s, rather than drop the retained generations',
    async (_label, fault) => {
      const live = await startLiveDeploy({}, indexOf([]), (path) =>
        path === servedAssetsIndexFileName ? fault : undefined,
      );
      const client = await createClient({ 'assets/route-NEW1.js': 'new1' });

      await expect(
        retainPreviousAssets({ clientDirectory: client, origin: live.origin, wait: async () => undefined }),
      ).rejects.toThrow(/TAU_RETAIN_ASSETS_SKIP/u);
    },
  );

  it('should fail the deploy when the live deploy cannot be reached', async () => {
    const { origin } = await startLiveDeploy({}, undefined);
    await Promise.all(cleanups.splice(0).map(async (cleanup) => cleanup()));
    const client = await createClient({ 'assets/route-NEW1.js': 'new1' });

    await expect(
      retainPreviousAssets({ clientDirectory: client, origin, wait: async () => undefined }),
    ).rejects.toThrow(/could not read the live asset index/u);
  });

  describe('retainOrShipWithout', () => {
    const noWait = async (): Promise<void> => undefined;
    const shipping = (warnings: string[]) => ({
      shipIfUnreachable: true,
      warn: (message: string) => {
        warnings.push(message);
      },
    });

    it('should ship with no previous assets, and warn, when the live deploy cannot be reached', async () => {
      const { origin } = await startLiveDeploy({}, undefined);
      await Promise.all(cleanups.splice(0).map(async (cleanup) => cleanup()));
      const client = await createClient({ 'assets/route-NEW1.js': 'new1' });
      const warnings: string[] = [];

      const result = await retainOrShipWithout({ clientDirectory: client, origin, wait: noWait }, shipping(warnings));

      expect(result.retained).toBe(0);
      expect(warnings).toStrictEqual([expect.stringMatching(/^::warning::.*NO previous assets/u)]);
      expect(await readIndex(client)).toStrictEqual(
        indexOf([{ path: 'assets/route-NEW1.js', integrity: integrityOf('new1'), generation: 0 }]),
      );
    });

    it('should ship past a live index that keeps failing with a server error', async () => {
      const live = await startLiveDeploy({}, indexOf([]), () => 'unavailable');
      const client = await createClient({ 'assets/route-NEW1.js': 'new1' });
      const warnings: string[] = [];

      const result = await retainOrShipWithout(
        { clientDirectory: client, origin: live.origin, wait: noWait },
        shipping(warnings),
      );

      expect(result.retained).toBe(0);
      expect(warnings).toHaveLength(1);
    });

    it('should ship past a live deploy that refuses an asset its index lists (Netlify answering runners 403)', async () => {
      const live = await startLiveDeploy(
        { 'assets/route-OLD1.js': 'old1' },
        indexOf([{ path: 'assets/route-OLD1.js', integrity: integrityOf('old1'), generation: 0 }]),
        (path) => (path === 'assets/route-OLD1.js' ? { status: 403 } : undefined),
      );
      const client = await createClient({ 'assets/route-NEW1.js': 'new1' });
      const warnings: string[] = [];

      const result = await retainOrShipWithout(
        { clientDirectory: client, origin: live.origin, wait: noWait },
        shipping(warnings),
      );

      expect(result.retained).toBe(0);
      expect(warnings).toStrictEqual([expect.stringMatching(/route-OLD1\.js answered 403/u)]);
      expect(await readIndex(client)).toStrictEqual(
        indexOf([{ path: 'assets/route-NEW1.js', integrity: integrityOf('new1'), generation: 0 }]),
      );
    });

    it('should still fail the deploy when a later download fails its integrity after a fast 403', async () => {
      const forbidden = Promise.withResolvers<void>();
      const live = await startLiveDeploy(
        { 'assets/route-OLD1.js': 'old1', 'assets/route-OLD2.js': 'tampered' },
        indexOf([
          { path: 'assets/route-OLD1.js', integrity: integrityOf('old1'), generation: 0 },
          { path: 'assets/route-OLD2.js', integrity: integrityOf('old2'), generation: 0 },
        ]),
        // The tampered bytes are held until the 403 has been sent, so the fallback would already be chosen.
        (path) =>
          path === 'assets/route-OLD1.js'
            ? { status: 403, onAnswered: forbidden.resolve }
            : path === 'assets/route-OLD2.js'
              ? { after: forbidden.promise }
              : undefined,
      );
      const client = await createClient({ 'assets/route-NEW1.js': 'new1' });
      const warnings: string[] = [];

      let failure: unknown;
      try {
        await retainOrShipWithout({ clientDirectory: client, origin: live.origin, wait: noWait }, shipping(warnings));
      } catch (error) {
        failure = error;
      }

      expect(messagesOf(failure)).toContainEqual(expect.stringMatching(/route-OLD2\.js does not match its integrity/u));
      expect(warnings).toStrictEqual([]);
    });

    it('should drop what the failed pass retained before shipping without retention', async () => {
      const client = await createClient({ 'assets/route-NEW1.js': 'new1' });
      const live = await startLiveDeploy(
        { 'assets/route-OLD1.js': 'old1', 'assets/route-OLD2.js': 'old2' },
        indexOf([
          { path: 'assets/route-OLD1.js', integrity: integrityOf('old1'), generation: 0 },
          { path: 'assets/route-OLD2.js', integrity: integrityOf('old2'), generation: 0 },
        ]),
        // OLD2's 403 is held until OLD1 is on disk, so the failed pass has retained a file when the fallback starts.
        (path) =>
          path === 'assets/route-OLD2.js'
            ? { status: 403, after: untilFile(join(client, 'assets/route-OLD1.js')) }
            : undefined,
      );
      const warnings: string[] = [];

      const result = await retainOrShipWithout(
        { clientDirectory: client, origin: live.origin, wait: noWait },
        shipping(warnings),
      );

      expect(result.retained).toBe(0);
      await expect(readFile(join(client, 'assets/route-OLD1.js'), 'utf8')).rejects.toThrow('ENOENT');
      expect(await readIndex(client)).toStrictEqual(
        indexOf([{ path: 'assets/route-NEW1.js', integrity: integrityOf('new1'), generation: 0 }]),
      );
    });

    it('should still fail the deploy on a refused asset when shipping is not allowed', async () => {
      const live = await startLiveDeploy(
        { 'assets/route-OLD1.js': 'old1' },
        indexOf([{ path: 'assets/route-OLD1.js', integrity: integrityOf('old1'), generation: 0 }]),
        (path) => (path === 'assets/route-OLD1.js' ? { status: 403 } : undefined),
      );
      const client = await createClient({ 'assets/route-NEW1.js': 'new1' });

      await expect(
        retainOrShipWithout(
          { clientDirectory: client, origin: live.origin, wait: noWait },
          { shipIfUnreachable: false, warn: () => undefined },
        ),
      ).rejects.toBeInstanceOf(LiveAssetUnavailableError);
    });

    it('should still fail the deploy when the live deploy cannot be reached and shipping is not allowed', async () => {
      const { origin } = await startLiveDeploy({}, undefined);
      await Promise.all(cleanups.splice(0).map(async (cleanup) => cleanup()));
      const client = await createClient({ 'assets/route-NEW1.js': 'new1' });

      await expect(
        retainOrShipWithout(
          { clientDirectory: client, origin, wait: noWait },
          { shipIfUnreachable: false, warn: () => undefined },
        ),
      ).rejects.toBeInstanceOf(LiveIndexUnreachableError);
    });

    it.each<{
      readonly label: string;
      readonly files: Record<string, string>;
      readonly index?: ServedAssetsIndex;
      readonly fault?: { readonly status: number };
    }>([
      {
        label: 'answers an HTML page where the index should be',
        files: { [servedAssetsIndexFileName]: '<!DOCTYPE html>' },
      },
      {
        label: 'serves an asset that fails its integrity',
        files: { 'assets/route-OLD1.js': 'tampered' },
        index: indexOf([{ path: 'assets/route-OLD1.js', integrity: integrityOf('old1'), generation: 0 }]),
      },
      { label: 'refuses the index request', files: {}, index: indexOf([]), fault: { status: 403 } },
    ])(
      'should still fail the deploy, even when shipping is allowed, when the live deploy $label',
      async ({ files, index, fault }) => {
        const live = await startLiveDeploy(files, index, (path) =>
          path === servedAssetsIndexFileName ? fault : undefined,
        );
        const client = await createClient({ 'assets/route-NEW1.js': 'new1' });
        const warnings: string[] = [];

        await expect(
          retainOrShipWithout({ clientDirectory: client, origin: live.origin, wait: noWait }, shipping(warnings)),
        ).rejects.toThrow();
        expect(warnings).toStrictEqual([]);
      },
    );
  });

  it('should publish an index of its own assets, asking nothing, when retention is skipped on purpose', async () => {
    const live = await startLiveDeploy({}, indexOf([]), () => 'unavailable');
    const client = await createClient({ 'assets/route-NEW1.js': 'new1' });

    const result = await retainPreviousAssets({ clientDirectory: client, origin: live.origin, skip: true });

    expect(result.retained).toBe(0);
    expect(live.requests).toStrictEqual([]);
    expect(await readIndex(client)).toStrictEqual(
      indexOf([{ path: 'assets/route-NEW1.js', integrity: integrityOf('new1'), generation: 0 }]),
    );
  });

  it('should retry an unavailable live deploy, waiting longer each time, before giving up', async () => {
    const live = await startLiveDeploy(
      { 'assets/route-OLD1.js': 'old1' },
      indexOf([{ path: 'assets/route-OLD1.js', integrity: integrityOf('old1'), generation: 0 }]),
      (path, attempt) => (path === 'assets/route-OLD1.js' && attempt < 3 ? 'unavailable' : undefined),
    );
    const client = await createClient({ 'assets/route-NEW1.js': 'new1' });
    const waits: number[] = [];

    await retainPreviousAssets({
      clientDirectory: client,
      origin: live.origin,
      wait: async (milliseconds) => {
        waits.push(milliseconds);
      },
    });

    expect(await readFile(join(client, 'assets/route-OLD1.js'), 'utf8')).toBe('old1');
    expect(waits).toStrictEqual([1000, 2000]);
  });

  it.each([
    ['a throttle that names its wait', { status: 429, retryAfter: '3' }, [3000]],
    ['a throttle that asks for longer than the cap', { status: 429, retryAfter: '120' }, [30_000]],
    ['a throttle without a wait', { status: 429 }, [1000]],
    ['a refusal of the kind Netlify gives runners at random', { status: 403 }, [1000]],
    ['a request timeout', { status: 408 }, [1000]],
  ])('should retry %s instead of failing the deploy', async (_label, fault, expectedWaits) => {
    const live = await startLiveDeploy(
      { 'assets/route-OLD1.js': 'old1' },
      indexOf([{ path: 'assets/route-OLD1.js', integrity: integrityOf('old1'), generation: 0 }]),
      (path, attempt) => (path === 'assets/route-OLD1.js' && attempt === 1 ? fault : undefined),
    );
    const client = await createClient({ 'assets/route-NEW1.js': 'new1' });
    const waits: number[] = [];

    await retainPreviousAssets({
      clientDirectory: client,
      origin: live.origin,
      wait: async (milliseconds) => {
        waits.push(milliseconds);
      },
    });

    expect(await readFile(join(client, 'assets/route-OLD1.js'), 'utf8')).toBe('old1');
    expect(waits).toStrictEqual(expectedWaits);
  });

  it.each([
    ['zero', '0'],
    ['a date already past', 'Thu, 01 Jan 1970 00:00:00 GMT'],
  ])('should keep the backoff when a Retry-After asks for %s', async (_label, retryAfter) => {
    const live = await startLiveDeploy(
      { 'assets/route-OLD1.js': 'old1' },
      indexOf([{ path: 'assets/route-OLD1.js', integrity: integrityOf('old1'), generation: 0 }]),
      (path, attempt) => (path === 'assets/route-OLD1.js' && attempt < 3 ? { status: 503, retryAfter } : undefined),
    );
    const client = await createClient({ 'assets/route-NEW1.js': 'new1' });
    const waits: number[] = [];

    await retainPreviousAssets({
      clientDirectory: client,
      origin: live.origin,
      wait: async (milliseconds) => {
        waits.push(milliseconds);
      },
    });

    expect(waits).toStrictEqual([1000, 2000]);
  });

  it('should outlast a stretch of connect timeouts longer than the HTTP backoff', async () => {
    const live = await startLiveDeploy(
      { 'assets/route-OLD1.js': 'old1' },
      indexOf([{ path: 'assets/route-OLD1.js', integrity: integrityOf('old1'), generation: 0 }]),
    );
    // Four attempts: every attempt the 1 s, 2 s, 4 s backoff allows.
    failConnectsTo('assets/route-OLD1.js', 4);
    const client = await createClient({ 'assets/route-NEW1.js': 'new1' });
    const waits: number[] = [];

    await retainPreviousAssets({
      clientDirectory: client,
      origin: live.origin,
      wait: async (milliseconds) => {
        waits.push(milliseconds);
      },
    });

    expect(await readFile(join(client, 'assets/route-OLD1.js'), 'utf8')).toBe('old1');
    expect(waits).toStrictEqual([1000, 2000, 4000, 8000]);
  });

  it('should give up on connect timeouts only after waiting about a minute', async () => {
    const live = await startLiveDeploy(
      { 'assets/route-OLD1.js': 'old1' },
      indexOf([{ path: 'assets/route-OLD1.js', integrity: integrityOf('old1'), generation: 0 }]),
    );
    failConnectsTo('assets/route-OLD1.js', Number.POSITIVE_INFINITY);
    const client = await createClient({ 'assets/route-NEW1.js': 'new1' });
    const waits: number[] = [];

    await expect(
      retainPreviousAssets({
        clientDirectory: client,
        origin: live.origin,
        wait: async (milliseconds) => {
          waits.push(milliseconds);
        },
      }),
    ).rejects.toThrow('fetch failed');
    expect(waits.reduce((total, wait) => total + wait, 0)).toBeGreaterThanOrEqual(60_000);
  });

  it('should give up on an asset the live deploy never finishes sending', async () => {
    const live = await startLiveDeploy(
      {},
      indexOf([{ path: 'assets/route-OLD1.js', integrity: integrityOf('old1'), generation: 0 }]),
      (path) => (path === 'assets/route-OLD1.js' ? 'hang' : undefined),
    );
    const client = await createClient({ 'assets/route-NEW1.js': 'new1' });

    await expect(
      retainPreviousAssets({
        clientDirectory: client,
        origin: live.origin,
        requestTimeout: 50,
        wait: async () => undefined,
      }),
    ).rejects.toMatchObject({ name: 'LiveAssetUnavailableError', cause: { name: 'TimeoutError' } });
  });

  it('should fail when the new build has no asset directory to publish', async () => {
    const client = await createClient({ 'index.html': '<!DOCTYPE html>' });

    await expect(retainPreviousAssets({ clientDirectory: client, origin: undefined })).rejects.toThrow('ENOENT');
  });

  it('should leave files no page loads out of the index, so no later deploy retains them', async () => {
    // Every index is written by this script, which never lists them: retention reads none back.
    const live = await startLiveDeploy(
      { 'assets/kcl-OLD1.wasm': 'wasm' },
      indexOf([{ path: 'assets/kcl-OLD1.wasm', integrity: integrityOf('wasm'), generation: 0 }]),
    );
    const client = await createClient({
      'assets/kcl-NEW1.wasm': 'new',
      'assets/kcl-NEW1.wasm.br': 'br',
      'assets/kcl-NEW1.wasm.gz': 'gz',
      'assets/route-NEW1.js.map': 'map',
      'assets/tau-module-graph-NEW1.json': 'graph',
    });

    await retainPreviousAssets({ clientDirectory: client, origin: live.origin });

    const index = await readIndex(client);
    expect(index.assets.map((asset) => asset.path)).toStrictEqual(['assets/kcl-NEW1.wasm', 'assets/kcl-OLD1.wasm']);
  });

  it('should publish an unusual but valid asset name and retain it in the next deploy', async () => {
    const name = 'assets/chunk@1~(copy) é+$.js';
    const previous = await createClient({ [name]: 'odd' });
    const { index } = await retainPreviousAssets({ clientDirectory: previous, origin: undefined });
    const live = await startLiveDeploy({ [name]: 'odd' }, index);
    const next = await createClient({ 'assets/route-NEW1.js': 'new1' });

    await retainPreviousAssets({ clientDirectory: next, origin: live.origin });

    expect(await readFile(join(next, name), 'utf8')).toBe('odd');
  });

  it('should fail the deploy that would publish an asset name the next deploy could not read', async () => {
    const client = await createClient({ 'assets/bad\\name.js': 'bad' });

    await expect(retainPreviousAssets({ clientDirectory: client, origin: undefined })).rejects.toThrow(
      /refuses the path/u,
    );
    await expect(readFile(join(client, servedAssetsIndexFileName), 'utf8')).rejects.toThrow('ENOENT');
  });

  it('should publish an index of its own assets when no live deploy is named', async () => {
    const client = await createClient({ 'assets/nested/worker-NEW1.js': 'worker' });

    await retainPreviousAssets({ clientDirectory: client, origin: undefined });

    expect(await readIndex(client)).toStrictEqual(
      indexOf([{ path: 'assets/nested/worker-NEW1.js', integrity: integrityOf('worker'), generation: 0 }]),
    );
  });
});

describe('runtime bundles (the C# language service)', () => {
  const oldHost = `csharp-language/${'a'.repeat(64)}`;
  const newHost = `csharp-language/${'b'.repeat(64)}`;
  const language = `csharp-language/${'c'.repeat(64)}`;
  const picogk = `picogk-browser/${'d'.repeat(64)}`;
  /** The store's file name for some bytes: their integrity, safe as a file name. */
  const storeNameOf = (bytes: string): string => integrityOf(bytes).replaceAll('/', '_').replaceAll('+', '-');

  it('should accept a file under a bundle content address and refuse any other path under its root', () => {
    expect(isServableRuntimePath(`${oldHost}/_framework/dotnet.js`)).toBe(true);
    expect(isServableRuntimePath(`${language}/manifest.json`)).toBe(true);
    expect(isServableRuntimePath('csharp-language/unprepared/_framework/dotnet.js')).toBe(false);
    expect(isServableRuntimePath(`csharp-language/${'A'.repeat(64)}/dotnet.js`)).toBe(false);
    // PicoGK moved to the dependency hosts: a deploy neither serves nor retains it.
    expect(isServableRuntimePath(`${picogk}/_framework/dotnet.js`)).toBe(false);
    expect(isServableRuntimePath(oldHost)).toBe(false);
    expect(isServableRuntimePath(`${oldHost}/../escape.js`)).toBe(false);
    expect(isServableRuntimePath(`other-runtime/${'a'.repeat(64)}/x.js`)).toBe(false);
    // The assets index never lists a runtime file: a build from before runtime retention would refuse it.
    expect(isServableAssetPath(`${oldHost}/_framework/dotnet.js`)).toBe(false);
  });

  it('should keep the previous C# bundle when a deploy changes it, so a tab loaded before can still start it', async () => {
    const previous = await createClient({
      'assets/app-OLD1.js': 'app-old',
      [`${oldHost}/_framework/dotnet.js`]: 'host-old',
      [`${language}/manifest.json`]: 'language',
    });
    const { index, runtimes } = await retainPreviousAssets({ clientDirectory: previous, origin: undefined, now });
    const live = await startLiveDeploy(
      {
        'assets/app-OLD1.js': 'app-old',
        [`${oldHost}/_framework/dotnet.js`]: 'host-old',
        [servedRuntimesIndexFileName]: JSON.stringify(runtimes),
      },
      index,
    );
    const next = await createClient({
      'assets/app-NEW1.js': 'app-new',
      [`${newHost}/_framework/dotnet.js`]: 'host-new',
      [`${language}/manifest.json`]: 'language',
    });

    await retainPreviousAssets({ clientDirectory: next, origin: live.origin, now });

    expect(await readFile(join(next, `${oldHost}/_framework/dotnet.js`), 'utf8')).toBe('host-old');
    // The unchanged C# bundle is this build's own, so nothing is fetched for it.
    expect(live.requests).not.toContain(`${language}/manifest.json`);
    const { assets } = await readIndex(next);
    expect(assets.map((asset) => [asset.path, asset.generation])).toStrictEqual([
      ['assets/app-NEW1.js', 0],
      ['assets/app-OLD1.js', 1],
    ]);
    const served = JSON.parse(await readFile(join(next, servedRuntimesIndexFileName), 'utf8')) as ServedAssetsIndex;
    expect(served.assets.map((asset) => [asset.path, asset.generation])).toStrictEqual([
      [`${oldHost}/_framework/dotnet.js`, 1],
      [`${newHost}/_framework/dotnet.js`, 0],
      [`${language}/manifest.json`, 0],
    ]);
  });

  it('should read a kept bundle file from the store instead of downloading it, and leave the store holding what this deploy serves', async () => {
    const store = await createClient({ [storeNameOf('host-old')]: 'host-old', [storeNameOf('stale')]: 'stale' });
    const live = await startLiveDeploy(
      {
        'assets/app-OLD1.js': 'app-old',
        [`${oldHost}/_framework/dotnet.js`]: 'host-old',
        [servedRuntimesIndexFileName]: JSON.stringify(
          indexOf([{ path: `${oldHost}/_framework/dotnet.js`, integrity: integrityOf('host-old'), generation: 0 }]),
        ),
      },
      indexOf([{ path: 'assets/app-OLD1.js', integrity: integrityOf('app-old'), generation: 0 }]),
    );
    const next = await createClient({
      'assets/app-NEW1.js': 'app-new',
      [`${newHost}/_framework/dotnet.js`]: 'host-new',
    });

    const result = await retainPreviousAssets({ clientDirectory: next, origin: live.origin, now, store });

    expect(await readFile(join(next, `${oldHost}/_framework/dotnet.js`), 'utf8')).toBe('host-old');
    expect(live.requests).not.toContain(`${oldHost}/_framework/dotnet.js`);
    // Ordinary assets change every build, so they are not stored: they are downloaded as before.
    expect(live.requests).toContain('assets/app-OLD1.js');
    expect(result.storedBytes).toBe('host-old'.length);
    const stored = await readdir(store);
    expect(stored.toSorted()).toStrictEqual([storeNameOf('host-new'), storeNameOf('host-old')].toSorted());
    expect(await readFile(join(store, storeNameOf('host-new')), 'utf8')).toBe('host-new');
  });

  it('should download a bundle file the store holds with other bytes, never publishing them, and store it again', async () => {
    const store = await createClient({ [storeNameOf('host-old')]: 'corrupted' });
    const live = await startLiveDeploy(
      {
        [`${oldHost}/_framework/dotnet.js`]: 'host-old',
        [servedRuntimesIndexFileName]: JSON.stringify(
          indexOf([{ path: `${oldHost}/_framework/dotnet.js`, integrity: integrityOf('host-old'), generation: 0 }]),
        ),
      },
      indexOf([]),
    );
    const next = await createClient({ 'assets/app-NEW1.js': 'app-new' });

    const result = await retainPreviousAssets({ clientDirectory: next, origin: live.origin, now, store });

    expect(await readFile(join(next, `${oldHost}/_framework/dotnet.js`), 'utf8')).toBe('host-old');
    expect(live.requests).toContain(`${oldHost}/_framework/dotnet.js`);
    expect(result.storedBytes).toBe(0);
    expect(await readFile(join(store, storeNameOf('host-old')), 'utf8')).toBe('host-old');
  });
  it('should drop a retired PicoGK host a live index still lists, rather than refuse or retain it', async () => {
    const live = await startLiveDeploy(
      {
        [`${picogk}/_framework/dotnet.js`]: 'picogk-old',
        [`${language}/manifest.json`]: 'language',
        [servedRuntimesIndexFileName]: JSON.stringify(
          indexOf([
            { path: `${picogk}/_framework/dotnet.js`, integrity: integrityOf('picogk-old'), generation: 1 },
            { path: `${language}/manifest.json`, integrity: integrityOf('language'), generation: 0 },
          ]),
        ),
      },
      indexOf([]),
    );
    const next = await createClient({ 'assets/app-NEW1.js': 'app-new', [`${language}/manifest.json`]: 'language' });

    await retainPreviousAssets({ clientDirectory: next, origin: live.origin, now });

    expect(live.requests).not.toContain(`${picogk}/_framework/dotnet.js`);
    await expect(readFile(join(next, `${picogk}/_framework/dotnet.js`), 'utf8')).rejects.toThrow(/ENOENT/u);
    const served = JSON.parse(await readFile(join(next, servedRuntimesIndexFileName), 'utf8')) as ServedAssetsIndex;
    expect(served.assets.map((asset) => asset.path)).toStrictEqual([`${language}/manifest.json`]);
  });
});

describe('runtime index compatibility', () => {
  it('should retain nothing for runtimes when the live build answers their index with its catch-all', async () => {
    const live = await startLiveDeploy(
      { 'assets/app-OLD1.js': 'app-old' },
      indexOf([{ path: 'assets/app-OLD1.js', integrity: integrityOf('app-old'), generation: 0 }]),
      (path) => (path === servedRuntimesIndexFileName ? { status: 200 } : undefined),
    );
    const next = await createClient({ 'assets/app-NEW1.js': 'app-new' });

    const result = await retainPreviousAssets({ clientDirectory: next, origin: live.origin, now });

    expect(result.runtimes.assets).toStrictEqual([]);
    expect(result.retained).toBe(1);
  });
});

describe('retention by time (FP2)', () => {
  const day = 24 * 60 * 60_000;

  it('should keep a retired build’s assets for 30 days', () => {
    expect(retentionWindow).toBe(30 * day);
  });

  it('should still serve a retired asset 29 days after it left the live build', async () => {
    const retiredAt = now - 29 * day;
    const live = await startLiveDeploy(
      { 'assets/route-NEW1.js': 'new1', 'assets/route-OLD1.js': 'old1' },
      indexOf([
        { path: 'assets/route-NEW1.js', integrity: integrityOf('new1'), generation: 0 },
        { path: 'assets/route-OLD1.js', integrity: integrityOf('old1'), generation: 5, retiredAt },
      ]),
    );
    const client = await createClient({ 'assets/route-NEW2.js': 'new2' });

    await retainPreviousAssets({ clientDirectory: client, origin: live.origin, now });

    expect(await readFile(join(client, 'assets/route-OLD1.js'), 'utf8')).toBe('old1');
    const { assets } = await readIndex(client);
    expect(assets).toContainEqual({
      path: 'assets/route-OLD1.js',
      integrity: integrityOf('old1'),
      generation: 6,
      retiredAt,
    });
  });

  it('should drop a retired asset once it left the live build more than 30 days ago', () => {
    const stale = indexOf([
      { path: 'assets/route-OLD1.js', integrity: integrityOf('old1'), generation: 5, retiredAt: now - 30 * day - 1 },
    ]);
    expect(planRetention(stale, new Set(), { now })).toStrictEqual([]);
  });
});

describe('the oldest retained build (FP2)', () => {
  const ownBuildId = 1_795_000_000_000;
  const day = 24 * 60 * 60_000;

  it('should keep the builds whose assets it keeps, by the same rule, one generation older', () => {
    const builds: readonly ServedBuild[] = [
      { buildId: 1_794_900_000_000, generation: 0 },
      { buildId: 1_794_800_000_000, generation: 4, retiredAt: now - 3 * day },
      { buildId: 1_794_700_000_000, generation: 5, retiredAt: now - 31 * day },
    ];
    expect(planBuildRetention(builds, ownBuildId, { now })).toStrictEqual([
      { buildId: 1_794_900_000_000, generation: 1, retiredAt: now },
      { buildId: 1_794_800_000_000, generation: 5, retiredAt: now - 3 * day },
    ]);
  });

  it('should keep the live build at its age when the same build is deployed again', () => {
    const builds: readonly ServedBuild[] = [{ buildId: 1_794_900_000_000, generation: 0 }];
    expect(planBuildRetention(builds, ownBuildId, { now, shouldAge: false })).toStrictEqual(builds);
  });

  it('should drop a build past the generation cap like its assets', () => {
    const builds: readonly ServedBuild[] = [
      { buildId: 1_794_900_000_000, generation: retainedGenerationsCap, retiredAt: now },
    ];
    expect(planBuildRetention(builds, ownBuildId, { now })).toStrictEqual([]);
  });

  it('should record the builds it serves and report the oldest as the floor', async () => {
    const live = await startLiveDeploy(
      { 'assets/route-OLD1.js': 'old1', 'assets/route-OLD2.js': 'old2' },
      {
        ...indexOf([
          { path: 'assets/route-OLD1.js', integrity: integrityOf('old1'), generation: 0 },
          { path: 'assets/route-OLD2.js', integrity: integrityOf('old2'), generation: 1, retiredAt: now - day },
          { path: 'assets/route-OLD3.js', integrity: integrityOf('old3'), generation: 2, retiredAt: now - 31 * day },
        ]),
        builds: [
          { buildId: 1_794_900_000_000, generation: 0 },
          { buildId: 1_794_800_000_000, generation: 1, retiredAt: now - day },
          { buildId: 1_794_700_000_000, generation: 2, retiredAt: now - 31 * day },
        ],
      },
    );
    const client = await createClient({ 'assets/route-NEW1.js': 'new1' });

    const result = await retainPreviousAssets({
      clientDirectory: client,
      origin: live.origin,
      now,
      buildId: ownBuildId,
    });

    expect(result.floor).toBe(1_794_800_000_000);
    const { builds } = await readIndex(client);
    expect(builds).toStrictEqual([
      { buildId: ownBuildId, generation: 0 },
      { buildId: 1_794_900_000_000, generation: 1, retiredAt: now },
      { buildId: 1_794_800_000_000, generation: 2, retiredAt: now - day },
    ]);
  });

  it('should keep the floor above a build it dropped even when an older build stays (a rollback)', async () => {
    // Build A (older id) went live after B: B left the live build first, and leaves retention first.
    const live = await startLiveDeploy(
      { 'assets/route-A.js': 'a' },
      {
        ...indexOf([
          { path: 'assets/route-A.js', integrity: integrityOf('a'), generation: 0 },
          { path: 'assets/route-B.js', integrity: integrityOf('b'), generation: 2, retiredAt: now - 31 * day },
        ]),
        builds: [
          { buildId: 1_794_800_000_000, generation: 0 },
          { buildId: 1_794_900_000_000, generation: 2, retiredAt: now - 31 * day },
        ],
      },
    );
    const client = await createClient({ 'assets/route-NEW1.js': 'new1' });

    const result = await retainPreviousAssets({
      clientDirectory: client,
      origin: live.origin,
      now,
      buildId: ownBuildId,
    });

    expect(result.floor).toBe(1_794_900_000_001);
    const index = await readIndex(client);
    expect(index.builds).toStrictEqual([
      { buildId: ownBuildId, generation: 0 },
      { buildId: 1_794_800_000_000, generation: 1, retiredAt: now },
    ]);
    expect(index.droppedBuildFloor).toBe(1_794_900_000_001);
  });

  it('should carry the floor above every dropped build into later deploys', async () => {
    const live = await startLiveDeploy(
      { 'assets/route-A.js': 'a' },
      {
        ...indexOf([{ path: 'assets/route-A.js', integrity: integrityOf('a'), generation: 0 }]),
        builds: [{ buildId: 1_794_800_000_000, generation: 0 }],
        droppedBuildFloor: 1_794_900_000_001,
      },
    );
    const client = await createClient({ 'assets/route-NEW1.js': 'new1' });

    const result = await retainPreviousAssets({
      clientDirectory: client,
      origin: live.origin,
      now,
      buildId: ownBuildId,
    });

    expect(result.floor).toBe(1_794_900_000_001);
    const { droppedBuildFloor } = await readIndex(client);
    expect(droppedBuildFloor).toBe(1_794_900_000_001);
  });

  it('should refuse a live index whose dropped-build floor is malformed', () => {
    expect(() =>
      parseServedAssetsIndex({ ...indexOf([]), builds: [], droppedBuildFloor: -1 }, 'the live index'),
    ).toThrow('malformed dropped-build floor');
  });

  it('should report this build as the floor when the live index records no builds, never an older one', async () => {
    const live = await startLiveDeploy(
      { 'assets/route-OLD1.js': 'old1' },
      indexOf([{ path: 'assets/route-OLD1.js', integrity: integrityOf('old1'), generation: 0 }]),
    );
    const client = await createClient({ 'assets/route-NEW1.js': 'new1' });

    const result = await retainPreviousAssets({
      clientDirectory: client,
      origin: live.origin,
      now,
      buildId: ownBuildId,
    });

    expect(result.floor).toBe(ownBuildId);
  });

  it('should report this build as the floor when retention is skipped, since it serves no other', async () => {
    const client = await createClient({ 'assets/route-NEW1.js': 'new1' });
    const result = await retainPreviousAssets({
      clientDirectory: client,
      origin: 'http://127.0.0.1:9',
      skip: true,
      now,
      buildId: ownBuildId,
    });
    expect(result.floor).toBe(ownBuildId);
  });

  it('should report no floor and record no builds when this build’s id is unknown', async () => {
    const client = await createClient({ 'assets/route-NEW1.js': 'new1' });
    const result = await retainPreviousAssets({ clientDirectory: client, origin: undefined, now });
    expect(result.floor).toBeUndefined();
    const { builds } = await readIndex(client);
    expect(builds).toBeUndefined();
  });

  it('should refuse a live index whose build records are malformed', () => {
    expect(() =>
      parseServedAssetsIndex({ ...indexOf([]), builds: [{ buildId: -1, generation: 0 }] }, 'the live index'),
    ).toThrow('malformed build');
  });

  it('should read this build’s id from the record the build writes beside its output', async () => {
    const build = await createClient({ 'sentry-release': 'tau-ui@1795000000000\n' });
    await expect(readOwnBuildId(build)).resolves.toBe(ownBuildId);
    const unknown = await createClient({});
    await expect(readOwnBuildId(unknown)).resolves.toBeUndefined();
  });

  it('should stamp the floor over the placeholder in the server graph, keeping every byte offset', async () => {
    const build = await createClient({
      'server/index.js': 'const a = "@TAU_RETAINED";\nconst b = 1;\n',
      'server/assets/other.js': 'const c = 2;\n',
    });

    await expect(stampRetainedBuildFloor(build, ownBuildId)).resolves.toStrictEqual(['index.js']);
    const stamped = await readFile(join(build, 'server/index.js'), 'utf8');
    expect(stamped).toBe('const a = "1795000000000";\nconst b = 1;\n');
  });

  it('should refuse to stamp a server graph that holds no placeholder', async () => {
    const build = await createClient({ 'server/index.js': 'const a = 1;\n' });
    await expect(stampRetainedBuildFloor(build, ownBuildId)).rejects.toThrow('placeholder');
  });
});
