/**
 * When a drag may be drawn between two of the kernel's answers. Proved in `specs/lean/Estimate.lean`: change the two
 * together. `estimate-rules.differential.test.ts` holds these functions against the model's answers.
 */

/** A kernel answer of a drag: what the dragged parameter was, and the structure of the table that came of it. */
export type EstimateAnswer = Readonly<{ value: number; structure: string }>;

/**
 * The parameter a drag may be estimated for: the one its answers differ in, where it is `first-order` and every pane
 * shows the newest answer. A pane showing anything else would stand still beside the estimate.
 *
 * @param drag - The newest answer's table and the one each pane shows, by identity; whether a pane has refused an
 *   estimate; the parameters each earlier answer differs from the newest in; and which parameters are `first-order`.
 * @returns The parameter, or undefined where there is no estimate.
 */
export const estimatedParameter = ({
  newest,
  shown,
  isRefused,
  changed,
  isFirstOrder,
}: Readonly<{
  newest: unknown;
  shown: readonly unknown[];
  isRefused: boolean;
  changed: ReadonlyArray<readonly string[]>;
  isFirstOrder: (pointer: string) => boolean;
}>): string | undefined => {
  if (isRefused || shown.some((content) => content !== newest)) {
    return undefined;
  }
  const [pointer, second] = new Set(changed.flat());
  return pointer !== undefined && second === undefined && isFirstOrder(pointer) ? pointer : undefined;
};

/**
 * How many answers go together, from the newest on. Another structure ends the run: what came before it is not drawn
 * from, although the pointer may have turned back.
 *
 * @param answers - The drag's answers, newest first.
 * @returns The length of the run.
 */
export const answersTogether = (answers: readonly EstimateAnswer[]): number => {
  const end = answers.findIndex(({ structure }) => structure !== answers[0]!.structure);
  return end === -1 ? answers.length : end;
};

/**
 * Whether a sample may be estimated: only the dragged parameter differs from the newest answer, and the kernel gave no
 * other structure anywhere from that answer's value to the sample's, both ends included.
 *
 * @param pointer - The dragged parameter.
 * @param sample - The sample's value of it, and every parameter in which it differs from the newest answer.
 * @param answers - The drag's answers, newest first.
 * @returns Whether nothing speaks against the estimate.
 */
export const isEstimable = (
  pointer: string,
  { value, changed }: Readonly<{ value: number; changed: readonly string[] }>,
  answers: readonly EstimateAnswer[],
): boolean => {
  const [newest] = answers;
  return (
    newest !== undefined &&
    changed.every((other) => other === pointer) &&
    !answers.some(
      (answer) =>
        answer.structure !== newest.structure &&
        Math.min(newest.value, value) <= answer.value &&
        answer.value <= Math.max(newest.value, value),
    )
  );
};
