/* oxlint-disable no-bitwise -- A curve header packs its type and degree. */
/**
 * Comparing what a word program draws with a table a kernel built: the surfaces and trims,
 * not the raw words. A kernel may move a plane's origin inside the plane with the outline, and may bake a pose into a
 * part's records that the program holds in an instance transform; neither is a difference.
 */
import type { TracedArtifact, WritableSection } from '#artifact.js';
import { curveType, faceKind } from '#constants.js';
import type { PartWords } from '#records.js';
import { partWordsOf } from '#table.js';
import type { FaceTable } from '#table.js';

/**
 * What a program draws: its artifact's table and outputs, and the value of each output as `plan.outputs` holds them.
 * @public
 */
export type DrawnOutputs = Pick<TracedArtifact, 'table' | 'outputs'> & Readonly<{ values: ArrayLike<number> }>;

/**
 * How {@link compareOutputs} judges two tables.
 * @public
 */
export type CompareOptions = Readonly<{
  /** Largest difference of a length, in mm; two `f32` steps of the value when those are larger. */
  length: number;
  /** Largest difference of an angle in radians, and of a component of a unit vector. */
  angle: number;
  /** Whether the program promises every word of the table, or only the words it writes. */
  everyWord: boolean;
}>;

/**
 * What {@link compareOutputs} found. The tables agree when `differing` is empty and `unattributed` is false.
 * @public
 */
export type OutputComparison = Readonly<{
  /** The largest difference of a promised value, in the value's own unit (mm or radians). */
  maxError: number;
  /** Indices of the outputs whose word differs. */
  differing: readonly number[];
  /**
   * Whether there is a difference no single output explains: a pose, a trim on a plane that moved, or a word the
   * program holds still.
   */
  unattributed: boolean;
}>;

type Values = Readonly<Record<WritableSection, ArrayLike<number>>>;

/** What a comparison has seen so far. */
type Findings = { maxError: number; readonly differing: number[]; unattributed: boolean };

const sections: readonly WritableSection[] = ['faces', 'surfaces', 'curves', 'trimPoles'];
/** Words of a record's frame: origin, x, y, z. */
const frameWords = 12;
/** Words of an instance, and of its header before the transform. */
const [instanceWords, instanceHead] = [16, 4];
const tau = 2 * Math.PI;

/** Two `f32` steps at a magnitude: more than the word tolerance above 1,024 mm. */
const twoSteps = (magnitude: number): number => 2 ** (Math.floor(Math.log2(Math.abs(magnitude))) - 22);

/** Kinds whose `u`, and whose `v`, is an angle. */
const angularU: ReadonlySet<number> = new Set([
  faceKind.cylinder,
  faceKind.cone,
  faceKind.sphere,
  faceKind.torus,
  faceKind.revgen,
]);
const angularV: ReadonlySet<number> = new Set([faceKind.sphere, faceKind.torus]);
/** Kinds whose `v` is a length on the surface, so it scales with the instance. */
const lengthV: ReadonlySet<number> = new Set([faceKind.plane, faceKind.cylinder, faceKind.cone]);

type Numbers = ArrayLike<number>;

// oxlint-disable-next-line max-params -- two vectors, each by its words and where it starts.
const dot = (a: Numbers, from: number, b: Numbers, at: number): number =>
  a[from]! * b[at]! + a[from + 1]! * b[at + 1]! + a[from + 2]! * b[at + 2]!;

/** Whether two sections hold equal numbers. */
const sameNumbers = (a: Numbers, b: Numbers): boolean => {
  let word = 0;
  while (word < b.length && a[word] === b[word]) {
    word++;
  }
  return word === b.length;
};

/** One coordinate of a vector of a record under an instance transform; `w` is 1 for a point, 0 for a direction. */
// oxlint-disable-next-line max-params -- a transform, a row of it, where the vector is and its weight.
const placed = (transform: Numbers, row: number, words: Numbers, at: number, w: number): number =>
  transform[row]! * words[at]! +
  transform[3 + row]! * words[at + 1]! +
  transform[6 + row]! * words[at + 2]! +
  transform[9 + row]! * w;

/** One part as the program draws it and as the new table does. */
type PartPair = Readonly<{
  words: PartWords;
  predicted: Values;
  actual: Values;
  /** Undefined for a part whose instance did not move: both are then compared in the part's own frame. */
  poses: readonly [predicted: Numbers, actual: Numbers] | undefined;
  /** By section, one more than the index of the output that writes each word; 0, or no array, for none. */
  writers: Partial<Record<WritableSection, Int32Array>>;
  options: CompareOptions;
}>;

const identity: readonly number[] = [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0];

/** The run of one part: its faces in turn, with the present face's frames in `a` (predicted) and `b` (new). */
const comparePart = ({ words, predicted, actual, poses, writers, options }: PartPair, findings: Findings): void => {
  const [poseA, poseB] = poses ?? [identity, identity];
  const [scaleA, scaleB] = [poseA, poseB].map((pose) => Math.sqrt(dot(pose, 0, pose, 0))) as [number, number];
  const a = new Float64Array(frameWords);
  const b = new Float64Array(frameWords);
  // Where a predicted (u, v) of the present plane falls in the new frame.
  let [reach, cosine, sine, shiftU, shiftV] = [0, 1, 0, 0, 0];
  let [turned, slid] = [false, false];
  const settle = (turns: boolean, slides: boolean): void => {
    [turned, slid] = [turns, turns || slides];
  };

  const claims = (section: WritableSection, word: number): boolean =>
    options.everyWord ||
    (writers[section]?.[word] ?? 0) > 0 ||
    // A word the program does not write places what it does write as long as the kernel kept it.
    predicted[section][word] === actual[section][word];
  const near = (error: number, tolerance: number, magnitude: number): boolean => {
    if (!(error <= findings.maxError)) {
      findings.maxError = Number.isNaN(error) ? Number.POSITIVE_INFINITY : error;
    }
    return error <= tolerance || error <= twoSteps(magnitude);
  };
  const sameLength = (x: number, y: number, magnitude = x): boolean => near(Math.abs(x - y), options.length, magnitude);
  const sameAngle = (x: number, y: number): boolean => {
    const turn = Math.abs(x - y) % tau;
    return near(Math.min(turn, tau - turn), options.angle, x);
  };
  const differs = (section: WritableSection, word: number): void => {
    const writer = writers[section]?.[word] ?? 0;
    if (writer > 0) {
      findings.differing.push(writer - 1);
    }
    // Where the two instances scale differently, the scale may be what is wrong.
    findings.unattributed ||= writer === 0 || Math.abs(scaleA - scaleB) > options.angle;
  };
  const plainLength = (x: number, y: number): boolean => sameLength(x, y);
  const scaledLength =
    scaleA === scaleB ? plainLength : (x: number, y: number): boolean => sameLength(x * scaleA, y * scaleB);
  /** Compare one word where the program promises it. */
  // oxlint-disable-next-line max-params -- a word's address, and how two values of it compare.
  const compare = (section: WritableSection, word: number, same: (x: number, y: number) => boolean): void => {
    const x = predicted[section][word]!;
    const y = actual[section][word]!;
    if (!(x === y && same === plainLength) && claims(section, word) && !same(x, y)) {
      differs(section, word);
    }
  };

  const compareFrame = (record: number, plane: boolean): void => {
    for (let word = 0; word < frameWords; word++) {
      const row = word % 3;
      const vector = word - row;
      const w = word < 3 ? 1 : 0;
      a[word] = placed(poseA, row, predicted.surfaces, record + vector, w) / (w === 1 ? 1 : scaleA);
      b[word] = placed(poseB, row, actual.surfaces, record + vector, w) / (w === 1 ? 1 : scaleB);
    }
    const failed = (word: number): void => {
      findings.unattributed ||= poses !== undefined;
      differs('surfaces', record + word);
    };
    reach = 0;
    for (let row = 0; row < 3; row++) {
      reach = Math.max(reach, Math.abs(a[row]!), Math.abs(b[row]!));
    }
    // A plane is its normal and its offset along it; where the frame sits inside it is the kernel's choice.
    for (let word = plane ? 9 : 3; word < frameWords; word++) {
      if (!near(Math.abs(a[word]! - b[word]!), options.angle, 1)) {
        failed(word);
      }
    }
    if (!plane) {
      for (let word = 0; word < 3; word++) {
        if (!sameLength(a[word]!, b[word]!, reach)) {
          failed(word);
        }
      }
      return;
    }
    const between = (axis: number, frame: Numbers): number => dot(a, 0, frame, axis) - dot(b, 0, frame, axis);
    if (!near(Math.abs(between(9, a)), options.length, reach)) {
      for (let word = 0; word < 3; word++) {
        if (Math.abs(a[9 + word]!) > options.angle) {
          failed(word);
        }
      }
    }
    cosine = dot(a, 3, b, 3);
    sine = dot(a, 3, b, 6);
    shiftU = between(3, b);
    shiftV = between(6, b);
    settle(Math.abs(sine) > options.angle || cosine < 0, Math.max(Math.abs(shiftU), Math.abs(shiftV)) > options.length);
  };

  /**
   * A homogeneous pole of `size` coordinates and a weight, each coordinate as the length it is. A weight the program
   * does not promise is read from the new table on both sides.
   */
  const comparePole = (pole: number, size: number): void => {
    const at = pole + size;
    compare('surfaces', at, plainLength);
    const z = actual.surfaces[at]!;
    const w = claims('surfaces', at) ? predicted.surfaces[at]! : z;
    for (let word = pole; word < at; word++) {
      const x = predicted.surfaces[word]!;
      const y = actual.surfaces[word]!;
      const same = x === y && w === z && scaleA === scaleB;
      if (!same && claims('surfaces', word) && !sameLength((x * scaleA) / w, (y * scaleB) / z)) {
        differs('surfaces', word);
      }
    }
  };

  /** A pole of a Bézier set, which is in part space, where its instance puts it. */
  const comparePosedPole = (pole: number): void => {
    compare('surfaces', pole + 3, plainLength);
    if (![0, 1, 2, 3].every((word) => claims('surfaces', pole + word))) {
      return;
    }
    const w = predicted.surfaces[pole + 3]!;
    const z = actual.surfaces[pole + 3]!;
    for (let row = 0; row < 3; row++) {
      const x = placed(poseA, row, predicted.surfaces, pole, w) / w;
      const y = placed(poseB, row, actual.surfaces, pole, z) / z;
      if (!sameLength(x, y, Math.abs(x) + Math.abs(poseA[9 + row]!))) {
        findings.unattributed = true;
      }
    }
  };

  /** The words of a record after its frame. */
  const compareScalars = (record: number, end: number, kind: number): void => {
    if (kind === faceKind.bezierSet) {
      const poles = 4 * (words.surfaces[record + 12]! + 1) * (words.surfaces[record + 13]! + 1);
      for (let patch = record + 16; patch < end; patch += 4 + poles) {
        for (let word = patch; word < patch + 4; word++) {
          compare('surfaces', word, plainLength);
        }
        for (let pole = patch + 4; pole < patch + 4 + poles; pole += 4) {
          if (poses) {
            comparePosedPole(pole);
          } else {
            comparePole(pole, 3);
          }
        }
      }
      return;
    }
    const first = record + frameWords;
    if (kind === faceKind.revgen) {
      // Pieces, degree, offset, a reserved word, then the meridian's poles `(ρ·w, ζ·w, w)`.
      compare('surfaces', first + 2, scaledLength);
      for (let pole = first + 4; pole < end; pole += 3) {
        comparePole(pole, 2);
      }
      return;
    }
    if (kind === faceKind.offsetOf) {
      // The base face, the distance, two reserved words.
      compare('surfaces', first + 1, scaledLength);
      return;
    }
    for (let word = first; word < end; word++) {
      compare('surfaces', word, kind === faceKind.cone && word === first + 1 ? sameAngle : scaledLength);
    }
  };

  /** Compare the point a face's words `u` and `v` hold; `weight` is the word of a homogeneous pole's weight. */
  // oxlint-disable-next-line max-params -- a face's kind, a section and the words of a point in it.
  const comparePoint = (kind: number, section: WritableSection, u: number, v: number, weight?: number): void => {
    if (!claims(section, u) || !claims(section, v)) {
      return;
    }
    const from = predicted[section];
    const to = actual[section];
    const w = weight === undefined ? 1 : from[weight]!;
    const z = weight === undefined ? 1 : to[weight]!;
    let x0 = from[u]! / w;
    let y0 = from[v]! / w;
    let x1 = to[u]! / z;
    let y1 = to[v]! / z;
    if (lengthV.has(kind)) {
      y0 *= scaleA;
      y1 *= scaleB;
    }
    let goodU: boolean;
    let goodV: boolean;
    if (kind === faceKind.plane) {
      x0 *= scaleA;
      x1 *= scaleB;
      const size = reach + Math.abs(x1) + Math.abs(y1);
      goodU = sameLength(cosine * x0 - sine * y0 + shiftU, x1, size);
      goodV = sameLength(sine * x0 + cosine * y0 + shiftV, y1, size);
      findings.unattributed ||= slid && !(goodU && goodV);
    } else {
      goodU = angularU.has(kind) ? sameAngle(x0, x1) : sameLength(x0, x1);
      goodV = angularV.has(kind) ? sameAngle(y0, y1) : sameLength(y0, y1);
    }
    if (!goodU) {
      differs(section, u);
    }
    if (!goodV) {
      differs(section, v);
    }
  };

  const compareCurve = (kind: number, word: number): void => {
    const header = words.curves[word]!;
    const type = header & 0xff;
    if (type === curveType.bezier) {
      const first = words.curves[word + 1]! * 3;
      for (let pole = first; pole <= first + ((header >>> 8) & 15) * 3; pole += 3) {
        compare('trimPoles', pole + 2, plainLength);
        comparePoint(kind, 'trimPoles', pole, pole + 1, pole + 2);
      }
      return;
    }
    if (type === curveType.arc) {
      comparePoint(kind, 'curves', word + 1, word + 2);
      compare('curves', word + 3, kind === faceKind.plane ? scaledLength : plainLength);
      compare('curves', word + 4, (x, y) => sameAngle(turned ? x + Math.atan2(sine, cosine) : x, y));
      // A sweep is no angle modulo a turn: a full circle is not an empty arc.
      compare('curves', word + 5, (x, y) => near(Math.abs(x - y), options.angle, x));
      return;
    }
    // A line's two ends, or the two stored ends of an intersection curve.
    const ends = type === curveType.line ? word + 1 : word + 2;
    comparePoint(kind, 'curves', ends, ends + 1);
    comparePoint(kind, 'curves', ends + 2, ends + 3);
  };

  const compareFace = (face: number, end: number): void => {
    const at = face * 16;
    const kind = words.faces[at]!;
    const record = words.faces[at + 1]!;
    settle(false, false);
    // A Bézier set's frame is the identity: its poles are in part space (face-table-v1.md § 6).
    if (kind !== faceKind.bezierSet) {
      for (let word = record; word < record + frameWords; word++) {
        if (!claims('surfaces', word)) {
          // Trims are read in the face's frame: where the program does not promise the frame, they place nothing. Radii
          // hold in any frame; a cone's is the radius at its frame's origin, so only its angle does.
          if (kind === faceKind.cylinder || kind === faceKind.sphere || kind === faceKind.torus) {
            compareScalars(record, end, kind);
          } else if (kind === faceKind.cone) {
            compare('surfaces', record + frameWords + 1, sameAngle);
          }
          return;
        }
      }
      compareFrame(record, kind === faceKind.plane);
    }
    compareScalars(record, end, kind);
    if (trimsHeld && !slid) {
      return;
    }
    if (!turned) {
      // `u0, u1, v0, v1`, as two corners. A turned plane's box bounds the same trims in other directions.
      comparePoint(kind, 'faces', at + 7, at + 9);
      comparePoint(kind, 'faces', at + 8, at + 10);
    }
    const firstLoop = words.faces[at + 2]!;
    for (let loop = firstLoop; loop < firstLoop + words.faces[at + 3]!; loop++) {
      const firstCurve = words.loops[loop * 4]!;
      for (let curve = firstCurve; curve < firstCurve + words.loops[loop * 4 + 1]!; curve++) {
        compareCurve(kind, curve * 8);
      }
    }
  };

  // Most parts of an assembly keep their trims, and many keep everything: equal numbers need no geometry.
  const held = sections.map((section) => sameNumbers(predicted[section], actual[section]));
  const trimsHeld = scaleA === scaleB && held.every((is, section) => is || sections[section] === 'surfaces');
  if (!poses && held.every(Boolean)) {
    return;
  }
  const faceCount = words.faces.length / 16;
  for (let face = 0; face < faceCount; face++) {
    // Records are contiguous in face order (face-table-v1.md § 5.11).
    compareFace(face, face + 1 < faceCount ? words.faces[face * 16 + 17]! : words.surfaces.length);
  }
};

/**
 * Compare what an artifact's program would draw with a table of the same structure: every part, once for each way an
 * instance places it. A plane is compared without regard to where its frame sits inside it (its trims are compared
 * where they fall), and a part whose instance moved by where its transform puts it, radii included.
 *
 * The words {@link applyOutputs} wrote into the artifact's table do not change the answer: every output is replaced.
 * @param drawn - The artifact's table and outputs, with the outputs' values.
 * @param arrived - The table to compare with; its structure signature must be the artifact's.
 * @param options - Tolerances, and what the program promises.
 * @returns The differences, by output where one output explains them.
 * @throws RangeError When the structures differ or `values` is not one number an output.
 * @public
 */
export function compareOutputs(
  { table: previous, outputs, values }: DrawnOutputs,
  arrived: FaceTable,
  options: CompareOptions,
): OutputComparison {
  if (arrived.header.structure !== previous.header.structure || values.length !== outputs.length) {
    throw new RangeError('compareOutputs needs a table of the same structure and one value for each output.');
  }
  const findings: Findings = { maxError: 0, differing: [], unattributed: false };
  const writers = new Map<string, Int32Array>();
  const drawn = new Map<string, Float64Array>();
  const key = (part: number, section: string): string => `${part} ${section}`;
  // The program's words in 64-bit floats over the previous table's: every output is overwritten, so words a drag has
  // left in that table do not matter.
  for (const [index, output] of outputs.entries()) {
    const [part, section, word]: readonly [number, WritableSection | 'instances', number] =
      output.instance === undefined
        ? [output.part, output.section, output.word]
        : [-1, 'instances', output.instance * instanceWords + instanceHead + output.component];
    const name = key(part, section);
    let target = drawn.get(name);
    if (!target) {
      target = Float64Array.from(previous.floats(part, section));
      drawn.set(name, target);
      writers.set(name, new Int32Array(target.length));
    }
    target[word] = values[index]!;
    writers.get(name)![word] = index + 1;
  }
  const poses = drawn.get(key(-1, 'instances')) ?? previous.floats(-1, 'instances');
  const newPoses = arrived.floats(-1, 'instances');
  const poseWriters = writers.get(key(-1, 'instances'));
  const compared = new Set<number>();
  for (const [instance, { part }] of previous.header.instances.entries()) {
    const at = instance * instanceWords + instanceHead;
    const pair = [poses.subarray(at, at + 12), newPoses.subarray(at, at + 12)] as const;
    const posed =
      pair[0].some((value, component) => Math.fround(value) !== pair[1][component]) &&
      (options.everyWord ||
        // A transform is one value: it is promised when the kernel kept every component the program does not write.
        pair[0].every((value, component) => (poseWriters?.[at + component] ?? 0) > 0 || value === pair[1][component]));
    if (!posed && compared.has(part)) {
      // Another occurrence of a part that did not move holds the same words.
      continue;
    }
    if (!posed) {
      compared.add(part);
    }
    const bySection = <V>(from: (section: WritableSection) => V) =>
      Object.fromEntries(sections.map((section) => [section, from(section)])) as Record<WritableSection, V>;
    comparePart(
      {
        words: partWordsOf(previous, part),
        predicted: bySection((section) => drawn.get(key(part, section)) ?? previous.floats(part, section)),
        actual: bySection((section) => arrived.floats(part, section)),
        poses: posed ? pair : undefined,
        writers: bySection((section) => writers.get(key(part, section))) as PartPair['writers'],
        options,
      },
      findings,
    );
  }
  return findings;
}
