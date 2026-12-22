/**
 * Hardware bench kit (W20): the fixture generator. One kernel build of each ladder rung at its default parameters
 * (and S10's 7,597-face STEP file), then from that one build the face table and Tau's mesh-path GLB
 * (`renderTessellated` at `high`, then `convertReplicadGeometriesToGltf` with `TAU_cad_topology`), so that face and
 * edge ids agree between the two.
 *
 * The table comes from the released extractor of Tau's own `replicad` (`@taulabs/replicad`, fork release 1:
 * `extractFaceTablePart` and `encodeFaceTable` write `TFT0`), mapped to version 1 records by
 * `brep-gh-tft0-reencode.browser.test.ts` (the contract's § 15 fixture re-encode) and written by
 * `@taucad/brep-table-core`'s `writeFaceTable`, which derives the boxes, decides `ids.complete` from the ids and
 * validates the table strictly (V1 to V15) before it is returned. What `TFT0` does not carry comes from the same
 * build: `closed` from the kernel (`BRep_Tool::IsClosed`), the component ids from the GLB's part nodes, the edge
 * deflection from the mesh's tolerance and the mesh's face and edge ids.
 *
 * Gated and operator-run only: `pnpm nx run viewer:bench:brep-gh:fixtures` writes gzipped files and
 * `manifest.fixtures.json` to `out/artifacts/brep-gh-fixtures/` (or `BREP_GH_FIXTURES_OUT`); copying them over
 * `fixtures/` is a reviewed change. `BREP_GH_GENERATE_ONLY` narrows the rungs. The `.browser.test.ts` suffix keeps this
 * Node test, like every bench module, out of the viewer's unit run, its build and the shader inventory; no CI lane
 * runs it. L10 (`bench-vise`) stays out of the committed set (size). Once the fork's extractor writes version 1 itself
 * (release 2, W27), the re-encode step is dropped.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { faceTableFormat, readFaceTable } from '@taucad/brep-table-core';
import { writeFromTft0 } from '#bench/brep-gh/brep-gh-tft0-reencode.browser.test.js';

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

/** The released face-table functions (`replicad/shape-functions`). */
type FaceTableModule = {
  hasFaceTableExtractor: () => boolean;
  extractFaceTablePart: (
    shape: unknown,
    options: { tolerance: number; angularTolerance: number; partIndex: number },
  ) => { faceCount: number; faceIds: Int32Array; edgeIds: Int32Array };
  encodeFaceTable: (input: {
    build: Record<string, unknown>;
    parts: Array<{ name?: string; colour: [number, number, number]; table: unknown }>;
  }) => Uint8Array<ArrayBuffer>;
};

/** The GLB's JSON chunk: the part nodes' component ids and the triangle index accessors. */
type GltfJson = {
  nodes?: Array<{ extras?: Record<string, unknown> }>;
  meshes?: Array<{ primitives: Array<{ mode?: number; indices?: number }> }>;
  accessors?: Array<{ count: number }>;
};

const gltfJsonOf = (glb: Uint8Array<ArrayBuffer>): GltfJson => {
  const view = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
  const length = view.getUint32(12, true);
  return JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + length))) as GltfJson;
};

/** The parts of `replicad` the generator calls. */
/* eslint-disable @typescript-eslint/naming-convention -- replicad's own export names. */
type Replicad = {
  setOC: (oc: unknown) => void;
  getOC: () => { BRep_Tool: { IsClosed: (shape: unknown) => boolean } };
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
    const outDirectory = resolve(
      process.env['BREP_GH_FIXTURES_OUT'] ?? join(repoRoot, 'out/artifacts/brep-gh-fixtures'),
    );
    const only = process.env['BREP_GH_GENERATE_ONLY']?.split(',');
    mkdirSync(outDirectory, { recursive: true });

    // `replicad` and its OpenCascade build are the Replicad plugin's (the alias in brep-gh-fixtures.vitest.config.ts):
    // the released fork carries the native extractor in `replicad-opencascadejs` and its functions in
    // `replicad/shape-functions`.
    const fromPlugin = createRequire(join(repoRoot, 'packages/plugins/replicad/package.json'));
    const replicad = await load<Replicad>('replicad');
    // The ES module next to the one the alias names (a `require` resolution would load the CommonJS copy, whose
    // OpenCascade instance is not the one `setOC` sets).
    const replicadRoot = dirname(fromPlugin.resolve('replicad')).replace(/\/dist$/u, '');
    const faceTable = await load<FaceTableModule>(join(replicadRoot, 'dist/shape-functions.js'));
    const occt = await load<{
      occtExplicitTessellationDefaults: { preview: unknown };
      initOcct: (wasm: string, factory: unknown) => Promise<unknown>;
      wrapOcForExceptions: (oc: unknown) => unknown;
    }>(join(repoRoot, 'packages/core/occt/src/index.ts'));
    const render = {
      ...(await load<Pick<RenderPath, 'normalizeRenderShapes' | 'renderTessellated'>>(
        join(repoRoot, 'packages/plugins/replicad/src/utils/render-output.ts'),
      )),
      ...(await load<Pick<RenderPath, 'convertReplicadGeometriesToGltf'>>(
        join(repoRoot, 'packages/plugins/replicad/src/utils/replicad-to-gltf.ts'),
      )),
    };
    const init = await load<{ default: unknown }>(fromPlugin.resolve('replicad-opencascadejs/single/init'));
    const raw = await occt.initOcct(
      pathToFileURL(fromPlugin.resolve('replicad-opencascadejs/wasm')).href,
      init.default,
    );
    const oc = occt.wrapOcForExceptions(raw);
    replicad.setOC(oc);
    expect(faceTable.hasFaceTableExtractor()).toBe(true);
    const replicadVersion = (
      JSON.parse(readFileSync(join(replicadRoot, 'package.json'), 'utf8')) as { version: string }
    ).version;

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
      const tft0 = faceTable.encodeFaceTable({ build: { source: meta.id }, parts });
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
      const faceIdsEqualMesh = idsEqual('faces');
      const edgeIdsEqualMesh = idsEqual('edges');
      const gltf = gltfJsonOf(glb);
      const components = (gltf.nodes ?? [])
        .map((node) => node.extras)
        .filter((extras) => extras?.['tauComponentKind'] === 'part')
        .map((extras) => ({
          componentId: String(extras!['tauComponentId']),
          selector: String(extras!['tauComponentSelector']),
        }));
      expect(components, `${meta.id}: one GLB part node a shape`).toHaveLength(shapes.length);
      const meshIds = (index: number): { faces: Int32Array; edges: Int32Array } => ({
        faces: Int32Array.from(geometries[index]?.faces.faceGroups ?? [], (group) => group.faceId),
        edges: Int32Array.from(geometries[index]?.edges.edgeGroups ?? [], (group) => group.edgeId),
      });
      const { table, stats } = writeFromTft0(tft0, {
        build: {
          kernel: 'replicad',
          kernelVersion: replicadVersion,
          extractor: 'replicad-face-table+tft1-reencode',
          extractorVersion: replicadVersion,
        },
        edgeTolerance: { linear: linearTolerance, angular: (angularTolerance * Math.PI) / 180 },
        parts: shapes.map((shape, index) => ({
          ...components[index]!,
          // oxlint-disable-next-line new-cap -- OpenCascade's own method name.
          closed: replicad.getOC().BRep_Tool.IsClosed(shape.shape.wrapped),
          ids: {
            kernel: {
              faces: parts[index]!.table.faceIds,
              edges: parts[index]!.table.edgeIds,
            },
            mesh: meshIds(index),
          },
        })),
      });
      const reread = readFaceTable(table, { strict: true });
      expect(reread.issues, `${meta.id}: brep-table-core strict read`).toEqual([]);
      const idsComplete = reread.ok && reread.value.header.ids.complete;
      expect(idsComplete, `${meta.id}: ids.complete`).toBe(faceIdsEqualMesh && edgeIdsEqualMesh);
      // The triangles the GLB draws: its triangle-list index accessors.
      const glbTriangles = (gltf.meshes ?? [])
        .flatMap((mesh) => mesh.primitives)
        .filter((primitive) => (primitive.mode ?? 4) === 4 && primitive.indices !== undefined)
        .reduce((sum, primitive) => sum + gltf.accessors![primitive.indices!]!.count / 3, 0);
      const tableGzip = gzipSync(table, { level: 9 });
      const glbGzip = gzipSync(glb, { level: 9 });
      writeFileSync(join(outDirectory, `${meta.id}.table.bin.gz`), tableGzip);
      writeFileSync(join(outDirectory, `${meta.id}.glb.gz`), glbGzip);
      const row = {
        ...meta,
        parts: shapes.length,
        faces: stats.faces,
        tolerance: {
          linear: linearTolerance,
          angularDegrees: angularTolerance,
        },
        table: {
          file: `${meta.id}.table.bin.gz`,
          format: faceTableFormat,
          bytes: table.byteLength,
          gzipBytes: tableGzip.byteLength,
          sha256: sha256(table),
          framesMadeRightHanded: stats.framesMadeRightHanded,
          extrusionsToBezier: stats.extrusionsToBezier,
          validated: 'strict',
        },
        glb: {
          file: `${meta.id}.glb.gz`,
          bytes: glb.byteLength,
          gzipBytes: glbGzip.byteLength,
          sha256: sha256(glb),
          triangles: glbTriangles,
          tessellatedTriangles: triangles,
        },
        faceIdsEqualMesh,
        edgeIdsEqualMesh,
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
