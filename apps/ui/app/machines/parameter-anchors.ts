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
import { answersTogether, estimatedParameter, isEstimable } from '#utils/estimate-rules.js';
import type { EstimateAnswer } from '#utils/estimate-rules.js';

type Values = AnchorBuild['values'];

/** What the answers of a drag make together, worked out once for each new one. */
type Combination = Readonly<{
  words: AnchoredWords;
  /** Every answer of the drag, newest first, those of another structure too. */
  answers: readonly EstimateAnswer[];
}>;

const combinations = new WeakMap<readonly AnchorBuild[], Combination | undefined>();

const numberAt = (values: Values, pointer: string): number | undefined => {
  const value = new Map(scalarPointers(values)).get(pointer);
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
};

/** It can take over 100 ms of the page's thread, so it is for a parameter that may be estimated only. */
const combine = (builds: readonly AnchorBuild[], pointer: string): Combination | undefined => {
  const anchors = builds.flatMap(({ values, table }) => {
    const value = numberAt(values, pointer);
    return value === undefined ? [] : [{ value, table }];
  });
  // Text with a unit is converted in the kernel alone.
  if (anchors.length < builds.length) {
    return undefined;
  }
  const answers = anchors.map(({ value, table }) => ({ value, structure: table.header.structure }));
  const words = combineAnchors(anchors.slice(0, answersTogether(answers)));
  return words === undefined ? undefined : { words, answers };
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
  if (newest === undefined) {
    return undefined;
  }
  const pointer = estimatedParameter({
    newest: newest.content,
    shown: viewers.map((viewer) => shown[viewer]?.content),
    isRefused,
    changed: builds.slice(1).map((build) => Object.keys(changedValues(newest.values, build.values))),
    isFirstOrder: (changed) => levels[changed]?.level === 'first-order',
  });
  if (pointer === undefined) {
    return undefined;
  }
  if (!combinations.has(builds)) {
    combinations.set(builds, combine(builds, pointer));
  }
  const combination = combinations.get(builds);
  if (combination === undefined) {
    return undefined;
  }
  const { words, answers } = combination;
  const values = merged(merged(defaults, sample.record ?? {}), sample.parameters) as Values;
  const value = numberAt(values, pointer);
  if (
    value === undefined ||
    !isEstimable(pointer, { value, changed: Object.keys(changedValues(newest.values, values)) }, answers)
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
