import { memo, useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import type { DockviewApi } from 'dockview-react';
import { LayoutPriority } from 'allotment';
import type { AllotmentHandle } from 'allotment';
import { Allotment } from '#components/panes/allotment.js';
import { DockviewStyles } from '#components/panes/dockview-styles.js';
import { useSelector } from '@xstate/react';
import { ChatHistory } from '#routes/w.$workspace.$project/chat-history.js';
import { ChatHistoryGate, ChatInterfaceSessionGate } from '#routes/w.$workspace.$project/focused-chat-gate.js';
import { ViewerDockview } from '#routes/w.$workspace.$project/chat-viewer-dockview.js';
import { StageEntryProvider } from '#routes/w.$workspace.$project/stage-entry.js';
import { getWorkbenchTabIcon, WorkbenchDockview } from '#routes/w.$workspace.$project/chat-workbench-dockview.js';
import { WorkbenchToggle } from '#routes/w.$workspace.$project/workbench-toggle.js';
import { ProjectUnavailableOverlay } from '#routes/w.$workspace.$project/project-unavailable-overlay.js';
import { ProjectManifestIssueBanner } from '#routes/w.$workspace.$project/project-manifest-issue-banner.js';
import { ProjectHeldCopyBanner } from '#routes/w.$workspace.$project/project-held-copy-banner.js';
import { WorkbenchLaneFrame, WorkspaceOpening } from '#routes/w.$workspace.$project/workspace-frame.js';
import { handOffRevealContext } from '#components/hand-off/hand-off-store.js';
import { OpenWaitReveal } from '#routes/w.$workspace.$project/project-wait-skeleton.js';
import { frameHintKey, writeWideFrameHint } from '#lib/frame-hint.js';
import { ChatContextInsertionProvider } from '@taucad/chat-ui/components/chat-context-insertion';
import type { PartGallerySidePanel } from '@taucad/workbench-panes/model/part-gallery';
import { PartGalleryOutlet } from '#components/geometry/cad/part-gallery.js';
import { useSidebar } from '#components/ui/sidebar.js';
import { useProject } from '#hooks/use-project.js';
import {
  resolveCompactAuxiliary,
  useProjectWorkspace,
  WorkspaceLanesContext,
  WorkspaceLayoutReadyContext,
} from '#routes/w.$workspace.$project/project-workspace-context.js';
import {
  panelMinSizeChat,
  panelMinSizeViewer,
  panelMinSizeViewerTight,
  panelMinSizeWorkbench,
  tightWorkspaceWidth,
} from '@taucad/ui-core/constants/editor.constants';
import { cn } from '@taucad/ui/utils/cn';
import { publishViewerWidth } from '@taucad/workbench-panes/shell/viewer-width';
import { useAdmissionCommitRef, useAdmissionGate } from '#hooks/use-admission.js';
import type { AdmissionGate } from '#hooks/use-admission.js';

export const compactWorkspaceWidth = 1120;

/** The width of the hairline each lane but the last draws on its right (`border-r` on `.split-view-view`). */
const laneBorderWidth = 1;

/* E2c: the workbench lane is the workbench unit, and it ends `other`, which the desktop has no pane of its own for. */
const workbenchUnits = ['workbench', 'other'] as const;

/**
 * The workbench lane's content (E2c, `admissionOrder` flag): the live dock once the admission fold admits the workbench
 * unit, its frame until then, and the marker that reports the unit (and `other`) from the commit the dock lands in. Without a fold the
 * gate is open and there is no marker. A function, not a component, so the flag off renders exactly as before.
 *
 * @param lane - The unit's gate, its commit report and the dock's API callback.
 * @returns The lane's children.
 * @internal
 */
export const workbenchLane = ({
  admission,
  commitRef,
  onApiChange,
}: Readonly<{
  admission: AdmissionGate;
  commitRef: ReturnType<typeof useAdmissionCommitRef>;
  onApiChange: (api: DockviewApi | undefined) => void;
}>): React.ReactNode => (
  <>
    {admission === 'open' ? <WorkbenchDockview onApiChange={onApiChange} /> : <WorkbenchLaneFrame />}
    {commitRef === undefined ? null : <span hidden ref={commitRef} />}
  </>
);

/**
 * Reserve the titlebar-controls width in front of the top-left group's tab
 * bar only: a group inside any non-first `.dv-view` sits below or right of
 * another one. A `::before` flex item rather than padding so the tab bar's
 * bottom border, which the children draw, continues under the controls.
 *
 * The inset stops one spacing step short because the chat lane toggle leads
 * the tab bar with `pl-1`: the toggle then lands on the pixel it holds at the
 * head of the chat pane header, which starts at the full controls width.
 */
const topLeftTabBarInset = [
  "[&_.dv-tabs-and-actions-container:not(.dv-view:not(:first-child)_*)]:before:content-['']",
  '[&_.dv-tabs-and-actions-container:not(.dv-view:not(:first-child)_*)]:before:w-[calc(var(--titlebar-controls-width)-var(--spacing))]',
  '[&_.dv-tabs-and-actions-container:not(.dv-view:not(:first-child)_*)]:before:shrink-0',
  '[&_.dv-tabs-and-actions-container:not(.dv-view:not(:first-child)_*)]:before:border-b',
  '[&_.dv-tabs-and-actions-container:not(.dv-view:not(:first-child)_*)]:before:border-b-border',
].join(' ');

/** The part gallery's side panel in the desktop workspace: the focused chat, without the lane's own header row. */
const galleryPanels: readonly PartGallerySidePanel[] = [
  {
    // `chatPanelId`, written out: a value import would bring the gallery's chunk into the layout's (PL5).
    id: 'chat',
    label: 'Chat',
    render: () => (
      <ChatHistoryGate>
        <ChatHistory hasTitleBar={false} />
      </ChatHistoryGate>
    ),
  },
];

export const ChatInterfaceDesktop = memo(function (): React.JSX.Element {
  const { editorRef } = useProject();
  const { open: sidebarOpen } = useSidebar();
  const { setChatOpen, setWorkbenchOpen } = useProjectWorkspace();
  const containerRef = useRef<HTMLDivElement>(null);
  const [isCompact, setIsCompact] = useState<boolean>();
  /* Too narrow for a lane beside the full viewer minimum: the viewer's minimum drops so the lanes fit (D12). */
  const [isTight, setIsTight] = useState(false);
  const isClient = isCompact !== undefined;
  const [workbenchApi, setWorkbenchApi] = useState<DockviewApi>();
  const [viewerApi, setViewerApi] = useState<DockviewApi>();
  const isEditorReady = useSelector(editorRef, (state) => state.matches('ready'));
  const desktopLayout = useSelector(editorRef, (state) => state.context.panelState.desktopLayout);
  const compactAuxiliary = isCompact ? resolveCompactAuxiliary(desktopLayout) : undefined;
  const chatVisible = desktopLayout.chatOpen && (!isCompact || compactAuxiliary === 'chat');
  const workbenchVisible = desktopLayout.workbenchOpen && (!isCompact || compactAuxiliary === 'workbench');
  const lanes = useMemo(() => ({ chat: chatVisible, workbench: workbenchVisible }), [chatVisible, workbenchVisible]);
  /* E2c (`admissionOrder` flag): the workbench dock waits for its unit and its lane reports it and `other`; the
   * transcript lane reports the urgent outputs (`ChatHistoryGate`). Without the flag the gate is open, no ref exists. */
  const workbenchAdmission = useAdmissionGate('workbench');
  const workbenchCommitRef = useAdmissionCommitRef(workbenchUnits, 'workbench.lane');

  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container) {
      return;
    }
    // Resolve the initial lanes before mounting their layout engines. Pixel
    // changes within the same mode must not rerender the workspace subtree.
    const initialWidth = container.getBoundingClientRect().width;
    let compact = initialWidth < compactWorkspaceWidth;
    let tight = initialWidth < tightWorkspaceWidth;
    setIsCompact(compact);
    setIsTight(tight);
    const observer = new ResizeObserver(([entry]) => {
      if (!entry) {
        return;
      }
      const nextCompact = entry.contentRect.width < compactWorkspaceWidth;
      const nextTight = entry.contentRect.width < tightWorkspaceWidth;
      if (nextCompact === compact && nextTight === tight) {
        return;
      }
      compact = nextCompact;
      tight = nextTight;
      // ResizeObserver runs before paint; commit the lane change in that same
      // delivery instead of letting concurrent React show an intermediate mode.
      flushSync(() => {
        setIsCompact(nextCompact);
        setIsTight(nextTight);
      });
    });
    observer.observe(container);
    return () => {
      observer.disconnect();
    };
  }, []);

  /* Allotment observes its container only after its first paint and adds its panes on the render that
   * observation triggers, so its first frames have panes at their content's width (U8: 1, 17 and 16 px).
   * Until the first layout with real pane sizes, which Allotment reports from a layout effect, its panes
   * are not rendered (`content-visibility: hidden`) and the workspace frame's lanes show beneath at the
   * same boxes. The commit that reveals the panes marks the workspace ready, which hides the frame's
   * lanes, so each frame draws one set of lanes (A15b). */
  const [areLanesLaidOut, setAreLanesLaidOut] = useState(false);
  /* The viewer lane publishes its width tier from the sizes Allotment reports at each layout, divider steps included,
   * and is no query container (R2, I3): the attribute changes only when a tier boundary is crossed. Its content box is
   * the lane's size less the lane's `border-r`. A lane mounted after the last layout publishes that layout's width. */
  const viewerLaneRef = useRef<HTMLDivElement | undefined>(undefined);
  const viewerLaneWidthRef = useRef<number | undefined>(undefined);
  // oxlint-disable-next-line no-restricted-types -- React passes null to a ref callback on detach.
  const attachViewerLane = useCallback((element: HTMLDivElement | null) => {
    viewerLaneRef.current = element ?? undefined;
    if (element && viewerLaneWidthRef.current !== undefined) {
      publishViewerWidth(element, viewerLaneWidthRef.current);
    }
  }, []);
  const handleLanesChange = useCallback((sizes: readonly number[]) => {
    const viewerSize = sizes[1];
    if (viewerSize !== undefined) {
      viewerLaneWidthRef.current = Math.max(0, viewerSize - laneBorderWidth);
      if (viewerLaneRef.current) {
        publishViewerWidth(viewerLaneRef.current, viewerLaneWidthRef.current);
      }
    }
    if (sizes.some((size) => size > 0)) {
      setAreLanesLaidOut(true);
    }
  }, []);

  /* A composer focus asked for by the navigation (`focusChatComposer`) runs when the chat lane mounts, while the panes
   * are still unrendered and cannot take focus. It is given again in the commit that reveals them. */
  const focusAtMountRef = useRef<Element | undefined>(undefined);
  useLayoutEffect(() => {
    focusAtMountRef.current = document.activeElement ?? undefined;
  }, []);
  useLayoutEffect(() => {
    const state = globalThis.history.state as { usr?: { focusChatComposer?: unknown } } | undefined;
    if (!areLanesLaidOut || state?.usr?.focusChatComposer !== true) {
      return;
    }
    /* Only if nothing has taken focus since the workspace mounted (the control that navigated may still hold it). */
    const active = document.activeElement ?? undefined;
    if (active !== focusAtMountRef.current && active !== document.body && active !== undefined) {
      return;
    }
    containerRef.current
      ?.querySelector<HTMLElement>(
        '[aria-label="Ask Tau to build anything..."][contenteditable="true"], textarea[aria-label="Chat message"]',
      )
      ?.focus();
  }, [areLanesLaidOut]);

  /* Allotment sizes the panes it adds at their preferred widths before it applies `visible`, so a hidden lane still
   * takes its width on the first layout and squeezes a shown one toward its minimum: the chat lane to 280 px rather
   * than 320 px at a 1056 px workspace, and a compact workspace's Workbench lane below its 420 px. Once that first
   * layout lands, each shown lane gets its preferred width back from the viewer, in the same commit that reveals the
   * panes, so the live lanes land on the workspace frame's boxes. */
  const lanesRef = useRef<AllotmentHandle>(null);
  useLayoutEffect(() => {
    if (!areLanesLaidOut) {
      return;
    }
    const views = containerRef.current?.querySelector('.split-view-container')?.children;
    if (views?.length !== 3) {
      return;
    }
    const sizes = Array.from(views, (view) => view.getBoundingClientRect().width);
    const [chat = 0, viewer = 0, workbench = 0] = sizes;
    const chatTarget = chatVisible ? Math.max(chat, desktopLayout.chatWidth) : chat;
    const workbenchTarget = workbenchVisible ? Math.max(workbench, desktopLayout.workbenchWidth) : workbench;
    const missing = chatTarget - chat + (workbenchTarget - workbench);
    const viewerMinimum = isTight ? panelMinSizeViewerTight : panelMinSizeViewer;
    if (missing > 0 && viewer - missing >= viewerMinimum) {
      lanesRef.current?.resize([chatTarget, viewer - missing, workbenchTarget]);
    }
    // Only the first layout: later widths are the person's own, and persisted on drag end.
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- runs once, when the lanes first lay out
  }, [areLanesLaidOut]);

  /* The frame hint mirrors the layout the editor machine holds, so the next load of this project draws its lanes
   * where they are now (A15b). Only once the editor state has loaded: before that the layout is the default. */
  useLayoutEffect(() => {
    const hintKey = frameHintKey(globalThis.location.pathname);
    if (isEditorReady && hintKey !== undefined) {
      writeWideFrameHint(hintKey, desktopLayout);
    }
  }, [isEditorReady, desktopLayout]);

  const persistWidths = useCallback(
    (sizes: readonly number[]) => {
      const chatWidth = sizes[0];
      const workbenchWidth = sizes[2];
      editorRef.send({
        type: 'setPanelState',
        panelState: {
          desktopLayout: {
            ...(chatWidth !== undefined && chatWidth > 0 ? { chatWidth } : {}),
            ...(workbenchWidth !== undefined && workbenchWidth > 0 ? { workbenchWidth } : {}),
          },
        },
      });
    },
    [editorRef],
  );

  const areLanesReady = isClient && isEditorReady && areLanesLaidOut;
  /* The chat lane toggle leads the header on the pixel it holds at the head of the viewer's tab bar while the lane is
   * closed: one step in from the lane's edge, or straight after the host's controls. Given to the header itself
   * rather than through a DOM-shape selector, so a wrapper around the header cannot drop the inset. The archive has
   * no header row, so it starts below the row the host's controls hold. */
  const chatLaneInsets = sidebarOpen
    ? /* Under touch the lane's toggle stands 8 px clear of the boundary, room for its reach (Rule 1). */
      { header: 'pl-1 pointer-coarse:pl-2', archive: undefined }
    : { header: 'pl-(--titlebar-controls-width) [app-region:no-drag]', archive: 'pt-9 md:pointer-coarse:pt-10' };

  return (
    <ChatContextInsertionProvider>
      {/* The docks' stylesheet, loaded with the layout: a sheet with a precedence holds its nearest boundary until it
          loads. Each dock renders it too, inside its lane, where that boundary is the split view's per-pane one and its
          fallback a spinner in place of the lane (Progressive Loading Policy rule 15). Here it holds this layout's
          boundary instead, whose fallback draws nothing, so the frame's lanes stay until the docks can draw. */}
      <DockviewStyles />
      <WorkspaceLanesContext.Provider value={lanes}>
        <div
          ref={containerRef}
          /* No background of its own: the workspace frame behind it draws the window's background and the lanes. */
          className='relative size-full overflow-hidden'
          data-project-workspace
          data-compact={isCompact}
          data-workspace-lanes={areLanesReady ? 'ready' : undefined}
          /* Once laid out, whether the live chat lane is shown: where it is not, the frame's composer box, which stays
           * until a composer adopts its input, hides and keeps the text (PL6). */
          data-chat-lane={areLanesReady ? (chatVisible ? 'shown' : 'hidden') : undefined}
        >
          {isClient && isEditorReady ? (
            /* Under a coarse pointer from `md` the toggle is centred in the 40 px top row, 6 px clear of its top and
                the window's edge, room for its reach (Rules 1 and 10); its slot in the viewer's tab bar moves with it. */
            <div className='absolute top-1 right-1 z-10 flex gap-1 md:pointer-coarse:top-1.5 md:pointer-coarse:right-1.5'>
              <WorkbenchToggle
                isOpen={workbenchVisible}
                api={workbenchApi}
                getIcon={getWorkbenchTabIcon}
                onOpenChange={setWorkbenchOpen}
              />
            </div>
          ) : null}
          {/* Until the editor state has loaded and the focused chat exists, this
              draws nothing: the workspace frame's lanes show beneath. */}
          {/* The composer adopts the frame's native input (PL6) in the commit that reveals the panes: before it they
              are unrendered, and the frame's input is the one to type in. */}
          {/* Layout-ready: the panes mount what sizes itself once (the viewer's canvas) only at their settled boxes. */}
          <WorkspaceLayoutReadyContext.Provider value={areLanesLaidOut}>
            <handOffRevealContext.Provider value={areLanesReady}>
              <OpenWaitReveal isRevealed={areLanesReady}>
                <ChatInterfaceSessionGate fallback={<WorkspaceOpening />}>
                  {isClient && isEditorReady ? (
                    <>
                      <Allotment
                        ref={lanesRef}
                        paneLabels={['Chat', 'Viewer', 'Workbench']}
                        separator={false}
                        proportionalLayout={false}
                        /* No entrance: the panes take the frame's boxes in place (U9). */
                        className={cn(
                          'size-full [&_.split-view-view:not(:last-child)]:border-r [&_.split-view-view:not(:last-child)]:border-border',
                          !areLanesLaidOut && '[&_.split-view-container]:[content-visibility:hidden]',
                        )}
                        onChange={handleLanesChange}
                        onDragEnd={persistWidths}
                      >
                        <Allotment.Pane
                          key='chat'
                          minSize={panelMinSizeChat}
                          preferredSize={desktopLayout.chatWidth}
                          priority={LayoutPriority.Low}
                          visible={chatVisible}
                        >
                          <ChatHistoryGate>
                            <ChatHistory
                              headerClassName={chatLaneInsets.header}
                              archiveClassName={chatLaneInsets.archive}
                              isExpanded={desktopLayout.chatOpen}
                              setIsExpanded={(value) => {
                                setChatOpen(typeof value === 'function' ? value(desktopLayout.chatOpen) : value);
                              }}
                            />
                          </ChatHistoryGate>
                        </Allotment.Pane>

                        <Allotment.Pane
                          key='viewer'
                          minSize={isTight ? panelMinSizeViewerTight : panelMinSizeViewer}
                          priority={LayoutPriority.High}
                        >
                          <div
                            ref={attachViewerLane}
                            className={cn(
                              'relative size-full overflow-hidden',
                              !sidebarOpen && !chatVisible && topLeftTabBarInset,
                            )}
                          >
                            <ViewerDockview onApiChange={setViewerApi} />
                            <ProjectManifestIssueBanner />
                            <ProjectHeldCopyBanner />
                            <ProjectUnavailableOverlay />
                          </div>
                        </Allotment.Pane>

                        <Allotment.Pane
                          key='workbench'
                          minSize={panelMinSizeWorkbench}
                          preferredSize={desktopLayout.workbenchWidth}
                          priority={LayoutPriority.Low}
                          visible={workbenchVisible}
                        >
                          {/* The model-scoped panes follow the active viewer (Parameter Presentation Policy, rule 1). */}
                          <StageEntryProvider viewerApi={viewerApi}>
                            {workbenchLane({
                              admission: workbenchAdmission,
                              commitRef: workbenchCommitRef,
                              onApiChange: setWorkbenchApi,
                            })}
                          </StageEntryProvider>
                        </Allotment.Pane>
                      </Allotment>
                      {/* The part gallery opens here, inside the chat session and the composer scope, so its side panel
                        shows the live chat and "Add to chat" reaches its composer (Preview Surface Policy Rule 7). */}
                      <PartGalleryOutlet sidePanels={galleryPanels} />
                    </>
                  ) : (
                    <WorkspaceOpening />
                  )}
                </ChatInterfaceSessionGate>
              </OpenWaitReveal>
            </handOffRevealContext.Provider>
          </WorkspaceLayoutReadyContext.Provider>
        </div>
      </WorkspaceLanesContext.Provider>
    </ChatContextInsertionProvider>
  );
});
