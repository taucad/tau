// @vitest-environment node

/**
 * An incremental result is a full build's result: a kernel that has seen a circuit edited step by step, whatever its
 * caches hold, gives the bytes a fresh kernel gives for the circuit as it stands.
 */

/* oxlint-disable no-await-in-loop -- Each step follows on the one before it. */

import process from 'node:process';
import { resolveRuntimePluginDefinition } from '@taucad/runtime/plugin';
import { createMockKernelRuntime } from '@taucad/runtime-testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { React } from '#engine/react.js';
import type * as ViewInputs from '#engine/view-inputs.js';
import { boxObject } from '#fixtures/project-models.js';
import type * as StageCacheModule from '#stage-cache.js';
import { tscircuitKernel } from '#tscircuit.kernel.js';

// How the kernels' caches behave: as shipped, or as badly as a cache may, or worse than it may.
const cache = vi.hoisted(() => ({
  /** Bytes each cache holds instead of its own budget. */
  budget: undefined as number | undefined,
  /** Whether a lookup finds its entry gone. */
  isEvicted: (): boolean => false,
  /** The key an entry is held under, which must tell every two different entries apart. */
  keyOf: (key: string): string => key,
  /** The kinds of the entries that were computed. */
  built: [] as string[],
}));
vi.mock('#stage-cache.js', async (importOriginal) => {
  const original = await importOriginal<typeof StageCacheModule>();
  class TestedCache<Value extends { readonly byteLength: number }> extends original.StageCache<Value> {
    public constructor(budget: number) {
      super(cache.budget ?? budget);
    }
    // oxlint-disable-next-line typescript/promise-function-async -- A miss is `undefined`, not a promise of it.
    public override get(key: string): Promise<Value> | undefined {
      return cache.isEvicted() ? undefined : super.get(cache.keyOf(key));
    }
    public override async set(key: string, compute: () => Promise<Value>) {
      cache.built.push(key.split('/')[0]!);
      return super.set(cache.keyOf(key), compute);
    }
    public override forget(key: string, value: Value) {
      super.forget(cache.keyOf(key), value);
    }
  }
  return { ...original, ...Object.fromEntries([['StageCache', TestedCache]]) };
});

// Whether a stage is given only what it declares to read of the circuit.
const reads = vi.hoisted(() => ({ areDeclared: true }));
vi.mock('#engine/view-inputs.js', async (importOriginal) => {
  const original = await importOriginal<typeof ViewInputs>();
  return {
    ...original,
    stageInput: (...[stage, circuitJson]: Parameters<typeof original.stageInput>) =>
      reads.areDeclared ? original.stageInput(stage, circuitJson) : [...circuitJson],
  };
});

// =============================================================================
// Circuits as data
// =============================================================================

type Part = {
  readonly name: string;
  readonly kind: 'resistor' | 'capacitor' | 'led' | 'chip' | 'pinheader';
  readonly footprint: string;
  readonly value: number;
  readonly x: number;
  readonly y: number;
  readonly rotation: number;
  readonly layer: 'top' | 'bottom';
  readonly hasModel?: boolean;
  /** Its place in the schematic, when the engine does not choose it. */
  readonly schX?: number;
};
type Track = {
  readonly from: string;
  readonly to: string;
  readonly width: number;
  readonly path: ReadonlyArray<{ x: number; y: number }>;
};
type Via = { readonly name: string; readonly x: number; readonly y: number };
type Circuit = {
  readonly width: number;
  readonly height: number;
  readonly parts: readonly Part[];
  readonly tracks: readonly Track[];
  readonly vias: readonly Via[];
  readonly label: string;
  readonly hasPour: boolean;
  readonly mask: 'green' | 'blue';
  /** The width of a mask opening over bare laminate, in millimetres; none when 0. */
  readonly opening: number;
  /** The pins the engine connects itself, each `from` one `to` another; without them it routes nothing. */
  readonly connections?: ReadonlyArray<Pick<Track, 'from' | 'to'>>;
  /** The size of the box the project's own model draws, in millimetres. */
  readonly modelWidth: number;
};

const modelPath = 'models/part.obj';

const partElement = ({
  name,
  kind,
  footprint,
  value,
  x,
  y,
  rotation,
  layer,
  hasModel,
  schX,
}: Part): React.ReactElement =>
  React.createElement(kind, {
    name,
    footprint,
    pcbX: x,
    pcbY: y,
    pcbRotation: rotation,
    layer,
    ...(kind === 'resistor' ? { resistance: value } : {}),
    ...(kind === 'capacitor' ? { capacitance: `${String(value)}pF` } : {}),
    ...(kind === 'led' ? { color: value > 500 ? 'red' : 'green' } : {}),
    ...(kind === 'pinheader' ? { pinCount: 3 } : {}),
    ...(kind === 'chip' ? { manufacturerPartNumber: `TAU${String(value)}` } : {}),
    ...(schX === undefined ? {} : { schX, schY: 0 }),
    ...(hasModel ? { cadModel: { objUrl: `./${modelPath}` } } : {}),
  });

const boardOf = ({ width, height, parts, tracks, vias, label, hasPour, mask, opening, connections }: Circuit) =>
  React.createElement(
    'board',
    {
      width: `${String(width)}mm`,
      height: `${String(height)}mm`,
      routingDisabled: !connections,
      solderMaskColor: mask,
    },
    ...parts.map((part) => partElement(part)),
    ...tracks.map(({ from, to, width: thickness, path }) =>
      React.createElement('trace', {
        from,
        to,
        thickness: `${String(thickness)}mm`,
        pcbPath: [...path],
      }),
    ),
    ...(connections ?? []).map(({ from, to }) => React.createElement('trace', { from, to })),
    ...vias.map(({ name, x, y }) =>
      React.createElement('via', {
        name,
        pcbX: x,
        pcbY: y,
        holeDiameter: '0.3mm',
        outerDiameter: '0.6mm',
        connectsTo: 'net.GND',
      }),
    ),
    React.createElement('silkscreentext', { text: label, pcbX: 0, pcbY: height / 2 - 1, fontSize: 0.8 }),
    ...(opening > 0
      ? [
          React.createElement('pcbsoldermaskopening', {
            shape: 'rect',
            layer: 'top',
            pcbX: -9,
            pcbY: -6,
            width: opening,
            height: 1.5,
          }),
        ]
      : []),
    ...(hasPour ? [React.createElement('copperpour', { connectsTo: 'net.GND', layer: 'bottom' })] : []),
  );

const passive = (name: string, kind: Part['kind'], at: Partial<Part>): Part => ({
  name,
  kind,
  footprint: '0402',
  value: 100,
  x: 0,
  y: 0,
  rotation: 0,
  layer: 'top',
  ...at,
});

const start: Circuit = {
  width: 24,
  height: 16,
  parts: [
    passive('R1', 'resistor', { x: -8, y: 4, footprint: '0603', value: 1000 }),
    passive('R2', 'resistor', { x: -4, y: 4, rotation: 90 }),
    passive('C1', 'capacitor', { x: 0, y: 4 }),
    passive('C2', 'capacitor', { x: 4, y: 4, layer: 'bottom' }),
    passive('D1', 'led', { x: 8, y: 4, footprint: '0603', hasModel: true }),
    passive('U1', 'chip', { x: -5, y: -3, footprint: 'soic8' }),
    passive('J1', 'pinheader', { x: 6, y: -4, footprint: 'pinrow3' }),
  ],
  tracks: [
    { from: '.R1 > .pin2', to: '.R2 > .pin1', width: 0.2, path: [{ x: 1.6, y: -0.4 }] },
    { from: '.C1 > .pin2', to: 'net.GND', width: 0.3, path: [{ x: 1, y: -1.2 }] },
    { from: '.U1 > .pin1', to: '.R2 > .pin2', width: 0.15, path: [{ x: -1, y: 1.2 }] },
  ],
  vias: [
    { name: 'V1', x: 1.5, y: 2.8 },
    { name: 'V2', x: 1, y: -5 },
  ],
  label: 'REV A',
  hasPour: false,
  mask: 'green',
  opening: 0,
  modelWidth: 1,
};

// =============================================================================
// Edits
// =============================================================================

/** A repeatable random source (Park and Miller's). */
const randomOf = (seed: number) => {
  let state = seed + 1;
  const next = (): number => {
    state = (state * 48_271) % 2_147_483_647;
    return state / 2_147_483_647;
  };
  // The first numbers of near seeds are near.
  for (let index = 0; index < 3; index++) {
    next();
  }
  const pick = <Item>(items: readonly Item[]): Item => items[Math.floor(next() * items.length)]!;
  /** Another of the items than the one there is. */
  const other = <Item>(items: readonly Item[], present: Item): Item => pick(items.filter((item) => item !== present));
  /** A shift of up to a distance either way, and never none. */
  const step = (scale: number): number => (next() < 0.5 ? -1 : 1) * Math.ceil(next() * scale * 10) * 0.1;
  return { next, pick, other, step };
};
type Random = ReturnType<typeof randomOf>;

const replaced = <Item>(items: readonly Item[], old: Item, change: Partial<Item>): Item[] =>
  items.map((item) => (item === old ? { ...item, ...change } : item));

/** The changes a designer makes, each to a circuit at random. */
const edits: Record<string, (circuit: Circuit, random: Random) => Circuit> = {
  nothing: (circuit) => ({ ...circuit }),
  'a part moved': (circuit, { pick, step }) => {
    const part = pick(circuit.parts);
    return { ...circuit, parts: replaced(circuit.parts, part, { x: part.x + step(1), y: part.y + step(1) }) };
  },
  'a part moved in the schematic': (circuit, { pick, step }) => {
    const part = pick(circuit.parts);
    return { ...circuit, parts: replaced(circuit.parts, part, { schX: (part.schX ?? 0) + step(3) }) };
  },
  'a part turned': (circuit, { pick, other }) => {
    const part = pick(circuit.parts);
    return {
      ...circuit,
      parts: replaced(circuit.parts, part, { rotation: other([0, 30, 90, 180, 270], part.rotation) }),
    };
  },
  'a part on the other side': (circuit, { pick }) => {
    const part = pick(circuit.parts.filter(({ kind }) => kind !== 'pinheader'));
    const layer = part.layer === 'top' ? 'bottom' : 'top';
    return { ...circuit, parts: replaced(circuit.parts, part, { layer }) };
  },
  'a value': (circuit, { pick, other }) => {
    const part = pick(circuit.parts.filter(({ kind }) => kind !== 'chip' && kind !== 'pinheader'));
    return { ...circuit, parts: replaced(circuit.parts, part, { value: other([100, 470, 1000, 47_000], part.value) }) };
  },
  'a footprint': (circuit, { pick, other }) => {
    const part = pick(circuit.parts.filter(({ kind }) => kind === 'resistor' || kind === 'capacitor'));
    const footprint = other(['0402', '0603', '0805'], part.footprint);
    return { ...circuit, parts: replaced(circuit.parts, part, { footprint }) };
  },
  'a name': (circuit, { pick }) => {
    const part = pick(circuit.parts.filter(({ kind }) => kind === 'led' || kind === 'pinheader'));
    return { ...circuit, parts: replaced(circuit.parts, part, { name: `${part.name}X` }) };
  },
  'a part added or removed': (circuit, { pick, step }) =>
    circuit.parts.some(({ name }) => name === 'R9')
      ? { ...circuit, parts: circuit.parts.filter(({ name }) => name !== 'R9') }
      : {
          ...circuit,
          parts: [
            passive('R9', 'resistor', { x: step(3), y: -6, layer: pick(['top', 'bottom'] as const) }),
            ...circuit.parts,
          ],
        },
  'a trace': (circuit, { pick, step }) => {
    const track = pick(circuit.tracks);
    const path = track.path.map(({ x, y }) => ({ x: x + step(0.5), y: y + step(0.5) }));
    return { ...circuit, tracks: replaced(circuit.tracks, track, { path, width: pick([0.15, 0.2, 0.3]) }) };
  },
  'a via': (circuit, { pick, step }) => {
    const via = pick(circuit.vias);
    return { ...circuit, vias: replaced(circuit.vias, via, { x: via.x + step(1), y: via.y + step(1) }) };
  },
  'the outline': (circuit, { pick, other }) => ({
    ...circuit,
    width: other([24, 26, 28], circuit.width),
    height: pick([16, 18]),
  }),
  'the label': (circuit, { other }) => ({ ...circuit, label: other(['REV A', 'REV B', 'TAU'], circuit.label) }),
  'the pour': (circuit) => ({ ...circuit, hasPour: !circuit.hasPour }),
  'the mask’s colour': (circuit) => ({ ...circuit, mask: circuit.mask === 'green' ? 'blue' : 'green' }),
  'a mask opening': (circuit, { other }) => ({ ...circuit, opening: other([0, 0.1, 0.2, 1.2, 4], circuit.opening) }),
  'the project model': (circuit) => ({ ...circuit, modelWidth: circuit.modelWidth === 1 ? 2 : 1 }),
};

// =============================================================================
// What a kernel gives for a circuit
// =============================================================================

const definitionOf = async () => resolveRuntimePluginDefinition('kernel', tscircuitKernel({ parts: 'local' }));
let definition: Awaited<ReturnType<typeof definitionOf>>;
type Context = Awaited<ReturnType<typeof definition.initialize>>;

const runtimeOf = (circuit: Circuit, signal?: AbortSignal) => {
  const runtime = createMockKernelRuntime(signal ? { signal } : {});
  const model = new TextEncoder().encode(boxObject({ x: circuit.modelWidth, y: 1, z: 1 }));
  vi.spyOn(runtime.bundler, 'bundle').mockResolvedValue({
    code: 'bundled',
    issues: [],
    success: true,
    dependencies: [],
    unresolvedPaths: [],
  });
  vi.spyOn(runtime, 'execute').mockResolvedValue({ success: true, value: { default: () => boardOf(circuit) } });
  vi.spyOn(runtime.filesystem, 'exists').mockImplementation(async (path: string) => path === modelPath);
  vi.spyOn(runtime.filesystem, 'readFile').mockImplementation((async (path: string) => {
    if (path !== modelPath) {
      throw new Error(`No such file: ${path}`);
    }
    return model;
  }) as unknown as typeof runtime.filesystem.readFile);
  return runtime;
};

const evaluation = { entryPath: 'main.tsx', parameters: {}, options: {} };

type Result = { readonly bytes: Uint8Array<ArrayBuffer>; readonly issues: string };
type Results = ReadonlyMap<string, Result>;

// Core quotes a component with the number of its render (`<chip#12 name=".U1" />`), which differs between runs.
const withoutRenderNumbers = (text: string): string => text.replaceAll(/(<\w+)#\d+/gu, '$1');

const resultOf = (content: unknown, issues: unknown): Result => ({
  bytes: typeof content === 'string' ? new TextEncoder().encode(content) : (content as Uint8Array<ArrayBuffer>),
  issues: withoutRenderNumbers(JSON.stringify(issues ?? [])),
});

/** Every view and export of a circuit, in an order a person might open them. */
const resultsOf = async (context: Context, circuit: Circuit, order: Random = randomOf(0)): Promise<Results> => {
  const runtime = runtimeOf(circuit);
  const { handle, issues } = await definition.evaluate(evaluation, runtime, context);
  const view = (
    request:
      | {
          view: 'board';
          options: { finish?: 'enig' | 'hasl'; markings?: boolean };
          content?: { includeEdges: boolean };
        }
      | { view: 'pcb'; options: { side?: 'top' | 'bottom' } }
      | { view: 'assembly'; options: { side?: 'top' | 'bottom' } }
      | { view: 'breadboard' | 'schematic'; options: Record<string, never> },
  ) => {
    return async () => {
      const rendered = await definition.render!(
        { ...request, instance: undefined, handle } as unknown as Parameters<NonNullable<typeof definition.render>>[0],
        runtime,
        context,
      );
      return resultOf(rendered.content, rendered.issues);
    };
  };
  const file = (exportId: string, options: Record<string, unknown> = {}) => {
    return async () => {
      const exported = await definition.export!(
        { exportId, handle, options } as unknown as Parameters<NonNullable<typeof definition.export>>[0],
        runtime,
        context,
      );
      const { bytes } = exported.files[0];
      return resultOf(
        exportId === 'circuit' ? withoutRenderNumbers(new TextDecoder().decode(bytes)) : bytes,
        exported.issues,
      );
    };
  };
  const requests = new Map<string, () => Promise<Result>>([
    ['board with edges', view({ view: 'board', options: {}, content: { includeEdges: true } })],
    ['board', view({ view: 'board', options: {} })],
    ['board in tin without markings', view({ view: 'board', options: { finish: 'hasl', markings: false } })],
    ['pcb', view({ view: 'pcb', options: {} })],
    ['pcb from below', view({ view: 'pcb', options: { side: 'bottom' } })],
    ['assembly', view({ view: 'assembly', options: {} })],
    ['breadboard', view({ view: 'breadboard', options: {} })],
    ['schematic', view({ view: 'schematic', options: {} })],
    ['glTF file', file('board', { coordinateSystem: 'z-up', unit: { length: 'millimeter' } })],
    ['bill of materials', file('bom')],
    ['netlist', file('netlist')],
    ['circuit file', file('circuit')],
    ['Gerber files', file('gerber')],
    ['pick-and-place', file('pnp')],
  ]);
  const results = new Map<string, Result>([['evaluation', resultOf('', issues)]]);
  const pending = [...requests];
  while (pending.length > 0) {
    const [entry] = pending.splice(Math.floor(order.next() * pending.length), 1);
    const [name, request] = entry!;
    results.set(name, await request());
  }
  return results;
};

const freshContext = async (circuit: Circuit): Promise<Context> =>
  definition.initialize({ parts: 'local' }, runtimeOf(circuit));

/** The results in which two kernels differ, by name. */
const differences = (left: Results, right: Results): string[] =>
  [...left].flatMap(([name, { bytes, issues }]) => {
    const other = right.get(name)!;
    return [
      ...(Buffer.compare(bytes, other.bytes) === 0 ? [] : [name]),
      ...(issues === other.issues ? [] : [`${name}: issues`]),
    ];
  });

/** The results without the digests that name a board's geometry by what it was made from. */
const withoutDigests = (results: Results): Results =>
  new Map(
    [...results].map(([name, { bytes, issues }]) => [
      name,
      {
        bytes: Buffer.from(
          Buffer.from(bytes)
            .toString('latin1')
            .replaceAll(/[\da-f]{64}/gu, ''),
          'latin1',
        ),
        issues,
      },
    ]),
  );

const shippedCache = { ...cache };
beforeAll(async () => {
  // A Gerber file is dated.
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-01-01T00:00:00Z') });
  definition = await definitionOf();
});
afterAll(() => {
  vi.useRealTimers();
});
beforeEach(() => {
  Object.assign(cache, shippedCache);
  reads.areDeclared = true;
});

/** What a kernel that never saw another circuit gives, whose caches behave as shipped. */
const freshResults = async (circuit: Circuit): Promise<Results> => {
  const behaviour = { ...cache };
  Object.assign(cache, shippedCache);
  try {
    return await resultsOf(await freshContext(circuit), circuit);
  } finally {
    Object.assign(cache, behaviour);
  }
};

/** Walks a kernel through random edits, now and then undoing one, and names every step that is not a full build. */
const walk = async (
  seed: number,
  steps: number,
  meanwhile?: (circuit: Circuit, context: Context, random: Random) => Promise<void>,
): Promise<string[]> => {
  const random = randomOf(seed);
  const context = await freshContext(start);
  const history: Circuit[] = [start];
  const wrong: string[] = [];
  await resultsOf(context, start);
  for (let index = 1; index <= steps; index++) {
    const name = history.length > 2 && random.next() < 0.15 ? 'undo' : random.pick(Object.keys(edits));
    const circuit = name === 'undo' ? history.at(-2)! : edits[name]!(history.at(-1)!, random);
    history.push(circuit);
    await meanwhile?.(circuit, context, random);
    const incremental = await resultsOf(context, circuit, random);
    wrong.push(
      ...differences(incremental, await freshResults(circuit)).map(
        (result) => `seed ${String(seed)}, step ${String(index)} (${name}): ${result}`,
      ),
    );
  }
  return wrong;
};

// A longer search than each change needs: `TAU_EQUIVALENCE_SEEDS=200 TAU_EQUIVALENCE_STEPS=30`.
const seeds = Number(process.env['TAU_EQUIVALENCE_SEEDS'] ?? 3);
const steps = Number(process.env['TAU_EQUIVALENCE_STEPS'] ?? 8);
const walkTimeout = 60_000 + steps * 20_000;

describe('a kernel that has followed a circuit through edits', () => {
  it.each(Array.from({ length: seeds }, (_, index) => index + 1))(
    'should give the bytes of a full build after every edit (seed %i)',
    async (seed) => {
      expect(await walk(seed, steps)).toEqual([]);
    },
    walkTimeout,
  );

  it(
    'should give the bytes of a full build after each kind of edit',
    async () => {
      const random = randomOf(7);
      const context = await freshContext(start);
      const before = await resultsOf(context, start);
      const wrong: string[] = [];
      const unseen: string[] = [];
      for (const [name, edit] of Object.entries(edits)) {
        const circuit = edit(start, random);
        const incremental = await resultsOf(context, circuit);
        const full = await freshResults(circuit);
        wrong.push(...differences(incremental, full).map((result) => `${name}: ${result}`));
        const seen = differences(before, full);
        if (!seen.includes('board') && !seen.includes('schematic')) {
          unseen.push(name);
        }
      }
      expect(wrong).toEqual([]);
      // Every other edit is one a board or a schematic that is not rebuilt would show.
      expect(unseen).toEqual(['nothing']);
    },
    walkTimeout,
  );

  it(
    'should build no geometry for another mask colour, and give the bytes of a full build',
    async () => {
      const opened: Circuit = { ...start, opening: 1.2 };
      const context = await freshContext(opened);
      await resultsOf(context, opened);
      const blue: Circuit = { ...opened, mask: 'blue' };
      cache.built.length = 0;
      const incremental = await resultsOf(context, blue);
      const built = new Set(cache.built);
      // The drawings and the finished files show the colour; of the board's units only its materials do.
      const geometry = [
        'board',
        'division',
        'ink-division',
        'laminate',
        'laminate-face',
        'cluster',
        'field',
        'bore',
        'silkscreen',
        'edges',
        'shape',
      ];
      expect(geometry.filter((kind) => built.has(kind))).toEqual([]);
      expect(built.has('board-style')).toBe(true);
      expect(differences(incremental, await freshResults(blue))).toEqual([]);
    },
    walkTimeout,
  );

  it(
    'should give the bytes of a full build when a mask opening changes its width class',
    async () => {
      const context = await freshContext(start);
      await resultsOf(context, start);
      const wrong: string[] = [];
      const built: Record<string, number> = {};
      // A clearance, then each wider class, one after the other and back.
      for (const opening of [0.1, 0.5, 1.2, 4, 0.1, 0]) {
        const circuit: Circuit = { ...start, opening };
        cache.built.length = 0;
        const incremental = await resultsOf(context, circuit);
        built[String(opening)] ??= cache.built.filter((kind) => kind === 'laminate-face').length;
        expect(cache.built).not.toContain('laminate');
        wrong.push(
          ...differences(incremental, await freshResults(circuit)).map((result) => `${String(opening)}: ${result}`),
        );
      }
      expect(wrong).toEqual([]);
      // A clearance is part of the whole face; a wider opening is cut out of its own side's.
      expect(built).toEqual({ '0.1': 0, '0.5': 1, '1.2': 1, '4': 1, '0': 0 });
    },
    walkTimeout,
  );

  it(
    'should give the bytes of a full build for a board the engine routes',
    async () => {
      const random = randomOf(5);
      const routed: Circuit = {
        ...start,
        connections: [
          { from: '.R1 > .pin2', to: '.R2 > .pin1' },
          { from: '.R2 > .pin2', to: '.C1 > .pin1' },
          { from: '.C1 > .pin2', to: '.R1 > .pin1' },
        ],
        tracks: [],
        vias: [],
        parts: start.parts.slice(0, 3),
      };
      const context = await freshContext(routed);
      await resultsOf(context, routed);
      /** The routes the engine found, as the circuit's traces hold them. */
      const routesOf = async (circuit: Circuit): Promise<unknown[]> => {
        const { handle } = await definition.evaluate(evaluation, runtimeOf(circuit), context);
        return handle.circuitJson.flatMap((element): unknown[] =>
          element.type === 'pcb_trace' ? [Reflect.get(element, 'route')] : [],
        );
      };
      const first = await routesOf(routed);
      expect(first).toHaveLength(3);
      expect(first.every((route) => Array.isArray(route) && route.length > 1)).toBe(true);
      const wrong: string[] = [];
      for (const name of ['a value', 'a part moved', 'nothing']) {
        const circuit = edits[name]!(routed, random);
        const incremental = await resultsOf(context, circuit);
        // A part takes the routes to it along.
        expect(JSON.stringify(await routesOf(circuit)) === JSON.stringify(first), name).toBe(name !== 'a part moved');
        wrong.push(...differences(incremental, await freshResults(circuit)).map((result) => `${name}: ${result}`));
      }
      expect(wrong).toEqual([]);
    },
    walkTimeout,
  );

  it(
    'should give the same bytes when its cache is small and forgets at random, and builds are cancelled',
    async () => {
      const chance = randomOf(99);
      cache.budget = 1024 * 1024;
      cache.isEvicted = () => chance.next() < 0.3;
      const cancelled = async (circuit: Circuit, context: Context, random: Random): Promise<void> => {
        const controller = new AbortController();
        const runtime = runtimeOf(circuit, controller.signal);
        const build = async (): Promise<void> => {
          const { handle } = await definition.evaluate(evaluation, runtime, context);
          await definition.render!(
            { view: 'board', handle, options: {}, content: { includeEdges: true } },
            runtime,
            context,
          );
        };
        const outcome = Promise.allSettled([build()]);
        await new Promise((resolve) => {
          setTimeout(resolve, random.next() * 300);
        });
        controller.abort(new Error('The next edit arrived.'));
        await outcome;
      };
      expect(await walk(11, steps, cancelled)).toEqual([]);
    },
    walkTimeout,
  );

  it(
    'should show all of a circuit that its views and exports would show with everything in reach',
    async () => {
      const random = randomOf(3);
      const circuits = [start];
      for (const name of ['a value', 'the pour', 'a part on the other side', 'a part turned']) {
        circuits.push(edits[name]!(circuits.at(-1)!, random));
      }
      const wrong: string[] = [];
      for (const circuit of circuits) {
        reads.areDeclared = true;
        const declared = withoutDigests(await freshResults(circuit));
        reads.areDeclared = false;
        wrong.push(...differences(declared, withoutDigests(await freshResults(circuit))));
      }
      expect(wrong).toEqual([]);
    },
    walkTimeout,
  );

  it(
    'should be told apart from a full build when its cache serves a stale entry',
    async () => {
      // Every key with its digest left out: an edit finds the entry of the circuit before it.
      cache.keyOf = (key) => key.replaceAll(/[\da-f]{64}/gu, '');
      const moved = edits['a part moved']!(start, randomOf(1));
      const context = await freshContext(start);
      await resultsOf(context, start);
      expect(differences(await resultsOf(context, moved), await freshResults(moved))).toContain('board');
    },
    walkTimeout,
  );
});
