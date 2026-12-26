/**
 * The anchors lane of a BRep table view: the picture between two kernel answers of a drag whose parameter no program can
 * follow (`first-order`). The tables the drag has been given are its anchors, and the words that differ between them are
 * combined at the pointer's value.
 *
 * It asks for no kernel run and holds none back: the drag's samples go to the kernel as they would without it. What it
 * draws is an estimate, marked so until the committed table is on screen, and never captured, exported or committed. It
 * keeps to the structure of the newest answer, and stops short of a value where the kernel gave another one.
 */
import { combineAnchors } from '@taucad/brep-table-core';
import type { AnchoredWords } from '@taucad/brep-table-core';
import { changedValues, merged, scalarPointers } from '#machines/parameter-lane.js';
import type { AnchorBuild, ParameterLane, TablePreview, TableSample } from '#machines/parameter-lane.js';

type Values = AnchorBuild['values'];

/** What the answers of a drag make together, worked out once for each new one. */
type Combination = Readonly<{
  words: AnchoredWords;
  newest: number;
  /** The values at which the kernel gave another structure than the newest answer's. */
  breaks: readonly number[];
}>;

const combinations = new WeakMap<readonly AnchorBuild[], Combination | undefined>();

const numberAt = (values: Values, pointer: string): number | undefined => {
  const value = new Map(scalarPointers(values)).get(pointer);
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
};

/** The one parameter some answers differ in, if it is one. */
const draggedPointer = ([newest, ...others]: readonly AnchorBuild[]): string | undefined => {
  const [pointer, second] = new Set(others.flatMap(({ values }) => Object.keys(changedValues(newest!.values, values))));
  return second === undefined ? pointer : undefined;
};

/** It can take over 100 ms of the page's thread, so it is for a parameter that may be estimated only. */
const combine = (builds: readonly AnchorBuild[], pointer: string): Combination | undefined => {
  const [newest] = builds;
  const anchors = builds.flatMap(({ values, table }) => {
    const value = numberAt(values, pointer);
    return value === undefined ? [] : [{ value, table }];
  });
  // Text with a unit is converted in the kernel alone.
  if (anchors.length < builds.length) {
    return undefined;
  }
  const { structure } = newest!.table.header;
  const end = anchors.findIndex(({ table }) => table.header.structure !== structure);
  // Another structure ends the run: what came before it is not drawn from, although the pointer may have turned back.
  const words = combineAnchors(end === -1 ? anchors : anchors.slice(0, end));
  return words === undefined
    ? undefined
    : {
        words,
        newest: anchors[0]!.value,
        breaks: anchors.filter(({ table }) => table.header.structure !== structure).map(({ value }) => value),
      };
};

/**
 * Estimate the picture of a drag sample the kernel has not answered yet.
 *
 * @param lane - The unit's lane.
 * @param sample - The sample.
 * @param facts - The source's defaults, and every pane that presents the unit. A pane showing anything but the newest
 *   answer would stand still beside the estimate, so there is none.
 * @returns The estimate, or `undefined` where the last answer stays: the parameter is not `first-order`, fewer than two
 *   answers go together, the kernel gave another structure on the way to the value, or the words fall apart there.
 */
export function planEstimate(
  { levels, shown, anchors: { builds, isRefused } }: ParameterLane,
  sample: TableSample,
  { viewers, defaults }: Readonly<{ viewers: readonly string[]; defaults: Values }>,
): TablePreview | undefined {
  const [newest] = builds;
  if (newest === undefined || isRefused || !viewers.every((viewer) => shown[viewer]?.content === newest.content)) {
    return undefined;
  }
  const pointer = draggedPointer(builds);
  if (pointer === undefined || levels[pointer]?.level !== 'first-order') {
    return undefined;
  }
  if (!combinations.has(builds)) {
    combinations.set(builds, combine(builds, pointer));
  }
  const combination = combinations.get(builds);
  if (combination === undefined) {
    return undefined;
  }
  const { words, newest: from, breaks } = combination;
  const values = merged(merged(defaults, sample.record ?? {}), sample.parameters) as Values;
  const value = numberAt(values, pointer);
  if (
    value === undefined ||
    Object.keys(changedValues(newest.values, values)).some((changed) => changed !== pointer) ||
    breaks.some((at) => (at - from) * (at - value) <= 0)
  ) {
    return undefined;
  }
  const outputs = words.valuesAt(value);
  return outputs === undefined
    ? undefined
    : {
        hash: newest.hash,
        content: newest.content,
        plan: { lane: 'program', slots: new Float64Array(0), outputs, moved: [] },
        outputs: words.outputs,
        parameters: sample.parameters,
        isKernelFree: true,
      };
}
