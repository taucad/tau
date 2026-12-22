// @vitest-environment node
/**
 * The published `@taulabs/replicad` carries the native face-table extractor: one WASM call returns a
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
/** The same deflection for the mesh view: only its ids are compared, and the default is about 100,000 triangles a torus. */
const meshTolerance = { tolerance: edgeTolerance.linear, angularTolerance: edgeTolerance.angular } as const;

/** Extracts and decodes one part, with the mesh view's ids so the writer can decide `ids.complete`. */
const decodedPart = (shape: replicad.Shape3D): Tfn2Part => {
  const bytes = extractFaceTableV1Bytes(shape, meshTolerance);
  const meshIds = {
    faces: Int32Array.from(mesh(shape, meshTolerance).faceGroups, ({ faceId }) => faceId),
    edges: Int32Array.from(meshEdges(shape, meshTolerance).edgeGroups, ({ edgeId }) => edgeId),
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
  // Rule V5 against the kernel's own trims (fork release 4). A run of 0.03 mm edges on a 1000 mm face is below the
  // join tolerance (1e-4 of the face's parameter box): chords replace it.
  [
    'steps below the join tolerance',
    () => {
      let pen = replicad.draw([0, 0]).hLine(1000).vLine(1000).lineTo([0.3, 1000]);
      for (let step = 1; step <= 10; step++) {
        pen = pen.lineTo([0.3 - 0.03 * step, 1000 - 0.03 * step]);
      }
      return pen.lineTo([0, 900]).close().sketchOnPlane().extrude(10);
    },
  ],
  // Fillets whose plane faces' trims meet only within the shared vertex's tolerance (0.095 mm apart; card-holder).
  [
    'filleted handle',
    () =>
      new replicad.Sketcher('XY')
        .vLine(89)
        .hLine(20.5)
        .line(36.5, -3.5)
        .vLine(-82)
        .line(-36.5, -3.5)
        .hLine(-20.5)
        .close()
        .extrude(9)
        .fillet(5, (edges) => edges.inDirection('Z').containsPoint([57, 3.5, 0]))
        .fillet(5, (edges) => edges.inDirection('Z').containsPoint([57, 85.5, 0]))
        .fillet(1, (edges) => edges.inBox([0, 0, 9], [20.5, 89, 0])),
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

/** A whole torus that a fuse unifies into one face with no wire (standing-fan's badge ring). */
const unifiedTorus = (): replicad.Shape3D =>
  replicad
    .drawCircle(1)
    .translate([18, 0])
    .sketchOnPlane('XY')
    .revolve([0, 1, 0], { origin: [0, 0, 0] })
    .fuse(replicad.makeBox([-2, -2, -2], [2, 2, 2]));

describe('face-table extractor in the published replicad', () => {
  it('is present', () => {
    expect(hasFaceTableExtractor()).toBe(true);
  });

  // The sphere and cylinder case takes about 3 s on its own (two extractions and meshes): the default 5 s timeout fails
  // it when the suite runs under load.
  it.each(models)(
    '%s: one record per mesh face, closed loops, no fatal face, a strict table',
    (_name, build) => {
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
    },
    30_000,
  );

  it('reports chords, and gaps the kernel closes, as separate statistics', () => {
    const [steps, handle] = ['steps below the join tolerance', 'filleted handle'].map((name) => {
      const shape = models.find(([model]) => model === name)![1]();
      const { part, statistics } = decodedPart(shape);
      shape.delete();
      return { trimApproximation: part.tolerance.trimApproximation, statistics };
    });

    expect(steps!.statistics.droppedDegenerateTrims).toBeGreaterThan(0);
    expect(steps!.statistics.kernelClosure).toBe(0);
    expect(steps!.trimApproximation).toBeGreaterThan(0);
    expect(handle!.statistics).toMatchObject({ droppedDegenerateTrims: 0, closedGaps: 4 });
    expect(handle!.statistics.kernelClosure).toBeCloseTo(0.0956, 3);
    expect(handle!.trimApproximation).toBe(0);
  });

  // The mesh view draws a face with no wire (fork release 5), so its face ids are the table's here too.
  it('writes a face with no wire as an untrimmed face, with the mesh view ids', () => {
    const shape = unifiedTorus();
    const { part, kernelIds, fatalFaces, diagnostics } = decodedPart(shape);

    expect(fatalFaces).toEqual([]);
    expect(diagnostics).toEqual([]);
    const { faces } = part.sections;
    const torus = Array.from({ length: faces.length / 16 }, (_, face) => face).find((face) => faces[face * 16] === 4);
    expect(torus).toBeDefined();
    // Flag bit 3 is `untrimmed`; the face has no loop.
    // oxlint-disable-next-line no-bitwise -- Face flags are a bit field.
    expect(faces[torus! * 16 + 4]! & 8).toBe(8);
    expect(faces[torus! * 16 + 3]).toBe(0);
    expect([...kernelIds.faces]).toEqual([...part.ids!.mesh.faces]);
    const group = mesh(shape, meshTolerance).faceGroups.find(({ faceId }) => faceId === kernelIds.faces[torus!]);
    expect(group?.count).toBeGreaterThan(0);
    const read = readFaceTable(written(part), { strict: true });
    if (!read.ok) {
      expect.fail(read.issues.map((issue) => `${issue.code} ${issue.message}`).join('; '));
    }
    expect(read.value.header.ids.complete).toBe(true);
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
