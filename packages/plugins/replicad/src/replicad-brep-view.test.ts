// @vitest-environment node
/* oxlint-disable typescript/no-unsafe-assignment -- Vitest asymmetric matchers are typed as any. */
/**
 * The Replicad kernel's `brep` view (charter W30): the build's face table, kind `brep-table`, capability `table`.
 *
 * - View order (D24, PA-1 § 6): `brep` is offered, and always after `model`; a drawing-only model does not offer it.
 * - I8: evaluating and rendering the mesh view never runs the extractor; the table is extracted only when the `brep`
 *   view is requested, one extractor call a part, and with compute reuse on an unchanged part is not extracted again.
 * - A13: one `extract` call and four binding calls a part; the table validates strict (closed trim loops, so no broken
 *   loop joint); every component id and selector equals the mesh view's.
 * - B2 (PA-1 question 5): a face the extractor could not write refuses the view with `BREP_FACE_UNSUPPORTED` naming
 *   the first such face, and the mesh view of the same build still renders.
 * - I1: exports are byte-equal whether or not the table was rendered.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { MockInstance } from 'vitest';
import type * as ShapeFunctions from 'replicad/shape-functions';
import { getOC } from 'replicad';
import { createRuntimeClient } from '@taucad/runtime/client';
import { fromMemoryFs } from '@taucad/runtime/filesystem';
import { inProcessTransport } from '@taucad/runtime/transport/in-process';
import { esbuildBundler } from '@taucad/esbuild';
import { defineRuntime } from '@taucad/runtime/worker';
import { asKnownArtifact, tauCadTopologyExtension } from '@taucad/runtime/types';
import { NodeIO } from '@gltf-transform/core';
import { readFaceTable, readParametricArtifact } from '@taucad/brep-table-core';
import { registerTauGltfExtensions } from '@taucad/geometry-core';
import type { TauCadTopologyPayload, TauCadTopologyRoot } from '@taucad/geometry-core';
import { admitMechanism, transformMechanism } from '@taucad/kinematics';
import type { Mechanism } from '@taucad/kinematics';
import { replicadKernel } from '#replicad.kernel.js';

/** Counts extractor calls and, when `patch` is set, rewrites the extractor's `TFN2` buffer. */
const extractor = vi.hoisted(() => ({
  calls: 0,
  patch: undefined as ((bytes: Uint8Array<ArrayBuffer>) => Uint8Array<ArrayBuffer>) | undefined,
}));

vi.mock('replicad/shape-functions', async (importOriginal) => {
  const original = await importOriginal<typeof ShapeFunctions>();
  return {
    ...original,
    extractFaceTableV1Bytes(...arguments_: Parameters<typeof original.extractFaceTableV1Bytes>) {
      extractor.calls++;
      const bytes = original.extractFaceTableV1Bytes(...arguments_);
      return extractor.patch ? extractor.patch(new Uint8Array(bytes)) : bytes;
    },
  };
});

vi.setConfig({ testTimeout: 120_000 });

const sources = {
  'solid.ts': `
    import { makeBaseBox, makeCylinder } from 'replicad';
    // Each test builds its own size: the client keeps renderings, so a shared build would hide a test's own calls.
    export const defaultParams = { size: 20 };
    export default (params: typeof defaultParams) => [
      { name: 'Body', shape: makeBaseBox(params.size, 20, 10).fillet(2), color: '#3080d0' },
      { name: 'Pin', shape: makeCylinder(3, 20, [30, 0, 0]) },
    ];
  `,
  'copies.ts': `
    import { makeCylinder } from 'replicad';
    export const defaultParams = { copies: 3 };
    export default (params: typeof defaultParams) => {
      const cylinder = makeCylinder(10, 20);
      return Array.from({ length: params.copies }, (_, index) => ({
        name: 'Cylinder ' + index,
        shape: cylinder.clone().translateX(index * 30),
      }));
    };
  `,
  'mixed.ts': `
    import { draw, makeSphere } from 'replicad';
    export default () => [
      { name: 'Ball', shape: makeSphere(5) },
      { name: 'Front', shape: draw().hLine(5).vLine(5).close() },
    ];
  `,
  'memo.ts': `
    import { drawRoundedRectangle, makeCylinder } from 'replicad';
    export const defaultParams = { height: 20 };
    export default (params: typeof defaultParams) => [
      { name: 'Plate', shape: drawRoundedRectangle(12, 14, 2).sketchOnPlane().extrude(16) },
      { name: 'Pin', shape: makeCylinder(2, params.height, [20, 0, 0]) },
    ];
  `,
  'refused.ts': `
    import { makeBaseBox } from 'replicad';
    export const defaultParams = { size: 11 };
    export default (params: typeof defaultParams) => ({ name: 'Body', shape: makeBaseBox(params.size, 9, 7) });
  `,
  'materials.ts': `
    import { makeBaseBox } from 'replicad';
    const alpha = (value, mode) => ({
      ...mode,
      pbrMetallicRoughness: { baseColorFactor: [0.5, 0.25, 1, value], roughnessFactor: 0.25, metallicFactor: 0 },
    });
    const materials = [
      alpha(0.5, {}),
      alpha(0.5, { alphaMode: 'OPAQUE' }),
      alpha(0.5, { alphaMode: 'BLEND' }),
      alpha(0.5, { alphaMode: 'MASK' }),
      alpha(0.25, { alphaMode: 'MASK' }),
      alpha(0.25, { alphaMode: 'MASK', alphaCutoff: 0.25 }),
      { name: 'Bare' },
    ];
    export default () =>
      materials.map((material, index) => ({ shape: makeBaseBox(1, 1, 1).translateX(index * 2), material }));
  `,
  // A slide that turns a wheel, authored in metres; the last shape is no part of it.
  'mechanism.ts': `
    import { makeBaseBox } from 'replicad';
    export const defaultParams = { travel: 0.04, wheel: 'Wheel' };
    export default () => ['Rail', 'Slide', 'Wheel', 'Loose'].map((name, index) => ({
      name,
      shape: makeBaseBox(10, 10, 10).translateX(index * 30),
    }));
    export const mechanism = (params: typeof defaultParams) => ({
      schemaVersion: 1,
      units: { length: 'm', angle: 'deg' },
      root: 'rail',
      links: { rail: { shapes: ['Rail'] }, slide: { shapes: ['Slide'] }, wheel: { shapes: [params.wheel] } },
      joints: {
        slide: {
          type: 'prismatic', parent: 'rail', child: 'slide', origin: [0.03, 0, 0], axis: [0, 0, 1],
          limits: { lower: 0, upper: params.travel },
        },
        wheel: { type: 'revolute', parent: 'slide', child: 'wheel', origin: [0.06, 0.002, 0.005], axis: [0, 1, 0] },
      },
      couplings: [{ driver: 'slide', follower: 'wheel', ratio: 9000 }],
    });
  `,
  'drawing.ts': `
    import { draw } from 'replicad';
    export default () => ({ name: 'Front', shape: draw().hLine(5).vLine(5).close() });
  `,
};

/** A client over the Replicad kernel; `compute` turns on reuse (the live tier and the memo). */
const clientFor = (files: Record<string, string>, compute?: 'memory') =>
  createRuntimeClient({
    transport: inProcessTransport({
      runtime: defineRuntime({ kernels: [replicadKernel({ wasm: 'single' })], bundlers: [esbuildBundler()] }),
      fileSystem: fromMemoryFs(files),
      ...(compute ? { compute: { mode: compute } } : {}),
    }),
  });

let client: ReturnType<typeof clientFor>;

beforeAll(() => {
  client = clientFor(sources);
});

afterEach(() => {
  extractor.patch = undefined;
  vi.restoreAllMocks();
});

afterAll(async () => client.shutdown());

type Document = ReturnType<typeof client.open>;

/** Open a source, run `operation` on the document, and close it. */
const withDocument = async <T>(
  path: keyof typeof sources,
  operation: (document: Document) => Promise<T>,
  parameters?: Record<string, unknown>,
): Promise<T> => {
  const document = client.open({ source: { path }, watch: false, ...(parameters ? { parameters } : {}) });
  try {
    return await operation(document);
  } finally {
    document.close();
  }
};

/** The offered view ids of a successful evaluation. */
const offeredViews = async (document: Document): Promise<string[]> => {
  const evaluated = await document.evaluation();
  if (evaluated.superseded || !evaluated.evaluation.success) {
    throw new Error(`Expected a successful evaluation: ${JSON.stringify(evaluated)}`);
  }
  return evaluated.evaluation.views.map(({ id }) => id);
};

/** Render one view and return its rendering, failed or not. */
const renderView = async (
  document: Document,
  id: Parameters<Document['view']>[0],
  options?: Record<string, unknown>,
) => {
  const view = document.view(id, options ? { options } : undefined);
  try {
    const outcome = await view.rendering();
    if (outcome.superseded) {
      throw new Error('Rendering was superseded');
    }
    return outcome.rendering;
  } finally {
    view.close();
  }
};

/** Render the `brep` view and return its table bytes. */
const tableOf = async (document: Document, options?: Record<string, unknown>): Promise<Uint8Array<ArrayBuffer>> => {
  const rendering = await renderView(document, 'brep', options);
  if (!rendering.success) {
    throw new Error(`Expected a table: ${JSON.stringify(rendering.issues)}`);
  }
  const known = asKnownArtifact(rendering.artifact);
  if (known?.mimeType !== 'model/vnd.tau.brep-table') {
    throw new Error(`Expected a brep-table artifact, not ${rendering.artifact.mimeType}`);
  }
  return known.content;
};

/** Render the `model` view with topology and return its GLB bytes. */
const glbOf = async (document: Document): Promise<Uint8Array<ArrayBuffer>> => {
  const view = document.view('model', { content: { includeTopology: true } });
  try {
    const outcome = await view.rendering();
    if (outcome.superseded || !outcome.rendering.success) {
      throw new Error(`Expected a mesh: ${JSON.stringify(outcome)}`);
    }
    return new Uint8Array(outcome.rendering.artifact.content as Uint8Array<ArrayBuffer>);
  } finally {
    view.close();
  }
};

/** The mesh view's components (id, selector), node by node, from a GLB's node extras. */
const meshComponents = (glb: Uint8Array<ArrayBuffer>): Array<{ id: string; selector: string }> => {
  const view = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
  const json = JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + view.getUint32(12, true)))) as {
    nodes: Array<{ extras?: { tauComponentId?: string; tauComponentSelector?: string } }>;
  };
  return json.nodes.map(({ extras }) => ({
    id: extras?.tauComponentId ?? '',
    selector: extras?.tauComponentSelector ?? '',
  }));
};

/** The mechanism of a GLB's `TAU_cad_topology`. */
const meshMechanism = async (glb: Uint8Array<ArrayBuffer>): Promise<Mechanism | undefined> => {
  const read = await registerTauGltfExtensions(new NodeIO()).readBinary(glb);
  const payload = read.getRoot().getExtension<TauCadTopologyRoot>(tauCadTopologyExtension)!.getPayload();
  return (payload as unknown as TauCadTopologyPayload).mechanism;
};

/** Numbers to a millionth of a unit, as the two views round on their own ways to one frame. */
const roundedNumbers = (value: unknown): unknown =>
  JSON.parse(
    JSON.stringify(value, (_, entry: unknown) =>
      typeof entry === 'number' ? Math.round(entry * 1e6) / 1e6 + 0 : entry,
    ),
  );

describe('Replicad brep view mechanism (W42)', () => {
  it.each([false, true])('carries the mesh view mechanism in the table frame, parametric %s', async (parametric) => {
    await withDocument('mechanism.ts', async (document) => {
      const bytes = new Uint8Array(await tableOf(document, { parametric }));
      const artifact = readParametricArtifact(bytes);
      const read = artifact.ok ? { ok: artifact.ok, value: artifact.value.table } : readFaceTable(bytes);
      if (!read.ok) {
        expect.fail(read.issues[0].message);
      }
      expect(artifact.ok).toBe(parametric);
      const { mechanism } = read.value.header;
      const admitted = admitMechanism(mechanism?.value);
      if (admitted.status !== 'admitted') {
        expect.fail(JSON.stringify(admitted.issues));
      }
      expect(admitted.mechanism.units.length).toBe('mm');
      expect(admitted.mechanism.joints['wheel']?.origin).toEqual([60, 2, 5]);
      const inGlb = transformMechanism({
        mechanism: admitted.mechanism,
        units: { length: 'm', angle: 'deg' },
        matrix: [1, 0, 0, 0, 0, 0, -1, 0, 0, 1, 0, 0, 0, 0, 0, 1],
      });
      expect(roundedNumbers(inGlb)).toEqual(
        roundedNumbers({ status: 'transformed', mechanism: await meshMechanism(await glbOf(document)) }),
      );
    });
  });

  it('gives a changed mechanism another ref, and the same one the same', async () => {
    const refOf = async (travel: number): Promise<string | undefined> =>
      withDocument(
        'mechanism.ts',
        async (document) => {
          const read = readFaceTable(new Uint8Array(await tableOf(document)));
          return read.ok ? read.value.header.mechanism?.ref : undefined;
        },
        { travel },
      );
    const first = await refOf(0.05);
    expect(first).toMatch(/^sha256:/v);
    expect(await refOf(0.05)).toBe(first);
    expect(await refOf(0.06)).not.toBe(first);
  });

  it('leaves out a mechanism that names no shape, and reports what the mesh view reports', async () => {
    await withDocument(
      'mechanism.ts',
      async (document) => {
        const [table, mesh] = [await renderView(document, 'brep'), await renderView(document, 'model')];
        expect(table.success).toBe(true);
        expect(table.issues).toHaveLength(1);
        expect(table.issues).toEqual(mesh.issues);
        const read = readFaceTable(new Uint8Array(await tableOf(document)));
        expect(read.ok && read.value.header.mechanism).toBeUndefined();
      },
      { wheel: 'Missing' },
    );
  });
});

describe('Replicad brep view offers (D24)', () => {
  it('lists brep after model for a 3D model, and never first', async () => {
    const views = await withDocument('solid.ts', offeredViews);
    expect(views).toEqual(['model', 'brep']);
    expect(views.indexOf('brep')).toBeGreaterThan(views.indexOf('model'));
  });

  it('lists brep after model and drawing for a mixed model', async () => {
    const views = await withDocument('mixed.ts', offeredViews);
    expect(views).toEqual(['model', 'drawing', 'brep']);
    expect(views.indexOf('brep')).toBeGreaterThan(views.indexOf('model'));
  });

  it('does not offer brep for a drawing-only model', async () => {
    expect(await withDocument('drawing.ts', offeredViews)).toEqual(['drawing']);
  });

  it('keeps the mesh as the default view', async () => {
    await withDocument('solid.ts', async (document) => {
      const view = document.view();
      try {
        const outcome = await view.rendering();
        if (outcome.superseded || !outcome.rendering.success) {
          throw new Error('Expected the default rendering');
        }
        expect(outcome.rendering.view).toBe('model');
        expect(outcome.rendering.artifact.mimeType).toBe('model/gltf-binary');
      } finally {
        view.close();
      }
    });
  });
});

describe('Replicad brep view extraction', () => {
  it('runs no extractor for an evaluation and a mesh render (I8)', async () => {
    extractor.calls = 0;
    await withDocument(
      'solid.ts',
      async (document) => {
        await offeredViews(document);
        await glbOf(document);
      },
      { size: 22 },
    );
    expect(extractor.calls).toBe(0);
  });

  it('writes a strict table with one part per shape, the mesh view ids and one extractor call a part (A13)', async () => {
    type Bindings = Record<string, Record<string, (...arguments_: unknown[]) => unknown>>;
    await withDocument(
      'solid.ts',
      async (document) => {
        // The mesh render loads OpenCascade, so the bindings exist whichever test runs first.
        const glb = await glbOf(document);
        const oc = getOC() as unknown as Record<string, Record<string, unknown> & { prototype: Bindings[string] }>;
        const extract: MockInstance = vi.spyOn(oc['ReplicadFaceTableExtractor']! as Bindings[string], 'extract');
        const data = oc['ReplicadFaceTableData']!.prototype;
        const members = ['getBytesPtr', 'getBytesSize', 'delete'].map((name) => vi.spyOn(data, name));
        extractor.calls = 0;
        const table = await tableOf(document);
        expect(extractor.calls).toBe(2);
        expect(extract).toHaveBeenCalledTimes(2);
        // A13: four binding calls a part (extract, the buffer's pointer and size, delete), whatever the face count.
        const calls = extract.mock.calls.length + members.reduce((total, spy) => total + spy.mock.calls.length, 0);
        expect(calls).toBe(4 * 2);

        const read = readFaceTable(new Uint8Array(table), { strict: true });
        if (!read.ok) {
          expect.fail(read.issues.map((issue) => `${issue.code} ${issue.message}`).join('; '));
        }
        const { header } = read.value;
        expect(header.build.kernel).toBe('replicad');
        expect(header.parts.map(({ name }) => name)).toEqual(['Body', 'Pin']);
        expect(header.ids.complete).toBe(true);
        // Picks name the same component on the table and on the mesh.
        expect(header.parts.map(({ componentId, selector }) => ({ componentId, selector }))).toEqual(
          meshComponents(glb).map(({ id, selector }) => ({ componentId: id, selector })),
        );
        // The filleted box has 26 faces, the cylinder 3.
        expect(read.value.words(0, 'faces').length / 16).toBe(26);
        expect(read.value.words(1, 'faces').length / 16).toBe(3);
      },
      { size: 21 },
    );
  });

  it('extracts a kept part once with compute reuse on, and gives the same bytes', async () => {
    const reuse = clientFor({ 'memo.ts': sources['memo.ts'] }, 'memory');
    const spans: Array<Readonly<Record<string, unknown>> | undefined> = [];
    reuse.on('telemetry', (batch) => {
      spans.push(
        ...batch.entries.filter(({ name }) => name === 'replicad.render-face-table').map(({ detail }) => detail),
      );
    });
    const open = async <T>(height: number, operation: (document: Document) => Promise<T>): Promise<T> => {
      const document = reuse.open({ source: { path: 'memo.ts' }, parameters: { height }, watch: false });
      try {
        return await operation(document);
      } finally {
        document.close();
      }
    };
    try {
      await open(20, async (document) => {
        extractor.calls = 0;
        const first = await tableOf(document);
        expect(extractor.calls).toBe(2);
        // Another tolerance is another table: every part is extracted again.
        const coarse = await tableOf(document, { tessellation: { linearTolerance: 0.5, angularTolerance: 20 } });
        expect(extractor.calls).toBe(4);
        expect(Buffer.from(coarse).equals(Buffer.from(first))).toBe(false);
      });
      // Another build: its shapes are new, so both parts are extracted (the mesh memo meshes both too).
      await open(25, async (document) => {
        extractor.calls = 0;
        const read = readFaceTable(new Uint8Array(await tableOf(document)), { strict: true });
        expect(read.ok ? read.value.header.parts.length : 0).toBe(2);
        expect(extractor.calls).toBe(2);
      });
      // Back to the first build's values: the live tier's scene revisit hands back the same shapes, both parts are
      // kept, nothing is extracted, and the bytes are the same.
      const [first, again] = await open(20, async (document) => {
        extractor.calls = 0;
        const bytes = await tableOf(document);
        expect(extractor.calls).toBe(0);
        return [bytes, await tableOf(document)] as const;
      });
      expect(Buffer.from(again).equals(Buffer.from(first))).toBe(true);
      await new Promise((resolve) => {
        setTimeout(resolve, 50);
      });
      expect(spans.at(-1)).toMatchObject({ tableMisses: 0 });
    } finally {
      await reuse.shutdown();
    }
  });

  it.each([
    ['no-record', 1, 'has no face table record'],
    ['trim-dropped', 2, 'has an incomplete trim loop'],
    ['wire-dropped', 3, 'has lost a trim loop'],
  ])('refuses a %s face with BREP_FACE_UNSUPPORTED, and keeps the mesh view (B2)', async (cause, code, reason) => {
    // Mark face 1 of every part with the cause (faceInfo bits 8 to 11) and set the fatal count (header word 52).
    extractor.patch = (bytes) => {
      const copy = new Uint8Array(bytes);
      const view = new DataView(copy.buffer);
      const faceInfoOffset = view.getUint32(53 * 4, true);
      // Face 1 (a plane, cause 0) gains the cause in bits 8 to 11.
      view.setUint32(faceInfoOffset + 4, view.getUint32(faceInfoOffset + 4, true) + code * 0x1_00, true);
      view.setUint32(52 * 4, 1, true);
      return copy;
    };
    // Its own size a case: the client keeps renderings.
    const operation = async (document: Document): Promise<void> => {
      const rendering = await renderView(document, 'brep');
      expect(rendering.success).toBe(false);
      expect(rendering.issues).toEqual([
        expect.objectContaining({
          code: 'BREP_FACE_UNSUPPORTED',
          message: expect.stringContaining(`Face 1 (plane) of 'Body' ${reason} (${cause});`),
          details: expect.objectContaining({ producer: 'replicad', part: 0, face: 1, cause }),
        }),
      ]);
      extractor.patch = undefined;
      const glb = await glbOf(document);
      expect(glb.byteLength).toBeGreaterThan(0);
    };
    await withDocument('refused.ts', operation, { size: 20 + code });
  });

  it('writes the opacity glTF gives an authored material, by its alphaMode', async () => {
    const read = readFaceTable(await withDocument('materials.ts', async (document) => tableOf(document)));
    if (!read.ok) {
      throw new Error(read.issues.map(({ code }) => code).join(', '));
    }
    const floats = read.value.floats(-1, 'materials');
    const words = read.value.words(-1, 'materials');
    // A record is 8 words: colour, opacity, roughness, metallic, flags (bit 0: authored).
    const records = Array.from({ length: words.length / 8 }, (_, index) => ({
      factors: [...floats.subarray(index * 8, index * 8 + 6)],
      flags: words[index * 8 + 6],
    }));
    const authored = (opacity: number) => ({ factors: [0.5, 0.25, 1, opacity, 0.25, 0], flags: 1 });
    expect(records).toEqual([
      authored(1),
      authored(1),
      authored(0.5),
      authored(1),
      authored(0),
      authored(1),
      // Without `pbrMetallicRoughness`: glTF's defaults, still authored.
      { factors: [1, 1, 1, 1, 1, 1], flags: 1 },
    ]);
  });

  it('refuses a buffer the decoder refuses with BREP_TABLE_INVALID and the first code', async () => {
    extractor.patch = (bytes) => {
      const copy = new Uint8Array(bytes);
      // A reserved header word that must be 0.
      new DataView(copy.buffer).setUint32(55 * 4, 7, true);
      return copy;
    };
    await withDocument(
      'refused.ts',
      async (document) => {
        const rendering = await renderView(document, 'brep');
        expect(rendering.success).toBe(false);
        expect(rendering.issues).toEqual([
          expect.objectContaining({
            code: 'BREP_TABLE_INVALID',
            details: expect.objectContaining({ producer: 'replicad', detail: expect.stringMatching(/^TFN2_/) }),
          }),
        ]);
      },
      { size: 13 },
    );
  });

  it('exports the same bytes whether or not the table was rendered (I1)', async () => {
    const exportAll = async (document: Document) => {
      const bytes: Record<string, string> = {};
      for (const format of ['glb', 'stl', 'step'] as const) {
        // oxlint-disable-next-line eslint/no-await-in-loop -- one export at a time, as a user asks for them.
        const exported = await document.export(format);
        if (!exported.success) {
          throw new Error(`Export ${format} failed`);
        }
        bytes[format] = Buffer.concat(exported.files.map((file) => Buffer.from(file.bytes))).toString('base64');
      }
      return bytes;
    };
    const before = await withDocument('solid.ts', exportAll, { size: 23 });
    const after = await withDocument(
      'solid.ts',
      async (document) => {
        await tableOf(document);
        return exportAll(document);
      },
      { size: 23 },
    );
    // STEP carries a timestamp in its header; compare it without the FILE_NAME line.
    const stable = (value: Record<string, string>) => ({
      ...value,
      step: Buffer.from(value['step']!, 'base64')
        .toString('utf8')
        .replace(/FILE_NAME\([^;]*;/su, '')
        // The writer numbers assembly occurrences across the process, so a later export has later ids.
        .replaceAll(/NEXT_ASSEMBLY_USAGE_OCCURRENCE\('\d+'/gu, "NEXT_ASSEMBLY_USAGE_OCCURRENCE('n'"),
    });
    expect(stable(after)).toEqual(stable(before));
  });
});
