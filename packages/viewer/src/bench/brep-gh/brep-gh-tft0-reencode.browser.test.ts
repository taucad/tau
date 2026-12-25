/**
 * Hardware bench kit (W20): the fixture generator's re-encode of the released extractor's `TFT0` table into face table
 * version 1 (`tau.face-table/1`), as the contract's § 15 maps a fixture re-encode. Node only: the generator runs it,
 * the bench never does.
 *
 * This module only maps `TFT0` records to version 1 record layouts (`FaceTablePartInput`). Everything the contract
 * owns comes from `@taucad/brep-table-core`: `normalizeFrames` makes left-handed kernel frames right-handed (§ 6),
 * and `writeFaceTable` derives the face and loop boxes, writes the container, header, word directory and structure
 * signature, decides `ids.complete` from the ids, and validates what it wrote (strict).
 *
 * Re-encode choices (§ 15 and G2 ruling 17): kind 5 extrusions become one degree (n, 1) Bézier patch a profile segment
 * with the identity frame and part-space poles; the single `TFT0` tolerance is written to both `surfaceFit` and
 * `trimApproximation`, and `build.extractor` names the re-encode; face words 11 and 12 are zero; a material is
 * `authored` unless it is the fork's default grey; a Bézier trim is rational when a weight differs from 1. The
 * kernel's face boxes are not carried over: the core recomputes them from the written words. `closed`, the component
 * ids, the edge deflection and the ids are inputs: the generator takes them from the kernel and the mesh of the same
 * build.
 */

// oxlint-disable no-bitwise -- Word layouts, flags and curve headers are bit fields.

import {
  curveType,
  faceFlag,
  faceKind,
  identityTransform,
  normalizeFrames,
  writeFaceTable,
} from '@taucad/brep-table-core';
import type { FaceTableInput, FaceTablePartInput, MaterialInput, OrdinalIds } from '@taucad/brep-table-core';

/** `TFT0`: the spike layout of the released extractor (fork release 1). */
const magicTft0 = 0x30_54_46_54;
/** A rational trim curve (§ 5.5, curve header bit 16). */
const curveRationalFlag = 1 << 16;
/** The identity frame of a surface record (§ 5.7): origin, x, y, z. */
const identityFrame = [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1];
/** Words a face record (§ 5.1). */
const faceWords = 16;

const scratchFloat = new Float32Array(1);
const scratchBits = new Uint32Array(scratchFloat.buffer);
const bitsOf = (value: number): number => {
  scratchFloat[0] = value;
  return scratchBits[0]!;
};
const floatOf = (bits: number): number => {
  scratchBits[0] = bits >>> 0;
  return scratchFloat[0]!;
};

type Tft0Curve = { type: number; degree: number; words: number[] };

/** A `TFT0` face: its 16 words, its surface record's words and its loops. */
type Tft0Face = {
  words: number[];
  surface: number[];
  loops: Array<{ outer: boolean; curves: Tft0Curve[] }>;
};

/** A `TFT0` part as the re-encode reads it. */
type Tft0Part = {
  name: string;
  bounds: number[];
  colour: number;
  faces: Tft0Face[];
  edges: Array<{
    ordinal: number;
    faceA: number;
    faceB: number;
    points: number[];
  }>;
  faceBoxes: number[];
};

/** A `TFT0` table: the parts, their palette (5 words a part) and the single tolerance. */
type Tft0Table = { parts: Tft0Part[]; palette: number[]; tolerance: number };

type Tft0Header = {
  tolerance: number;
  parts: Array<{
    name: string;
    bounds: number[];
    color: number;
    sections: Record<string, { offset: number; length: number }>;
  }>;
  sections: Array<{ name: string; offset: number; length: number }>;
};

/** Length in words of a `TFT0` surface record (counts are `f32` there). */
const tft0RecordLength = (kind: number, surface: number[], at: number): number => {
  switch (kind) {
    case faceKind.plane: {
      return 12;
    }
    case faceKind.cylinder:
    case faceKind.sphere: {
      return 13;
    }
    case faceKind.cone:
    case faceKind.torus: {
      return 14;
    }
    case faceKind.bezierSet: {
      const [degreeU, degreeV, , count] = [0, 1, 2, 3].map((k) => floatOf(surface[at + 12 + k]!));
      return 16 + count! * (4 + 4 * (degreeU! + 1) * (degreeV! + 1));
    }
    case 5:
    case 6: {
      return 15 + floatOf(surface[at + 12]!) * (2 + 4 * (floatOf(surface[at + 13]!) + 1));
    }
    default: {
      throw new Error(`TFT0 face kind ${kind} has no record length`);
    }
  }
};

/**
 * Read a `TFT0` table word for word (nothing rounded).
 *
 * @param bytes - The released extractor's `encodeFaceTable` output.
 * @returns The table.
 */
// oxlint-disable-next-line max-lines-per-function -- One pass over the variable-length streams.
export const readTft0 = (bytes: Uint8Array<ArrayBuffer>): Tft0Table => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(0, true) !== magicTft0) {
    throw new Error('not a TFT0 table');
  }
  const headerLength = view.getUint32(8, true);
  const bodyOffset = view.getUint32(12, true);
  const header = JSON.parse(new TextDecoder().decode(bytes.subarray(16, 16 + headerLength))) as Tft0Header;
  const wordsOf = (section: { offset: number; length: number } | undefined): number[] =>
    section
      ? Array.from({ length: section.length / 4 }, (_, k) => view.getUint32(bodyOffset + section.offset + k * 4, true))
      : [];
  const parts = header.parts.map((part): Tft0Part => {
    const faceWords = wordsOf(part.sections['faces']);
    const surfaceWords = wordsOf(part.sections['surfaces']);
    const loopWords = wordsOf(part.sections['loops']);
    const edgeWords = wordsOf(part.sections['edges']);
    const faces: Tft0Face[] = [];
    for (let face = 0; face * 16 < faceWords.length; face += 1) {
      const words = faceWords.slice(face * 16, face * 16 + 16);
      const [kind = 0, surfaceOffset = 0, loopOffset = 0, loopCount = 0] = words;
      const surface = surfaceWords.slice(
        surfaceOffset,
        surfaceOffset + tft0RecordLength(kind, surfaceWords, surfaceOffset),
      );
      const loops: Tft0Face['loops'] = [];
      let cursor = loopOffset;
      for (let loop = 0; loop < loopCount; loop += 1) {
        const curveCount = loopWords[cursor]!;
        const outer = loopWords[cursor + 1] === 1;
        cursor += 2;
        const curves: Tft0Curve[] = [];
        for (let curve = 0; curve < curveCount; curve += 1) {
          const type = loopWords[cursor]!;
          cursor += 1;
          let degree = 0;
          let length: number;
          switch (type) {
            case curveType.line: {
              length = 4;
              break;
            }
            case curveType.arc: {
              length = 5;
              break;
            }
            case curveType.bezier: {
              degree = loopWords[cursor]!;
              cursor += 1;
              length = (degree + 1) * 3;
              break;
            }
            default: {
              throw new Error(`part ${part.name} face ${face}: TFT0 curve type ${type}`);
            }
          }
          curves.push({
            type,
            degree,
            words: loopWords.slice(cursor, cursor + length),
          });
          cursor += length;
        }
        loops.push({ outer, curves });
      }
      faces.push({ words, surface, loops });
    }
    const edges: Tft0Part['edges'] = [];
    for (let cursor = 0; cursor < edgeWords.length; ) {
      const count = edgeWords[cursor + 3]!;
      edges.push({
        ordinal: edgeWords[cursor]!,
        faceA: edgeWords[cursor + 1]!,
        faceB: edgeWords[cursor + 2]!,
        points: edgeWords.slice(cursor + 4, cursor + 4 + count * 3),
      });
      cursor += 4 + count * 3;
    }
    return {
      name: part.name,
      bounds: part.bounds,
      colour: part.color,
      faces,
      edges,
      faceBoxes: wordsOf(part.sections['faceBoxes']),
    };
  });
  const palette = wordsOf(header.sections.find((section) => section.name === 'palette'));
  return { parts, palette, tolerance: header.tolerance };
};

/** The version 1 record of a `TFT0` face (§ 6), with its flags and parameter box, frames as the kernel wrote them. */
// oxlint-disable-next-line max-lines-per-function -- One case a kind.
const mapSurface = (
  face: Tft0Face,
  stats: ReencodeStats,
): { kind: number; record: number[]; flags: number; box: number[] } => {
  const s = face.surface;
  const kind = face.words[0]!;
  const flags = face.words[4]! & 0xf;
  const box = face.words.slice(7, 11);
  if (kind <= faceKind.torus) {
    return { kind, record: [...s], flags, box };
  }
  if (kind === faceKind.bezierSet) {
    const [degreeU, degreeV, rational, count] = [0, 1, 2, 3].map((k) => floatOf(s[12 + k]!));
    const record = [...s.slice(0, 12), degreeU!, degreeV!, rational === 1 ? 1 : 0, count!];
    let cursor = 16;
    for (let patch = 0; patch < count!; patch += 1) {
      record.push(...s.slice(cursor, cursor + 4));
      cursor += 4;
      // TFT0 stores pole (i, j) at i(degV + 1) + j, v fastest; version 1 at i + j(degU + 1), u fastest.
      for (let j = 0; j <= degreeV!; j += 1) {
        for (let i = 0; i <= degreeU!; i += 1) {
          const source = cursor + (i * (degreeV! + 1) + j) * 4;
          record.push(...s.slice(source, source + 4));
        }
      }
      cursor += (degreeU! + 1) * (degreeV! + 1) * 4;
    }
    return { kind, record, flags, box };
  }
  if (kind === 5) {
    // P(u, v) = C(u) + v·Z: exactly one (degree, 1) rational patch a profile segment over [t0, t1] × [v0, v1].
    stats.extrusionsToBezier += 1;
    const axis = [floatOf(s[9]!), floatOf(s[10]!), floatOf(s[11]!)];
    const [count, degree, rational] = [0, 1, 2].map((k) => floatOf(s[12 + k]!));
    const [v0, v1] = [floatOf(box[2]!), floatOf(box[3]!)];
    const record = [...identityFrame.map((value) => bitsOf(value)), degree!, 1, rational === 1 ? 1 : 0, count!];
    let cursor = 15;
    for (let segment = 0; segment < count!; segment += 1) {
      record.push(s[cursor]!, s[cursor + 1]!, box[2]!, box[3]!);
      cursor += 2;
      const poles = s.slice(cursor, cursor + (degree! + 1) * 4).map((bits) => floatOf(bits));
      cursor += (degree! + 1) * 4;
      for (const v of [v0, v1]) {
        for (let i = 0; i <= degree!; i += 1) {
          const weight = poles[i * 4 + 3]!;
          for (let component = 0; component < 3; component += 1) {
            record.push(bitsOf(poles[i * 4 + component]! + weight * v * axis[component]!));
          }
          record.push(bitsOf(weight));
        }
      }
    }
    return { kind: faceKind.bezierSet, record, flags, box };
  }
  throw new Error(`TFT0 face kind ${kind} has no version 1 mapping in the fixture re-encode (§ 15)`);
};

/** A curve's version 1 words (header and 7 words) and its poles (bits). */
const mapCurve = (curve: Tft0Curve): { words: number[]; poles: number[] } => {
  const w = [...curve.words];
  if (curve.type === curveType.line) {
    return { words: [curveType.line, ...w, 0, 0, 0], poles: [] };
  }
  if (curve.type === curveType.arc) {
    return { words: [curveType.arc, ...w, 0, 0], poles: [] };
  }
  const rational = w.some((bits, k) => k % 3 === 2 && floatOf(bits) !== 1);
  const header = (curveType.bezier | (curve.degree << 8) | (rational ? curveRationalFlag : 0)) >>> 0;
  return { words: [header, 0, 0, 0, 0, 0, 0, 0], poles: w };
};

/** What a `TFT0` table does not carry (§ 15), from the kernel and the mesh of the same build. */
export type ReencodeInputs = {
  build: FaceTableInput['build'];
  edgeTolerance: { linear: number; angular: number };
  parts: Array<{
    componentId: string;
    selector: string;
    closed: boolean;
    ids: { kernel: OrdinalIds; mesh: OrdinalIds };
  }>;
};

/** What the re-encode changed. */
export type ReencodeStats = {
  faces: number;
  framesMadeRightHanded: number;
  extrusionsToBezier: number;
};

/**
 * Re-encode a `TFT0` table into the version 1 writer input (§ 15, fixtures only), frames made right-handed.
 *
 * @param bytes - The `TFT0` bytes.
 * @param inputs - What `TFT0` does not carry.
 * @returns The core writer's input and what the mapping did.
 */
// oxlint-disable-next-line max-lines-per-function -- One pass over each part's faces, loops and edges.
export const reencodeTft0 = (
  bytes: Uint8Array<ArrayBuffer>,
  inputs: ReencodeInputs,
): { input: FaceTableInput; stats: ReencodeStats } => {
  const table = readTft0(bytes);
  const stats: ReencodeStats = {
    faces: 0,
    framesMadeRightHanded: 0,
    extrusionsToBezier: 0,
  };
  const parts = table.parts.map((part, partIndex): FaceTablePartInput => {
    const faces: number[] = [];
    const surfaces: number[] = [];
    const loops: number[] = [];
    const curves: number[] = [];
    const poles: number[] = [];
    for (const [ordinal, face] of part.faces.entries()) {
      stats.faces += 1;
      const { kind, record, flags, box } = mapSurface(face, stats);
      const surfaceOffset = surfaces.length;
      surfaces.push(...record);
      const firstLoop = loops.length / 4;
      // An untrimmed face has no loops (§ 5.1 word 3).
      for (const loop of (flags & faceFlag.untrimmed) === 0 ? face.loops : []) {
        loops.push(curves.length / 8, loop.curves.length, loop.outer ? 1 : 0, 0);
        for (const curve of loop.curves) {
          const mapped = mapCurve(curve);
          if (mapped.poles.length > 0) {
            mapped.words[1] = poles.length / 3;
            poles.push(...mapped.poles);
          }
          curves.push(...mapped.words);
        }
      }
      const loopCount = loops.length / 4 - firstLoop;
      // Words 11 and 12 (the built content hash) are reserved zero (G2 ruling 17, D9).
      faces.push(kind, surfaceOffset, firstLoop, loopCount, flags, ordinal, partIndex, ...box, 0, 0, 0, 0, 0);
    }
    const edges: number[] = [];
    const edgePoints: number[] = [];
    for (const [index, edge] of part.edges.entries()) {
      if (edge.ordinal !== index) {
        throw new Error(`part ${partIndex}: edge ordinal ${edge.ordinal} at record ${index}`);
      }
      edges.push(edge.faceA, edge.faceB, edgePoints.length / 3, edge.points.length / 3);
      edgePoints.push(...edge.points);
    }
    const extra = inputs.parts[partIndex];
    if (!extra) {
      throw new Error(`part ${partIndex}: no component id or closed flag`);
    }
    const u32 = (values: number[]): Uint32Array => Uint32Array.from(values, (value) => value >>> 0);
    const f32 = (values: number[]): Float32Array => new Float32Array(u32(values).buffer);
    const input: FaceTablePartInput = {
      name: part.name,
      componentId: extra.componentId,
      selector: extra.selector,
      closed: extra.closed,
      material: partIndex,
      sections: {
        faces: u32(faces),
        surfaces: u32(surfaces),
        loops: u32(loops),
        curves: u32(curves),
        trimPoles: f32(poles),
        edges: u32(edges),
        edgePoints: f32(edgePoints),
      },
      tolerance: {
        surfaceFit: table.tolerance,
        trimApproximation: table.tolerance,
      },
      ids: extra.ids,
    };
    const normalized = normalizeFrames(input);
    // A re-framed face has its `z` turned round; a plane keeps its `reversed` flag (§ 6).
    for (let face = 0; face < part.faces.length; face += 1) {
      const z = input.sections.faces[face * faceWords + 1]! + 9;
      if ([z, z + 1, z + 2].some((at) => normalized.sections.surfaces[at] !== input.sections.surfaces[at])) {
        stats.framesMadeRightHanded += 1;
      }
    }
    return normalized;
  });
  const materials = parts.map((_, index): MaterialInput => {
    const [r, g, b, roughness, metallic] = table.palette.slice(index * 5, index * 5 + 5).map((bits) => floatOf(bits));
    const isDefault = r === Math.fround(0.6) && g === Math.fround(0.6) && b === Math.fround(0.62);
    return {
      authored: !isDefault,
      colour: [r!, g!, b!],
      opacity: 1,
      roughness: roughness!,
      metallic: metallic!,
    };
  });
  return {
    input: {
      build: inputs.build,
      parts,
      instances: parts.map((part, index) => ({
        part: index,
        transform: identityTransform,
        name: part.name,
      })),
      materials,
      edgeTolerance: inputs.edgeTolerance,
    },
    stats,
  };
};

/**
 * Re-encode a `TFT0` table and write it as version 1 with the core's writer.
 *
 * @param bytes - The `TFT0` bytes.
 * @param inputs - What `TFT0` does not carry.
 * @returns The version 1 bytes and what the mapping did.
 * @throws When the core's writer refuses the table (its strict validation, V1 to V15).
 */
export const writeFromTft0 = (
  bytes: Uint8Array<ArrayBuffer>,
  inputs: ReencodeInputs,
): {
  table: Uint8Array<ArrayBuffer>;
  input: FaceTableInput;
  stats: ReencodeStats;
} => {
  const { input, stats } = reencodeTft0(bytes, inputs);
  const written = writeFaceTable(input);
  if (!written.ok) {
    const codes = written.issues.slice(0, 5).map((issue) => `${issue.code}: ${issue.message}`);
    throw new Error(
      `brep-table-core refused the re-encoded table (${written.issues.length} issues): ${codes.join('; ')}`,
    );
  }
  return { table: written.value, input, stats };
};
