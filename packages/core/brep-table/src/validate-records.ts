/* oxlint-disable no-bitwise -- Face, loop and curve records pack flags into 32-bit words. */
/**
 * The rules of face-table-v1.md § 14 that read a part's records: V5 (loops), V7 (face frames), V8 (derived boxes),
 * V9 (faces and surface records), V10 (curves), V13 (face materials) and V15 (trims inside the face).
 */

import {
  curveRationalFlag,
  curveType,
  faceFlag,
  faceFlagMask,
  faceKind,
  faceTableLimits,
  intersectionFlagMask,
  loopOuterFlag,
  none,
  recordWords,
  reservedFaceKind,
  retiredFaceKinds,
} from '#constants.js';
import { curveExtent, curveInside } from '#curve-extent.js';
import { computeFaceBox } from '#derived.js';
import type { TableIssue } from '#issues.js';
import {
  curveBox,
  curveEnds,
  curveHeader,
  faceParameterBox,
  joinTolerance,
  loopBox,
  surfaceRecordLength,
  surfaceU32Words,
} from '#records.js';
import type { ParameterBox, PartWords } from '#records.js';
import { partWordsOf } from '#table.js';
import { roundDown, roundUp } from '#words.js';
import type { FaceTable } from '#table.js';

/** The largest arc `|sweep|`: the `f32` value of 2π (rule V10, PA-2). */
export const maxArcSweep = Math.fround(2 * Math.PI);

/** Options of the rules that read records. */
export type RecordRuleOptions = Readonly<{
  strict: boolean;
  materialCount: number;
}>;

type Context = Readonly<{
  part: number;
  words: PartWords;
  counts: FaceTable['header']['parts'][number]['counts'];
  issues: TableIssue[];
}>;

// oxlint-disable-next-line max-params -- Context, rule, code, message and locator.
const issue = (
  context: Context,
  rule: number,
  code: TableIssue['code'],
  message: string,
  extra: Partial<TableIssue>,
): void => {
  context.issues.push({ code, rule, message, part: context.part, ...extra });
};

/**
 * Runs the record rules on one part.
 *
 * @param table - The table, whose directory passed V2 and V3.
 * @param part - The part index.
 * @param options - Strictness and the material count.
 * @returns The issues found.
 */
export function checkPartRecords(table: FaceTable, part: number, options: RecordRuleOptions): TableIssue[] {
  const context: Context = {
    part,
    words: partWordsOf(table, part),
    counts: table.header.parts[part]!.counts,
    issues: [],
  };
  const intersectionFaces = checkLoops(context);
  checkCurves(context, intersectionFaces.owner);
  checkFaces(context, intersectionFaces.faces, options.materialCount);
  checkEdges(context, table.words(part, 'edges'), table.floats(part, 'edgePoints'));
  checkDerived(context, options.strict);
  return context.issues;
}

/**
 * V5 and V15: loops are non-empty, closed within the face's join tolerance, made of non-degenerate curves, and lie
 * inside the face's parameter box. Also finds the faces that hold a type 3 curve (for V10's `vray` check).
 */
// oxlint-disable-next-line max-lines-per-function, complexity -- One pass over the loops of every face.
const checkLoops = (context: Context): { faces: Set<number>; owner: Int32Array } => {
  const { words, counts } = context;
  const intersectionFaces = new Set<number>();
  const curveOwner = new Int32Array(counts.curves).fill(-1);
  for (let face = 0; face < counts.faces; face++) {
    const base = face * recordWords.face;
    const firstLoop = words.faces[base + 2]!;
    const loopCount = words.faces[base + 3]!;
    const flags = words.faces[base + 4]!;
    const box = faceParameterBox(words, face);
    const [tolU, tolV] = joinTolerance(box);
    for (let loop = firstLoop; loop < firstLoop + loopCount; loop++) {
      const at = loop * recordWords.loop;
      const first = words.loops[at]!;
      const count = words.loops[at + 1]!;
      if ((words.loops[at + 2]! & ~loopOuterFlag) !== 0 || words.loops[at + 3] !== 0) {
        issue(context, 9, 'TABLE_RESERVED_NONZERO', 'loop flag bits 1 to 31 or word 3', {
          face,
          loop,
          section: 'loops',
          word: at + 2,
        });
      }
      if (count === 0) {
        issue(context, 5, 'TABLE_LOOP_EMPTY', 'a loop with no curve', {
          face,
          loop,
        });
        continue;
      }
      const ends: Array<ReturnType<typeof curveEnds>> = [];
      for (let curve = first; curve < first + count; curve++) {
        curveOwner[curve] = face;
        const { type } = curveHeader(words.curves[curve * recordWords.curve]!);
        if (type === curveType.intersection) {
          intersectionFaces.add(face);
        }
        const curveEnd = curveEnds(words, curve);
        ends.push(curveEnd);
        if (curveEnd === undefined) {
          continue;
        }
        const [u0, u1, v0, v1] = curveBox(words, curve);
        if (u1 - u0 <= tolU && v1 - v0 <= tolV) {
          issue(
            context,
            5,
            'TABLE_CURVE_DEGENERATE',
            `the curve spans ${(u1 - u0).toExponential(3)} × ${(v1 - v0).toExponential(3)}`,
            {
              face,
              loop,
              curve,
            },
          );
        }
      }
      if (ends.every((end) => end !== undefined)) {
        for (let index = 0; index < ends.length; index++) {
          const end = ends[index]![1];
          const start = ends[(index + 1) % ends.length]![0];
          const gapU = Math.abs(end[0] - start[0]);
          const gapV = Math.abs(end[1] - start[1]);
          if (!(gapU <= tolU && gapV <= tolV)) {
            issue(
              context,
              5,
              'TABLE_LOOP_OPEN',
              `curve ${first + index} ends (${gapU.toExponential(3)}, ${gapV.toExponential(3)}) from the start of curve ${first + ((index + 1) % ends.length)}; tolerance (${tolU.toExponential(3)}, ${tolV.toExponential(3)})`,
              { face, loop, curve: first + index },
            );
            break;
          }
        }
      }
      // V15 tests each curve's extent, not its control polygon (PA-2): a closed direction is not bounded.
      const limits: ParameterBox = [
        (flags & faceFlag.closedU) === 0 ? box[0] - tolU : -Infinity,
        (flags & faceFlag.closedU) === 0 ? box[1] + tolU : Infinity,
        (flags & faceFlag.closedV) === 0 ? box[2] - tolV : -Infinity,
        (flags & faceFlag.closedV) === 0 ? box[3] + tolV : Infinity,
      ];
      for (let curve = first; curve < first + count; curve++) {
        if (ends[curve - first] !== undefined && !curveInside(words, curve, limits)) {
          const extent = curveExtent(words, curve);
          issue(
            context,
            15,
            'TABLE_TRIM_OUTSIDE_FACE',
            `curve extent [${extent.map((x) => x.toPrecision(6)).join(', ')}] outside the face box [${[...box].map((x) => x.toPrecision(6)).join(', ')}]`,
            { face, loop, curve },
          );
          break;
        }
      }
    }
  }
  return { faces: intersectionFaces, owner: curveOwner };
};

/** V10: curve types, degrees, poles and weights, intersection neighbours; V9 for float and reserved words. */
// oxlint-disable-next-line max-lines-per-function, complexity -- One case a curve type.
const checkCurves = (context: Context, owner: Int32Array): void => {
  const { words, counts } = context;
  for (let curve = 0; curve < counts.curves; curve++) {
    const base = curve * recordWords.curve;
    const header = words.curves[base]!;
    const { type, degree, reserved } = curveHeader(header);
    const typeFlags = header & 0xff_ff_00_00;
    const at = { curve, section: 'curves', word: base };
    const invalid = (message: string): void => {
      issue(context, 10, 'TABLE_CURVE_INVALID', message, at);
    };
    const nonzero = (message: string): void => {
      issue(context, 9, 'TABLE_RESERVED_NONZERO', message, at);
    };
    if (type > curveType.intersection) {
      issue(context, 10, 'TABLE_CURVE_TYPE_UNKNOWN', `curve type ${type}`, at);
      continue;
    }
    if (reserved !== 0) {
      nonzero('curve header bits 12 to 15');
    }
    const floatWords: Record<number, readonly number[]> = {
      0: [1, 2, 3, 4],
      1: [1, 2, 3, 4, 5],
      2: [],
      3: [2, 3, 4, 5],
    };
    const firstZero: Record<number, number> = { 0: 5, 1: 6, 2: 2, 3: 6 };
    for (const word of floatWords[type]!) {
      if (!Number.isFinite(words.curveFloats[base + word]!)) {
        issue(context, 9, 'TABLE_NONFINITE', `curve word ${word}`, {
          curve,
          section: 'curves',
          word: base + word,
        });
      }
    }
    for (let word = firstZero[type]!; word < recordWords.curve; word++) {
      if (words.curves[base + word] !== 0) {
        nonzero(`curve word ${word}`);
        break;
      }
    }
    if (type === curveType.line || type === curveType.arc) {
      if (degree !== 0) {
        invalid('a degree on a line or arc');
      }
      if (typeFlags !== 0) {
        nonzero('type flags on a line or arc');
      }
      if (type === curveType.arc && !(words.curveFloats[base + 3]! > 0)) {
        invalid('arc radius not positive');
      }
      // PA-2 question 6: an arc of more than one turn breaks even-odd containment (T2); compared on the f32 word.
      if (type === curveType.arc && Math.abs(words.curveFloats[base + 5]!) > maxArcSweep) {
        invalid(`arc sweep ${words.curveFloats[base + 5]} exceeds one turn`);
      }
      continue;
    }
    if (type === curveType.intersection) {
      if (degree !== 0) {
        invalid('a degree on an intersection curve');
      }
      if ((typeFlags & ~intersectionFlagMask) !== 0) {
        nonzero('intersection type flags above bit 20');
      }
      const neighbour = words.curves[base + 1]!;
      if (neighbour >= counts.faces || neighbour === owner[curve]) {
        invalid(`neighbour face ${neighbour}`);
      }
      continue;
    }
    if (degree < 1 || degree > faceTableLimits.trimDegree) {
      invalid(`Bézier degree ${degree}`);
      continue;
    }
    if ((typeFlags & ~curveRationalFlag) !== 0) {
      nonzero('Bézier type flags other than rational');
    }
    const first = words.curves[base + 1]!;
    if ((first + degree + 1) * recordWords.trimPole > words.trimPoles.length) {
      continue;
    }
    for (let pole = first; pole <= first + degree; pole++) {
      const values = words.trimPoles.subarray(pole * 3, pole * 3 + 3);
      if (!values.every((value) => Number.isFinite(value))) {
        issue(context, 9, 'TABLE_NONFINITE', `trim pole ${pole}`, {
          curve,
          section: 'trimPoles',
          word: pole * 3,
        });
      } else if (!(values[2]! > 0)) {
        invalid(`pole ${pole} weight ${values[2]}`);
      } else if ((typeFlags & curveRationalFlag) === 0 && values[2] !== 1) {
        invalid(`pole ${pole} weight ${values[2]} with the rational flag clear`);
      }
    }
  }
};

const frameProblem = (floats: Float32Array, offset: number): string | undefined => {
  const vector = (at: number): [number, number, number] => [
    floats[offset + at]!,
    floats[offset + at + 1]!,
    floats[offset + at + 2]!,
  ];
  const [x, y, z] = [vector(3), vector(6), vector(9)];
  const dot = (a: readonly number[], b: readonly number[]): number => a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;
  const tolerance = 1e-5;
  for (const [a, b, name] of [
    [x, x, 'x·x'],
    [y, y, 'y·y'],
    [z, z, 'z·z'],
  ] as const) {
    if (!(Math.abs(dot(a, b) - 1) <= tolerance)) {
      return `${name} = ${dot(a, b)}`;
    }
  }
  for (const [a, b, name] of [
    [x, y, 'x·y'],
    [y, z, 'y·z'],
    [x, z, 'x·z'],
  ] as const) {
    if (!(Math.abs(dot(a, b)) <= tolerance)) {
      return `${name} = ${dot(a, b)}`;
    }
  }
  const cross = [x[1] * y[2] - x[2] * y[1], x[2] * y[0] - x[0] * y[2], x[0] * y[1] - x[1] * y[0]];
  return dot(cross, z) > 0 ? undefined : 'left-handed';
};

const identityFrame = [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1];

/** V9 (kinds, records, ordinals, boxes, reserved words), V7 (frames), V10 (`vray`), V13 (face materials). */
// oxlint-disable-next-line max-lines-per-function, complexity -- One case a face kind.
const checkFaces = (context: Context, intersectionFaces: ReadonlySet<number>, materialCount: number): void => {
  const { words, counts } = context;
  for (let face = 0; face < counts.faces; face++) {
    const base = face * recordWords.face;
    const kind = words.faces[base]!;
    const offset = words.faces[base + 1]!;
    const loopCount = words.faces[base + 3]!;
    const flags = words.faces[base + 4]!;
    const at = { face, section: 'faces' };
    // oxlint-disable-next-line max-params -- Defaults cover the common rule and word.
    const fail = (code: TableIssue['code'], message: string, rule = 9, word = base): void => {
      issue(context, rule, code, message, { ...at, word });
    };
    if (words.faces[base + 5] !== face) {
      fail('TABLE_FACE_RECORD_INVALID', `ordinal word is ${words.faces[base + 5]}`, 9, base + 5);
    }
    if ((flags & ~faceFlagMask) !== 0) {
      fail('TABLE_RESERVED_NONZERO', 'face flag bits 7 to 31', 9, base + 4);
    }
    for (let word = 11; word < recordWords.face; word++) {
      if (words.faces[base + word] !== 0) {
        fail('TABLE_RESERVED_NONZERO', `face word ${word}`, 9, base + word);
        break;
      }
    }
    const untrimmed = (flags & faceFlag.untrimmed) !== 0;
    if (untrimmed !== (loopCount === 0)) {
      fail(
        'TABLE_FACE_RECORD_INVALID',
        untrimmed ? 'an untrimmed face with loops' : 'a trimmed face with no loop',
        9,
        base + 3,
      );
    }
    const box = words.faceFloats.subarray(base + 7, base + 11);
    if (!box.every((value) => Number.isFinite(value))) {
      fail('TABLE_NONFINITE', 'parameter box', 9, base + 7);
    } else if (!(box[0]! <= box[1]! && box[2]! <= box[3]!)) {
      fail('TABLE_FACE_RECORD_INVALID', 'parameter box with a minimum above its maximum', 9, base + 7);
    }
    if (((flags & faceFlag.vray) !== 0) !== intersectionFaces.has(face)) {
      fail('TABLE_CURVE_INVALID', '`vray` is not set exactly on a face with a type 3 curve', 10, base + 4);
    }
    if (words.faces[base + 6]! >= materialCount) {
      fail('TABLE_MATERIAL_INVALID', `material ${words.faces[base + 6]} of ${materialCount}`, 13, base + 6);
    }
    if (retiredFaceKinds.has(kind)) {
      fail('TABLE_FACE_KIND_RETIRED', `kind ${kind} is retired in version 1`);
      continue;
    }
    if (kind === reservedFaceKind) {
      fail('TABLE_FACE_KIND_RESERVED', 'kind 10 (helix) is reserved with no layout');
      continue;
    }
    const length = surfaceRecordLength(kind, words.surfaces, offset);
    if (length === undefined) {
      fail('TABLE_FACE_KIND_UNKNOWN', `kind ${kind}`);
      continue;
    }
    if (offset === none) {
      fail('TABLE_FACE_NO_RECORD', 'the face has no surface record', 9, base + 1);
      continue;
    }
    if (offset + Math.min(length, 16) > counts.surfaceWords || offset + length > counts.surfaceWords) {
      fail('TABLE_REFERENCE_OUT_OF_RANGE', `record ${offset} + ${length} of ${counts.surfaceWords} words`, 9, base + 1);
      continue;
    }
    checkSurfaceRecord(context, face, kind, offset, length);
  }
};

// oxlint-disable-next-line max-lines-per-function, complexity -- One case a surface kind.
// oxlint-disable-next-line max-params -- A face's kind, record offset and length.
const checkSurfaceRecord = (context: Context, face: number, kind: number, offset: number, length: number): void => {
  const { words, counts } = context;
  const floats = words.surfaceFloats;
  const at = { face, section: 'surfaces', word: offset };
  const fail = (code: TableIssue['code'], message: string, rule = 9): void => {
    issue(context, rule, code, message, at);
  };
  const u32Words = new Set(surfaceU32Words(kind));
  for (let word = 0; word < length; word++) {
    if (!u32Words.has(word) && !Number.isFinite(floats[offset + word]!)) {
      fail('TABLE_NONFINITE', `surface word ${word}`);
      return;
    }
  }
  const frame = frameProblem(floats, offset);
  if (frame) {
    fail('TABLE_FRAME_INVALID', `face frame: ${frame}`, 7);
  } else if (kind === faceKind.bezierSet && identityFrame.some((value, index) => floats[offset + index] !== value)) {
    fail('TABLE_FRAME_INVALID', 'a Bézier set without the identity frame', 7);
  }
  const value = (word: number): number => floats[offset + word]!;
  const count = (word: number): number => words.surfaces[offset + word]!;
  switch (kind) {
    case faceKind.cylinder:
    case faceKind.sphere: {
      if (!(value(12) > 0)) {
        fail('TABLE_SURFACE_RECORD_INVALID', 'radius not positive');
      }
      break;
    }
    case faceKind.cone: {
      if (!(value(12) >= 0) || !(Math.abs(value(13)) < Math.PI / 2) || value(13) === 0) {
        fail('TABLE_SURFACE_RECORD_INVALID', `cone radius ${value(12)}, semi-angle ${value(13)}`);
      }
      break;
    }
    case faceKind.torus: {
      if (!(value(13) > 0) || !(value(12) > 0)) {
        fail('TABLE_SURFACE_RECORD_INVALID', `torus radii ${value(12)}, ${value(13)}`);
      }
      break;
    }
    case faceKind.bezierSet: {
      const [degreeU, degreeV, flags, patches] = [count(12), count(13), count(14), count(15)];
      const limit = faceTableLimits.bezierDegree;
      if (degreeU < 1 || degreeU > limit || degreeV < 1 || degreeV > limit || patches < 1) {
        fail('TABLE_SURFACE_RECORD_INVALID', `degrees ${degreeU} × ${degreeV}, ${patches} patches`);
        break;
      }
      if ((flags & ~1) !== 0) {
        fail('TABLE_RESERVED_NONZERO', 'Bézier set flag bits 1 to 31');
      }
      const poles = (degreeU + 1) * (degreeV + 1);
      for (let patch = 0; patch < patches; patch++) {
        const first = offset + 16 + patch * (4 + 4 * poles);
        if (!(floats[first]! <= floats[first + 1]! && floats[first + 2]! <= floats[first + 3]!)) {
          fail('TABLE_SURFACE_RECORD_INVALID', `patch ${patch} box`);
          break;
        }
        const weightProblem = weightsProblem(floats, first + 4, poles, 4, (flags & 1) !== 0);
        if (weightProblem) {
          fail('TABLE_SURFACE_RECORD_INVALID', `patch ${patch}: ${weightProblem}`);
          break;
        }
      }
      break;
    }
    case faceKind.revgen: {
      const [pieces, degree] = [count(12), count(13)];
      if (pieces < 1 || degree < 1 || degree > 3) {
        fail('TABLE_SURFACE_RECORD_INVALID', `${pieces} pieces of degree ${degree}`);
        break;
      }
      if (count(15) !== 0) {
        fail('TABLE_RESERVED_NONZERO', 'revgen word 15');
      }
      const weightProblem = weightsProblem(floats, offset + 16, pieces * (degree + 1), 3, true);
      if (weightProblem) {
        fail('TABLE_SURFACE_RECORD_INVALID', weightProblem);
      }
      break;
    }
    case faceKind.offsetOf: {
      const baseFace = count(12);
      const baseKind = baseFace < counts.faces ? words.faces[baseFace * recordWords.face]! : undefined;
      const allowed: ReadonlySet<number | undefined> = new Set([
        faceKind.plane,
        faceKind.cylinder,
        faceKind.sphere,
        faceKind.torus,
        faceKind.revgen,
      ]);
      if (baseFace === face || !allowed.has(baseKind)) {
        fail('TABLE_OFFSET_BASE_INVALID', `base face ${baseFace} of kind ${baseKind}`);
      }
      if (count(14) !== 0 || count(15) !== 0) {
        fail('TABLE_RESERVED_NONZERO', 'offsetOf words 14 and 15');
      }
      break;
    }
    default: {
      break;
    }
  }
};

// oxlint-disable-next-line max-params -- Weights of a pole grid and its two degrees.
const weightsProblem = (
  floats: Float32Array,
  first: number,
  count: number,
  stride: number,
  rational: boolean,
): string | undefined => {
  for (let index = 0; index < count; index++) {
    const weight = floats[first + index * stride + stride - 1]!;
    if (!(weight > 0)) {
      return `weight ${weight} of pole ${index}`;
    }
    if (!rational && weight !== 1) {
      return `weight ${weight} of pole ${index} with the rational flag clear`;
    }
  }
  return undefined;
};

/** V9 on the lines block: face references and point ranges in range, points finite. */
const checkEdges = (context: Context, edges: Uint32Array, points: Float32Array): void => {
  const { counts } = context;
  for (let edge = 0; edge < counts.edges; edge++) {
    const base = edge * recordWords.edge;
    const [faceA, faceB, first, count] = [edges[base]!, edges[base + 1]!, edges[base + 2]!, edges[base + 3]!];
    const at = { section: 'edges', word: base };
    if ((faceA !== none && faceA >= counts.faces) || (faceB !== none && faceB >= counts.faces)) {
      issue(context, 9, 'TABLE_REFERENCE_OUT_OF_RANGE', `edge ${edge} names faces ${faceA}, ${faceB}`, at);
    }
    if (first + count > counts.edgePoints) {
      issue(
        context,
        9,
        'TABLE_REFERENCE_OUT_OF_RANGE',
        `edge ${edge} points ${first} + ${count} of ${counts.edgePoints}`,
        at,
      );
    }
  }
  const nonFinite = points.findIndex((value) => !Number.isFinite(value));
  if (nonFinite !== -1) {
    issue(context, 9, 'TABLE_NONFINITE', `edge point word ${nonFinite}`, {
      section: 'edgePoints',
      word: nonFinite,
    });
  }
};

/**
 * V8: derived boxes finite and ordered; with `strict`, each written box contains the recomputed one, with one `f32`
 * rounding step of allowance (PA-2).
 */
const checkDerived = (context: Context, strict: boolean): void => {
  const { words, counts } = context;
  const ordered = (box: Float32Array, stride: number): boolean =>
    box.every((value) => Number.isFinite(value)) &&
    (stride === 6
      ? box[0]! <= box[3]! && box[1]! <= box[4]! && box[2]! <= box[5]!
      : box[0]! <= box[1]! && box[2]! <= box[3]!);
  for (const [name, values, stride, count] of [
    ['faceBoxes', words.faceBoxes, recordWords.faceBox, counts.faces],
    ['loopBoxes', words.loopBoxes, recordWords.loopBox, counts.loops],
  ] as const) {
    for (let record = 0; record < count; record++) {
      if (!ordered(values.subarray(record * stride, record * stride + stride), stride)) {
        issue(context, 8, 'TABLE_DERIVED_INVALID', `${name} record ${record} is not finite or has min above max`, {
          section: name,
          word: record * stride,
        });
      }
    }
  }
  if (!strict) {
    return;
  }
  // The allowance of PA-2: a written bound may be one `f32` rounding step inside the recomputed 64-bit bound, so a
  // producer that rounds an exact box to nearest passes; the writer itself rounds outward.
  const containsWithin = (
    written: ArrayLike<number>,
    recomputed: readonly number[],
    minimums: readonly number[],
  ): boolean =>
    recomputed.every((value, index) =>
      minimums.includes(index) ? written[index]! <= roundUp(value) : written[index]! >= roundDown(value),
    );
  for (let loop = 0; loop < counts.loops; loop++) {
    const recomputed = loopBox(words, loop);
    if (!recomputed.every((value) => Number.isFinite(value))) {
      continue;
    }
    if (!containsWithin(words.loopBoxes.subarray(loop * 4, loop * 4 + 4), recomputed, [0, 2])) {
      issue(context, 8, 'TABLE_DERIVED_INVALID', `loop box ${loop} does not contain the recomputed box`, {
        loop,
        section: 'loopBoxes',
      });
    }
  }
  for (let face = 0; face < counts.faces; face++) {
    const recomputed = computeFaceBox(words, face);
    if (recomputed === undefined) {
      continue;
    }
    if (!containsWithin(words.faceBoxes.subarray(face * 6, face * 6 + 6), recomputed, [0, 1, 2])) {
      issue(context, 8, 'TABLE_DERIVED_INVALID', `face box ${face} does not contain the recomputed box`, {
        face,
        section: 'faceBoxes',
      });
    }
  }
};
