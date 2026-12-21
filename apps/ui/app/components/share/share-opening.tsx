import { useContext, useMemo } from 'react';
import { createOpenWaitRecord, openWaitContext, useWaitStart } from '#hooks/use-wait-start.js';
import type { OpenWait } from '#hooks/use-wait-start.js';
import { OpeningPill } from '#routes/w.$workspace.$project/opening-pill.js';

/**
 * One shared project's open, from the link to its drawn model, for `openWaitContext`: every screen on the way counts on
 * its clock and its percentage. The page draws no frame of its own to give way, so the open is never unrevealed.
 *
 * @param isOpening - Whether the page is opening the project, rather than asking a person for something first: the open
 *   counts from when they gave it.
 * @returns The open.
 */
export function useShareOpen(isOpening: boolean): OpenWait {
  const { startedAt } = useWaitStart(isOpening);
  return useMemo(() => ({ startedAt, isRevealed: true, record: createOpenWaitRecord() }), [startedAt]);
}

/**
 * The shared page until its workbench is there: the open's one pill, whatever the page is waiting for. No route
 * announces a shared project's open, so the pill says itself.
 *
 * @returns The page.
 */
export function ShareOpeningScreen(): React.JSX.Element {
  const open = useContext(openWaitContext);
  return (
    <main
      aria-busy='true'
      aria-label='Opening shared project'
      className='flex h-dvh items-center justify-center bg-background'
    >
      <OpeningPill isLive startedAt={open?.startedAt} />
    </main>
  );
}
