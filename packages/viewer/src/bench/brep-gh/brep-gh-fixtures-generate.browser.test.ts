/**
 * Hardware bench kit (W20): the fixture generator. One kernel build of each ladder rung at its default parameters
 * (and S10's 7,597-face STEP file), then from that one build the face table (the Replicad fork's native extractor and
 * `encodeFaceTable`, table format `TFT0` version 0) and Tau's mesh-path GLB (`renderTessellated` at `high`, then
 * `convertReplicadGeometriesToGltf` with `TAU_cad_topology`), so that face and edge ids agree between the two.
 *
 * Gated and operator-run only: `pnpm nx run viewer:bench:brep-gh:fixtures` with `BREP_GH_REPLICAD` set to a Replicad
 * fork checkout whose `replicad-opencascadejs` build carries `ReplicadFaceTableExtractor` (fork commit 7e6ab83 or
 * later). It writes gzipped files and `manifest.fixtures.json` to `out/artifacts/brep-gh-fixtures/` (or
 * `BREP_GH_FIXTURES_OUT`); copying them over `fixtures/` is a reviewed change. `BREP_GH_GENERATE_ONLY` narrows the
 * rungs. The `.browser.test.ts` suffix keeps this Node test, like every bench module, out of the viewer's unit run,
 * its build and the shader inventory; no CI lane runs it. L10 (`bench-vise`) stays out of the committed set (size).
 *
 * After W24 the fixtures are regenerated in table format version 1 from the fork's release, and this generator takes
 * the extractor from the released `replicad` package instead of a checkout.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';

/** The ladder rungs the bench reads (charter: the ladder), without L10. */
const ladder = [
  { rung: 'L1', id: 'hollow-box' },
  { rung: 'L2', id: 't-slot-rail' },
  { rung: 'L3', id: 'ibeam' },
  { rung: 'L4', id: 'lego' },
  { rung: 'L5', id: 'gridfinity-box' },
  { rung: 'L6', id: 'drinking-glass' },
  { rung: 'L7', id: 'bottle' },
  { rung: 'L8', id: 'wavy-vase' },
  { rung: 'L9', id: 'helical-gear' },
  { rung: 'L11', id: 'spur-gearbox' },
  { rung: 'L11', id: 'six-axis-arm' },
  { rung: 'L12', id: 'heat-exchanger' },
  { rung: 'L12', id: 'v8-engine' },
] as const;

const stepFixture = {
  rung: 'S10',
  id: 'step-planetary-gearbox',
  file: 'apps/desktop-e2e/fixtures/planetary-gearbox-cad.step',
} as const;

const repoRoot = resolve(import.meta.dirname, '../../../../..');

/** A shape as the Replicad plugin's render path carries it. */
type RenderShape = { shape: { wrapped: unknown; mesh?: unknown }; name?: string; color?: unknown };

/** The parts of a rendered geometry the generator reads. */
type RenderedGeometry = {
  format: string;
  faces: { faceGroups: Array<{ faceId: number }> };
  edges: { edgeGroups: Array<{ edgeId: number }> };
};

/** The Replicad plugin's render path (`packages/plugins/replicad/src/utils`). */
type RenderPath = {
  normalizeRenderShapes: (value: unknown) => RenderShape[];
  renderTessellated: (
    shapes: RenderShape[],
    options: Record<string, unknown>,
  ) => {
    geometries: RenderedGeometry[];
    tessellation: { linearTolerance: number; angularTolerance: number; triangles: number };
  };
  convertReplicadGeometriesToGltf: (options: {
    geometries: RenderedGeometry[];
    format: 'glb';
    includeTauTopology: boolean;
  }) => Uint8Array<ArrayBuffer>;
};

/** The fork's face-table module (`packages/replicad/src/shapeFunctions/faceTable.ts`). */
type FaceTableModule = {
  hasFaceTableExtractor: () => boolean;
  extractFaceTablePart: (
    shape: unknown,
    options: { tolerance: number; angularTolerance: number; partIndex: number },
  ) => { faceCount: number; faceIds: Int32Array; edgeIds: Int32Array };
  encodeFaceTable: (input: {
    build: { source: string };
    parts: Array<{ name?: string; colour: [number, number, number]; table: unknown }>;
  }) => Uint8Array<ArrayBuffer>;
};

/** The parts of `replicad` the generator calls. */
/* eslint-disable @typescript-eslint/naming-convention -- replicad's own export names. */
type Replicad = {
  setOC: (oc: unknown) => void;
  importSTEP: (blob: Blob) => Promise<unknown>;
};
/* eslint-enable @typescript-eslint/naming-convention -- back to the default rule. */

/** An example's module: its default export builds the model. */
type ExampleModule = { default: (parameters: unknown) => unknown; defaultParams?: Record<string, unknown> };

const sha256 = (bytes: Uint8Array<ArrayBuffer>): string => createHash('sha256').update(bytes).digest('hex');

const linear = (channel: number): number => (channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4);

/** A part's colour (linear RGB) from its `#rrggbb` or `#rgb` colour, or the default grey. */
const colourOf = (hex: unknown): [number, number, number] => {
  if (typeof hex !== 'string' || !hex.startsWith('#')) {
    return [0.6, 0.6, 0.62];
  }
  const digits = hex.length === 4 ? Array.from(hex.slice(1), (digit) => `${digit}${digit}`).join('') : hex.slice(1, 7);
  return [0, 2, 4].map((offset) => linear(Number.parseInt(digits.slice(offset, offset + 2), 16) / 255)) as [
    number,
    number,
    number,
  ];
};

const load = async <T>(path: string): Promise<T> => (await import(/* @vite-ignore */ path)) as T;

describe.runIf(process.env['BREP_GH_GENERATE'] === '1')('BRep hardware bench fixtures', () => {
  it('should rebuild the tables and GLBs from one kernel build each', { timeout: 60 * 60 * 1000 }, async () => {
    const fork = process.env['BREP_GH_REPLICAD'];
    if (!fork || !existsSync(join(fork, 'packages/replicad/src/shapeFunctions/faceTable.ts'))) {
      throw new Error('Set BREP_GH_REPLICAD to a Replicad fork checkout with the native face-table extractor');
    }
    const outDirectory = resolve(
      process.env['BREP_GH_FIXTURES_OUT'] ?? join(repoRoot, 'out/artifacts/brep-gh-fixtures'),
    );
    const only = process.env['BREP_GH_GENERATE_ONLY']?.split(',');
    mkdirSync(outDirectory, { recursive: true });

    // `replicad` is Tau's (the alias in brep-gh-fixtures.vitest.config.ts); the fork supplies the WASM build with the
    // extractor and the face-table module, which reads OpenCascade from the fork's own `oclib`.
    const replicad = await load<Replicad>('replicad');
    const occt = await load<{ occtExplicitTessellationDefaults: { preview: unknown } }>(
      join(repoRoot, 'packages/core/occt/src/index.ts'),
    );
    const render = {
      ...(await load<Pick<RenderPath, 'normalizeRenderShapes' | 'renderTessellated'>>(
        join(repoRoot, 'packages/plugins/replicad/src/utils/render-output.ts'),
      )),
      ...(await load<Pick<RenderPath, 'convertReplicadGeometriesToGltf'>>(
        join(repoRoot, 'packages/plugins/replicad/src/utils/replicad-to-gltf.ts'),
      )),
    };
    // eslint-disable-next-line @typescript-eslint/naming-convention -- the fork's own export name.
    const forkOc = await load<{ setOC: (oc: unknown) => void }>(join(fork, 'packages/replicad/src/oclib.ts'));
    const faceTable = await load<FaceTableModule>(join(fork, 'packages/replicad/src/shapeFunctions/faceTable.ts'));
    const factory = await load<{ default: (options: Record<string, unknown>) => Promise<unknown> }>(
      join(fork, 'packages/replicad-opencascadejs/dist/replicad_single.js'),
    );
    const oc = await factory.default({});
    replicad.setOC(oc);
    forkOc.setOC(oc);
    expect(faceTable.hasFaceTableExtractor()).toBe(true);

    const rows: Array<Record<string, unknown>> = [];
    const emit = (
      meta: { id: string; rung: string; source: string; parameters: string },
      shapes: RenderShape[],
    ): void => {
      const rendered = render.renderTessellated(shapes, {
        request: { tessellation: 'high', explicitDefaults: occt.occtExplicitTessellationDefaults.preview },
        collectBrepEdges: true,
        openCascade: oc,
      });
      const geometries = rendered.geometries.filter((geometry) => geometry.format === 'replicad');
      const glb = render.convertReplicadGeometriesToGltf({ geometries, format: 'glb', includeTauTopology: true });
      const { linearTolerance, angularTolerance, triangles } = rendered.tessellation;
      const parts = shapes.map((shape, partIndex) => ({
        name: shape.name,
        colour: colourOf(shape.color),
        table: faceTable.extractFaceTablePart(shape.shape.wrapped, {
          tolerance: linearTolerance,
          angularTolerance: (angularTolerance * Math.PI) / 180,
          partIndex,
        }),
      }));
      const table = faceTable.encodeFaceTable({ build: { source: meta.id }, parts });
      // One build: the table's face and edge ids are the mesh's, part by part and in order.
      const idsEqual = (kind: 'faces' | 'edges'): boolean =>
        parts.every((part, index) => {
          const tableIds = [...(kind === 'faces' ? part.table.faceIds : part.table.edgeIds)];
          const meshIds =
            kind === 'faces'
              ? (geometries[index]?.faces.faceGroups.map((group) => group.faceId) ?? [])
              : (geometries[index]?.edges.edgeGroups.map((group) => group.edgeId) ?? []);
          return tableIds.length === meshIds.length && tableIds.every((id, ordinal) => id === meshIds[ordinal]);
        });
      const tableGzip = gzipSync(table, { level: 9 });
      const glbGzip = gzipSync(glb, { level: 9 });
      writeFileSync(join(outDirectory, `${meta.id}.table.bin.gz`), tableGzip);
      writeFileSync(join(outDirectory, `${meta.id}.glb.gz`), glbGzip);
      const row = {
        ...meta,
        parts: shapes.length,
        faces: parts.reduce((sum, part) => sum + part.table.faceCount, 0),
        tolerance: { linear: linearTolerance, angularDegrees: angularTolerance },
        table: {
          file: `${meta.id}.table.bin.gz`,
          bytes: table.byteLength,
          gzipBytes: tableGzip.byteLength,
          sha256: sha256(table),
        },
        glb: {
          file: `${meta.id}.glb.gz`,
          bytes: glb.byteLength,
          gzipBytes: glbGzip.byteLength,
          sha256: sha256(glb),
          triangles,
        },
        faceIdsEqualMesh: idsEqual('faces'),
        edgeIdsEqualMesh: idsEqual('edges'),
      };
      expect(row.faceIdsEqualMesh, `${meta.id}: face ids`).toBe(true);
      rows.push(row);
      console.info(`[brep-gh-fixtures] ${meta.id}: ${row.faces} faces, table ${row.table.sha256.slice(0, 12)}`);
    };

    for (const { rung, id } of ladder.filter((entry) => !only || only.includes(entry.id))) {
      // oxlint-disable-next-line no-await-in-loop -- one model's OCCT memory at a time.
      const example = await load<ExampleModule>(
        join(repoRoot, 'libs/tau-examples/src/kernels/replicad', id, 'main.ts'),
      );
      const shapes = render
        .normalizeRenderShapes(example.default(structuredClone(example.defaultParams ?? {})))
        .filter((shape) => typeof shape.shape.mesh === 'function');
      emit({ id, rung, source: `libs/tau-examples/src/kernels/replicad/${id}`, parameters: 'defaults' }, shapes);
    }
    if (!only || only.includes(stepFixture.id)) {
      const shape = await replicad.importSTEP(new Blob([readFileSync(join(repoRoot, stepFixture.file))]));
      const shapes = render.normalizeRenderShapes([{ shape, name: 'planetary-gearbox' }]);
      emit({ id: stepFixture.id, rung: stepFixture.rung, source: stepFixture.file, parameters: 'n/a' }, shapes);
    }
    writeFileSync(join(outDirectory, 'manifest.fixtures.json'), `${JSON.stringify(rows, undefined, 2)}\n`);
  });
});
