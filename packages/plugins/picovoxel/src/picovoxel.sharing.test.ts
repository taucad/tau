/**
 * Fast-to-exact sharing on the qualification corpus (PicoVoxel compute-reuse blueprint BP-6).
 *
 * - **Determinism gate.** Operation keys leave the artifact and the lane out, so an exact build on the serial artifact
 *   takes grids from a fast session on the multi artifact. That rests on measured digest equality, not on a
 *   construction argument, so this gate stands before it: on every corpus fixture, each operation the multi fast lane
 *   keeps resident has one VDB digest (UUID zeroed) across repeat runs, and every operation both lanes key equally (the
 *   untainted set) has the same digest in the multi fast lane as in the serial exact lane.
 * - **Sharing.** An export after a preview, in one worker, takes every untainted operation from the fast session and
 *   runs only the tainted set, and its bytes equal an exact build that shared nothing.
 */
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { esbuild } from '@taucad/esbuild';
import { createRuntimeClient } from '@taucad/runtime/client';
import { fromMemoryFs } from '@taucad/runtime/filesystem';
import { defineKernel } from '@taucad/runtime/kernel';
import { resolveRuntimePluginDefinition } from '@taucad/runtime/plugin';
import { inProcessTransport } from '@taucad/runtime/transport/in-process';
import { defineRuntime } from '@taucad/runtime/worker';
import type { Pico, Voxels } from 'picovoxel';
import { picovoxelBuiltinModuleNames, picovoxelDetectPattern, picovoxelKernel } from '#picovoxel.kernel.js';

type Context = { readonly tier?: { readonly sessions: () => ReadonlyArray<{ readonly key: string }> } } & Record<
  string,
  unknown
>;
type Tier = {
  readonly session: (key: string) => Pico | undefined;
  readonly sessions: () => ReadonlyArray<{ readonly key: string }>;
  readonly entries: (key: string) => ReadonlyArray<{ readonly key: string; readonly voxels: Voxels }>;
};

/**
 * The corpus (blueprint § 6.1, CI tier) and each fixture's pinned split of its exact-lane operations: the untainted
 * ones both lanes key equally, and the tainted ones the fast session's `fastRenorm` default keys apart.
 */
const corpus = {
  'sphere-minus-beams': {
    root: '../../../../libs/tau-examples/src/kernels/picovoxel/sphere-minus-beams/',
    untainted: 5,
    tainted: 0,
  },
  'lead-screw-stage': {
    root: '../../../../libs/tau-examples/src/kernels/picovoxel/lead-screw-stage/',
    untainted: 15,
    tainted: 0,
  },
  'picovoxel-layered': {
    root: '../../../../apps/runtime-e2e/src/compute-baseline/harness/fixtures/picovoxel-layered/',
    untainted: 23,
    tainted: 4,
  },
} as const;
type Fixture = keyof typeof corpus;

/** Repeat runs of the multi fast lane: the audit's § 10.4 repeat-run digest. */
const repeats = 3;

/**
 * A fixture's model sources, as a document opens them.
 *
 * @param fixture - The corpus fixture.
 * @returns Its `.ts` files by name.
 */
const sourcesOf = (fixture: Fixture): Record<string, string> => {
  const directory = fileURLToPath(new URL(corpus[fixture].root, import.meta.url));
  return Object.fromEntries(
    readdirSync(directory)
      .filter((name) => name.endsWith('.ts') && !name.endsWith('.geospec.ts'))
      .map((name) => [name, readFileSync(`${directory}${name}`, 'utf8')]),
  );
};

/**
 * OpenVDB writes a fresh UUID into every file header: 36 ASCII characters after the magic, the file version, the
 * library version and the grid-offsets flag. A digest zeroes them, so it reads the grid and nothing else.
 */
const uuid = { start: 21, end: 57 } as const;

/**
 * The digest of one grid's VDB bytes with the header UUID zeroed.
 *
 * @param pico - The session that holds the grid.
 * @param voxels - The grid.
 * @returns A SHA-256 hex digest.
 */
const digest = (pico: Pico, voxels: Voxels): string => {
  const file = pico.createVdb();
  try {
    file.add(voxels);
    const bytes = file.toBytes();
    bytes.fill(0, uuid.start, uuid.end);
    return createHash('sha256').update(bytes).digest('hex');
  } finally {
    file.dispose();
  }
};

/**
 * Open a runtime client on a kernel whose context the test can read, render the fixture once in one lane, and hand
 * back what the lane's tier holds and the build's span.
 *
 * @param input - The fixture, the fast lane's artifact, and the lanes to render in order.
 * @returns Digests of every resident entry, by session key and operation key, and the run-main spans.
 */
const render = async (input: {
  readonly fixture: Fixture;
  readonly wasm: 'serial' | 'multi';
  readonly lanes: ReadonlyArray<'fast' | 'exact'>;
}) => {
  let context: Context | undefined;
  const definition = await resolveRuntimePluginDefinition('kernel', picovoxelKernel({ wasm: input.wasm }));
  const plugin = defineKernel({
    ...definition,
    id: 'picovoxel',
    extensions: ['ts', 'js'],
    detectImport: picovoxelDetectPattern,
    builtinModuleNames: [...picovoxelBuiltinModuleNames],
    async initialize(options, runtime) {
      const created = await definition.initialize(options, runtime);
      context = created as unknown as Context;
      return created;
    },

    serializeHandle: definition.serializeHandle!,
    deserializeHandle: definition.deserializeHandle!,
  })({ wasm: input.wasm });
  const spans: Array<Record<string, unknown>> = [];
  const client = createRuntimeClient({
    transport: inProcessTransport({
      runtime: defineRuntime({ kernels: [plugin], plugins: [esbuild()] }),
      fileSystem: fromMemoryFs(),
      compute: { mode: 'memory' },
    }),
  });
  client.on('telemetry', (batch) => {
    for (const entry of batch.entries) {
      if (entry.name === 'picovoxel.run-main') {
        spans.push({ ...entry.detail });
      }
    }
  });
  try {
    for (const lane of input.lanes) {
      const document = client.open({
        source: { entry: 'main.ts', files: sourcesOf(input.fixture) },
        evaluateOptions: { lane },
      });
      // oxlint-disable-next-line no-await-in-loop -- the lanes render in order, as a preview precedes its export
      const result = await document.view('model').rendering();
      if (result.superseded || !result.rendering.success) {
        throw new Error(`${input.fixture} ${lane}: the render failed`);
      }
    }
    // A document opened in another lane may also refresh the open preview; each lane's build is read by its lane.
    await vi.waitFor(() => {
      expect(new Set(spans.map((span) => span['lane']))).toEqual(new Set(input.lanes));
    });
    const tier = context!.tier as unknown as Tier;
    const digests = new Map<string, Map<string, string>>();
    for (const { key } of tier.sessions()) {
      const pico = tier.session(key)!;
      const lane = key.split('|')[1]!;
      digests.set(lane, new Map(tier.entries(key).map((entry) => [entry.key, digest(pico, entry.voxels)])));
    }
    return { digests, spans };
  } finally {
    await client.shutdown();
  }
};

describe.each(Object.keys(corpus) as Fixture[])('fast-to-exact sharing: %s', (fixture) => {
  const { untainted, tainted } = corpus[fixture];

  it('should key every operation the multi fast lane and the serial exact lane share to one digest (determinism gate)', async () => {
    const fast: Array<Map<string, string>> = [];
    for (let run = 0; run < repeats; run++) {
      // oxlint-disable-next-line no-await-in-loop -- repeat runs are sequential, each a fresh worker on its own
      const repeat = await render({ fixture, wasm: 'multi', lanes: ['fast'] });
      fast.push(repeat.digests.get('fast')!);
    }
    for (const repeat of fast.slice(1)) {
      expect(repeat).toEqual(fast[0]);
    }
    const reference = await render({ fixture, wasm: 'serial', lanes: ['exact'] });
    const exact = reference.digests.get('exact')!;
    const shared = [...exact.keys()].filter((key) => fast[0]!.has(key));
    expect(shared.filter((key) => exact.get(key) !== fast[0]!.get(key))).toEqual([]);
    expect({ untainted: shared.length, tainted: exact.size - shared.length }).toEqual({ untainted, tainted });
  }, 300_000);

  it.each(['serial', 'multi'] as const)(
    'should export after a preview on the %s artifact by running only the tainted set, with the bytes of an unshared export',
    async (wasm) => {
      const unshared = await render({ fixture, wasm: 'serial', lanes: ['exact'] });
      const alone = unshared.digests.get('exact')!;
      const { digests, spans } = await render({ fixture, wasm, lanes: ['fast', 'exact'] });
      const exactSpan = spans.find((span) => span['lane'] === 'exact')!;
      expect(exactSpan).toMatchObject({
        lane: 'exact',
        'tier.hits': 0,
        'tier.misses': tainted,
        'tier.refusedTainted': 0,
      });
      expect(Number(exactSpan['tier.served']) + Number(exactSpan['tier.declined'])).toBe(untainted);
      // A multi host recycles its serial runtime after the export (D-RT-18), and the exact session goes with it.
      const exact = digests.get('exact') ?? new Map<string, string>();
      expect(exact.size).toBe(wasm === 'serial' ? Number(exactSpan['tier.entries']) : 0);
      expect([...exact].filter(([key, value]) => alone.get(key) !== value)).toEqual([]);
    },
    300_000,
  );
});
