/** What decides whether a drag sample is held. The last two each plan the sample, which runs the whole program. */
export type SampleWaitFacts = Readonly<{
  /** What is on its way to the panes: the `check` of an arrived table, or the `program` of the build in hand. */
  awaited: 'check' | 'program' | undefined;
  /** The kernel answers the drag in hand, which then does not pause for a check. */
  isScrubbed: boolean;
  /** Whether no kernel need answer the sample as things are now. */
  isDrawn: () => boolean;
  /** Whether the awaited program would draw the sample. */
  isDrawExpected: () => boolean;
}>;

/**
 * Whether a drag sample is held rather than sent: the awaited program would draw it, and nothing does so now. What costs
 * nothing is asked first, so a step of a program with nothing on its way is planned only where it is drawn. Proved in
 * `specs/lean/SampleWait.lean`: change the two together.
 *
 * @param facts - What the unit knows, and the two questions that plan the sample.
 * @returns Whether the sample is held.
 */
export const isSampleHeld = ({ awaited, isScrubbed, isDrawn, isDrawExpected }: SampleWaitFacts): boolean =>
  (awaited === 'program' || (awaited === 'check' && !isScrubbed)) && !isDrawn() && isDrawExpected();
