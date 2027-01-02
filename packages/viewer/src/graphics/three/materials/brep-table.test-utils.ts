/* Tables written for a test: the shapes the committed tables do not have. */
import {
  faceKind,
  identityTransform,
  mechanismReference,
  readFaceTable,
  writeFaceTable,
} from '@taucad/brep-table-core';
import type { FaceTable } from '@taucad/brep-table-core';
import { writeGlb } from '@taucad/geometry-core';
import type { Mechanism } from '@taucad/kinematics';

/** A table with a mechanism in its header. */
export const tableWithMechanism = (table: Uint8Array<ArrayBuffer>, mechanism: Mechanism): Uint8Array<ArrayBuffer> => {
  const prefix = new Uint32Array(table.slice(0, 16).buffer);
  const header = JSON.parse(new TextDecoder().decode(table.subarray(16, 16 + prefix[2]!))) as Record<string, unknown>;
  const text = new TextEncoder().encode(JSON.stringify({ ...header, mechanism: mechanismReference(mechanism) }));
  const size = Math.ceil(text.length / 16) * 16;
  const body = table.subarray(prefix[3]);
  const bytes = new Uint8Array(16 + size + body.length).fill(0x20, 16, 16 + size);
  prefix.set([size, 16 + size], 2);
  bytes.set(new Uint8Array(prefix.buffer));
  bytes.set(text, 16);
  bytes.set(body, 16 + size);
  return bytes;
};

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

/** A box of a model made for both views: its corners in table millimetres, its colour and its opacity. */
export type ModelBox = Readonly<{
  name: string;
  min: readonly [number, number, number];
  max: readonly [number, number, number];
  colour: readonly [number, number, number];
  opacity: number;
  /** The faces it has, by their place in the box's six (+x, -x, +y, -y, +z, -z), when it is not a closed solid. */
  faces?: readonly number[];
}>;

/** A box's faces, each with its outside along `x × y`: the axes that `x` and `y` run along, and the side they are on. */
const boxFaces = ([0, 1, 2] as const).flatMap((axis) => {
  const [next, last] = [(axis + 1) % 3, (axis + 2) % 3] as const;
  return [
    { x: next, y: last, normal: axis, side: 1 },
    { x: last, y: next, normal: axis, side: -1 },
  ] as const;
});
const facesOf = ({ faces }: ModelBox) => (faces === undefined ? boxFaces : faces.map((face) => boxFaces[face]!));
const unit = (axis: number, length = 1): number[] => [0, 1, 2].map((other) => (other === axis ? length : 0));

/**
 * Boxes as a producer writes one build: a part each, as a face table and as a glTF. Every surface is flat, so the two
 * hold the same shape to the last bit and their pictures may differ by nothing but the drawing (A18).
 */
export const boxesModel = (
  boxes: readonly ModelBox[],
): { mesh: Uint8Array<ArrayBuffer>; table: Uint8Array<ArrayBuffer> } => {
  const roughness = 0.5;
  const written = writeFaceTable({
    build: { kernel: 'test', kernelVersion: '1', extractor: 'test', extractorVersion: '1' },
    parts: boxes.map((box, material) => {
      const { name, min, max } = box;
      const drawn = facesOf(box);
      const [faces, curves] = [new Uint32Array(drawn.length * 16), new Uint32Array(drawn.length * 4 * 8)];
      const [faceFloats, curveFloats] = [new Float32Array(faces.buffer), new Float32Array(curves.buffer)];
      const surfaces: number[] = [];
      for (const [face, { x, y, normal, side }] of drawn.entries()) {
        faces.set([faceKind.plane, surfaces.length, face, 1, 0, face, material], face * 16);
        faceFloats.set([0, max[x]! - min[x]!, 0, max[y]! - min[y]!], face * 16 + 7);
        const origin = min.map((value, axis) => (axis === normal && side === 1 ? max[axis] : value));
        surfaces.push(...origin, ...unit(x), ...unit(y), ...unit(normal, side));
        const [u, v] = [max[x]! - min[x]!, max[y]! - min[y]!];
        for (const [corner, ends] of [
          [0, 0, u, 0],
          [u, 0, u, v],
          [u, v, 0, v],
          [0, v, 0, 0],
        ].entries()) {
          curveFloats.set(ends, (face * 4 + corner) * 8 + 1);
        }
      }
      return {
        name,
        componentId: `component:${name}`,
        selector: `node/${material}`,
        closed: box.faces === undefined,
        material,
        sections: {
          faces,
          surfaces: new Uint32Array(new Float32Array(surfaces).buffer),
          loops: Uint32Array.from(drawn.flatMap((_, face) => [face * 4, 4, 1, 0])),
          curves,
          trimPoles: new Float32Array(0),
        },
        tolerance: { surfaceFit: 0, trimApproximation: 0 },
      };
    }),
    instances: boxes.map((_, part) => ({ part, transform: identityTransform })),
    materials: boxes.map(({ colour, opacity }) => ({ authored: true, colour, opacity, roughness, metallic: 0 })),
  });
  if (!written.ok) {
    throw new Error(JSON.stringify(written.issues[0]));
  }
  // The glTF is in metres and y-up: the table's (x, y, z) is its (x, z, -y).
  const upright = ([x, y, z]: readonly number[]): number[] => [x!, z!, -y!];
  const mesh = writeGlb({
    nodes: boxes.map((box) => {
      const { name, min, max, colour, opacity } = box;
      const [positions, normals]: [number[], number[]] = [[], []];
      for (const { x, y, normal, side } of facesOf(box)) {
        for (const [atX, atY] of [
          [min, min],
          [max, min],
          [max, max],
          [min, max],
        ] as const) {
          const corner = [0, 0, 0];
          corner[x] = atX[x]! / 1000;
          corner[y] = atY[y]! / 1000;
          corner[normal] = (side === 1 ? max : min)[normal] / 1000;
          positions.push(...upright(corner));
          normals.push(...upright(unit(normal, side)));
        }
      }
      return {
        name,
        extras: { tauComponentId: `component:${name}`, tauComponentKind: 'part' },
        primitives: [
          {
            mode: 4,
            positions: new Float32Array(positions),
            normals: new Float32Array(normals),
            indices: Uint32Array.from(
              facesOf(box).flatMap((_, face) => [0, 1, 2, 0, 2, 3].map((corner) => face * 4 + corner)),
            ),
            material: {
              doubleSided: opacity < 1,
              alphaMode: opacity < 1 ? 'BLEND' : 'OPAQUE',
              pbrMetallicRoughness: {
                baseColorFactor: [...colour, opacity],
                metallicFactor: 0,
                roughnessFactor: roughness,
              },
            },
          },
        ],
      };
    }),
  });
  return { mesh, table: written.value };
};
