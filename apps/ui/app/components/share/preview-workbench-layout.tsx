import { Suspense, useCallback, useRef, useState } from 'react';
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
import { ViewerDockview, ViewerFrame } from '#routes/w.$workspace.$project/chat-viewer-dockview.js';
import { observeViewerWidth, publishViewerWidth } from '@taucad/workbench-panes/shell/viewer-width';
import { WorkbenchDockview } from '#routes/w.$workspace.$project/chat-workbench-dockview.js';
import { PaneWaitSkeleton } from '#routes/w.$workspace.$project/project-wait-skeleton.js';
import { useChatInterfaceState } from '#routes/w.$workspace.$project/use-chat-interface-state.js';
import { MobileWorkbenchShell } from '#routes/w.$workspace.$project/mobile-workbench-shell.js';
import { sharedSurfaceIds, sharedSurfaceProfile } from '#components/share/shared-surface-profile.js';

/**
 * The viewer, under its own frame until its dock is ready, so the page's one status keeps its place while the dock's
 * code arrives and while the dock starts, which draws nothing for a few frames. The frame sits below the dock's 36px tab
 * strip, except on a phone, where the dock draws none.
 */
function SharedViewer(): React.JSX.Element {
  const [isDockReady, setIsDockReady] = useState(false);
  /* The dock reports its actions in the commit that mounts its first viewer. */
  const handleFileActionsChange = useCallback((actions: unknown) => {
    setIsDockReady(actions !== undefined);
  }, []);
  return (
    <div className='relative size-full'>
      <Suspense fallback={null}>
        <ViewerDockview profile='shared' onFileActionsChange={handleFileActionsChange} />
      </Suspense>
      {isDockReady ? null : (
        <div className='absolute inset-0 md:pt-9'>
          <ViewerFrame />
        </div>
      )}
    </div>
  );
}

/**
 * A phone's shared page: the project page's phone shell with the shared surfaces (Mobile UI Policy, Rule 14). The
 * bottom bar opens Parameters and the other panes as docked drawers over the lit model; the page's own bar stays on top.
 */
function PreviewPhoneShell({ topBar }: { readonly topBar: React.ReactNode }): React.JSX.Element {
  const state = useChatInterfaceState(sharedSurfaceIds);
  return (
    <div className='relative min-h-0 flex-1'>
      <MobileWorkbenchShell
        profile={sharedSurfaceProfile}
        state={state}
        topBar={topBar}
        stage={
          <section ref={observeViewerWidth} className='relative size-full bg-background'>
            <SharedViewer />
          </section>
        }
      />
    </div>
  );
}

/**
 * One viewer/workbench composition for published examples and owned project previews: the phone shell on a phone, the
 * workbench in a drawer under a narrow desktop container, and the viewer beside the workbench otherwise.
 */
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
  /* The viewer publishes its width tier rather than being a query container (R2, I3). Beside the workbench a divider
   * resizes it, so the tier comes from the sizes Allotment reports; on its own it fills the page, and its box's own
   * ResizeObserver reports it. A pane mounted after the last layout publishes that layout's width. */
  const viewerPaneRef = useRef<HTMLDivElement | undefined>(undefined);
  const viewerPaneWidthRef = useRef<number | undefined>(undefined);
  // oxlint-disable-next-line no-restricted-types -- React passes null to a ref callback on detach.
  const attachViewerPane = useCallback((element: HTMLDivElement | null) => {
    viewerPaneRef.current = element ?? undefined;
    if (element && viewerPaneWidthRef.current !== undefined) {
      publishViewerWidth(element, viewerPaneWidthRef.current);
    }
  }, []);
  const handlePanesChange = useCallback((sizes: readonly number[]) => {
    const viewerSize = sizes[0];
    if (viewerSize !== undefined) {
      viewerPaneWidthRef.current = viewerSize;
      if (viewerPaneRef.current) {
        publishViewerWidth(viewerPaneRef.current, viewerSize);
      }
    }
  }, []);
  return (
    <div ref={rootRef} className='@container/preview flex h-full min-h-0 w-full flex-col overflow-hidden bg-sidebar'>
      <ProjectWorkspaceProvider workbenchMode='pane' onWorkbenchOpen={openWorkbench}>
        <ChatContextInsertionProvider>
          {isMobile ? (
            <PreviewPhoneShell topBar={renderTopbar()} />
          ) : compact ? (
            <>
              {/* A desktop window whose open sidebar leaves the preview narrow. The viewer's bottom edge belongs to its
                controls, so the workbench opens from the top bar. The drawer wraps only the bar and its content, so
                `useIsInsideDrawer` stays false in the viewer. */}
              <Drawer modal open={drawerOpen} onOpenChange={setDrawerOpen}>
                {renderTopbar(
                  <DrawerTrigger asChild>
                    {/* An icon size, so the top bar's chrome slot draws it a circle at phone width (Rule 3). */}
                    <Button type='button' size='icon' glyph='sm' variant='ghost' aria-label='Workbench'>
                      <PanelBottom aria-hidden />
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
              <section ref={observeViewerWidth} className='relative min-h-0 flex-1 bg-background'>
                <SharedViewer />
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
                  onChange={handlePanesChange}
                >
                  <Allotment.Pane minSize={360} priority={LayoutPriority.High}>
                    <div ref={attachViewerPane} className='size-full'>
                      <SharedViewer />
                    </div>
                  </Allotment.Pane>
                  <Allotment.Pane minSize={300} preferredSize={380} priority={LayoutPriority.Low}>
                    <div className='size-full border-l border-border'>
                      <Suspense fallback={<PaneWaitSkeleton shape='fields' label='Workbench' />}>
                        <WorkbenchDockview profile='shared' />
                      </Suspense>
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
