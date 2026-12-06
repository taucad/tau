import { useCallback, useRef, useState } from 'react';
import { useResizeObserver } from '#hooks/use-resize-observer.js';
import { ProjectWorkspaceProvider } from '#routes/w.$workspace.$project/project-workspace-provider.js';
import { LayoutPriority } from 'allotment';
import { PanelBottom } from 'lucide-react';
import { Allotment } from '#components/panes/allotment.js';
import { Button } from '@taucad/ui/components/button';
import { Drawer, DrawerContent, DrawerDescription, DrawerTitle, DrawerTrigger } from '@taucad/ui/components/drawer';
import { useIsMobile } from '@taucad/ui/hooks/use-mobile';
import { cn } from '@taucad/ui/utils/cn';
import { ChatContextInsertionProvider } from '@taucad/chat-ui/components/chat-context-insertion';
import { ViewerDockview } from '#routes/w.$workspace.$project/chat-viewer-dockview.js';
import { WorkbenchDockview } from '#routes/w.$workspace.$project/chat-workbench-dockview.js';

/** One viewer/workbench composition for published examples and owned project previews. */
export function PreviewWorkbenchLayout({
  renderTopbar,
}: {
  readonly renderTopbar: (workbenchTrigger?: React.ReactNode) => React.ReactNode;
}): React.JSX.Element {
  const isMobile = useIsMobile();
  const rootRef = useRef<HTMLDivElement>(null);
  const { width } = useResizeObserver({ ref: rootRef });
  const compact = width === undefined ? isMobile : width < 768;
  const [drawerOpen, setDrawerOpen] = useState(false);
  const openWorkbench = useCallback(() => {
    setDrawerOpen(true);
  }, []);
  return (
    <div ref={rootRef} className='@container/preview flex h-full min-h-0 w-full flex-col overflow-hidden bg-sidebar'>
      <ProjectWorkspaceProvider workbenchMode='pane' onWorkbenchOpen={openWorkbench}>
        <ChatContextInsertionProvider>
          {compact ? (
            <>
              {/* The viewer's bottom edge belongs to its controls, so the workbench opens from the top bar. The drawer
                wraps only the bar and its content, so `useIsInsideDrawer` stays false in the viewer. */}
              <Drawer modal open={drawerOpen} onOpenChange={setDrawerOpen}>
                {renderTopbar(
                  <DrawerTrigger asChild>
                    {/* An icon size, so the top bar's chrome slot draws it a circle at phone width (Rule 3). */}
                    <Button type='button' size='icon' variant='ghost' aria-label='Workbench'>
                      <PanelBottom className='size-3.5' aria-hidden />
                    </Button>
                  </DrawerTrigger>,
                )}
                <DrawerContent
                  className={cn(
                    'h-[min(78dvh,48rem)] bg-sidebar',
                    /* The workbench's tab strip, directly under the grabber, is the sheet's grab strip (I3, D4): the
                     * grabber's target reaches down over its 36px, while its tabs and actions stay on top (the strip
                     * paints at z-6, over the target's z-1) and its blank space lets a pointer through to the target. */
                    '[--drawer-handle-reach:calc(var(--spacing)*9)]',
                    '[&_.dv-tabs-and-actions-container]:pointer-events-none',
                    '[&_.dv-tabs-and-actions-container_:is(button,a,[role=button],[role=tab],[tabindex])]:pointer-events-auto',
                    /* Dockview's root is `isolate` so its sashes and overlays stay under body-level menus. Inside the
                     * sheet that would trap the strip's z-6 under the grabber's z-1 target, so the root stacks in the
                     * sheet's own context instead; menus still portal above the sheet. */
                    '[&_[data-resize-owner]]:isolation-auto',
                  )}
                >
                  <DrawerTitle className='sr-only'>Project workbench</DrawerTitle>
                  <DrawerDescription className='sr-only'>
                    Inspect parameters, files, exports, and details.
                  </DrawerDescription>
                  <div className='min-h-0 flex-1'>
                    <WorkbenchDockview profile='shared' />
                  </div>
                </DrawerContent>
              </Drawer>
              <section className='relative min-h-0 flex-1 bg-background'>
                <ViewerDockview profile='shared' />
              </section>
            </>
          ) : (
            <>
              {renderTopbar()}
              <section className='min-h-0 flex-1 p-2'>
                <Allotment
                  paneLabels={['Viewer', 'Workbench']}
                  separator={false}
                  proportionalLayout={false}
                  className='size-full overflow-hidden rounded-lg border border-border bg-background'
                >
                  <Allotment.Pane minSize={360} priority={LayoutPriority.High}>
                    <ViewerDockview profile='shared' />
                  </Allotment.Pane>
                  <Allotment.Pane minSize={300} preferredSize={380} priority={LayoutPriority.Low}>
                    <div className='size-full border-l border-border'>
                      <WorkbenchDockview profile='shared' />
                    </div>
                  </Allotment.Pane>
                </Allotment>
              </section>
            </>
          )}
        </ChatContextInsertionProvider>
      </ProjectWorkspaceProvider>
    </div>
  );
}
