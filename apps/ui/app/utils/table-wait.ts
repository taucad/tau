/** How long the next sample of a drag waits for the panes to show the last one's BRep table. Milliseconds. */
export const tableWaitLimit = 2000;

/**
 * Where a drag gesture is with its waits for a table: not waiting (`undefined`, how it begins), waiting since a frame
 * time in milliseconds, or `'over'` once one wait has run out, after which the gesture waits no more.
 */
export type TableWait = number | 'over' | undefined;

/**
 * Whether a drag's next sample is held on this frame for a table a pane owes. Proved in `specs/lean/TableWait.lean`.
 *
 * @param wait - The gesture's wait before the frame.
 * @param frame - The frame's time, and whether a pane owes a table that this sample has to wait for.
 * @returns The wait after the frame, and whether the sample is held.
 */
export const nextTableWait = (
  wait: TableWait,
  { now, isOwed }: Readonly<{ now: DOMHighResTimeStamp; isOwed: boolean }>,
): Readonly<{ wait: TableWait; isHeld: boolean }> => {
  if (wait === 'over') {
    return { wait, isHeld: false };
  }
  if (!isOwed) {
    return { wait: undefined, isHeld: false };
  }
  const since = wait ?? now;
  return now - since < tableWaitLimit ? { wait: since, isHeld: true } : { wait: 'over', isHeld: false };
};

/**
 * The wait after a load, which is no part of it: the next one starts anew, unless the gesture waits no more.
 *
 * @param wait - The gesture's wait before the load.
 * @returns The wait after it.
 */
export const tableWaitAfterLoad = (wait: TableWait): TableWait => (wait === 'over' ? wait : undefined);
