import type { ComponentProps } from 'react';
import { useCallback, useImperativeHandle, useRef } from 'react';
import { PaneviewReact } from 'dockview-react';
import type { PaneviewApi, PaneviewReadyEvent } from 'dockview-react';
import { cn } from '@taucad/ui/utils/cn';
import { paneviewResizeHandle } from '#paneview/resize-handle.js';
import { useResizeHandles } from '#paneview/use-resize-handles.js';

/**
 * Shared native workbench section layout with keyboard sizing and drag feedback. Dockview's own stylesheet
 * (`dockview-react/dist/styles/dockview.css`) is the consumer's to load.
 *
 * @public
 */
export function Paneview({
  ref,
  className,
  onReady,
  ...properties
}: ComponentProps<typeof PaneviewReact>): React.JSX.Element {
  const rootRef = useRef<HTMLDivElement>(null);
  const apiRef = useRef<PaneviewApi | undefined>(undefined);
  useImperativeHandle(ref, () => rootRef.current!);
  useResizeHandles(rootRef, (sash) => paneviewResizeHandle(apiRef.current, sash));
  const ready = useCallback(
    (event: PaneviewReadyEvent): void => {
      apiRef.current = event.api;
      onReady(event);
    },
    [onReady],
  );
  return (
    <div
      /* Dockview marks a shown section `dv-view visible`, which Tailwind's `visible` utility turns into
         `visibility: visible`: a section would then show through an ancestor hidden with `invisible`, such as a
         drawer pane under a pushed menu page. A section inherits its visibility instead. */
      className='size-full [&_.dv-view.visible]:[visibility:inherit]'
      data-resize-owner
      ref={rootRef}
    >
      <PaneviewReact {...properties} className={cn('section-resize', className)} onReady={ready} />
    </div>
  );
}
