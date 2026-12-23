/* Tables written for a test: the shapes the committed tables do not have. */
import { faceKind, identityTransform, readFaceTable, writeFaceTable } from '@taucad/brep-table-core';
import type { FaceTable } from '@taucad/brep-table-core';

/** A Bézier-set record: patches side by side along `v` over [0, 1]², each a net of `[x, y, z, w]` poles (not multiplied by `w`), `u` fastest. */
export const bezierRecord = (
  degrees: readonly [number, number],
  nets: ReadonlyArray<ReadonlyArray<readonly [number, number, number, number]>>,
): { words: Uint32Array<ArrayBuffer>; floats: Float32Array } => {
  const patchWords = 4 + 4 * (degrees[0] + 1) * (degrees[1] + 1);
  const floats = new Float32Array(16 + nets.length * patchWords);
  const words = new Uint32Array(floats.buffer);
  floats.set([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1]);
  words.set([...degrees, 1, nets.length], 12);
  for (const [patch, net] of nets.entries()) {
    const at = 16 + patch * patchWords;
    floats.set([0, 1, patch / nets.length, (patch + 1) / nets.length], at);
    for (const [pole, [x, y, z, w]] of net.entries()) {
      floats.set([x * w, y * w, z * w, w], at + 4 + pole * 4);
    }
  }
  return { words, floats };
};

/** The table of one part of the given sections, drawn by some instances in one place. */
const writtenTable = (
  sections: Parameters<typeof writeFaceTable>[0]['parts'][number]['sections'],
  instances = 1,
): FaceTable => {
  const written = writeFaceTable({
    build: {
      kernel: 'test',
      kernelVersion: '1',
      extractor: 'test',
      extractorVersion: '1',
    },
    parts: [
      {
        name: 'part',
        componentId: 'part',
        selector: '#part',
        closed: false,
        material: 0,
        sections,
        tolerance: { surfaceFit: 0, trimApproximation: 0 },
      },
    ],
    instances: Array.from({ length: instances }, () => ({ part: 0, transform: identityTransform })),
    materials: [
      {
        authored: true,
        colour: [0.7, 0.7, 0.7],
        opacity: 1,
        roughness: 0.5,
        metallic: 0,
      },
    ],
  });
  if (!written.ok) {
    throw new Error(JSON.stringify(written.issues[0]));
  }
  const table = readFaceTable(written.value);
  if (!table.ok) {
    throw new Error(JSON.stringify(table.issues[0]));
  }
  return table.value;
};

/** A table of one part whose faces are untrimmed Bézier sets, each drawing the same record. */
export const bezierTable = (record: Uint32Array, faceCount: number): FaceTable => {
  const faces = new Uint32Array(faceCount * 16);
  const surfaces = new Uint32Array(faceCount * record.length);
  const one = new Uint32Array(new Float32Array([1]).buffer)[0]!;
  for (let face = 0; face < faceCount; face++) {
    faces.set([faceKind.bezierSet, face * record.length, 0, 0, 8, face, 0, 0, one, 0, one], face * 16);
    surfaces.set(record, face * record.length);
  }
  return writtenTable({
    faces,
    surfaces,
    loops: new Uint32Array(0),
    curves: new Uint32Array(0),
    trimPoles: new Float32Array(0),
  });
};

/** A table of one part, a regular polygon of a plane trimmed by one line a side, drawn by some instances. */
export const polygonTable = (sides: number, instances: number): FaceTable => {
  const faces = new Uint32Array(16);
  faces.set([faceKind.plane, 0, 0, 1, 0, 0, 0]);
  new Float32Array(faces.buffer).set([-1, 1, -1, 1], 7);
  const curves = new Uint32Array(sides * 8);
  const corner = (side: number): [number, number] => [
    Math.cos((2 * Math.PI * (side % sides)) / sides),
    Math.sin((2 * Math.PI * (side % sides)) / sides),
  ];
  for (let side = 0; side < sides; side++) {
    new Float32Array(curves.buffer).set([...corner(side), ...corner(side + 1)], side * 8 + 1);
  }
  return writtenTable(
    {
      faces,
      surfaces: new Uint32Array(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1]).buffer),
      loops: Uint32Array.of(0, sides, 0, 0),
      curves,
      trimPoles: new Float32Array(0),
    },
    instances,
  );
};

/** A bent degree (6, 3) patch, the shape of a swept gear flank's, all weights 1. */
export const sweptNet = (height: number): ReadonlyArray<readonly [number, number, number, number]> =>
  Array.from({ length: 28 }, (_, pole) => {
    const [i, j] = [pole % 7, Math.floor(pole / 7)];
    return [i, j, height * Math.sin(i + j), 1] as const;
  });
