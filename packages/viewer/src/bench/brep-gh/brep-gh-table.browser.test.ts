/**
 * Hardware bench kit (BRep WGSL field rendering blueprint, work package W20): reads a stored face table and packs it
 * into the one GPU word block the bench programs read. Bench code only, never the presenter: it promotes the S6 and S7
 * spikes' reader and packer (`face-table.ts`, `pack.ts`) unchanged in behaviour, and adds the face hierarchy (route B1,
 * H2) and a patch list for evaluated grids (H3).
 *
 * The table format is the spike layout `TFT0` version 0 (Appendix A as amended by S2 and S6, with the `faceBoxes`
 * section), as the Replicad fork's `encodeFaceTable` writes it. Any other magic or version is refused.
 *
 * Word block (u32 words; f32 stored as bits):
 * - directory, 16 words: 0 magic 'S6G0', 1 face count, 2 faces offset, 3 segments offset, 4 patch count, 5 patch
 *   offset, 6 proxy count, 7 proxy offset, 8 control point offset, 9 part count, 10 segment count, 11 node offset,
 *   12 reference offset, 13 part directory offset, 14..15 reserved.
 * - faces, 32 words each (global face = part face base + ordinal): 0 kind (0 plane, 1 cylinder, 2 cone, 3 sphere,
 *   4 torus, 7 Bézier patches, 255 not drawn), 1 first segment word, 2 segment count, 3 flags, 4 ordinal, 5 part,
 *   6 first patch, 7 patch count, 8..11 parameter box, 12..23 frame origin, X, Y, Z, 24 p0, 25 p1, 26..31 part-space box.
 * - segments, 20 words each: 0 type (0 line, 1 arc, 2 rational Bézier monotone in v), 1 degree, 4..7 box, 8..19 data.
 * - patches, 16 words each: 0 degree u, 1 degree v, 2 global face, 3 first control point word, 4..7 face-parameter
 *   domain. Control points are homogeneous vec4, u fastest.
 * - proxies, 16 words each: 0 patch, 1 part, 4..7 patch-local sub-box, 8..10 min, 12..14 max.
 * - nodes, 8 words each (the table's own skip-list hierarchy, per part, re-based): 0..2 min, 3 skip (global node),
 *   4..6 max, 7 leaf (count in the top 8 bits, first global reference in the low 24 bits).
 * - references: global face index per hierarchy leaf slot.
 * - part directory, 4 words a part: 0 first node, 1 node count, 2..3 reserved.
 * - control points (f32).
 */

// oxlint-disable no-bitwise -- Word layouts, flags and node leaves are bit fields read the same way by the WGSL.

/** A 3-vector. */
export type Vector3 = [number, number, number];

/** A local frame: origin and three axes. */
export type Frame = { origin: Vector3; x: Vector3; y: Vector3; z: Vector3 };

/** One Bézier patch of a `bezierSet` record: its parameter box and homogeneous control points, v fastest. */
export type BezierPatch = {
  box: [number, number, number, number];
  controlPoints: number[];
};

/** A rational Bézier chain: each segment spans [t0, t1] of the parameter it drives. */
export type CurveChain = {
  degree: number;
  rational: boolean;
  segments: Array<{ t0: number; t1: number; controlPoints: number[] }>;
};

/** A surface record of the table. */
export type SurfaceRecord =
  | { kind: 'plane'; frame: Frame }
  | { kind: 'cylinder'; frame: Frame; radius: number }
  | { kind: 'cone'; frame: Frame; radius: number; semiAngle: number }
  | { kind: 'sphere'; frame: Frame; radius: number }
  | { kind: 'torus'; frame: Frame; major: number; minor: number }
  | {
      kind: 'bezierSet';
      frame: Frame;
      degreeU: number;
      degreeV: number;
      rational: boolean;
      patches: BezierPatch[];
    }
  | { kind: 'extrusion'; frame: Frame; curve: CurveChain }
  | { kind: 'revolution'; frame: Frame; curve: CurveChain };

/** A trim curve in the face's parameter space. */
export type TrimCurve =
  | { type: 'line'; a: [number, number]; b: [number, number] }
  | {
      type: 'arc';
      centre: [number, number];
      radius: number;
      start: number;
      sweep: number;
    }
  | { type: 'bezier'; degree: number; controlPoints: number[] };

/** A trim loop. */
export type TrimLoop = { outer: boolean; curves: TrimCurve[] };

/** A decoded face record. */
export type DecodedFace = {
  kind: number;
  flags: number;
  ordinal: number;
  colour: number;
  box: [number, number, number, number];
  surface: SurfaceRecord;
  loops: TrimLoop[];
};

/** A node of a part's skip-list hierarchy. */
export type HierarchyNode = {
  min: Vector3;
  max: Vector3;
  skip: number;
  first: number;
  count: number;
};

/** An edge polyline record. */
export type EdgeRecord = { ordinal: number; points: number[] };

/** A decoded part. */
export type DecodedPart = {
  name: string;
  faces: DecodedFace[];
  edges: EdgeRecord[];
  nodes: HierarchyNode[];
  references: number[];
  faceBoxes: number[][] | undefined;
};

/** The header fields the bench reads. */
export type TableHeader = {
  bounds: number[];
  sections: Array<{ name: string; offset: number; length: number }>;
  parts: Array<{
    id: number;
    name: string;
    sections: Record<string, { offset: number; length: number }>;
  }>;
};

/** A decoded table. */
export type DecodedTable = {
  header: TableHeader;
  parts: DecodedPart[];
  body: Uint8Array<ArrayBuffer>;
};

/** Face flag: a Bézier face with its natural boundary, drawn without a trim test (S4 defect 4). */
export const untrimmedFlag = 8;
const tableMagic = 0x30_54_46_54; // 'TFT0'
const faceRecordWords = 16;
const nodeRecordWords = 8;
const noFace = 0xff_ff_ff_ff;

const kindCodes = {
  plane: 0,
  cylinder: 1,
  cone: 2,
  sphere: 3,
  torus: 4,
  extrusion: 5,
  revolution: 6,
  bezierSet: 7,
} as const;

/** Words of one face in the block. */
export const faceWords = 32;
/** Words of one trim segment in the block. */
export const segmentWords = 20;
/** Words of one patch in the block. */
export const patchWords = 16;
/** Words of one proxy in the block. */
export const proxyWords = 16;
/** Words of the directory. */
export const directoryWords = 16;

const scratchFloat = new Float32Array(1);
const scratchBits = new Uint32Array(scratchFloat.buffer);
const floatOfBits = (bits: number): number => {
  scratchBits[0] = bits >>> 0;
  return scratchFloat[0]!;
};

/** A word stream; each push is one 32-bit word, marked as float or not. */
class WordStream {
  public readonly words: number[] = [];
  public readonly floats: number[] = [];

  public get length(): number {
    return this.words.length;
  }

  public pushUint(value: number): void {
    this.words.push(value >>> 0);
    this.floats.push(0);
  }

  public pushFloat(value: number): void {
    scratchFloat[0] = value;
    this.words.push(scratchBits[0]!);
    this.floats.push(1);
  }

  public pad(count: number): void {
    for (let index = 0; index < count; index += 1) {
      this.pushUint(0);
    }
  }

  public append(other: WordStream): void {
    for (let index = 0; index < other.length; index += 1) {
      this.words.push(other.words[index]!);
      this.floats.push(other.floats[index]!);
    }
  }
}

type SectionReader = {
  uint: (index: number) => number;
  float: (index: number) => number;
  count: number;
};

/** `count` floats of a section from word `start`. */
const floatsOf = (section: SectionReader, start: number, count: number): number[] =>
  Array.from({ length: count }, (_, offset) => section.float(start + offset));

/**
 * Decode a `TFT0` version 0 table, reading f32 values exactly as the GPU sees them.
 *
 * @param bytes - The table bytes.
 * @returns The table and the structural problems found (empty when valid).
 */
// oxlint-disable-next-line max-lines-per-function, complexity -- One pass over the record layout, kept in format order.
export const decodeTable = (bytes: Uint8Array<ArrayBuffer>): { table: DecodedTable; problems: string[] } => {
  const problems: string[] = [];
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(0, true) !== tableMagic) {
    problems.push('not a TFT0 face table');
  }
  if (view.getUint32(4, true) !== 0) {
    problems.push(`table version ${view.getUint32(4, true)} is not the bench's version 0`);
  }
  const headerLength = view.getUint32(8, true);
  const bodyOffset = view.getUint32(12, true);
  const header = JSON.parse(new TextDecoder().decode(bytes.subarray(16, 16 + headerLength))) as TableHeader;
  const body = bytes.slice(bodyOffset);
  const word = (byteOffset: number): number => view.getUint32(bodyOffset + byteOffset, true);
  const reader = (section: { offset: number; length: number } | undefined): SectionReader => {
    if (!section) {
      return { uint: () => 0, float: () => 0, count: 0 };
    }
    if (bodyOffset + section.offset + section.length > bytes.byteLength) {
      problems.push('section past end');
    }
    return {
      uint: (index) => word(section.offset + index * 4),
      float: (index) => floatOfBits(word(section.offset + index * 4)),
      count: section.length / 4,
    };
  };
  const parts: DecodedPart[] = [];
  for (const part of header.parts) {
    const faceSection = reader(part.sections['faces']);
    const surfaceSection = reader(part.sections['surfaces']);
    const loopSection = reader(part.sections['loops']);
    const edgeSection = reader(part.sections['edges']);
    const nodeSection = reader(part.sections['nodes']);
    const referenceSection = reader(part.sections['faceRefs']);
    const faces: DecodedFace[] = [];
    for (let faceIndex = 0; faceIndex < faceSection.count / faceRecordWords; faceIndex += 1) {
      const base = faceIndex * faceRecordWords;
      const kind = faceSection.uint(base);
      const surfaceOffset = faceSection.uint(base + 1);
      const loopOffset = faceSection.uint(base + 2);
      const loopCount = faceSection.uint(base + 3);
      const read3 = (at: number): Vector3 => [
        surfaceSection.float(at),
        surfaceSection.float(at + 1),
        surfaceSection.float(at + 2),
      ];
      const frame: Frame = {
        origin: read3(surfaceOffset),
        x: read3(surfaceOffset + 3),
        y: read3(surfaceOffset + 6),
        z: read3(surfaceOffset + 9),
      };
      let cursor = surfaceOffset + 12;
      let surface: SurfaceRecord;
      switch (kind) {
        case kindCodes.plane: {
          surface = { kind: 'plane', frame };
          break;
        }
        case kindCodes.cylinder: {
          surface = {
            kind: 'cylinder',
            frame,
            radius: surfaceSection.float(cursor),
          };
          break;
        }
        case kindCodes.cone: {
          surface = {
            kind: 'cone',
            frame,
            radius: surfaceSection.float(cursor),
            semiAngle: surfaceSection.float(cursor + 1),
          };
          break;
        }
        case kindCodes.sphere: {
          surface = {
            kind: 'sphere',
            frame,
            radius: surfaceSection.float(cursor),
          };
          break;
        }
        case kindCodes.torus: {
          surface = {
            kind: 'torus',
            frame,
            major: surfaceSection.float(cursor),
            minor: surfaceSection.float(cursor + 1),
          };
          break;
        }
        case kindCodes.bezierSet: {
          const degreeU = surfaceSection.float(cursor);
          const degreeV = surfaceSection.float(cursor + 1);
          const rational = surfaceSection.float(cursor + 2) === 1;
          const count = surfaceSection.float(cursor + 3);
          cursor += 4;
          const patches: BezierPatch[] = [];
          const controlWords = (degreeU + 1) * (degreeV + 1) * 4;
          for (let patch = 0; patch < count; patch += 1) {
            const [u0 = 0, u1 = 0, v0 = 0, v1 = 0] = floatsOf(surfaceSection, cursor, 4);
            const box: [number, number, number, number] = [u0, u1, v0, v1];
            cursor += 4;
            const controlPoints = floatsOf(surfaceSection, cursor, controlWords);
            cursor += controlWords;
            patches.push({ box, controlPoints });
          }
          surface = {
            kind: 'bezierSet',
            frame,
            degreeU,
            degreeV,
            rational,
            patches,
          };
          break;
        }
        case kindCodes.extrusion:
        case kindCodes.revolution: {
          const count = surfaceSection.float(cursor);
          const degree = surfaceSection.float(cursor + 1);
          const rational = surfaceSection.float(cursor + 2) === 1;
          cursor += 3;
          const segments: CurveChain['segments'] = [];
          for (let segment = 0; segment < count; segment += 1) {
            const t0 = surfaceSection.float(cursor);
            const t1 = surfaceSection.float(cursor + 1);
            cursor += 2;
            const controlPoints = floatsOf(surfaceSection, cursor, (degree + 1) * 4);
            cursor += (degree + 1) * 4;
            segments.push({ t0, t1, controlPoints });
          }
          surface = {
            kind: kind === kindCodes.extrusion ? 'extrusion' : 'revolution',
            frame,
            curve: { degree, rational, segments },
          };
          break;
        }
        default: {
          problems.push(`face ${faceIndex}: unknown kind ${kind}`);
          surface = { kind: 'plane', frame };
        }
      }
      const loops: TrimLoop[] = [];
      let loopCursor = loopOffset;
      for (let loopIndex = 0; loopIndex < loopCount; loopIndex += 1) {
        const curveCount = loopSection.uint(loopCursor);
        const outer = loopSection.uint(loopCursor + 1) === 1;
        loopCursor += 2;
        const curves: TrimCurve[] = [];
        let known = true;
        for (let curveIndex = 0; curveIndex < curveCount && known; curveIndex += 1) {
          const type = loopSection.uint(loopCursor);
          loopCursor += 1;
          switch (type) {
            case 0: {
              const [ax = 0, ay = 0, bx = 0, by = 0] = floatsOf(loopSection, loopCursor, 4);
              curves.push({ type: 'line', a: [ax, ay], b: [bx, by] });
              loopCursor += 4;
              break;
            }
            case 1: {
              const [cx = 0, cy = 0, radius = 0, start = 0, sweep = 0] = floatsOf(loopSection, loopCursor, 5);
              curves.push({
                type: 'arc',
                centre: [cx, cy],
                radius,
                start,
                sweep,
              });
              loopCursor += 5;
              break;
            }
            case 2: {
              const degree = loopSection.uint(loopCursor);
              loopCursor += 1;
              const controlPoints = floatsOf(loopSection, loopCursor, (degree + 1) * 3);
              loopCursor += (degree + 1) * 3;
              curves.push({ type: 'bezier', degree, controlPoints });
              break;
            }
            default: {
              problems.push(`face ${faceIndex}: unknown curve type ${type}`);
              known = false;
            }
          }
        }
        loops.push({ outer, curves });
      }
      faces.push({
        kind,
        flags: faceSection.uint(base + 4),
        ordinal: faceSection.uint(base + 5),
        colour: faceSection.uint(base + 6),
        box: [
          faceSection.float(base + 7),
          faceSection.float(base + 8),
          faceSection.float(base + 9),
          faceSection.float(base + 10),
        ],
        surface,
        loops,
      });
    }
    const edges: EdgeRecord[] = [];
    for (let cursor = 0; cursor < edgeSection.count; ) {
      const ordinal = edgeSection.uint(cursor);
      const faceA = edgeSection.uint(cursor + 1);
      const count = edgeSection.uint(cursor + 3);
      const points: number[] = [];
      for (let point = 0; point < count * 3; point += 1) {
        points.push(edgeSection.float(cursor + 4 + point));
      }
      cursor += 4 + count * 3;
      if (faceA !== noFace || count > 0) {
        edges.push({ ordinal, points });
      }
    }
    const nodes: HierarchyNode[] = [];
    for (let node = 0; node < nodeSection.count / nodeRecordWords; node += 1) {
      const base = node * nodeRecordWords;
      const leaf = nodeSection.uint(base + 7);
      nodes.push({
        min: [nodeSection.float(base), nodeSection.float(base + 1), nodeSection.float(base + 2)],
        skip: nodeSection.uint(base + 3),
        max: [nodeSection.float(base + 4), nodeSection.float(base + 5), nodeSection.float(base + 6)],
        count: leaf >>> 24,
        first: leaf & 0xff_ff_ff,
      });
    }
    const references: number[] = [];
    for (let reference = 0; reference < referenceSection.count; reference += 1) {
      references.push(referenceSection.uint(reference));
    }
    const boxSection = reader(part.sections['faceBoxes']);
    const faceBoxes =
      boxSection.count === faces.length * 6
        ? faces.map((_, face) => [0, 1, 2, 3, 4, 5].map((axis) => boxSection.float(face * 6 + axis)))
        : undefined;
    if (!faceBoxes) {
      problems.push(`part ${part.id}: no faceBoxes section (the bench needs the S6 layout)`);
    }
    for (const [index, face] of faces.entries()) {
      if (face.ordinal !== index) {
        problems.push(`face ${index}: ordinal ${face.ordinal} out of order`);
      }
    }
    parts.push({ name: part.name, faces, edges, nodes, references, faceBoxes });
  }
  if (parts.reduce((sum, part) => sum + part.faces.length, 0) > 65_536) {
    problems.push('over 65,536 faces');
  }
  return { table: { header, parts, body }, problems };
};

// ----------------------------------------------------------------------------------------------- Bézier helpers (f64)

const binomials: number[][] = [[1]];
for (let degree = 1; degree <= 24; degree += 1) {
  binomials.push(
    Array.from({ length: degree + 1 }, (_, index) =>
      index === 0 || index === degree ? 1 : binomials[degree - 1]![index - 1]! + binomials[degree - 1]![index]!,
    ),
  );
}

const bernstein = (degree: number, t: number): number[] => {
  const s = 1 - t;
  return Array.from(
    { length: degree + 1 },
    (_, index) => binomials[degree]![index]! * s ** (degree - index) * t ** index,
  );
};

const evaluateHomogeneous = (points: Vector3[], t: number): Vector3 => {
  const weights = bernstein(points.length - 1, t);
  const out: Vector3 = [0, 0, 0];
  for (const [index, point] of points.entries()) {
    for (let axis = 0; axis < 3; axis += 1) {
      out[axis as 0 | 1 | 2] += weights[index]! * point[axis]!;
    }
  }
  return out;
};

const splitHomogeneous = (points: Vector3[], t: number): [Vector3[], Vector3[]] => {
  let current = points.map((point) => [...point] as Vector3);
  const left: Vector3[] = [current[0]!];
  const right: Vector3[] = [current.at(-1)!];
  while (current.length > 1) {
    const previous = current;
    const next: Vector3[] = [];
    for (let index = 0; index < previous.length - 1; index += 1) {
      const following = previous[index + 1]!;
      next.push(previous[index]!.map((value, axis) => value * (1 - t) + following[axis]! * t) as Vector3);
    }
    left.push(next[0]!);
    right.unshift(next.at(-1)!);
    current = next;
  }
  return [left, right];
};

/**
 * Split a homogeneous rational trim curve at its interior v extrema (S4's rule: sample, then ternary search).
 *
 * @param curve - Homogeneous control points (u w, v w, w).
 * @returns Pieces monotone in v.
 */
const monotonePieces = (curve: Vector3[]): Vector3[][] => {
  const vAt = (points: Vector3[], t: number): number => {
    const value = evaluateHomogeneous(points, t);
    return value[1] / value[2];
  };
  const cuts: number[] = [];
  const samples = 128;
  let previous = vAt(curve, 1 / samples) - vAt(curve, 0);
  for (let sample = 1; sample < samples; sample += 1) {
    const delta = vAt(curve, (sample + 1) / samples) - vAt(curve, sample / samples);
    if (delta * previous < 0) {
      let low = (sample - 1) / samples;
      let high = (sample + 1) / samples;
      const isMaximum = previous > 0;
      for (let iteration = 0; iteration < 60; iteration += 1) {
        const first = low + (high - low) / 3;
        const second = high - (high - low) / 3;
        const valueFirst = vAt(curve, first);
        const valueSecond = vAt(curve, second);
        if (isMaximum ? valueFirst < valueSecond : valueFirst > valueSecond) {
          low = first;
        } else {
          high = second;
        }
      }
      cuts.push((low + high) / 2);
    }
    if (delta !== 0) {
      previous = delta;
    }
  }
  const pieces: Vector3[][] = [];
  let rest = curve;
  let start = 0;
  for (const cut of cuts) {
    const [left, right] = splitHomogeneous(rest, (cut - start) / (1 - start));
    pieces.push(left);
    rest = right;
    start = cut;
  }
  pieces.push(rest);
  return pieces;
};

/** One rational Bézier patch of a freeform face: homogeneous control net (u fastest, vec4) over its face domain. */
export type Patch = {
  degreeU: number;
  degreeV: number;
  controlPoints: Float64Array;
  domain: number[];
  face: number;
  part: number;
};

/**
 * Split a control net (u fastest, vec4) at its midpoint along u (direction 0) or v (direction 1).
 *
 * @param patch - The patch the net belongs to (its degrees).
 * @param net - The homogeneous control net.
 * @param direction - 0 splits u, 1 splits v.
 * @returns The low and high halves.
 */
export const splitNet = (patch: Patch, net: Float64Array, direction: 0 | 1): [Float64Array, Float64Array] => {
  const t = 0.5;
  const countU = patch.degreeU + 1;
  const countV = patch.degreeV + 1;
  const left = new Float64Array(net.length);
  const right = new Float64Array(net.length);
  const count = direction === 0 ? countU : countV;
  const lines = direction === 0 ? countV : countU;
  const scratch = new Float64Array(count * 4);
  for (let line = 0; line < lines; line += 1) {
    const at = (index: number): number => (direction === 0 ? (line * countU + index) * 4 : (index * countU + line) * 4);
    for (let index = 0; index < count; index += 1) {
      for (let component = 0; component < 4; component += 1) {
        scratch[index * 4 + component] = net[at(index) + component]!;
      }
    }
    for (let component = 0; component < 4; component += 1) {
      left[at(0) + component] = scratch[component]!;
      right[at(count - 1) + component] = scratch[(count - 1) * 4 + component]!;
    }
    for (let round = 1; round < count; round += 1) {
      for (let index = 0; index < count - round; index += 1) {
        for (let component = 0; component < 4; component += 1) {
          scratch[index * 4 + component] =
            scratch[index * 4 + component]! * (1 - t) + scratch[(index + 1) * 4 + component]! * t;
        }
      }
      for (let component = 0; component < 4; component += 1) {
        left[at(round) + component] = scratch[component]!;
        right[at(count - 1 - round) + component] = scratch[(count - 1 - round) * 4 + component]!;
      }
    }
  }
  return [left, right];
};

/**
 * Box of a homogeneous net's projected control points (the patch lies inside it for positive weights).
 *
 * @param net - The homogeneous control net.
 * @returns Its box.
 */
export const netBox = (net: Float64Array): { min: Vector3; max: Vector3 } => {
  const min: Vector3 = [Infinity, Infinity, Infinity];
  const max: Vector3 = [-Infinity, -Infinity, -Infinity];
  for (let offset = 0; offset < net.length; offset += 4) {
    const weight = net[offset + 3]!;
    for (let axis = 0; axis < 3; axis += 1) {
      const value = net[offset + axis]! / weight;
      min[axis] = Math.min(min[axis]!, value);
      max[axis] = Math.max(max[axis]!, value);
    }
  }
  return { min, max };
};

/** Largest distance of a control point from the bilinear surface through the four corners (S4's flatness). */
const flatness = (patch: Patch, net: Float64Array): number => {
  const countU = patch.degreeU + 1;
  const point = (i: number, j: number): Vector3 => {
    const offset = (j * countU + i) * 4;
    const weight = net[offset + 3]!;
    return [net[offset]! / weight, net[offset + 1]! / weight, net[offset + 2]! / weight];
  };
  const corner00 = point(0, 0);
  const corner10 = point(patch.degreeU, 0);
  const corner01 = point(0, patch.degreeV);
  const corner11 = point(patch.degreeU, patch.degreeV);
  let worst = 0;
  for (let j = 0; j <= patch.degreeV; j += 1) {
    for (let i = 0; i <= patch.degreeU; i += 1) {
      const s = patch.degreeU ? i / patch.degreeU : 0;
      const t = patch.degreeV ? j / patch.degreeV : 0;
      const value = point(i, j);
      let squared = 0;
      for (let axis = 0; axis < 3; axis += 1) {
        const bilinear =
          corner00[axis]! * (1 - s) * (1 - t) +
          corner10[axis]! * s * (1 - t) +
          corner01[axis]! * (1 - s) * t +
          corner11[axis]! * s * t;
        squared += (value[axis]! - bilinear) ** 2;
      }
      worst = Math.max(worst, Math.sqrt(squared));
    }
  }
  return worst;
};

type Proxy = {
  patch: number;
  sub: [number, number, number, number];
  min: Vector3;
  max: Vector3;
};

/** S4's proxy rule: a sub-box diagonal at most 12 mm and flat to 5% of it, at most 6 quad splits deep. */
const buildProxies = (patches: Patch[]): Proxy[] => {
  const proxies: Proxy[] = [];
  const maxDiagonal = 12;
  const maxDepth = 6;
  const flat = 0.05;
  const pad = 1e-3;
  type Visit = {
    index: number;
    net: Float64Array;
    sub: [number, number, number, number];
    depth: number;
  };
  const visit = ({ index, net, sub, depth }: Visit): void => {
    const patch = patches[index]!;
    const box = netBox(net);
    const diagonal = Math.hypot(box.max[0] - box.min[0], box.max[1] - box.min[1], box.max[2] - box.min[2]);
    if (depth < maxDepth && (diagonal > maxDiagonal || flatness(patch, net) > flat * diagonal)) {
      const [s0, s1, t0, t1] = sub;
      const sMid = (s0 + s1) / 2;
      const tMid = (t0 + t1) / 2;
      const [low, high] = splitNet(patch, net, 0);
      const [lowLow, lowHigh] = splitNet(patch, low, 1);
      const [highLow, highHigh] = splitNet(patch, high, 1);
      visit({
        index,
        net: lowLow,
        sub: [s0, sMid, t0, tMid],
        depth: depth + 1,
      });
      visit({
        index,
        net: highLow,
        sub: [sMid, s1, t0, tMid],
        depth: depth + 1,
      });
      visit({
        index,
        net: lowHigh,
        sub: [s0, sMid, tMid, t1],
        depth: depth + 1,
      });
      visit({
        index,
        net: highHigh,
        sub: [sMid, s1, tMid, t1],
        depth: depth + 1,
      });
      return;
    }
    proxies.push({
      patch: index,
      sub,
      min: box.min.map((value) => value - pad) as Vector3,
      max: box.max.map((value) => value + pad) as Vector3,
    });
  };
  for (const [index, patch] of patches.entries()) {
    visit({ index, net: patch.controlPoints, sub: [0, 1, 0, 1], depth: 0 });
  }
  return proxies;
};

// ----------------------------------------------------------------------------------------------------------- packing

/** What the packer did. */
export type PackInfo = {
  faces: number;
  parts: number;
  byKind: Record<string, number>;
  notDrawn: Array<{ part: number; ordinal: number; reason: string }>;
  segments: number;
  patches: number;
  proxies: number;
  nodes: number;
  words: number;
  droppedDanglingCurves: number;
  bounds: number[];
  decodeMilliseconds: number;
  packMilliseconds: number;
};

/** The packed word block and what it came from. */
export type PackedTable = {
  words: Uint32Array;
  isFloat: Uint8Array<ArrayBuffer>;
  info: PackInfo;
  table: DecodedTable;
};

const curveEnds = (curve: TrimCurve): Array<[number, number]> => {
  if (curve.type === 'line') {
    return [curve.a, curve.b];
  }
  if (curve.type === 'arc') {
    return [0, 1].map((end) => [
      curve.centre[0] + curve.radius * Math.cos(curve.start + end * curve.sweep),
      curve.centre[1] + curve.radius * Math.sin(curve.start + end * curve.sweep),
    ]);
  }
  return [0, curve.degree].map((index) => [
    curve.controlPoints[index * 3]! / curve.controlPoints[index * 3 + 2]!,
    curve.controlPoints[index * 3 + 1]! / curve.controlPoints[index * 3 + 2]!,
  ]);
};

/**
 * Even-odd needs closed loops. The extractor may write an internal edge a boolean left inside a face as a one-curve
 * loop, which flips parity over half the face (S6, `spur-gearbox`). Drop dangling chains: repeatedly remove curves
 * with an endpoint no other curve of the loop shares.
 *
 * @param curves - One loop's curves.
 * @param scale - The face's parameter scale, for the joint tolerance.
 * @returns The curves of closed chains.
 */
export const closedCurves = (curves: TrimCurve[], scale: number): TrimCurve[] => {
  const tolerance = 1e-5 * Math.max(scale, 1);
  const near = (a: [number, number], b: [number, number]): boolean =>
    Math.abs(a[0] - b[0]) <= tolerance && Math.abs(a[1] - b[1]) <= tolerance;
  let live = curves.map((curve) => ({ curve, ends: curveEnds(curve) }));
  // At most one pass a curve: each pass that changes anything drops at least one.
  for (const _curve of curves) {
    const current = live;
    const kept = current.filter(
      (entry, index) =>
        near(entry.ends[0]!, entry.ends[1]!) ||
        entry.ends.every((end) =>
          current.some((other, otherIndex) => otherIndex !== index && other.ends.some((point) => near(end, point))),
        ),
    );
    if (kept.length === live.length) {
      break;
    }
    live = kept;
  }
  return live.map((entry) => entry.curve);
};

const pushSegments = (segments: WordStream, curve: TrimCurve): void => {
  if (curve.type === 'line') {
    segments.pushUint(0);
    segments.pushUint(1);
    segments.pad(2);
    for (const value of [
      Math.min(curve.a[0], curve.b[0]),
      Math.max(curve.a[0], curve.b[0]),
      Math.min(curve.a[1], curve.b[1]),
      Math.max(curve.a[1], curve.b[1]),
      ...curve.a,
      ...curve.b,
    ]) {
      segments.pushFloat(value);
    }
    segments.pad(8);
    return;
  }
  if (curve.type === 'arc') {
    segments.pushUint(1);
    segments.pushUint(2);
    segments.pad(2);
    const [cu, cv] = curve.centre;
    for (const value of [
      cu - curve.radius,
      cu + curve.radius,
      cv - curve.radius,
      cv + curve.radius,
      cu,
      cv,
      curve.radius,
      curve.start,
      curve.sweep,
    ]) {
      segments.pushFloat(value);
    }
    segments.pad(7);
    return;
  }
  const homogeneous: Vector3[] = [];
  for (let index = 0; index <= curve.degree; index += 1) {
    homogeneous.push([
      curve.controlPoints[index * 3]!,
      curve.controlPoints[index * 3 + 1]!,
      curve.controlPoints[index * 3 + 2]!,
    ]);
  }
  for (const piece of monotonePieces(homogeneous)) {
    const us = piece.map((point) => point[0] / point[2]);
    const v0 = piece[0]![1] / piece[0]![2];
    const v1 = piece.at(-1)![1] / piece.at(-1)![2];
    segments.pushUint(2);
    segments.pushUint(piece.length - 1);
    segments.pad(2);
    segments.pushFloat(Math.min(...us));
    segments.pushFloat(Math.max(...us));
    segments.pushFloat(Math.min(v0, v1));
    segments.pushFloat(Math.max(v0, v1));
    for (let index = 0; index < 4; index += 1) {
      const point = piece[Math.min(index, piece.length - 1)]!;
      segments.pushFloat(point[0]);
      segments.pushFloat(point[1]);
      segments.pushFloat(point[2]);
    }
  }
};

/**
 * The rational Bézier patches the presenter draws for a freeform face (`bezierSet` or `extrusion`), else none.
 *
 * @param face - The face record.
 * @param globalFace - The face's index in the block.
 * @param part - The face's part.
 * @returns Its patches.
 */
export const facePatches = (face: DecodedFace, globalFace: number, part: number): Patch[] => {
  const { surface } = face;
  if (surface.kind === 'bezierSet') {
    return surface.patches.map((patch) => {
      const net = new Float64Array((surface.degreeU + 1) * (surface.degreeV + 1) * 4);
      for (let i = 0; i <= surface.degreeU; i += 1) {
        for (let j = 0; j <= surface.degreeV; j += 1) {
          const source = (i * (surface.degreeV + 1) + j) * 4;
          for (let component = 0; component < 4; component += 1) {
            net[(j * (surface.degreeU + 1) + i) * 4 + component] = patch.controlPoints[source + component]!;
          }
        }
      }
      return {
        degreeU: surface.degreeU,
        degreeV: surface.degreeV,
        controlPoints: net,
        domain: patch.box,
        face: globalFace,
        part,
      };
    });
  }
  if (surface.kind === 'extrusion') {
    // P(u, v) = C(u) + v Z: exactly a (degree, 1) rational patch for each profile segment over [t0, t1] x [v0, v1].
    const [v0 = 0, v1 = 0] = face.box.slice(2, 4);
    const axis = surface.frame.z;
    const { degree } = surface.curve;
    return surface.curve.segments.map((segment) => {
      const net = new Float64Array((degree + 1) * 2 * 4);
      for (let j = 0; j < 2; j += 1) {
        for (let i = 0; i <= degree; i += 1) {
          const v = j === 0 ? v0 : v1;
          const weight = segment.controlPoints[i * 4 + 3]!;
          const offset = (j * (degree + 1) + i) * 4;
          for (let component = 0; component < 3; component += 1) {
            net[offset + component] = segment.controlPoints[i * 4 + component]! + weight * v * axis[component]!;
          }
          net[offset + 3] = weight;
        }
      }
      return {
        degreeU: degree,
        degreeV: 1,
        controlPoints: net,
        domain: [segment.t0, segment.t1, v0, v1],
        face: globalFace,
        part,
      };
    });
  }
  return [];
};

const analyticKinds: Record<string, number> = {
  plane: 0,
  cylinder: 1,
  cone: 2,
  sphere: 3,
  torus: 4,
};

const surfaceParameters = (surface: SurfaceRecord): [number, number] => {
  switch (surface.kind) {
    case 'cylinder':
    case 'sphere': {
      return [surface.radius, 0];
    }
    case 'cone': {
      return [surface.radius, surface.semiAngle];
    }
    case 'torus': {
      return [surface.major, surface.minor];
    }
    default: {
      return [0, 0];
    }
  }
};

/**
 * Decode a table and pack it into the bench's word block.
 *
 * @param bytes - The table bytes (`TFT0` version 0).
 * @returns The packed block.
 */
// oxlint-disable-next-line max-lines-per-function -- One layout pass, in block order, as the WGSL reads it.
export const packTable = (bytes: Uint8Array<ArrayBuffer>): PackedTable => {
  const started = performance.now();
  const { table, problems } = decodeTable(bytes);
  if (problems.length > 0) {
    throw new Error(`The face table is not valid: ${problems.slice(0, 5).join('; ')}`);
  }
  const decoded = performance.now();
  const info: PackInfo = {
    faces: 0,
    parts: table.parts.length,
    byKind: {},
    notDrawn: [],
    segments: 0,
    patches: 0,
    proxies: 0,
    nodes: 0,
    words: 0,
    droppedDanglingCurves: 0,
    bounds: table.header.bounds,
    decodeMilliseconds: decoded - started,
    packMilliseconds: 0,
  };
  const faceList: Array<{ part: number; face: DecodedFace; box: number[] }> = [];
  const faceBase: number[] = [];
  for (const [partIndex, part] of table.parts.entries()) {
    faceBase.push(faceList.length);
    for (const [index, face] of part.faces.entries()) {
      faceList.push({ part: partIndex, face, box: part.faceBoxes![index]! });
    }
  }
  info.faces = faceList.length;

  const segments = new WordStream();
  const controlPoints = new WordStream();
  const patches: Patch[] = [];
  const patchControlWord: number[] = [];
  const faceSegments: Array<[number, number]> = [];
  const faceFirstPatch: Array<[number, number]> = [];
  const faceKinds: number[] = [];
  for (const [globalFace, { part, face }] of faceList.entries()) {
    const { surface } = face;
    const segmentStart = segments.length;
    const isPatchFace = surface.kind === 'bezierSet' || surface.kind === 'extrusion';
    const kind = isPatchFace ? 7 : (analyticKinds[surface.kind] ?? 255);
    info.byKind[surface.kind] = (info.byKind[surface.kind] ?? 0) + 1;
    if (kind === 255) {
      info.notDrawn.push({
        part,
        ordinal: face.ordinal,
        reason: `surface kind ${surface.kind} has no program path`,
      });
    }
    // Bézier faces with the natural boundary take no trim test (S4 defect 4); analytic faces keep S2's semantics.
    if (!(isPatchFace && (face.flags & untrimmedFlag) !== 0)) {
      const scale = Math.max(...face.box.map((value) => Math.abs(value)));
      for (const loop of face.loops) {
        const kept = closedCurves(loop.curves, scale);
        info.droppedDanglingCurves += loop.curves.length - kept.length;
        for (const curve of kept) {
          pushSegments(segments, curve);
        }
      }
    }
    faceSegments.push([segmentStart, (segments.length - segmentStart) / segmentWords]);
    const first = patches.length;
    for (const patch of facePatches(face, globalFace, part)) {
      patches.push(patch);
      patchControlWord.push(controlPoints.length);
      for (const value of patch.controlPoints) {
        controlPoints.pushFloat(value);
      }
    }
    faceFirstPatch.push([first, patches.length - first]);
    faceKinds.push(kind);
  }
  const proxies = buildProxies(patches);

  // The hierarchy: each part's nodes, re-based to global node and reference indices.
  const nodes = new WordStream();
  const references = new WordStream();
  const partDirectory = new WordStream();
  for (const [partIndex, part] of table.parts.entries()) {
    const nodeBase = nodes.length / 8;
    const referenceBase = references.length;
    partDirectory.pushUint(nodeBase);
    partDirectory.pushUint(part.nodes.length);
    partDirectory.pad(2);
    for (const node of part.nodes) {
      for (const value of node.min) {
        nodes.pushFloat(value);
      }
      nodes.pushUint(nodeBase + node.skip);
      for (const value of node.max) {
        nodes.pushFloat(value);
      }
      nodes.pushUint(node.count > 0 ? ((node.count << 24) | (referenceBase + node.first)) >>> 0 : 0);
    }
    for (const reference of part.references) {
      references.pushUint(faceBase[partIndex]! + reference);
    }
  }

  const block = new WordStream();
  const faceCount = faceList.length;
  const facesOffset = directoryWords;
  const segmentsOffset = facesOffset + faceCount * faceWords;
  const patchOffset = segmentsOffset + segments.length;
  const proxyOffset = patchOffset + patches.length * patchWords;
  const nodeOffset = proxyOffset + proxies.length * proxyWords;
  const referenceOffset = nodeOffset + nodes.length;
  const partOffset = referenceOffset + references.length;
  const controlOffset = partOffset + partDirectory.length;
  for (const value of [
    0x30_47_36_53,
    faceCount,
    facesOffset,
    segmentsOffset,
    patches.length,
    patchOffset,
    proxies.length,
    proxyOffset,
    controlOffset,
    table.parts.length,
    segments.length / segmentWords,
    nodeOffset,
    referenceOffset,
    partOffset,
  ]) {
    block.pushUint(value);
  }
  block.pad(2);
  for (const [globalFace, { part, face, box }] of faceList.entries()) {
    const { frame } = face.surface;
    block.pushUint(faceKinds[globalFace]!);
    block.pushUint(segmentsOffset + faceSegments[globalFace]![0]);
    block.pushUint(faceSegments[globalFace]![1]);
    block.pushUint(face.flags);
    block.pushUint(face.ordinal);
    block.pushUint(part);
    block.pushUint(faceFirstPatch[globalFace]![0]);
    block.pushUint(faceFirstPatch[globalFace]![1]);
    for (const value of [...face.box, ...frame.origin, ...frame.x, ...frame.y, ...frame.z]) {
      block.pushFloat(value);
    }
    const [p0, p1] = surfaceParameters(face.surface);
    block.pushFloat(p0);
    block.pushFloat(p1);
    for (const value of box) {
      block.pushFloat(value);
    }
  }
  block.append(segments);
  for (const [index, patch] of patches.entries()) {
    block.pushUint(patch.degreeU);
    block.pushUint(patch.degreeV);
    block.pushUint(patch.face);
    block.pushUint(controlOffset + patchControlWord[index]!);
    for (const value of patch.domain) {
      block.pushFloat(value);
    }
    block.pad(8);
  }
  for (const proxy of proxies) {
    block.pushUint(proxy.patch);
    block.pushUint(patches[proxy.patch]!.part);
    block.pad(2);
    for (const value of proxy.sub) {
      block.pushFloat(value);
    }
    for (const value of proxy.min) {
      block.pushFloat(value);
    }
    block.pushUint(0);
    for (const value of proxy.max) {
      block.pushFloat(value);
    }
    block.pushUint(0);
  }
  // The hierarchy's references are rewritten to global node indices: a leaf's first reference is global already.
  block.append(nodes);
  block.append(references);
  block.append(partDirectory);
  block.append(controlPoints);
  info.segments = segments.length / segmentWords;
  info.patches = patches.length;
  info.proxies = proxies.length;
  info.nodes = nodes.length / 8;
  info.words = block.length;
  info.packMilliseconds = performance.now() - decoded;
  return {
    words: Uint32Array.from(block.words),
    isFloat: Uint8Array.from(block.floats),
    info,
    table,
  };
};

/**
 * The table's palette (linear RGB), the per-face palette index of each part, and its edge polylines as segments
 * (start xyz, part bits, end xyz, edge id bits), for shading and lines.
 *
 * @param packed - The packed table.
 * @returns Scene data.
 */
export const tableSceneData = (
  packed: PackedTable,
): {
  palette: Float32Array;
  facePalette: Uint32Array;
  segments: Float32Array;
  edges: number;
} => {
  const { table } = packed;
  const paletteSection = table.header.sections.find((section) => section.name === 'palette');
  const paletteWords = paletteSection
    ? new Float32Array(table.body.slice(paletteSection.offset, paletteSection.offset + paletteSection.length).buffer)
    : undefined;
  const paletteCount = paletteWords ? paletteWords.length / 5 : table.parts.length;
  const palette = new Float32Array(Math.max(paletteCount, 1) * 4);
  for (let index = 0; index < paletteCount; index += 1) {
    palette.set(
      paletteWords
        ? [paletteWords[index * 5]!, paletteWords[index * 5 + 1]!, paletteWords[index * 5 + 2]!, 1]
        : [0.5, 0.5, 0.5, 1],
      index * 4,
    );
  }
  const facePalette: number[] = Array.from({ length: table.parts.length }, () => 0);
  for (const [partIndex, part] of table.parts.entries()) {
    facePalette[partIndex] = facePalette.length;
    for (const face of part.faces) {
      facePalette.push(face.colour);
    }
  }
  const segments: number[] = [];
  let edges = 0;
  for (const [partIndex, part] of table.parts.entries()) {
    for (const edge of part.edges) {
      edges += 1;
      for (let point = 0; point + 5 < edge.points.length; point += 3) {
        segments.push(
          edge.points[point]!,
          edge.points[point + 1]!,
          edge.points[point + 2]!,
          floatOfBits(partIndex),
          edge.points[point + 3]!,
          edge.points[point + 4]!,
          edge.points[point + 5]!,
          floatOfBits(((partIndex << 16) | edge.ordinal) + 1),
        );
      }
    }
  }
  return {
    palette,
    facePalette: Uint32Array.from(facePalette),
    segments: Float32Array.from(segments),
    edges,
  };
};

/** Bits of an f32, for ids carried in float arrays. */
export const floatBits = (bits: number): number => floatOfBits(bits);
