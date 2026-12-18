// @vitest-environment node
/**
 * The published `@taulabs/replicad` carries the native face-table extractor at fork release 2: one WASM call returns a
 * part's `TFN2` buffer (version 3), `@taucad/occt-core` decodes it, and `@taucad/brep-table-core` writes a strict
 * `tau.face-table/1` table from it. Every face of a part comes back with a record, in mesh face order, with closed trim
 * loops, no fatal face and no diagnostics (A13), and W24's reader returns the decoded sections byte for byte (W27).
 * Guards the catalog pin against a release that drops or breaks the
 * extractor before Tau's table view (which reads it) lands.
 */
import * as replicad from 'replicad';
import { extractFaceTableV1Bytes, hasFaceTableExtractor, mesh, meshEdges } from 'replicad/shape-functions';
import { beforeAll, describe, expect, it } from 'vitest';
import { identityTransform, readFaceTable, writeFaceTable } from '@taucad/brep-table-core';
import type { FaceTablePartInput } from '@taucad/brep-table-core';
import { decodeTfn2Part, initOcct, wrapOcForExceptions } from '@taucad/occt-core';
import type { Tfn2Part } from '@taucad/occt-core';
import { loadReplicadSingleWasm } from '#replicad-wasm-single-loader.js';

beforeAll(async () => {
  const raw = await initOcct(
    new URL(import.meta.resolve('replicad-opencascadejs/wasm')).href,
    await loadReplicadSingleWasm(),
  );
  replicad.setOC(wrapOcForExceptions(raw));
}, 120_000);

const edgeTolerance = { linear: 0.1, angular: 0.5 } as const;

/** Extracts and decodes one part, with the mesh view's ids so the writer can decide `ids.complete`. */
const decodedPart = (shape: replicad.Shape3D): Tfn2Part => {
  const bytes = extractFaceTableV1Bytes(shape, {
    tolerance: edgeTolerance.linear,
    angularTolerance: edgeTolerance.angular,
  });
  const meshIds = {
    faces: Int32Array.from(mesh(shape).faceGroups, ({ faceId }) => faceId),
    edges: Int32Array.from(meshEdges(shape).edgeGroups, ({ edgeId }) => edgeId),
  };
  const result = decodeTfn2Part(new Uint8Array(bytes), {
    name: 'part',
    componentId: 'part',
    selector: 'part',
    meshIds,
  });
  if (!result.ok) {
    throw new Error(result.issues.map((issue) => `${issue.code} ${issue.message}`).join('; '));
  }
  return result.value;
};

/** Writes a one-part table; strict, so an open loop or an invalid record refuses it. */
const written = (part: FaceTablePartInput): Uint8Array<ArrayBuffer> => {
  const result = writeFaceTable({
    build: { kernel: 'replicad', kernelVersion: 'test', extractor: 'tfn2', extractorVersion: '3' },
    parts: [part],
    instances: [{ part: 0, transform: identityTransform }],
    materials: [{ authored: false, colour: [0.5, 0.5, 0.5], opacity: 1, roughness: 0.5, metallic: 0 }],
    edgeTolerance,
  });
  if (!result.ok) {
    throw new Error(result.issues.map((issue) => `${issue.code} ${issue.message}`).join('; '));
  }
  return result.value;
};

/** The part sections a table carries, as the reader names them. */
const sectionNames = ['faces', 'surfaces', 'loops', 'curves', 'trimPoles', 'edges', 'edgePoints'] as const;

const bytesOf = (words: ArrayBufferView): Uint8Array<ArrayBuffer> =>
  new Uint8Array(words.buffer, words.byteOffset, words.byteLength).slice();

const models: Array<[string, () => replicad.Shape3D]> = [
  ['box', () => replicad.makeBaseBox(10, 20, 30)],
  [
    'holed plate',
    () => replicad.drawRoundedRectangle(40, 30, 3).cut(replicad.drawCircle(5)).sketchOnPlane().extrude(4),
  ],
  ['filleted box', () => replicad.makeBaseBox(20, 20, 10).fillet(2)],
  ['sphere and cylinder', () => replicad.makeSphere(8).fuse(replicad.makeCylinder(3, 20, [0, 0, -10]))],
  [
    'revolved profile',
    () =>
      replicad
        .draw([4, 0])
        .lineTo([10, 0])
        .lineTo([10, 4])
        .sagittaArcTo([6, 12], 1.5)
        .lineTo([4, 12])
        .close()
        .sketchOnPlane('XZ')
        .revolve(),
  ],
];

/** A spline profile revolved: a surface of revolution the extractor writes as an exact Bézier set (kind 7). */
const revolvedSpline = (): replicad.Shape3D =>
  replicad
    .draw([4, 0])
    .lineTo([10, 0])
    .cubicBezierCurveTo([8, 12], [14, 4], [6, 8])
    .lineTo([4, 12])
    .close()
    .sketchOnPlane('XZ')
    .revolve();

describe('face-table extractor in the published replicad (release 2)', () => {
  it('is present', () => {
    expect(hasFaceTableExtractor()).toBe(true);
  });

  it.each(models)('%s: one record per mesh face, closed loops, no fatal face, a strict table', (_name, build) => {
    const shape = build();
    const { part, kernelIds, fatalFaces, diagnostics, statistics } = decodedPart(shape);

    expect(fatalFaces).toEqual([]);
    expect(diagnostics).toEqual([]);
    expect(statistics.fittedSurfaces).toBe(0);
    expect([...kernelIds.faces]).toEqual([...part.ids!.mesh.faces]);
    const read = readFaceTable(written(part), { strict: true });
    if (!read.ok) {
      expect.fail(read.issues.map((issue) => `${issue.code} ${issue.message}`).join('; '));
    }
    expect(read.value.header.ids.complete).toBe(true);
    // W27: W24's reader returns each part section of the written table byte for byte as the decoder produced it.
    for (const name of sectionNames) {
      const decoded = part.sections[name];
      const actual = read.value.words(0, name);
      expect(bytesOf(actual), name).toEqual(bytesOf(decoded!));
    }
    // The written table is deterministic for the same shape.
    expect(written(decodedPart(shape).part)).toEqual(written(part));
    shape.delete();
  });

  it('writes a revolved spline as an exact revolution in the patch-linear parameter', () => {
    const shape = revolvedSpline();
    const { part, fatalFaces, statistics } = decodedPart(shape);

    expect(fatalFaces).toEqual([]);
    expect(statistics.exactRevolutions).toBeGreaterThan(0);
    expect(statistics.fittedSurfaces).toBe(0);
    expect([...part.parameterMaps!]).toContain(1);
    expect(readFaceTable(written(part), { strict: true }).ok).toBe(true);
    shape.delete();
  });
});
