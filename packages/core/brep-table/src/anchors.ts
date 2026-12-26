/* oxlint-disable no-bitwise -- Words that are not numbers are compared by their bits. */
/**
 * The picture between two kernel answers of one drag (parametric-v0.md § 10, the `anchors` lane): the tables the drag
 * was already given are its anchors, and the words that differ between them are combined at the pointer's value. No
 * kernel and no structure of its own: anchors share one structure signature, and one signature does not say that two
 * tables list the same things in the same order, so that is looked at too. What does not hold together is refused, and
 * the host keeps the last answer on screen.
 */

import { ownersOf } from '#apply.js';
import type { ArtifactOutput, WritableSection } from '#artifact.js';
import { curveType, faceKind, recordWords } from '#constants.js';
import { bezierPoles, curveHeader, surfaceU32Words } from '#records.js';
import type { PartWords } from '#records.js';
import { evaluateSurface, readSurface } from '#surface.js';
import type { Surface, Vector3 } from '#surface.js';
import { partWordsOf } from '#table.js';
import type { FaceTable } from '#table.js';

/**
 * One kernel answer of a drag.
 *
 * @public
 */
export type TableAnchor = Readonly<{
  /** The dragged parameter's value it was built at. */
  value: number;
  table: FaceTable;
}>;

/**
 * The words that move between anchors, and what they are at another value.
 *
 * @public
 */
export type AnchoredWords = Readonly<{
  /** Every word the combination writes, for `applyOutputs` on a copy of the newest anchor's table. */
  outputs: readonly ArtifactOutput[];
  /**
   * The words at a value of the parameter: an estimate, exact only where every word follows the parameter linearly.
   *
   * @param value - The parameter's value.
   * @returns One value for each output, or undefined where the estimate falls apart.
   */
  valuesAt: (value: number) => Float64Array<ArrayBuffer> | undefined;
}>;

/** How many anchors one picture is combined from: more than three gain nothing on recorded drags. */
const combined = 3;

/** How far past the newest anchor, in distances to the next one, a value is still combined: past it, rounding grows. */
const reach = 32;

/** How far corners that meet in an anchor may come apart, as a share of the model's size. */
const looseness = 3e-3;

/** Corners nearer than this meet, in millimetres: ten times the table's word tolerance. */
const meeting = 1e-3;

/** Squared millimetres below which nothing moved. */
const still = 1e-6;

/** Things of one shape beyond which their order is not looked at, and nothing is combined: the work is quadratic. */
const orderLimit = 1024;

/** The most words one picture writes: more take over 4 ms a step, a quarter of a frame, and the kernel's answer stays. */
const wordLimit = 8192;

/** Where an instance's transform starts in its record, and its translation in that. */
const [poseAt, shiftAt] = [4, 9];

const tau = 2 * Math.PI;

const upTo = (count: number): number[] => Array.from({ length: count }, (_, index) => index);
const nowhere: Vector3 = [Number.NaN, Number.NaN, Number.NaN];
const isPlaced = (corners: ArrayLike<number>, curve: number): boolean => !Number.isNaN(corners[curve * 3]!);

const sections = ['faces', 'surfaces', 'curves', 'trimPoles'] as const satisfies readonly WritableSection[];

/** Curves of a part from `first` on: a loop's, a face's or the whole part's, and what else has the same shape. */
type Run = Readonly<{ first: number; count: number; shape: string }>;

const startOf = (words: PartWords, surface: Surface, curve: number): Vector3 => {
  const at = curve * recordWords.curve;
  const { type } = curveHeader(words.curves[at]!);
  const float = (word: number): number => words.curveFloats[at + word]!;
  switch (type) {
    case curveType.line: {
      return evaluateSurface(surface, float(1), float(2)) ?? nowhere;
    }
    case curveType.arc: {
      const [radius, start] = [float(3), float(4)];
      return (
        evaluateSurface(surface, float(1) + radius * Math.cos(start), float(2) + radius * Math.sin(start)) ?? nowhere
      );
    }
    case curveType.bezier: {
      const [u, v] = bezierPoles(words, curve)?.points[0] ?? nowhere;
      return evaluateSurface(surface, u, v) ?? nowhere;
    }
    default: {
      return nowhere;
    }
  }
};

const curvesOf = (words: PartWords, face: number): Readonly<{ first: number; end: number }> => {
  const at = face * recordWords.face;
  const [loop, count] = [words.faces[at + 2]!, words.faces[at + 3]!];
  if (count === 0) {
    return { first: 0, end: 0 };
  }
  const last = (loop + count - 1) * recordWords.loop;
  return { first: words.loops[loop * recordWords.loop]!, end: words.loops[last]! + words.loops[last + 1]! };
};

/** Write where the curves of some faces start, in part space, three numbers a curve. */
const placeCorners = (words: PartWords, faces: Iterable<number>, corners: Float64Array): void => {
  for (const face of faces) {
    const { first, end } = curvesOf(words, face);
    const surface = first < end ? readSurface(words, face) : undefined;
    for (let curve = first; curve < end; curve++) {
      corners.set(surface === undefined ? nowhere : startOf(words, surface, curve), curve * 3);
    }
  }
};

const cornersOf = (words: PartWords): Float64Array<ArrayBuffer> => {
  const corners = new Float64Array((words.curves.length / recordWords.curve) * 3);
  placeCorners(words, upTo(words.faces.length / recordWords.face), corners);
  return corners;
};

/** The square of the distance between two points of two lists. */
// oxlint-disable-next-line max-params -- a point of each of two lists.
const apart = (a: ArrayLike<number>, i: number, b: ArrayLike<number>, j: number): number =>
  (a[i * 3]! - b[j * 3]!) ** 2 + (a[i * 3 + 1]! - b[j * 3 + 1]!) ** 2 + (a[i * 3 + 2]! - b[j * 3 + 2]!) ** 2;

const middlesOf = (corners: Float64Array, runs: readonly Run[]): Float64Array => {
  const middles = new Float64Array(runs.length * 3);
  for (const [index, { first, count }] of runs.entries()) {
    for (let curve = first; curve < first + count; curve++) {
      if (!isPlaced(corners, curve)) {
        continue;
      }
      for (let axis = 0; axis < 3; axis++) {
        middles[index * 3 + axis]! += corners[curve * 3 + axis]! / count;
      }
    }
  }
  return middles;
};

/** Places about their own middle, so that a shift of all of them counts for nothing. */
const centred = (places: ArrayLike<number>): Float64Array => {
  const middle = [0, 0, 0];
  for (let at = 0; at < places.length; at++) {
    middle[at % 3]! += (places[at]! * 3) / places.length;
  }
  return Float64Array.from(places, (place, at) => place - middle[at % 3]!);
};

/**
 * Whether another pairing of the same places is shorter, by the sum of squares. A shift or a stretch of all of them
 * never makes one shorter, however far it goes, and things that change places in the list always do.
 */
const isReordered = (from: ArrayLike<number>, to: ArrayLike<number>): boolean => {
  const [before, after] = [centred(from), centred(to)];
  const count = before.length / 3;
  let direct = 0;
  for (let index = 0; index < count; index++) {
    direct += apart(before, index, after, index);
  }
  if (direct <= still) {
    return false;
  }
  if (count > orderLimit) {
    return true;
  }
  let nearest = 0;
  const taken = new Set<number>();
  for (let i = 0; i < count; i++) {
    const own = apart(before, i, after, i);
    let [least, place] = [own, i];
    for (let j = 0; j < count; j++) {
      const other = apart(before, i, after, j);
      if (other < least) {
        [least, place] = [other, j];
      }
      if (j > i && other + apart(before, j, after, i) < own + apart(before, j, after, j) - still) {
        return true;
      }
    }
    nearest += least;
    taken.add(place);
  }
  // Three or more that go round, where no two of them gain by changing places.
  return taken.size === count && nearest < direct - still;
};

/** Whether a loop starts at another corner. */
const isTurned = (before: Float64Array, after: Float64Array, { first, count }: Run): boolean => {
  const turned = (by: number): number => {
    let sum = 0;
    for (let index = 0; index < count; index++) {
      sum += apart(before, first + index, after, first + ((index + by) % count));
    }
    return sum;
  };
  const own = turned(0);
  if (own <= still) {
    return false;
  }
  return (
    count > orderLimit || Array.from({ length: count - 1 }, (_, by) => turned(by + 1)).some((sum) => sum < own - still)
  );
};

type Listing = Readonly<{ loops: readonly Run[]; groups: ReadonlyArray<readonly Run[]> }>;

/** The loops of a part, and its faces and the loops of each face by shape, where more than one has it. */
const listingOf = (words: PartWords): Listing => {
  const loops: Run[] = [];
  const faces: Run[] = [];
  for (let face = 0; face < words.faces.length / recordWords.face; face++) {
    const at = face * recordWords.face;
    let shape = `${words.faces[at]!}`;
    for (let loop = words.faces[at + 2]!; loop < words.faces[at + 2]! + words.faces[at + 3]!; loop++) {
      const first = words.loops[loop * recordWords.loop]!;
      const count = words.loops[loop * recordWords.loop + 1]!;
      const types = Array.from({ length: count }, (_, index) => words.curves[(first + index) * recordWords.curve]!);
      loops.push({ first, count, shape: `${face}:${types.join(',')}` });
      shape += `/${types.join(',')}`;
    }
    const { first, end } = curvesOf(words, face);
    if (first < end) {
      faces.push({ first, count: end - first, shape });
    }
  }
  const groups = [faces, loops].flatMap((runs) => [...Map.groupBy(runs, ({ shape }) => shape).values()]);
  return { loops, groups: groups.filter((group) => group.length > 1) };
};

/** One anchor, with what its tables are compared by. */
type Read = Readonly<{
  value: number;
  table: FaceTable;
  words: readonly PartWords[];
  corners: ReadonlyArray<Float64Array<ArrayBuffer>>;
}>;

/** Kept while the table is: an anchor is combined again with each answer that follows it. */
const reads = new WeakMap<FaceTable, Omit<Read, 'value'>>();

const readAnchor = ({ value, table }: TableAnchor): Read => {
  let read = reads.get(table);
  if (read === undefined) {
    const words = table.header.parts.map((_, part) => partWordsOf(table, part));
    read = { table, words, corners: words.map((part) => cornersOf(part)) };
    reads.set(table, read);
  }
  return { ...read, value };
};

const wholeOf = (corners: Float64Array): Run => ({ first: 0, count: corners.length / 3, shape: '' });

/** Whether two tables of one structure list the same parts, instances, faces, loops and corners in the same order. */
const isListedAlike = (a: Read, b: Read, listings: readonly Listing[]): boolean => {
  const parts = [...Map.groupBy(listings.keys(), (part) => JSON.stringify(listings[part]!.loops)).values()];
  const placesOf = ({ corners }: Read, group: readonly number[]): number[] =>
    group.flatMap((part) => [...middlesOf(corners[part]!, [wholeOf(corners[part]!)])]);
  if (parts.some((group) => group.length > 1 && isReordered(placesOf(a, group), placesOf(b, group)))) {
    return false;
  }
  const instances = a.table.words(-1, 'instances');
  const poses = [a, b].map(({ table }) => table.floats(-1, 'instances'));
  const byPart = Map.groupBy(
    upTo(instances.length / recordWords.instance),
    (instance) => instances[instance * recordWords.instance],
  );
  for (const group of byPart.values()) {
    const [before, after] = poses.map((pose) =>
      group.flatMap((instance) => {
        const at = instance * recordWords.instance + poseAt + shiftAt;
        return [...pose.subarray(at, at + 3)];
      }),
    );
    if (group.length > 1 && isReordered(before!, after!)) {
      return false;
    }
  }
  return listings.every(({ loops, groups }, part) => {
    const [before, after] = [a.corners[part]!, b.corners[part]!];
    return (
      !groups.some((group) => isReordered(middlesOf(before, group), middlesOf(after, group))) &&
      !loops.some((loop) => isTurned(before, after, loop))
    );
  });
};

/** A table's own words at the places the outputs write. */
const valuesOf = (table: FaceTable, outputs: readonly ArtifactOutput[]): Float64Array<ArrayBuffer> => {
  const poses = table.floats(-1, 'instances');
  const views = table.header.parts.map((_, part) =>
    Object.fromEntries(sections.map((section) => [section, table.floats(part, section)])),
  );
  return Float64Array.from(outputs, ({ instance, component, part, section, word }) =>
    instance === undefined
      ? views[part]![section]![word]!
      : poses[instance * recordWords.instance + poseAt + component]!,
  );
};

/** The words of a part's surfaces that are counts, flags or another face's number. */
const surfaceCounts = (words: PartWords): ReadonlySet<number> => {
  const counts = new Set<number>();
  for (let at = 0; at < words.faces.length; at += recordWords.face) {
    for (const word of surfaceU32Words(words.faces[at]!)) {
      counts.add(words.faces[at + 1]! + word);
    }
  }
  return counts;
};

/** Every word that differs between the anchors, or undefined when one is not a number that can lie in between. */
const movedWords = (anchors: readonly TableAnchor[]): ArtifactOutput[] | undefined => {
  const newest = anchors[0]!.table;
  const outputs: ArtifactOutput[] = [];
  const movedIn = (views: readonly Uint32Array[]): number[] => {
    const [first, ...others] = views;
    const moved: number[] = [];
    for (const [word, bits] of first!.entries()) {
      if (others.some((other) => other[word] !== bits)) {
        moved.push(word);
      }
    }
    return moved;
  };
  for (const part of newest.header.parts.keys()) {
    const words = partWordsOf(newest, part);
    const counts = surfaceCounts(words);
    for (const section of sections) {
      for (const word of movedIn(anchors.map(({ table }) => table.words(part, section)))) {
        const at = word % recordWords.face;
        // A material is no place: the newest anchor's stays.
        if (section === 'faces' && (at < 7 || at > 10)) {
          continue;
        }
        if (section === 'surfaces' && counts.has(word)) {
          return undefined;
        }
        outputs.push({ reg: outputs.length, part, section, word });
      }
    }
  }
  for (const word of movedIn(anchors.map(({ table }) => table.words(-1, 'instances')))) {
    const component = (word % recordWords.instance) - poseAt;
    if (component >= 0) {
      outputs.push({ reg: outputs.length, instance: Math.floor(word / recordWords.instance), component });
    }
  }
  return outputs;
};

/** The outputs that are word `at` of an arc. */
const arcWords = (words: readonly PartWords[], outputs: readonly ArtifactOutput[], at: number): number[] =>
  [...outputs.keys()].filter((index) => {
    const { section, part, word } = outputs[index]!;
    return (
      section === 'curves' &&
      word % recordWords.curve === at &&
      curveHeader(words[part]!.curves[word - at]!).type === curveType.arc
    );
  });

/** A copy of a table whose words can be written. */
const scratchOf = (table: FaceTable): FaceTable => {
  const block = new Uint32Array(table.surfaceBlock);
  const moved = (view: Uint32Array): readonly [ArrayBuffer, number, number] => [
    block.buffer,
    view.byteOffset - table.surfaceBlock.byteOffset,
    view.length,
  ];
  return {
    ...table,
    surfaceBlock: block,
    words: (part, section) => new Uint32Array(...moved(table.words(part, section))),
    floats: (part, section) => new Float32Array(...moved(table.words(part, section))),
  };
};

/** The cells of a grid a place is in or all but in: one, but for a place near a border. */
const cellsOf = (corners: Float64Array, curve: number): string[] => {
  const [x, y, z] = [0, 1, 2].map((axis) => {
    const at = corners[curve * 3 + axis]! / meeting;
    return [...new Set([Math.round(at), Math.round(at - 0.25), Math.round(at + 0.25)])];
  });
  return x!.flatMap((i) => y!.flatMap((j) => z!.map((k) => `${i},${j},${k}`)));
};

/** Where corners of a part meet: the curves that start at one place, in lists of two or more. */
const meetingsOf = (corners: Float64Array): number[][] => {
  const places = new Map<string, number[]>();
  const meetings: number[][] = [];
  for (let curve = 0; curve < corners.length / 3; curve++) {
    if (!isPlaced(corners, curve)) {
      continue;
    }
    const cells = cellsOf(corners, curve);
    let curves = cells.map((cell) => places.get(cell)).find((found) => found !== undefined);
    if (curves === undefined) {
      curves = [];
      meetings.push(curves);
    }
    curves.push(curve);
    for (const cell of cells) {
      if (!places.has(cell)) {
        places.set(cell, curves);
      }
    }
  }
  return meetings.filter((curves) => curves.length > 1);
};

/**
 * How far corners that meet in an anchor come apart once the outputs hold other values: words that follow the parameter
 * along a curve, or that jump between two anchors, tear the faces from each other.
 */
const tearOf = (newest: Read, outputs: readonly ArtifactOutput[]): ((values: Float64Array) => number) => {
  const scratch = scratchOf(newest.table);
  const writes: Array<readonly [floats: Float32Array, word: number, index: number]> = [];
  const parts: Array<
    Readonly<{ words: PartWords; faces: ReadonlySet<number>; corners: Float64Array; meetings: number[][] }>
  > = [];
  for (const [part, indices] of Map.groupBy(outputs.keys(), (index) => outputs[index]!.part)) {
    if (part === undefined) {
      continue;
    }
    const words = partWordsOf(scratch, part);
    const owners = ownersOf(words);
    const faces = new Set<number>();
    for (const index of indices) {
      const { section, word } = outputs[index]!;
      if (section !== undefined) {
        writes.push([scratch.floats(part, section), word, index]);
        faces.add(section === 'faces' ? Math.floor(word / recordWords.face) : owners[section][word]!);
      }
    }
    // A face drawn at a distance from another moves with it. A base is never such a face, so one level is all.
    for (let at = 0; at < words.faces.length; at += recordWords.face) {
      if (
        words.faces[at] === faceKind.offsetOf &&
        faces.has(words.surfaces[words.faces[at + 1]! + recordWords.frame]!)
      ) {
        faces.add(at / recordWords.face);
      }
    }
    const corners = new Float64Array(newest.corners[part]!);
    parts.push({ words, faces, corners, meetings: meetingsOf(corners) });
  }
  return (values) => {
    for (const [floats, word, index] of writes) {
      floats[word] = values[index]!;
    }
    let widest = 0;
    for (const { words, faces, corners, meetings } of parts) {
      placeCorners(words, faces, corners);
      for (const [first, ...others] of meetings) {
        for (const other of others) {
          const gap = apart(corners, first!, corners, other);
          widest = gap > widest ? gap : widest;
        }
      }
    }
    return Math.sqrt(widest);
  };
};

/**
 * Combine the kernel answers of a drag. Pass every answer the drag still holds, newest first; the committed table it
 * began from is one. Those of another structure, or that list their faces, loops or corners in another order than the
 * newest, take no part, and a picture of too many words for one frame is not made. At a value, the newest and the two
 * nearest of the others are combined: a parabola through three, a line through two.
 *
 * Nothing vouches for the picture: the host marks it approximate, and never commits, captures or exports it. The kernel
 * still answers the drag; this fills the time between its answers.
 *
 * @param anchors - The answers, newest first, each at a value of its own.
 * @returns The moving words, or undefined when the newest answer has none to be combined with.
 * @public
 *
 * @example <caption>A picture ahead of the kernel</caption>
 * ```typescript
 * import { applyOutputs, combineAnchors, readFaceTable } from '@taucad/brep-table-core';
 * import type { TableAnchor } from '@taucad/brep-table-core';
 *
 * declare const newest: TableAnchor;
 * declare const before: TableAnchor;
 *
 * const words = combineAnchors([newest, before]);
 * const outputs = words?.valuesAt(42);
 * // Into a copy: the answers stay as they are, to be combined again.
 * const drawn = readFaceTable(Uint8Array.from(newest.table.bytes));
 * if (words !== undefined && outputs !== undefined && drawn.ok) {
 *   applyOutputs(drawn.value, words.outputs, { lane: 'program', slots: new Float64Array(0), outputs, moved: [] });
 * }
 * ```
 */
export function combineAnchors(anchors: readonly TableAnchor[]): AnchoredWords | undefined {
  const [first, ...others] = anchors;
  if (first === undefined) {
    return undefined;
  }
  const { structure, bounds } = first.table.header;
  // Of two at one value the later holds.
  const alike = others.filter(
    ({ value, table }, index) =>
      table.header.structure === structure && anchors.findIndex((anchor) => anchor.value === value) === index + 1,
  );
  // Before anything slower: a table with too many moving words is not read further.
  if (alike.length === 0 || (movedWords([first, alike[0]!])?.length ?? Infinity) > wordLimit) {
    return undefined;
  }
  const newest = readAnchor(first);
  const listings = newest.words.map((words) => listingOf(words));
  const used = [
    newest,
    ...alike.map((anchor) => readAnchor(anchor)).filter((read) => isListedAlike(newest, read, listings)),
  ];
  const outputs = used.length < 2 ? undefined : movedWords(used);
  if (outputs === undefined || outputs.length > wordLimit) {
    return undefined;
  }
  const [base, ...rest] = used.map(({ value, table }) => ({ value, words: valuesOf(table, outputs) }));
  for (const index of arcWords(newest.words, outputs, 4)) {
    for (const { words } of rest) {
      words[index]! -= tau * Math.round((words[index]! - base!.words[index]!) / tau);
    }
  }
  const sweeps = arcWords(newest.words, outputs, 5);
  if (rest.some(({ words }) => sweeps.some((index) => Math.sign(words[index]!) !== Math.sign(base!.words[index]!)))) {
    return undefined;
  }
  const tear = tearOf(newest, outputs);
  const [x0, y0, z0, x1, y1, z1] = bounds;
  const widest = looseness * Math.hypot(x1 - x0, y1 - y0, z1 - z0);
  return {
    outputs,
    valuesAt(value) {
      const near = rest
        .toSorted((a, b) => Math.abs(a.value - value) - Math.abs(b.value - value))
        .slice(0, combined - 1);
      if (Math.abs(value - base!.value) > reach * Math.abs(near[0]!.value - base!.value)) {
        return undefined;
      }
      const values = new Float64Array(outputs.length);
      const from = [base!, ...near];
      for (const anchor of from) {
        let weight = 1;
        for (const other of from) {
          weight *= other === anchor ? 1 : (value - other.value) / (anchor.value - other.value);
        }
        for (const [index, word] of anchor.words.entries()) {
          values[index]! += weight * word;
        }
      }
      return tear(values) <= widest ? values : undefined;
    },
  };
}
