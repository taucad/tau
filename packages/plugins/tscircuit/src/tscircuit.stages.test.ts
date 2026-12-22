// @vitest-environment node

/** What the kernel computes for a request, and what it keeps for the next one. */

import type { Material } from '@gltf-transform/core';
import { createNodeIo } from '@taucad/geometry-core';
import type { KernelIssue } from '@taucad/runtime/types';
import { resolveRuntimePluginDefinition } from '@taucad/runtime/plugin';
import { createMockKernelRuntime } from '@taucad/runtime-testing';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type * as BoardGeometry from '#engine/board-geometry.js';
import type * as GltfEngine from '#engine/gltf.js';
import type * as PcbView from '#engine/pcb-view.js';
import { RootCircuit } from '#engine/core.js';
import { React } from '#engine/react.js';
import { boxObject } from '#fixtures/project-models.js';
import { tscircuitKernel } from '#tscircuit.kernel.js';

// Counts the costly stages of a board render.
const runs = vi.hoisted(() => ({ converter: 0, board: 0, pcb: 0 }));
vi.mock('#engine/gltf.js', async (importOriginal) => {
  const original = await importOriginal<typeof GltfEngine>();
  return {
    ...original,
    convertCircuitJsonToGltf: async (...input: Parameters<typeof original.convertCircuitJsonToGltf>) => {
      runs.converter++;
      return original.convertCircuitJsonToGltf(...input);
    },
  };
});
vi.mock('#engine/board-geometry.js', async (importOriginal) => {
  const original = await importOriginal<typeof BoardGeometry>();
  return {
    ...original,
    boardSurfacesOf: async (...input: Parameters<typeof original.boardSurfacesOf>) => {
      runs.board++;
      return original.boardSurfacesOf(...input);
    },
  };
});
vi.mock('#engine/pcb-view.js', async (importOriginal) => {
  const original = await importOriginal<typeof PcbView>();
  return {
    ...original,
    renderPcbView: (...input: Parameters<typeof original.renderPcbView>) => {
      runs.pcb++;
      return original.renderPcbView(...input);
    },
  };
});

type Element = { type: string };
type Props = Record<string, unknown>;

const element = (type: string, props: Props, ...children: React.ReactNode[]) =>
  React.createElement(type, props, ...children);

const definitionOf = async () => resolveRuntimePluginDefinition('kernel', tscircuitKernel({ parts: 'local' }));
let definition: Awaited<ReturnType<typeof definitionOf>>;

beforeAll(async () => {
  definition = await definitionOf();
});
beforeEach(() => {
  runs.converter = 0;
  runs.board = 0;
  runs.pcb = 0;
});

afterEach(() => {
  vi.restoreAllMocks();
});

/** A runtime whose every bundle executes to the given board component. */
const runtimeOf = (
  component: () => React.ReactNode,
  files: Record<string, Uint8Array<ArrayBuffer>> = {},
  signal = new AbortController().signal,
) => {
  const runtime = createMockKernelRuntime({ signal });
  vi.spyOn(runtime.bundler, 'bundle').mockResolvedValue({
    code: 'bundled',
    issues: [],
    success: true,
    dependencies: [],
    unresolvedPaths: [],
  });
  vi.spyOn(runtime, 'execute').mockResolvedValue({ success: true, value: { default: component } });
  vi.spyOn(runtime.filesystem, 'exists').mockImplementation(async (path: string) => path in files);
  vi.spyOn(runtime.filesystem, 'readFile').mockImplementation(
    (async (path: string) => files[path]!) as unknown as typeof runtime.filesystem.readFile,
  );
  return runtime;
};

const input = { entryPath: 'main.tsx', parameters: {}, options: {} };

type DividerProps = {
  resistance?: string;
  capacitance?: string;
  schX?: number;
  model?: string;
  pcbX?: number;
  pcbRotation?: number;
  name?: string;
  footprint?: string;
  solderMaskColor?: string;
};

const divider = (props: DividerProps = {}) =>
  element(
    'board',
    { width: '20mm', height: '12mm', ...(props.solderMaskColor ? { solderMaskColor: props.solderMaskColor } : {}) },
    element('resistor', {
      name: props.name ?? 'R1',
      resistance: props.resistance ?? '1k',
      footprint: props.footprint ?? '0402',
      pcbX: props.pcbX ?? -5,
      ...(props.pcbRotation === undefined ? {} : { pcbRotation: props.pcbRotation }),
      ...(props.schX === undefined ? {} : { schX: props.schX }),
      ...(props.model === undefined ? {} : { cadModel: { objUrl: props.model } }),
    }),
    element('capacitor', { name: 'C1', capacitance: props.capacitance ?? '100nF', footprint: '0402', pcbX: 5 }),
    element('trace', { from: `.${props.name ?? 'R1'} > .pin2`, to: '.C1 > .pin1' }),
    element('trace', { from: '.C1 > .pin2', to: 'net.GND' }),
  );

const typesOf = (circuitJson: readonly Element[]) => new Set(circuitJson.map(({ type }) => type));

describe('evaluating a circuit with a board', () => {
  it('should leave the schematic undrawn until a view or export shows it, with the ids every view uses', async () => {
    const settles = vi.spyOn(RootCircuit.prototype, 'renderUntilSettled');
    const runtime = runtimeOf(() => divider());
    const context = await definition.initialize({ parts: 'local' }, runtime);
    const { handle } = await definition.evaluate(input, runtime, context);
    expect(typesOf(handle.circuitJson)).not.toContain('schematic_trace');
    const evaluated = structuredClone(handle);
    // The parts, whose values the assembly view labels, are there.
    expect(typesOf(handle.circuitJson)).toContain('schematic_component');
    expect(runtime.execute).toHaveBeenCalledTimes(1);

    const svg = await definition.render!(
      { view: 'schematic', instance: undefined, handle, options: {} },
      runtime,
      context,
    );
    expect(svg.content).toContain('sch-trace');
    const exported = await definition.export!({ exportId: 'circuit', handle, options: {} }, runtime, context);
    // The evaluated circuit draws the schematic, once for both, and leaves the handle as it was.
    expect(runtime.execute).toHaveBeenCalledTimes(1);
    expect(settles).toHaveBeenCalledTimes(2);
    expect(handle).toEqual(evaluated);

    const whole = JSON.parse(new TextDecoder().decode(exported.files[0].bytes)) as Element[];
    expect(typesOf(whole)).toContain('schematic_trace');
    const withoutSchematic = (circuitJson: readonly Element[]) =>
      circuitJson.filter(({ type }) => !type.startsWith('schematic_'));
    expect(withoutSchematic(whole)).toEqual(withoutSchematic(handle.circuitJson));
    const known = new Set<unknown>(
      withoutSchematic(whole).map((entry): unknown => Reflect.get(entry, `${entry.type}_id`)),
    );
    for (const entry of whole.filter(({ type }) => type === 'schematic_port')) {
      expect(known).toContain(Reflect.get(entry, 'source_port_id'));
    }
  });

  it('should draw the schematic from a restored handle', async () => {
    const runtime = runtimeOf(() => divider());
    const context = await definition.initialize({ parts: 'local' }, runtime);
    const { handle } = await definition.evaluate(input, runtime, context);
    const serialized = definition.serializeHandle!({ handle }, runtime, context);
    const restored = definition.deserializeHandle!({ serialized }, runtime, context);
    const svg = await definition.render!(
      { view: 'schematic', instance: undefined, handle: restored, options: {} },
      runtime,
      context,
    );
    expect(svg.content).toContain('sch-trace');
  });

  it('should draw the schematic from a restored handle whose circuit has a prop that cannot be told', async () => {
    const runtime = runtimeOf(() => React.cloneElement(divider(), { opaque: () => undefined }));
    const context = await definition.initialize({ parts: 'local' }, runtime);
    const { handle } = await definition.evaluate(input, runtime, context);
    expect(handle.source?.isSchematicOpaque).toBe(true);
    const serialized = definition.serializeHandle!({ handle }, runtime, context);
    const restored = definition.deserializeHandle!({ serialized }, runtime, context);
    const { content } = await definition.render!(
      { view: 'schematic', instance: undefined, handle: restored, options: {} },
      runtime,
      context,
    );
    expect(content).toContain('sch-trace');
  });

  it('should draw the schematic again only after an edit that reaches it', async () => {
    const context = await definition.initialize(
      { parts: 'local' },
      runtimeOf(() => divider()),
    );
    const settles = vi.spyOn(RootCircuit.prototype, 'renderUntilSettled');
    /** The schematic of a circuit, and in how many runs of the engine: its board's, and its own if it was drawn. */
    const drawn = async (props: DividerProps) => {
      settles.mockClear();
      const runtime = runtimeOf(() => divider(props));
      const { handle } = await definition.evaluate(input, runtime, context);
      const { content } = await definition.render!(
        { view: 'schematic', instance: undefined, handle, options: {} },
        runtime,
        context,
      );
      return { content, runs: settles.mock.calls.length };
    };
    const first = await drawn({});
    expect(first.runs).toBe(2);
    expect(await drawn({ pcbX: -4 })).toEqual({ ...first, runs: 1 });
    expect(await drawn({ pcbRotation: 90, solderMaskColor: 'blue' })).toEqual({ ...first, runs: 1 });
    for (const edit of [{ resistance: '2k' }, { schX: 3 }, { name: 'R2' }]) {
      // oxlint-disable-next-line no-await-in-loop -- One edit after another.
      const changed = await drawn(edit);
      expect(changed.runs).toBe(2);
      expect(changed.content).not.toEqual(first.content);
    }
  });

  it('should settle a circuit without a board, or with its own check, whole', async () => {
    const boardless = runtimeOf(() =>
      element(
        'group',
        {},
        element('resistor', { name: 'R1', resistance: '1k' }),
        element('resistor', { name: 'R2', resistance: '1k' }),
        element('trace', { from: '.R1 > .pin2', to: '.R2 > .pin1' }),
      ),
    );
    const context = await definition.initialize({ parts: 'local' }, boardless);
    const { handle } = await definition.evaluate(input, boardless, context);
    expect(typesOf(handle.circuitJson)).toContain('schematic_trace');

    const checked = runtimeOf(() =>
      React.cloneElement(
        divider(),
        {},
        element('resistor', { name: 'R1', resistance: '1k', footprint: '0402', pcbX: -5 }),
        element('capacitor', { name: 'C1', capacitance: '100nF', footprint: '0402', pcbX: 5 }),
        element('trace', { from: '.R1 > .pin2', to: '.C1 > .pin1' }),
        element('drccheck', { name: 'own', checkFn: () => [] }),
      ),
    );
    const evaluated = await definition.evaluate(input, checked, context);
    expect(typesOf(evaluated.handle.circuitJson)).toContain('schematic_trace');
  });

  it('should report what only the schematic gets wrong with the view that shows it', async () => {
    const issueOf = (type: string, message: string): Element & { message: string } => ({ type, message });
    const board = [{ type: 'pcb_board' }, issueOf('schematic_sheet_missing_warning', 'No sheet in <board#1 />')];
    const renderCircuit = vi.fn(async () => ({
      circuitJson: board,
      authoredSheets: new Map<string, string>(),
      drawSchematic: async () => [
        issueOf('schematic_sheet_missing_warning', 'No sheet in <board#2 />'),
        issueOf('schematic_layout_error', 'R1 has no place on the sheet'),
      ],
    }));
    const runtime = runtimeOf(() => null);
    const context = { acquire: false, renderCircuit };
    const { handle, issues } = await definition.evaluate(input, runtime, context);
    const messages = (reported: readonly KernelIssue[] | undefined) => reported?.map(({ message }) => message);
    expect(messages(issues)).toEqual(['No sheet in <board#1 />']);

    const rendered = await definition.render!(
      { view: 'schematic', instance: undefined, handle, options: {} },
      runtime,
      context,
    );
    expect(messages(rendered.issues)).toEqual(['R1 has no place on the sheet']);
    const exported = await definition.export!({ exportId: 'circuit', handle, options: {} }, runtime, context);
    expect(messages(exported.issues)).toContain('R1 has no place on the sheet');
  });

  describe('whose code makes other parts each time it runs', () => {
    /** A board whose resistor has another name on every run. */
    const changing = () => {
      let run = 0;
      return () => divider({ name: `R${++run}` });
    };
    const namesOf = (circuitJson: readonly Element[]) =>
      circuitJson.filter(({ type }) => type === 'source_component').map((part): unknown => Reflect.get(part, 'name'));
    const schematicOf = { view: 'schematic', instance: undefined, options: {} } as const;

    it('should draw the schematic of the board that is shown', async () => {
      const runtime = runtimeOf(changing());
      const context = await definition.initialize({ parts: 'local' }, runtime);
      const { handle } = await definition.evaluate(input, runtime, context);
      const { content } = await definition.render!({ ...schematicOf, handle }, runtime, context);
      expect(content).toContain('sch-trace');
      const exported = await definition.export!({ exportId: 'circuit', handle, options: {} }, runtime, context);
      const whole = JSON.parse(new TextDecoder().decode(exported.files[0].bytes)) as Element[];
      expect(typesOf(whole)).toContain('schematic_trace');
      expect(namesOf(whole)).toEqual(namesOf(handle.circuitJson));
    });

    it('should say so rather than show another circuit once the evaluated one is no longer held', async () => {
      const runtime = runtimeOf(changing());
      const context = await definition.initialize({ parts: 'local' }, runtime);
      const { handle } = await definition.evaluate(input, runtime, context);
      const serialized = definition.serializeHandle!({ handle }, runtime, context);
      const restored = definition.deserializeHandle!({ serialized }, runtime, context);
      const message = expect.stringContaining('design changes between runs') as unknown;
      await expect(definition.render!({ ...schematicOf, handle: restored }, runtime, context)).rejects.toMatchObject({
        issues: [{ severity: 'error', message }],
      });
      const exported = await definition.export!(
        { exportId: 'circuit', handle: restored, options: {} },
        runtime,
        context,
      );
      expect(JSON.parse(new TextDecoder().decode(exported.files[0].bytes))).toEqual(handle.circuitJson);
      expect(exported.issues).toContainEqual(expect.objectContaining({ severity: 'error', message }));
    });
  });

  it.each([
    ['', undefined],
    [', though a prop cannot be told', () => undefined],
  ])('should not show a schematic whose arrangement alone changes each time the code runs%s', async (_, opaque) => {
    let run = 0;
    const runtime = runtimeOf(() => React.cloneElement(divider({ schX: ++run }), opaque && { opaque }));
    const context = await definition.initialize({ parts: 'local' }, runtime);
    const { handle } = await definition.evaluate(input, runtime, context);
    const serialized = definition.serializeHandle!({ handle }, runtime, context);
    const restored = definition.deserializeHandle!({ serialized }, runtime, context);
    await expect(
      definition.render!({ view: 'schematic', instance: undefined, handle: restored, options: {} }, runtime, context),
    ).rejects.toMatchObject({
      issues: [{ message: expect.stringContaining('design changes between runs') as unknown }],
    });
  });

  it('should hold no more than the last circuits, and run the code of an earlier one again', async () => {
    const runtime = runtimeOf(() => divider());
    const context = await definition.initialize({ parts: 'local' }, runtime);
    const evaluated: Array<Awaited<ReturnType<typeof definition.evaluate>>> = [];
    for (const schX of [1, 2, 3]) {
      vi.mocked(runtime.execute).mockResolvedValue({ success: true, value: { default: () => divider({ schX }) } });
      // oxlint-disable-next-line no-await-in-loop -- One edit after another.
      evaluated.push(await definition.evaluate(input, runtime, context));
    }
    /** How often the code of an evaluated circuit runs to show its schematic. */
    const runsFor = async (index: number, schX: number) => {
      vi.mocked(runtime.execute)
        .mockClear()
        .mockResolvedValue({ success: true, value: { default: () => divider({ schX }) } });
      const { handle } = evaluated[index]!;
      await definition.render!({ view: 'schematic', instance: undefined, handle, options: {} }, runtime, context);
      return vi.mocked(runtime.execute).mock.calls.length;
    };
    expect([await runsFor(2, 3), await runsFor(1, 2), await runsFor(0, 1)]).toEqual([0, 0, 1]);
  });

  it('should draw the schematic for a request that waited on another which was cancelled', async () => {
    const component = () => divider();
    const first = runtimeOf(component);
    const context = await definition.initialize({ parts: 'local' }, first);
    const { handle } = await definition.evaluate(input, first, context);
    const serialized = definition.serializeHandle!({ handle }, first, context);
    const restored = definition.deserializeHandle!({ serialized }, first, context);
    const controller = new AbortController();
    const cancelled = runtimeOf(component, {}, controller.signal);
    // Its run ends with its request, as a download it waits for does.
    vi.mocked(cancelled.execute).mockImplementation(
      async () =>
        new Promise((_resolve, reject) => {
          controller.signal.addEventListener('abort', () => {
            reject(controller.signal.reason as Error);
          });
        }),
    );
    const render = async (runtime: ReturnType<typeof runtimeOf>) =>
      definition.render!({ view: 'schematic', instance: undefined, handle: restored, options: {} }, runtime, context);
    const outcomes = Promise.allSettled([
      render(cancelled),
      render(runtimeOf(component)),
      render(runtimeOf(component)),
    ]);
    await vi.waitFor(() => {
      expect(cancelled.execute).toHaveBeenCalled();
    });
    controller.abort(new Error('The view closed.'));
    const [failed, ...waited] = await outcomes;
    expect(failed).toMatchObject({ status: 'rejected' });
    for (const outcome of waited) {
      expect(outcome).toMatchObject({
        status: 'fulfilled',
        value: { content: expect.stringContaining('sch-trace') as unknown },
      });
    }
  });
});

describe('rendering the board again', () => {
  // The divider's resistor and its capacitor, each converted once.
  const partKinds = 2;

  const materialsOf = async (content: unknown): Promise<Map<string, Material>> => {
    const io = await createNodeIo();
    const document = await io.readBinary(content as Uint8Array<ArrayBuffer>);
    return new Map(
      document
        .getRoot()
        .listMaterials()
        .map((material) => [material.getName(), material]),
    );
  };

  it('should change the finish, the edges and the markings without converting or building the board again', async () => {
    const runtime = runtimeOf(() => divider());
    const context = await definition.initialize({ parts: 'local' }, runtime);
    const { handle } = await definition.evaluate(input, runtime, context);
    const render = async (options: { finish?: 'enig' | 'hasl' | 'bare'; markings?: boolean }, includeEdges = true) =>
      definition.render!({ view: 'board', handle, options, content: { includeEdges } }, runtime, context);

    const first = await render({});
    const hasl = await render({ finish: 'hasl' });
    const plain = await render({ markings: false }, false);
    const again = await render({});
    const exported = await definition.export!(
      { exportId: 'board', handle, options: { coordinateSystem: 'z-up', unit: { length: 'millimeter' } } },
      runtime,
      context,
    );
    expect(exported.files[0].bytes.byteLength).toBeGreaterThan(0);
    expect(runs).toMatchObject({ converter: partKinds, board: 1 });
    expect(again.content).toEqual(first.content);

    // A finish is the pads' colour and gloss, and nothing else.
    const [gold, tin] = [await materialsOf(first.content), await materialsOf(hasl.content)];
    expect(tin.get('pcb-finish')!.getBaseColorFactor()).not.toEqual(gold.get('pcb-finish')!.getBaseColorFactor());
    expect(tin.get('pcb-finish')!.getRoughnessFactor()).toBeCloseTo(0.3);
    for (const [name, material] of gold) {
      if (name !== 'pcb-finish') {
        expect(tin.get(name)!.getBaseColorFactor()).toEqual(material.getBaseColorFactor());
      }
    }
    expect(gold.has('tau-edge-material')).toBe(true);
    const plainMaterials = await materialsOf(plain.content);
    expect(plainMaterials.has('tau-edge-material')).toBe(false);
  });

  it('should reuse the board of another evaluation that made the same circuit, and only that', async () => {
    const context = await definition.initialize(
      { parts: 'local' },
      runtimeOf(() => divider()),
    );
    const render = async (component: () => React.ReactNode) => {
      const runtime = runtimeOf(component);
      const { handle } = await definition.evaluate(input, runtime, context);
      return definition.render!({ view: 'board', handle, options: {} }, runtime, context);
    };
    const first = await render(() => divider());
    // The part's place in the schematic is not on the board.
    const moved = await render(() => divider({ schX: 3 }));
    expect(runs).toMatchObject({ converter: partKinds, board: 1 });
    expect(moved.content).toEqual(first.content);

    // Another value is printed on the resistor, whose body and board are as they were.
    const printed = await render(() => divider({ resistance: '2k' }));
    expect(runs).toMatchObject({ converter: partKinds, board: 1 });
    expect(printed.content).not.toEqual(first.content);
  });

  it('should show a changed value without building the board or drawing the copper again', async () => {
    const context = await definition.initialize(
      { parts: 'local' },
      runtimeOf(() => divider()),
    );
    const render = async (component: () => React.ReactNode) => {
      const runtime = runtimeOf(component);
      const { handle } = await definition.evaluate(input, runtime, context);
      return {
        board: await definition.render!({ view: 'board', handle, options: {} }, runtime, context),
        pcb: await definition.render!({ view: 'pcb', handle, options: {} }, runtime, context),
      };
    };
    const first = await render(() => divider());
    const changed = await render(() => divider({ capacitance: '10nF' }));
    expect(runs).toEqual({ converter: partKinds, board: 1, pcb: 1 });
    // Both views carry the new value for their readers.
    expect(changed.pcb.content).not.toEqual(first.pcb.content);
    expect(changed.pcb.content).toContain('10nF');
    expect(changed.board.content).not.toEqual(first.board.content);
  });

  it('should convert again when a project model the same circuit names has changed', async () => {
    const model = (width: number) => new TextEncoder().encode(boxObject({ x: width, y: 1, z: 1 }));
    const files = { 'models/part.obj': model(1) };
    const component = () => divider({ model: './models/part.obj' });
    const context = await definition.initialize({ parts: 'local' }, runtimeOf(component, files));
    const render = async () => {
      const runtime = runtimeOf(component, files);
      const { handle } = await definition.evaluate(input, runtime, context);
      return definition.render!({ view: 'board', handle, options: {} }, runtime, context);
    };
    await render();
    await render();
    expect(runs).toMatchObject({ converter: partKinds, board: 1 });
    files['models/part.obj'] = model(2);
    await render();
    // That part's body alone.
    expect(runs).toMatchObject({ converter: partKinds + 1, board: 1 });
  });

  it('should model only the parts an edit changes, and nothing for an edit undone', async () => {
    const context = await definition.initialize(
      { parts: 'local' },
      runtimeOf(() => divider()),
    );
    const work = async (props: DividerProps) => {
      const before = { ...runs };
      const runtime = runtimeOf(() => divider(props));
      const { handle } = await definition.evaluate(input, runtime, context);
      const { content } = await definition.render!({ view: 'board', handle, options: {} }, runtime, context);
      return { content, converter: runs.converter - before.converter, board: runs.board - before.board };
    };
    const first = await work({});
    expect(first).toMatchObject({ converter: partKinds, board: 1 });
    // What moves a part moves its copper, and leaves every body as it was.
    expect(await work({ pcbX: -4 })).toMatchObject({ converter: 0, board: 1 });
    expect(await work({ footprint: '0805' })).toMatchObject({ converter: 1, board: 1 });
    expect(await work({ pcbRotation: 90 })).toMatchObject({ converter: 1, board: 1 });
    // A colour is a matter of materials.
    const blue = await work({ solderMaskColor: 'blue' });
    expect(blue).toMatchObject({ converter: 0, board: 0 });
    expect(blue.content).not.toEqual(first.content);
    expect(await work({})).toEqual({ content: first.content, converter: 0, board: 0 });
  });

  it('should name the geometry of every primitive and what every node shows, alike after an edit that left them', async () => {
    const context = await definition.initialize(
      { parts: 'local' },
      runtimeOf(() => divider()),
    );
    const io = await createNodeIo();
    const shown = async (props: DividerProps) => {
      const runtime = runtimeOf(() => divider(props));
      const { handle } = await definition.evaluate(input, runtime, context);
      const { content } = await definition.render!(
        { view: 'board', handle, options: {}, content: { includeEdges: true } },
        runtime,
        context,
      );
      const document = await io.readBinary(content as Uint8Array<ArrayBuffer>);
      return new Map(
        document
          .getRoot()
          .listNodes()
          .map((node) => [
            Reflect.get(node.getExtras()['tau'] as Record<string, unknown>, 'id') as string,
            (node.getMesh()?.listPrimitives() ?? []).map(
              (primitive) => Reflect.get(primitive.getExtras()['tau'] as Record<string, unknown>, 'digest') as string,
            ),
          ]),
      );
    };
    const first = await shown({});
    expect([...first.keys()].toSorted()).toEqual(['component:board', 'component:c1', 'component:r1', 'root']);
    const digests = [...first.values()].flat();
    expect(digests.every((digest) => /^(?:edges|shape|surface)\/[\da-f]{64}\/\d+$/u.test(digest))).toBe(true);
    expect(new Set(digests).size).toBe(digests.length);

    const moved = await shown({ pcbX: -4 });
    expect(moved.get('component:r1')).toEqual(first.get('component:r1'));
    expect(moved.get('component:board')).not.toEqual(first.get('component:board'));
    const changed = await shown({ footprint: '0805' });
    expect(changed.get('component:c1')).toEqual(first.get('component:c1'));
    expect(changed.get('component:r1')).not.toEqual(first.get('component:r1'));
  });
});
