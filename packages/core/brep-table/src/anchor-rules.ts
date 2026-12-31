/**
 * What the `anchors` lane decides, apart from the tables it decides on: which answers of a drag are combined, how much
 * each one counts, and what is refused. Modelled and proved in `specs/lean/Anchors.lean`, in fractions; change the two
 * together. `anchor-rules.differential.test.ts` holds these functions against the model's answers.
 */

/** How many answers one picture is combined from: more than three gain nothing on recorded drags. */
export const combined = 3;

/** How far past the newest answer, in distances to the one nearest the value, a value is still combined. */
export const reach = 32;

/** Squared millimetres below which nothing moved. */
export const still = 1e-6;

/** Things of one shape beyond which their order is not looked at, and nothing is combined: the work is quadratic. */
export const orderLimit = 1024;

/** Curves that follow each other in a list: a loop's, a face's or the whole part's. */
export type CurveRange = Readonly<{ first: number; count: number }>;

const upTo = (count: number): number[] => Array.from({ length: count }, (_, index) => index);

/**
 * The answers that may be combined with the newest: those of its structure, the latest at each value.
 *
 * @param answers - Every answer the drag holds, newest first.
 * @returns Their places in the list, without the newest's own.
 */
export const admittedAnswers = (answers: ReadonlyArray<Readonly<{ value: number; structure: string }>>): number[] =>
  upTo(answers.length).filter(
    (index) =>
      index > 0 &&
      answers[index]!.structure === answers[0]!.structure &&
      answers.findIndex(({ value }) => value === answers[index]!.value) === index,
  );

/**
 * The answers a picture at a value is combined from: the newest and the two nearest to the value.
 *
 * @param values - What the answers were built at, newest first, each value once.
 * @param value - The value of the picture.
 * @returns Their places in the list, the newest first; undefined with nothing to combine it with, or past the reach.
 */
export const chosenAnswers = (values: readonly number[], value: number): number[] | undefined => {
  const near = upTo(values.length)
    .slice(1)
    .toSorted((a, b) => Math.abs(values[a]! - value) - Math.abs(values[b]! - value))
    .slice(0, combined - 1);
  const [nearest] = near;
  return nearest !== undefined && Math.abs(value - values[0]!) <= reach * Math.abs(values[nearest]! - values[0]!)
    ? [0, ...near]
    : undefined;
};

/**
 * How much each answer counts at a value: a line through two, a parabola through three.
 *
 * @param values - What the answers were built at, each value once.
 * @param value - The value of the picture.
 * @returns One weight for each answer.
 */
export const anchorWeights = (values: readonly number[], value: number): number[] =>
  values.map((own, index) => {
    let weight = 1;
    for (const [at, other] of values.entries()) {
      weight *= at === index ? 1 : (value - other) / (own - other);
    }
    return weight;
  });

/** The square of the distance between two points of two lists. */
// oxlint-disable-next-line max-params -- a point of each of two lists.
const apart = (a: ArrayLike<number>, i: number, b: ArrayLike<number>, j: number): number =>
  (a[i * 3]! - b[j * 3]!) ** 2 + (a[i * 3 + 1]! - b[j * 3 + 1]!) ** 2 + (a[i * 3 + 2]! - b[j * 3 + 2]!) ** 2;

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
 *
 * @param from - The places before, three numbers each.
 * @param to - The places after, in the order of the list again.
 * @returns Whether the list holds the same things in another order.
 */
export const isReordered = (from: ArrayLike<number>, to: ArrayLike<number>): boolean => {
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

/**
 * Whether a loop starts at another corner.
 *
 * @param before - Where every curve of the part started, three numbers each.
 * @param after - Where they start now.
 * @param loop - The loop's curves.
 * @returns Whether the loop fits its former self better from another corner on.
 */
export const isTurned = (
  before: ArrayLike<number>,
  after: ArrayLike<number>,
  { first, count }: CurveRange,
): boolean => {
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

/**
 * Whether corners that meet in the newest answer still do in a picture. A corner that has no place any more, its
 * numbers `NaN`, meets nothing.
 *
 * @param corners - Where every curve of a part starts in the picture, three numbers each.
 * @param meetings - The curves that start at one place in the newest answer, in lists.
 * @param bound - How far one may be from the first of its list.
 * @returns Whether every one is within the bound.
 */
export const isTogether = (
  corners: ArrayLike<number>,
  meetings: ReadonlyArray<readonly number[]>,
  bound: number,
): boolean =>
  meetings.every(([first, ...others]) =>
    others.every((other) => Math.sqrt(apart(corners, first!, corners, other)) <= bound),
  );
