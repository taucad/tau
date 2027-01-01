/* oxlint-disable no-bitwise -- Face flags and curve headers are bit fields. */
/**
 * Small synthetic tables for tests: a cube of six trimmed planes, an untrimmed sphere, and the byte-level helpers the
 * negative corpus mutates written tables with. Everything here is laid out in canonical tiling (face-table-v1.md
 * § 5.11) from a readable face description.
 */

import {
  curveRationalFlag,
  curveType,
  faceFlag,
  faceKind,
  loopOuterFlag,
  prefixBytes,
  recordWords,
} from '#constants.js';
import type { FaceTableHeader, SectionEntry } from '#header.js';
import type {
  FaceTableInput,
  FaceTablePartInput,
  InstanceInput,
  MaterialInput,
  OrdinalIds,
  Transform,
} from '#input.js';
import { identityTransform } from '#input.js';
import { structureSignature } from '#signature.js';
import { createFaceTable } from '#table.js';
import { bitsOfFloat } from '#words.js';
import { encodeFaceTable } from '#writer.js';

/** A trim curve in a face's parameter space. `words` is a raw 8-word record. */
export type CurveSpec =
  | Readonly<{
      type: 'line';
      from: readonly [number, number];
      to: readonly [number, number];
    }>
  | Readonly<{
      type: 'arc';
      centre: readonly [number, number];
      radius: number;
      start: number;
      sweep: number;
    }>
  | Readonly<{ type: 'raw'; words: readonly number[] }>
  /** Poles `[u, v]` or `[u, v, weight]`; the rational flag is set when any weight is not 1. */
  | Readonly<{ type: 'bezier'; poles: ReadonlyArray<readonly number[]> }>;

/** One face: its kind, surface record, flags, parameter box and loops (outer first). */
export type FaceSpec = Readonly<{
  kind: number;
  /** Plain numbers are written as `f32`; a `Uint32Array` is written as is. */
  surface: readonly number[] | Uint32Array;
  flags: number;
  box: readonly [number, number, number, number];
  loops: ReadonlyArray<readonly CurveSpec[]>;
  /** The loops flagged as the outer one, by index: the first unless given. */
  outers?: readonly number[];
  material?: number;
  /** Words 11 to 15 of the face record (reserved). */
  reserved?: readonly number[];
  /** Face record overrides by word index, applied last. */
  words?: Readonly<Record<number, number>>;
}>;

/** One edge: its two faces and its polyline. */
export type EdgeSpec = Readonly<{
  faces: readonly [number, number];
  points: ReadonlyArray<readonly number[]>;
}>;

const curveWords = (curve: CurveSpec, trimPoles: number[]): number[] => {
  switch (curve.type) {
    case 'bezier': {
      const first = trimPoles.length / 3;
      const rational = curve.poles.some((pole) => (pole[2] ?? 1) !== 1);
      for (const [u = 0, v = 0, weight = 1] of curve.poles) {
        trimPoles.push(u * weight, v * weight, weight);
      }
      return [
        curveType.bezier | ((curve.poles.length - 1) << 8) | (rational ? curveRationalFlag : 0),
        first,
        0,
        0,
        0,
        0,
        0,
        0,
      ];
    }
    case 'line': {
      return [curveType.line, ...[...curve.from, ...curve.to].map((value) => bitsOfFloat(value)), 0, 0, 0];
    }
    case 'arc': {
      return [
        curveType.arc,
        ...[...curve.centre, curve.radius, curve.start, curve.sweep].map((value) => bitsOfFloat(value)),
        0,
        0,
      ];
    }
    case 'raw': {
      return [...curve.words];
    }
  }
};

/**
 * Lays out faces and edges as part sections in canonical tiling.
 *
 * @param faces - The faces in ordinal order.
 * @param edges - The edges, or undefined for a part without a `lines` block.
 * @returns The sections.
 */
export function sectionsOf(
  faces: readonly FaceSpec[],
  edges: readonly EdgeSpec[] | undefined,
): FaceTablePartInput['sections'] {
  const faceWords: number[] = [];
  const surfaces: number[] = [];
  const loops: number[] = [];
  const curves: number[] = [];
  const trimPoles: number[] = [];
  for (const [ordinal, face] of faces.entries()) {
    const record =
      face.surface instanceof Uint32Array ? [...face.surface] : face.surface.map((value) => bitsOfFloat(value));
    const words = [
      face.kind,
      surfaces.length,
      loops.length / recordWords.loop,
      face.loops.length,
      face.flags,
      ordinal,
      face.material ?? 0,
      ...face.box.map((value) => bitsOfFloat(value)),
      ...(face.reserved ?? [0, 0, 0, 0, 0]),
    ];
    for (const [word, value] of Object.entries(face.words ?? {})) {
      words[Number(word)] = value;
    }
    faceWords.push(...words);
    surfaces.push(...record);
    for (const [index, loop] of face.loops.entries()) {
      loops.push(
        curves.length / recordWords.curve,
        loop.length,
        (face.outers ?? [0]).includes(index) ? loopOuterFlag : 0,
        0,
      );
      for (const curve of loop) {
        curves.push(...curveWords(curve, trimPoles));
      }
    }
  }
  const sections = {
    faces: Uint32Array.from(faceWords),
    surfaces: Uint32Array.from(surfaces),
    loops: Uint32Array.from(loops),
    curves: Uint32Array.from(curves),
    trimPoles: Float32Array.from(trimPoles),
  };
  if (!edges) {
    return sections;
  }
  const edgeWords: number[] = [];
  const points: number[] = [];
  for (const edge of edges) {
    edgeWords.push(edge.faces[0], edge.faces[1], points.length / 3, edge.points.length);
    points.push(...edge.points.flat());
  }
  return {
    ...sections,
    edges: Uint32Array.from(edgeWords),
    edgePoints: Float32Array.from(points),
  };
}

/** A closed square loop `[0, size]²` of four lines, counter-clockwise. */
export const squareLoop = (size: number): CurveSpec[] => [
  { type: 'line', from: [0, 0], to: [size, 0] },
  { type: 'line', from: [size, 0], to: [size, size] },
  { type: 'line', from: [size, size], to: [0, size] },
  { type: 'line', from: [0, size], to: [0, 0] },
];

/** The six planes of `[0, size]³`: origin, x axis, y axis, outward normal (`x × y`). Ordinal order z0 z1 y0 y1 x0 x1. */
const cubeFrames = (size: number): number[][] => [
  [0, 0, 0, 0, 1, 0, 1, 0, 0, 0, 0, -1],
  [0, 0, size, 1, 0, 0, 0, 1, 0, 0, 0, 1],
  [0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -1, 0],
  [0, size, 0, 0, 0, 1, 1, 0, 0, 0, 1, 0],
  [0, 0, 0, 0, 0, 1, 0, 1, 0, -1, 0, 0],
  [size, 0, 0, 0, 1, 0, 0, 0, 1, 1, 0, 0],
];

/**
 * The faces of the cube `[0, size]³`: six planes, each trimmed by a square loop.
 *
 * @param size - The edge length in mm.
 * @returns The faces in ordinal order.
 */
export function cubeFaces(size = 10): FaceSpec[] {
  return cubeFrames(size).map((frame) => ({
    kind: faceKind.plane,
    surface: frame,
    flags: 0,
    box: [0, size, 0, size],
    loops: [squareLoop(size)],
  }));
}

/**
 * The twelve edges of the cube `[0, size]³`, each a two-point polyline between its two faces.
 *
 * @param size - The edge length in mm.
 * @returns The edges.
 */
export function cubeEdges(size = 10): EdgeSpec[] {
  /** Face ordinal of the plane `axis = value`, in {@link cubeFrames} order. */
  const faceOf = (axis: number, value: number): number => (2 - axis) * 2 + (value === 0 ? 0 : 1);
  const edges: EdgeSpec[] = [];
  for (let axis = 0; axis < 3; axis++) {
    const [first, second] = [0, 1, 2].filter((other) => other !== axis) as [number, number];
    for (const a of [0, size]) {
      for (const b of [0, size]) {
        const start = [0, 0, 0];
        start[first] = a;
        start[second] = b;
        const end = [...start];
        end[axis] = size;
        edges.push({
          faces: [faceOf(first, a), faceOf(second, b)],
          points: [start, end],
        });
      }
    }
  }
  return edges;
}

/** A unit-weight part around the given sections. */
export const partOf = (
  name: string,
  sections: FaceTablePartInput['sections'],
  extra: Partial<FaceTablePartInput> = {},
): FaceTablePartInput => ({
  name,
  componentId: `component-${name}`,
  selector: `#${name}`,
  closed: true,
  material: 0,
  sections,
  tolerance: { surfaceFit: 0, trimApproximation: 0 },
  ...extra,
});

/**
 * A cube part `[0, size]³` with its edges.
 *
 * @param faces - The faces; default {@link cubeFaces}.
 * @param edges - The edges; default {@link cubeEdges}.
 * @returns The part.
 */
export function cubePart(
  faces: readonly FaceSpec[] = cubeFaces(),
  edges: readonly EdgeSpec[] = cubeEdges(),
): FaceTablePartInput {
  return partOf('cube', sectionsOf(faces, edges));
}

/**
 * The faces of an untrimmed sphere: one kind 3 face whose parameter box is the face.
 *
 * @param radius - The radius in mm.
 * @returns The faces.
 */
export function sphereFaces(radius = 5): FaceSpec[] {
  return [
    {
      kind: faceKind.sphere,
      surface: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, radius],
      flags: faceFlag.untrimmed | faceFlag.closedU,
      box: [0, 2 * Math.PI, -Math.PI / 2, Math.PI / 2],
      loops: [],
    },
  ];
}

/** An untrimmed sphere part with no edges. */
export const spherePart = (faces: readonly FaceSpec[] = sphereFaces()): FaceTablePartInput =>
  partOf('sphere', sectionsOf(faces, []));

/** Tau's default grey, authored. */
export const greyMaterial: MaterialInput = {
  authored: true,
  colour: [0.7, 0.7, 0.7],
  opacity: 1,
  roughness: 0.5,
  metallic: 0,
};

/** A neutral build record. */
export const syntheticBuild: FaceTableInput['build'] = {
  kernel: 'synthetic',
  kernelVersion: '1',
  extractor: 'brep-table-core tests',
  extractorVersion: '1',
};

/**
 * A table input: the given parts with one identity instance each unless instances are given.
 *
 * @param parts - The parts.
 * @param extra - Overrides.
 * @returns The input.
 */
export function tableInput(
  parts: readonly FaceTablePartInput[] = [cubePart()],
  extra: Partial<FaceTableInput> = {},
): FaceTableInput {
  const instances: InstanceInput[] = parts.map((_, part) => ({
    part,
    transform: identityTransform,
  }));
  return {
    build: syntheticBuild,
    parts,
    instances,
    materials: [greyMaterial],
    edgeTolerance: { linear: 0.01, angular: 0.1 },
    ...extra,
  };
}

/** A rotation of `angle` about `z` followed by a translation. */
export const rotateZ = (angle: number, translation: readonly [number, number, number]): Transform => {
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  return [cos, sin, 0, -sin, cos, 0, 0, 0, 1, ...translation];
};

/**
 * The boolean control: a result cube drawn at rest, and a tree that cuts a sphere operand from a cube operand.
 * Instances: 0 the result (part 0), 1 the cube operand (part 0), 2 the sphere operand (part 1) at the cube's far
 * corner.
 *
 * @param postfix - The tree's postfix; default `[1, 2, cut]`.
 * @returns The input.
 */
export function booleansInput(
  postfix: ReadonlyArray<number | 'fuse' | 'cut' | 'intersect'> = [1, 2, 'cut'],
): FaceTableInput {
  return tableInput([cubePart(), spherePart()], {
    instances: [
      { part: 0, transform: identityTransform },
      { part: 0, transform: identityTransform, operand: true },
      {
        part: 1,
        transform: [...identityTransform.slice(0, 9), 10, 10, 10] as unknown as Transform,
        operand: true,
      },
    ],
    booleans: {
      trees: [{ postfix, eps: 1e-4, replaces: [0] }],
      leaves: [
        { instance: 1, provenance: 'source' },
        { instance: 2, provenance: 'post-boolean', operation: 'cut' },
      ],
    },
  });
}

/**
 * The third signature vector (PA-2 question 5): two trees whose `replaces` differ in length, and a header `leaves`
 * list out of instance order with provenances that differ, so each wrong reading of § 9 item 5 changes the digest.
 * Instances: 0 and 6 results (cube part 0, at rest and at x 60), 1 a result at x 30; 2 and 4 cube operands, 3 and 5
 * sphere operands. Tree 0 cuts 5 from 4 and replaces [1]; tree 1 fuses 2 and 3 and replaces [6, 0].
 *
 * @returns The input.
 */
export function booleansTwoTreesInput(): FaceTableInput {
  const at = (x: number): Transform => [...identityTransform.slice(0, 9), x, 0, 0] as unknown as Transform;
  const corner = (x: number): Transform => [...identityTransform.slice(0, 9), x + 10, 10, 10] as unknown as Transform;
  return tableInput([cubePart(), spherePart()], {
    instances: [
      { part: 0, transform: identityTransform },
      { part: 0, transform: at(30) },
      { part: 0, transform: identityTransform, operand: true },
      { part: 1, transform: corner(0), operand: true },
      { part: 0, transform: at(30), operand: true },
      { part: 1, transform: corner(30), operand: true },
      { part: 0, transform: at(60) },
    ],
    booleans: {
      trees: [
        { postfix: [4, 5, 'cut'], eps: 1e-4, replaces: [1] },
        { postfix: [2, 3, 'fuse'], eps: 1e-4, replaces: [6, 0] },
      ],
      leaves: [
        { instance: 5, provenance: 'post-boolean', operation: 'cut' },
        { instance: 2, provenance: 'source' },
        { instance: 4, provenance: 'source' },
        { instance: 3, provenance: 'post-boolean', operation: 'fuse' },
      ],
    },
  });
}

/**
 * Ids of a cube whose mesh view skipped face 2 (a face that failed to triangulate): `ids.complete` is false.
 *
 * @returns Kernel ids by ordinal and the mesh's kernel ids in mesh order.
 */
export function cubeIdsSkippingFace2(): Readonly<{
  kernel: OrdinalIds;
  mesh: OrdinalIds;
}> {
  const faces = Int32Array.from({ length: 6 }, (_, index) => 100 + index);
  const edges = Int32Array.from({ length: 12 }, (_, index) => 200 + index);
  return {
    kernel: { faces, edges },
    mesh: { faces: faces.filter((id) => id !== 102), edges },
  };
}

/**
 * Writes a table without validating it.
 *
 * @param input - The input.
 * @returns The bytes.
 */
export const encode = (input: FaceTableInput): Uint8Array<ArrayBuffer> => encodeFaceTable(input);

/** The header and body offset of written bytes. */
export function headerOf(bytes: Uint8Array<ArrayBuffer>): {
  header: FaceTableHeader;
  bodyOffset: number;
} {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const headerBytes = view.getUint32(8, true);
  const text = new TextDecoder().decode(bytes.subarray(prefixBytes, prefixBytes + headerBytes)).trimEnd();
  return {
    header: JSON.parse(text) as FaceTableHeader,
    bodyOffset: prefixBytes + headerBytes,
  };
}

/** A header a test may change: its top-level keys writable, and any other key allowed. */
export type MutableHeader = {
  -readonly [Key in keyof FaceTableHeader]: FaceTableHeader[Key];
} & Record<string, unknown>;

/**
 * Rebuilds a container with a changed header and the same body.
 *
 * @param bytes - The container.
 * @param change - Mutates the parsed header in place.
 * @returns New bytes.
 */
export function withHeader(
  bytes: Uint8Array<ArrayBuffer>,
  change: (header: MutableHeader) => void,
): Uint8Array<ArrayBuffer> {
  const { header, bodyOffset } = headerOf(bytes);
  const mutable = structuredClone(header) as MutableHeader;
  change(mutable);
  const json = new TextEncoder().encode(JSON.stringify(mutable));
  const headerBytes = Math.ceil((prefixBytes + json.byteLength) / 8) * 8 - prefixBytes;
  const body = bytes.subarray(bodyOffset);
  const out = new Uint8Array(prefixBytes + headerBytes + body.byteLength);
  out.set(bytes.subarray(0, 8));
  const view = new DataView(out.buffer);
  view.setUint32(8, headerBytes, true);
  view.setUint32(12, prefixBytes + headerBytes, true);
  out.fill(0x20, prefixBytes, prefixBytes + headerBytes);
  out.set(json, prefixBytes);
  out.set(body, prefixBytes + headerBytes);
  return out;
}

/** The directory entry of a section. */
export function entryOf(bytes: Uint8Array<ArrayBuffer>, name: string, part: number): SectionEntry {
  const entry = headerOf(bytes).header.sections.find((item) => item.name === name && item.part === part);
  if (!entry) {
    throw new Error(`no section ${name} of part ${part}`);
  }
  return entry;
}

/**
 * Sets one 32-bit word of a section in a copy of the container.
 *
 * @param bytes - The container.
 * @param name - The section.
 * @param part - The part, −1 for a top-level section.
 * @param word - The word index within the section.
 * @param value - A `u32` value, or `{ f32 }` for a float word.
 * @returns New bytes.
 */
// oxlint-disable-next-line max-params -- Bytes, a section, a word and its new value.
export function withWord(
  bytes: Uint8Array<ArrayBuffer>,
  name: string,
  part: number,
  word: number,
  value: number | Readonly<{ f32: number }>,
): Uint8Array<ArrayBuffer> {
  const out = Uint8Array.from(bytes);
  const { bodyOffset } = headerOf(bytes);
  const entry = entryOf(bytes, name, part);
  const raw = typeof value === 'number' ? value >>> 0 : bitsOfFloat(value.f32);
  new DataView(out.buffer).setUint32(bodyOffset + entry.offset + word * 4, raw, true);
  return out;
}

/**
 * Stores the recomputed structure signature, so a byte-level mutation of a structure word reports only its own rule.
 *
 * @param bytes - A container whose directory passes V2.
 * @returns New bytes.
 */
export function resign(bytes: Uint8Array<ArrayBuffer>): Uint8Array<ArrayBuffer> {
  const { header, bodyOffset } = headerOf(bytes);
  const structure = structureSignature(createFaceTable(bytes, header, bodyOffset));
  return withHeader(bytes, (mutable) => {
    mutable.structure = structure;
  });
}
