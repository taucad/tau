// @vitest-environment node
/* oxlint-disable @typescript-eslint/no-unsafe-assignment -- Vitest asymmetric matchers are typed as any in structured assertions. */

/**
 * Project-local 3D models and footprints (blueprint R12): static asset imports and relative or root-relative model
 * strings render the project's own files, with acquisition locked and the offline fetch guard armed. Every model and
 * footprint here is a synthetic Tau fixture (`fixtures/project-models.ts`).
 */

import { getBounds } from '@gltf-transform/core';
import { createNodeIo } from '@taucad/geometry-core';
import { esbuildBundler } from '@taucad/esbuild';
import { middleware } from '@taucad/middleware';
import { asKnownArtifact, defineRuntime } from '@taucad/runtime';
import type { Rendering } from '@taucad/runtime/client';
import type { KernelIssue } from '@taucad/runtime/types';
import { isRecordObject } from '@taucad/runtime/kernel';
import { createTestRuntimeClient, validateGlbData } from '@taucad/runtime-testing';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { boxGlb, boxGltf, boxObject, boxStep, boxStl, twoPadKicadFootprint } from '#fixtures/project-models.js';
import { tscircuitKernel } from '#tscircuit.kernel.js';

const fetchGuard = vi.fn((): never => {
  throw new Error('network access is not allowed during a tscircuit render');
});

const createRuntime = () =>
  defineRuntime({
    plugins: [middleware()],
    kernels: [tscircuitKernel()],
    bundlers: [esbuildBundler({ acquisition: 'locked' })],
  });

type Client = ReturnType<typeof createTestRuntimeClient<ReturnType<typeof createRuntime>>>;
const clients = new Set<Client>();

const open = (files: Record<string, string | Uint8Array<ArrayBuffer>>) => {
  const client = createTestRuntimeClient({ runtime: createRuntime(), files });
  clients.add(client);
  const document = client.open({ source: { path: 'main.tsx' }, watch: false });
  const view = document.view('board');
  return { client, document, view };
};
type Session = ReturnType<typeof open>;

const rendered = async (session: Session): Promise<Extract<Rendering<'board'>, { success: true }>> => {
  const outcome = await session.view.rendering();
  if (outcome.superseded) {
    throw new Error('Test render was superseded');
  }
  const { rendering } = outcome;
  expect(
    rendering.success,
    rendering.success ? undefined : rendering.issues.map(({ message }) => message).join('\n'),
  ).toBe(true);
  if (!rendering.success) {
    throw new Error('unreachable');
  }
  return rendering;
};

const glbOf = (rendering: Extract<Rendering<'board'>, { success: true }>): Uint8Array<ArrayBuffer> => {
  const artifact = asKnownArtifact(rendering.artifact);
  if (artifact?.mimeType !== 'model/gltf-binary') {
    throw new TypeError('Board view did not return a GLB artifact.');
  }
  validateGlbData(artifact.content);
  return artifact.content;
};

/** Each named part body's extent in millimetres, sorted, so the check holds whatever axes the format maps to. */
const extentsOf = async (glb: Uint8Array<ArrayBuffer>) => {
  const io = await createNodeIo();
  const document = await io.readBinary(glb);
  const nodes = new Map(
    document
      .getRoot()
      .listNodes()
      .map((node) => [node.getName(), node]),
  );
  return (name: string): number[] | undefined => {
    const node = nodes.get(name);
    if (!node?.getMesh()) {
      return undefined;
    }
    const { min, max } = getBounds(node);
    return max.map((value, axis) => (value - min[axis]!) * 1000).toSorted((a, b) => a - b);
  };
};

const expectExtent = (extent: number[] | undefined, size: { x: number; y: number; z: number }, name: string) => {
  expect(extent, `${name} has a body`).toBeDefined();
  const expected = [size.x, size.y, size.z].toSorted((a, b) => a - b);
  for (const [axis, value] of expected.entries()) {
    expect(extent![axis], `${name} axis ${axis}`).toBeCloseTo(value, 2);
  }
};

const modelIssues = (issues: readonly KernelIssue[]) =>
  issues.filter((issue) => isRecordObject(issue.details) && issue.details['kind'] === 'model-placeholder');

const exportText = async (session: Session, format: 'json'): Promise<string> => {
  const result = await session.document.export(format);
  if (!result.success) {
    throw new Error(result.issues.map(({ message }) => message).join('; '));
  }
  return new TextDecoder().decode(result.files[0].bytes);
};

/** A chip with an inline two-pad footprint and the given `cadModel` expression. */
const chip = (name: string, cadModel: string, x: number) => `
  <chip
    name="${name}"
    pcbX={${x}}
    cadModel={${cadModel}}
    footprint={
      <footprint>
        <smtpad portHints={['pin1']} shape="rect" width="0.6mm" height="0.8mm" pcbX={-1} pcbY={0} />
        <smtpad portHints={['pin2']} shape="rect" width="0.6mm" height="0.8mm" pcbX={1} pcbY={0} />
      </footprint>
    }
  />`;

const sizes = {
  glb: { x: 1.2, y: 0.4, z: 0.9 },
  gltf: { x: 1.4, y: 0.5, z: 0.7 },
  // eslint-disable-next-line id-denylist -- OBJ file format identifier
  obj: { x: 1.6, y: 0.6, z: 0.8 },
  stl: { x: 1.1, y: 0.3, z: 0.95 },
  step: { x: 1.3, y: 0.45, z: 0.85 },
  relative: { x: 1.5, y: 0.35, z: 0.65 },
  root: { x: 1.25, y: 0.55, z: 0.75 },
} as const;

const modelFiles = {
  'models/part.glb': boxGlb(sizes.glb),
  'models/part.gltf': boxGltf(sizes.gltf),
  'models/part.obj': boxObject(sizes.obj),
  'models/part.stl': boxStl(sizes.stl),
  'models/part.stp': boxStep(sizes.step),
  'models/relative.obj': boxObject(sizes.relative),
  'models/root.step': boxStep(sizes.root),
};

/** One part per form: five static asset imports, a relative string and a root-relative string. */
const formsBoard = `
  import glb from './models/part.glb';
  import gltf from './models/part.gltf';
  import obj from './models/part.obj';
  import stl from './models/part.stl';
  import step from './models/part.stp';

  export default () => (
    <board width="60mm" height="12mm">
      ${chip('M_GLB', 'glb', -24)}
      ${chip('M_GLTF', '{ gltfUrl: gltf }', -16)}
      ${chip('M_OBJ', '{ objUrl: obj }', -8)}
      ${chip('M_STL', '<cadmodel modelUrl={stl} />', 0)}
      ${chip('M_STEP', '{ stepUrl: step }', 8)}
      ${chip('M_RELATIVE', '"./models/relative.obj"', 16)}
      ${chip('M_ROOT', "{ stepUrl: '/models/root.step' }", 24)}
    </board>
  );
`;

const formParts = [
  ['M_GLB', sizes.glb],
  ['M_GLTF', sizes.gltf],
  ['M_OBJ', sizes.obj],
  ['M_STL', sizes.stl],
  ['M_STEP', sizes.step],
  ['M_RELATIVE', sizes.relative],
  ['M_ROOT', sizes.root],
] as const;

beforeAll(() => {
  vi.stubGlobal('fetch', fetchGuard);
});

afterEach(async () => {
  await Promise.all([...clients].map(async (client) => client.shutdown()));
  clients.clear();
  expect(fetchGuard).not.toHaveBeenCalled();
  expect(globalThis.fetch).toBe(fetchGuard);
});

afterAll(() => {
  vi.unstubAllGlobals();
});

describe('project-file models', () => {
  it('renders every import form, a relative and a root-relative model from the project filesystem', async () => {
    const session = open({ 'main.tsx': formsBoard, ...modelFiles });

    const rendering = await rendered(session);
    const extentOf = await extentsOf(glbOf(rendering));

    expect(modelIssues(rendering.issues)).toEqual([]);
    for (const [name, size] of formParts) {
      expectExtent(extentOf(name), size, name);
    }
  }, 60_000);

  it('keeps project references, never model bytes, in the handle', async () => {
    const session = open({ 'main.tsx': formsBoard, ...modelFiles });
    await rendered(session);

    const circuit = await exportText(session, 'json');

    for (const reference of [
      '/models/part.glb',
      '/models/part.gltf',
      '/models/part.obj',
      '/models/part.stl',
      '/models/part.stp',
      './models/relative.obj',
      '/models/root.step',
    ]) {
      expect(circuit).toContain(`"${reference}"`);
    }
    expect(circuit).not.toContain('data:');
    expect(circuit).not.toContain('ISO-10303-21');
    expect(circuit).not.toContain('facet normal');
    expect(circuit.length).toBeLessThan(400_000);
  }, 60_000);

  it('re-renders when an imported or a string-referenced model file changes', async () => {
    const board = `
      import model from './models/part.obj';
      export default () => (
        <board width="20mm" height="12mm">
          ${chip('M_IMPORTED', '{ objUrl: model }', -4)}
          ${chip('M_STRING', "{ stlUrl: './models/part.stl' }", 4)}
        </board>
      );
    `;
    const session = open({
      'main.tsx': board,
      'models/part.obj': boxObject(sizes.obj),
      'models/part.stl': boxStl(sizes.stl),
    });
    const before = await extentsOf(glbOf(await rendered(session)));
    expectExtent(before('M_IMPORTED'), sizes.obj, 'M_IMPORTED');
    expectExtent(before('M_STRING'), sizes.stl, 'M_STRING');

    const imported = { x: 2.2, y: 0.25, z: 1.05 };
    const encode = (text: string) => new TextEncoder().encode(text);
    await session.document.update({ stage: { 'models/part.obj': encode(boxObject(imported)) } });
    const afterImport = await extentsOf(glbOf(await rendered(session)));
    expectExtent(afterImport('M_IMPORTED'), imported, 'M_IMPORTED');

    const referenced = { x: 0.7, y: 0.2, z: 1.9 };
    await session.document.update({ stage: { 'models/part.stl': encode(boxStl(referenced)) } });
    const afterString = await extentsOf(glbOf(await rendered(session)));
    expectExtent(afterString('M_STRING'), referenced, 'M_STRING');
  }, 60_000);

  it('shows a placeholder for a model string that names no project file, and the model once the file appears', async () => {
    const board = `export default () => (
      <board width="12mm" height="12mm">${chip('M_LATER', "{ objUrl: './models/later.obj' }", 0)}</board>
    );`;
    const session = open({ 'main.tsx': board });

    const missing = await rendered(session);
    expect(modelIssues(missing.issues)).toEqual([
      expect.objectContaining({
        severity: 'warning',
        message: 'M_LATER shows a placeholder body: its 3D model ./models/later.obj is not in the project.',
        details: expect.objectContaining({ reason: 'missing-file', components: ['M_LATER'] }),
      }),
    ]);

    await session.document.update({ stage: { 'models/later.obj': new TextEncoder().encode(boxObject(sizes.obj)) } });
    const arrived = await rendered(session);
    expect(modelIssues(arrived.issues)).toEqual([]);
    expectExtent((await extentsOf(glbOf(arrived)))('M_LATER'), sizes.obj, 'M_LATER');
  }, 60_000);

  it('fails the build at an import of a missing model file, naming its path', async () => {
    const session = open({
      'main.tsx':
        "export const note = 'board';\nimport model from './models/gone.glb';\nexport default () => <board cadModel={model} />;\n",
    });

    const outcome = await session.view.rendering();
    if (outcome.superseded) {
      throw new Error('Test render was superseded');
    }
    expect(outcome.rendering.success).toBe(false);
    expect(outcome.rendering.success ? [] : outcome.rendering.issues).toEqual([
      expect.objectContaining({
        severity: 'error',
        message: expect.stringContaining("'models/gone.glb' is not in the project"),
        location: expect.objectContaining({ fileName: 'main.tsx', startLineNumber: 2 }),
      }),
    ]);
  }, 60_000);
});

describe('project-file footprints', () => {
  type Element = { type: string } & Record<string, unknown>;
  const elementsOf = async (session: Session): Promise<Element[]> =>
    JSON.parse(await exportText(session, 'json')) as Element[];
  const footprintBoard = (footprint: string) => `
    import twoPad from './footprints/two-pad.kicad_mod';
    export default () => (
      <board width="12mm" height="12mm">
        <chip name="U1" footprint={${footprint}} pinLabels={{ pin1: "IN", pin2: "OUT", pin3: "GND" }} pcbX={2} pcbY={1} />
        <resistor name="R1" resistance="1k" footprint="0402" pcbX={-4} pcbY={-3} />
        <trace from=".U1 > .IN" to=".R1 > .pin1" />
      </board>
    );
  `;
  /** The elements of `type` that belong to U1, the part with the project footprint. */
  const ofU1 = (elements: Element[], type: string): Element[] => {
    const component = elements.find((element) => element.type === 'source_component' && element['name'] === 'U1');
    const pcbComponent = elements.find(
      (element) =>
        element.type === 'pcb_component' && element['source_component_id'] === component?.['source_component_id'],
    );
    return elements.filter(
      (element) => element.type === type && element['pcb_component_id'] === pcbComponent?.['pcb_component_id'],
    );
  };

  it.each([
    ['an import', 'twoPad'],
    ['a relative string', '"./footprints/two-pad.kicad_mod"'],
  ])(
    'places the pads of a .kicad_mod footprint given as %s',
    async (_form, footprint) => {
      const session = open({
        'main.tsx': footprintBoard(footprint),
        'footprints/two-pad.kicad_mod': twoPadKicadFootprint,
      });
      await rendered(session);

      const elements = await elementsOf(session);
      expect(ofU1(elements, 'pcb_smtpad').map((pad) => [pad['x'], pad['y']])).toEqual([
        [expect.closeTo(1, 3), expect.closeTo(0.5, 3)],
        [expect.closeTo(3, 3), expect.closeTo(0.5, 3)],
      ]);
      expect(ofU1(elements, 'pcb_plated_hole')).toHaveLength(1);
      expect(elements.filter((element) => element.type === 'pcb_hole')).toHaveLength(1);
      expect(elements.some((element) => element.type === 'external_footprint_load_error')).toBe(false);
      // The trace reaches pin 1, so the footprint's pads are the part's ports.
      expect(elements.filter((element) => element.type === 'pcb_trace').length).toBeGreaterThan(0);
    },
    60_000,
  );

  it('re-evaluates when the footprint file changes', async () => {
    const session = open({
      'main.tsx': footprintBoard('twoPad'),
      'footprints/two-pad.kicad_mod': twoPadKicadFootprint,
    });
    await rendered(session);
    const padOne = async () =>
      ofU1(await elementsOf(session), 'pcb_smtpad').find((pad) =>
        (pad['port_hints'] as unknown[] | undefined)?.includes('1'),
      );
    expect(await padOne()).toMatchObject({ x: expect.closeTo(1, 3) });

    const moved = twoPadKicadFootprint.replace('(at -1 0.5)', '(at -2 0.5)');
    await session.document.update({ stage: { 'footprints/two-pad.kicad_mod': new TextEncoder().encode(moved) } });
    await rendered(session);

    expect(await padOne()).toMatchObject({ x: expect.closeTo(0, 3) });
  }, 60_000);
});
