import { WaitIndicator } from '@taucad/ui/components/wait-indicator';
import { projectOpenCopy } from '#lib/project-open-copy.js';
import { openingProgress } from '#routes/w.$workspace.$project/viewer-wait-progress.js';

/**
 * The project open's pill where no live viewer draws it yet: the workspace frame, a viewer pane whose code is on its way,
 * and a shared project whose files are being placed. The live viewer's own status (`ViewerWaitStatus`) reads the same
 * words, start and first step, so it takes the pill over without a change. It imports nothing the viewer needs, so
 * the frame's document stays light.
 *
 * @param props - The open's start on the wait clock, and whether this pill announces the open, which it does only where
 *   the route has no region of its own that does.
 * @returns The pill.
 */
export function OpeningPill({
  startedAt = 0,
  isLive = false,
}: {
  readonly startedAt?: number;
  readonly isLive?: boolean;
}): React.JSX.Element {
  return (
    <WaitIndicator
      active
      variant='pill'
      live={isLive}
      label={projectOpenCopy.label}
      startedAt={startedAt}
      progress={openingProgress(startedAt)}
    />
  );
}
