import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { DockviewApi } from 'dockview-react';
import { ChatHistory } from '#routes/w.$workspace.$project/chat-history.js';
import { ProjectUnavailableOverlay } from '#routes/w.$workspace.$project/project-unavailable-overlay.js';
import { ProjectManifestIssueBanner } from '#routes/w.$workspace.$project/project-manifest-issue-banner.js';
import { ProjectHeldCopyBanner } from '#routes/w.$workspace.$project/project-held-copy-banner.js';
import { useAdmissionCommitRef } from '#hooks/use-admission.js';
import type { MobileWorkbenchDestinationCue } from '#components/mobile-workbench-navigation.js';
import { projectWorkbenchDestinations } from '#components/mobile-workbench-navigation.js';
import { mobileDrawerOpenSnapPoint } from '@taucad/ui-core/constants/editor.constants';
import type { MobilePanelId } from '@taucad/ui-core/constants/editor.constants';
import { useChatInterfaceState } from '#routes/w.$workspace.$project/use-chat-interface-state.js';
import { secondarySurfaceGroups } from '#routes/w.$workspace.$project/chat-interface-nav.js';
import { viewName } from '#workbench-records/view-titles.js';
import { DockviewStyles } from '#components/panes/dockview-styles.js';
import { ViewerDockview } from '#routes/w.$workspace.$project/chat-viewer-dockview.js';
import type { ViewerFileActions } from '#routes/w.$workspace.$project/chat-viewer-dockview.js';
import { ChatHistoryGate, ChatInterfaceSessionGate } from '#routes/w.$workspace.$project/focused-chat-gate.js';
import { WorkspaceOpening } from '#routes/w.$workspace.$project/workspace-frame.js';
import { OpenWaitReveal } from '#routes/w.$workspace.$project/project-wait-skeleton.js';
import { handOffRevealContext } from '#components/hand-off/hand-off-store.js';
import { frameHintKey, writePhoneFrameHint } from '#lib/frame-hint.js';
import { SheetHeaderStatusContext } from '#components/ui/floating-panel.js';
import {
  CoveringSheetFailure,
  CoveringSheetProvider,
  CoveringSheetStatus,
} from '#routes/w.$workspace.$project/covering-sheet.js';
import { useFeature } from '#flags/use-feature.js';
import { useProject } from '#hooks/use-project.js';
import { useProjectSidebarRow } from '#hooks/use-sidebar-status.js';
import { MobileProjectTopBar } from '#routes/w.$workspace.$project/mobile-project-top-bar.js';
import { MobilePane, MobileWorkbenchShell } from '#routes/w.$workspace.$project/mobile-workbench-shell.js';
import type { MobileSurfaceProfile } from '#routes/w.$workspace.$project/mobile-workbench-shell.js';
import { lazyCode } from '@taucad/ui-core/lib/lazy-code';

/* B-27, D-UI-16: every panel but the chat is its own chunk, loaded when its surface
 * first opens. Only the active surface is mounted (Terminal survives hiding), so a phone that
 * stays on the chat never downloads the editor (CodeMirror and the dockview
 * workbench), parameters, converter or revision panels. */
const ChatFileTree = lazyCode(async () => {
  const module = await import('#routes/w.$workspace.$project/chat-file-tree.js');
  return { default: module.ChatFileTree };
});
const ChatParameters = lazyCode(async () => {
  const module = await import('#routes/w.$workspace.$project/chat-parameters.js');
  return { default: module.ChatParameters };
});
const ChatEditorLayout = lazyCode(async () => {
  const module = await import('#routes/w.$workspace.$project/chat-editor-layout.js');
  return { default: module.ChatEditorLayout };
});
const ChatDetails = lazyCode(async () => {
  const module = await import('#routes/w.$workspace.$project/chat-details.js');
  return { default: module.ChatDetails };
});
const ChatConverter = lazyCode(async () => {
  const module = await import('#routes/w.$workspace.$project/chat-converter.js');
  return { default: module.ChatConverter };
});
const ProjectShareWorkbenchPanel = lazyCode(async () => {
  const module = await import('#routes/w.$workspace.$project/project-share-action.js');
  return { default: module.ProjectShareWorkbenchPanel };
});
const ChatRevisions = lazyCode(async () => {
  const module = await import('#routes/w.$workspace.$project/chat-revisions.js');
  return { default: module.ChatRevisions };
});
/* The bodies the desktop Workbench registers, each behind its own availability gate, so a phone reaches every
 * registry pane (I1) with the same content and refusals. */
const ModelPanelBody = lazyCode(async () => {
  const module = await import('#routes/w.$workspace.$project/chat-explorer.js');
  return { default: module.ModelPanelBody };
});
const KinematicsPanelBody = lazyCode(async () => {
  const module = await import('#routes/w.$workspace.$project/chat-kinematics.js');
  return { default: module.KinematicsPanelBody };
});
const PrintPanelBody = lazyCode(async () => {
  const module = await import('#routes/w.$workspace.$project/chat-print.js');
  return { default: module.PrintPanelBody };
});
const BrowserPane = lazyCode(async () => {
  const module = await import('#components/browser/browser-pane.js');
  return { default: module.BrowserPane };
});
const AgentsPanelBody = lazyCode(async () => {
  const module = await import('#routes/w.$workspace.$project/chat-agents.js');
  return { default: module.AgentsPanelBody };
});
const JobsPanelBody = lazyCode(async () => {
  const module = await import('#routes/w.$workspace.$project/chat-jobs.js');
  return { default: module.JobsPanelBody };
});
const TelemetryPanelContent = lazyCode(async () => {
  const module = await import('#routes/w.$workspace.$project/chat-kernel.js');
  return { default: module.TelemetryPanelContent };
});
const ChatConsole = lazyCode(async () => {
  const module = await import('#routes/w.$workspace.$project/chat-console.js');
  return { default: module.ChatConsole };
});
const ProjectTerminalPane = lazyCode(async () => {
  const module = await import('#components/terminal/terminal-pane.js');
  return { default: module.ProjectTerminalPane };
});

/** Debug panes refuse as their desktop panes do while debug mode is off. */
function DebugGate({
  refusal,
  children,
}: {
  readonly refusal: string;
  readonly children: React.ReactNode;
}): React.ReactNode {
  const enabled = useFeature('tauDebug');
  return enabled ? children : <p className='p-4 text-muted-foreground'>{refusal}</p>;
}

/** The active surface's panel; the model has none, since the viewer behind the sheet is the model. */
function MobileSurface({ id }: { readonly id: MobilePanelId }): React.ReactNode {
  switch (id) {
    case 'chat': {
      return (
        <ChatHistoryGate>
          <ChatHistory />
        </ChatHistoryGate>
      );
    }
    case 'files': {
      return <ChatFileTree />;
    }
    case 'parameters': {
      return <ChatParameters />;
    }
    case 'editor': {
      return <ChatEditorLayout />;
    }
    case 'details': {
      return <ChatDetails />;
    }
    case 'converter': {
      return <ChatConverter />;
    }
    case 'share': {
      // On a phone Share gets the title and Close every sheet pane has (PN-SHR-1). The share frame's own
      // "Share project" heading would repeat that title, so it is hidden here; it still names the frame's section.
      return (
        <MobilePane id={id}>
          <div className='flex min-h-0 flex-1 flex-col [&_[data-slot=share-pane-title]]:hidden'>
            <ProjectShareWorkbenchPanel />
          </div>
        </MobilePane>
      );
    }
    case 'revisions': {
      // The pane's own title and Close, as every other panel here (L3-F15).
      return <ChatRevisions />;
    }
    case 'model-tree': {
      return (
        <MobilePane id={id}>
          <ModelPanelBody />
        </MobilePane>
      );
    }
    case 'kinematics': {
      return (
        <MobilePane id={id}>
          <KinematicsPanelBody />
        </MobilePane>
      );
    }
    case 'print': {
      return (
        <MobilePane id={id}>
          <PrintPanelBody />
        </MobilePane>
      );
    }
    case 'browser': {
      return (
        <MobilePane id={id}>
          <BrowserPane />
        </MobilePane>
      );
    }
    case 'agents': {
      return (
        <MobilePane id={id}>
          <AgentsPanelBody />
        </MobilePane>
      );
    }
    case 'jobs': {
      return (
        <MobilePane id={id}>
          <JobsPanelBody />
        </MobilePane>
      );
    }
    case 'kernel': {
      return (
        <MobilePane id={id}>
          <DebugGate refusal='Kernel diagnostics require debug mode.'>
            <TelemetryPanelContent />
          </DebugGate>
        </MobilePane>
      );
    }
    case 'console': {
      return (
        <MobilePane id={id}>
          <DebugGate refusal='Console requires debug mode.'>
            <ChatConsole />
          </DebugGate>
        </MobilePane>
      );
    }
    case 'terminal': {
      // The shell owns this pane above the drawer so hiding it preserves the session.
      return null;
    }
    case 'viewer': {
      return null;
    }
  }
}

/** The open's status in a covering sheet's header: one element, so the header slot keeps it across renders. */
const coveringSheetStatus = <CoveringSheetStatus />;

/* E2c: the phone has the viewer's pane and no pane of its own for the workbench and `other` units. */
const layoutUnits = ['workbench', 'other'] as const;
const noUnits = [] as const;

const clippingOverflow = new Set(['auto', 'scroll', 'hidden', 'clip']);

/**
 * What can raise the sheet (I5): the run's error card (`data-decision=run-error`, which rides the transcript's last
 * turn), an approval waiting above the composer (`data-decision=approval`), and an agent question waiting for an answer
 * (`data-ask-state=open`), in the transcript or in the tray above the composer. Other alerts (a job's outcome, a form
 * error, a tool note) are records a person scrolls through, never a reason to move the sheet.
 */
const decisionSelector = '[data-decision], [data-ask-state=open]';

/** A decision that settled (an answered question, a resolved approval): its identity can retire. */
const settledSelector = '[data-ask-state=settled][data-ask-id], [data-decision-state=settled][data-decision-id]';

/** The fixed rows' overflow at half, the lowest detent, as an acknowledgement key. */
const fixedRowsKey = 'fixed-rows';

/** How often a scroll re-checks at most, while a list is still catching up with its content. Milliseconds. */
const scrollCheckInterval = 100;

/**
 * A decision's identity across a remount and a surface switch: the same ask in either home, the same failure or
 * approval. Never its text, which a countdown changes and a retry repeats; a decision without an identity is ignored.
 */
function decisionKey(decision: HTMLElement): string | undefined {
  const { askId, decisionId } = decision.dataset;
  return askId === undefined ? decisionId : `ask:${askId}`;
}

function hasBox(element: HTMLElement): boolean {
  const box = element.getBoundingClientRect();
  return box.width > 0 && box.height > 0;
}

/**
 * Whether a scroller sits where it rests with nothing scrolled by hand: a list that says it rests at its start
 * (`data-scroll-rest=start`, the question tray) at its top, any other (a transcript) at its end.
 */
function isAtRest(scroller: HTMLElement): boolean {
  if (scroller.dataset['scrollRest'] === 'start') {
    return scroller.scrollTop <= 1;
  }
  return scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= 1;
}

/**
 * Whether the detent itself cuts the decision off: it is taller than the box that clips it, or that box is resting
 * (nothing scrolled by hand) and still cannot show all of it. A decision the person scrolled past is not cut off by
 * the detent, and neither is one that is not displayed.
 */
function isCutOffByDetent(decision: HTMLElement, section: HTMLElement): boolean {
  if (!hasBox(decision)) {
    return false;
  }
  const box = decision.getBoundingClientRect();
  for (let parent = decision.parentElement; parent && parent !== section; parent = parent.parentElement) {
    if (!clippingOverflow.has(getComputedStyle(parent).overflowY)) {
      continue;
    }
    const clip = parent.getBoundingClientRect();
    if (box.top >= clip.top - 1 && box.bottom <= clip.bottom + 1) {
      continue;
    }
    // The nearest box that cuts it decides: a taller decision never fits; otherwise only a resting scroller's size counts.
    const scrolls = parent.scrollHeight > parent.clientHeight + 1;
    return box.height > clip.height + 1 || !scrolls || isAtRest(parent);
  }
  return false;
}

/** The identified decisions on screen, each with its identity. */
function decisionsIn(section: HTMLElement): Array<[string, HTMLElement]> {
  const found: Array<[string, HTMLElement]> = [];
  for (const decision of section.querySelectorAll<HTMLElement>(decisionSelector)) {
    const key = decisionKey(decision);
    if (key !== undefined) {
      found.push([key, decision]);
    }
  }
  return found;
}

/**
 * Never fold away a decision (I5). When a decision arrives and half cuts it off, the sheet rises to full; the same
 * holds for fixed rows (a title, a composer with an approval or a question above it) that no longer fit at half. A
 * detent the person chooses is theirs: the decisions on screen when they move the sheet are acknowledged, on any
 * surface and for as long as they wait, and only a decision that arrives after can raise it again.
 *
 * @returns The acknowledgement to call when the person moves the sheet.
 */
function useRaiseWhenClipped(
  section: HTMLElement | undefined,
  detent: 'half' | undefined,
  raise: () => void,
): () => void {
  const acknowledged = useRef(new Set<string>());
  const acknowledge = useCallback(() => {
    // Added to, never replaced: a move on another surface keeps what the person already saw on Chat.
    acknowledged.current.add(fixedRowsKey);
    for (const [key] of section ? decisionsIn(section) : []) {
      acknowledged.current.add(key);
    }
  }, [section]);
  useEffect(() => {
    if (!section || detent === undefined || typeof ResizeObserver === 'undefined') {
      return;
    }
    const check = (): void => {
      const open = decisionsIn(section);
      const openKeys = new Set(open.map(([key]) => key));
      for (const settled of section.querySelectorAll<HTMLElement>(settledSelector)) {
        const key = decisionKey(settled);
        // One copy can settle before another (an approval shows in the banner and in its message): the identity
        // retires only once no copy is still waiting.
        if (key !== undefined && !openKeys.has(key)) {
          acknowledged.current.delete(key);
        }
      }
      const fresh = open.filter(([key, decision]) => !acknowledged.current.has(key) && hasBox(decision));
      if (fresh.length > 0) {
        // Something new arrived: the person has not chosen a detent for it.
        acknowledged.current.delete(fixedRowsKey);
      }
      for (const panel of section.querySelectorAll<HTMLElement>('[data-slot=floating-panel-content]')) {
        /* Half is the only detent below full: the fixed rows raise the sheet when a decision above the composer makes
         * them outgrow it. A surface that merely holds more than half shows (a long parameter list, a deep tree) scrolls
         * at half instead; it never raises itself. */
        if (
          !acknowledged.current.has(fixedRowsKey) &&
          panel.querySelector(decisionSelector) !== null &&
          panel.scrollHeight > panel.clientHeight + 1
        ) {
          raise();
          return;
        }
      }
      // One decision may show in two homes (a question's transcript card and its tray row): it is folded away only
      // when every copy is cut off.
      const copies = Map.groupBy(fresh, ([key]) => key);
      if ([...copies.values()].some((group) => group.every(([, copy]) => isCutOffByDetent(copy, section)))) {
        raise();
      }
    };
    const resize = new ResizeObserver(check);
    let frame = 0;
    const observe = (): void => {
      resize.disconnect();
      resize.observe(section);
      for (const row of section.querySelectorAll('[data-slot=floating-panel-content] > *')) {
        resize.observe(row);
      }
      check();
    };
    // Lazy bodies and new rows mount after the sheet does; observe them once a frame at most.
    const mutations = new MutationObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(observe);
    });
    mutations.observe(section, { childList: true, subtree: true });
    // A virtualized transcript settles at its end over a few scrolls after its rows mount; re-check as it goes.
    let scrollTimer: ReturnType<typeof setTimeout> | undefined;
    const scrolled = (): void => {
      scrollTimer ??= setTimeout(() => {
        scrollTimer = undefined;
        check();
      }, scrollCheckInterval);
    };
    section.addEventListener('scroll', scrolled, { capture: true, passive: true });
    observe();
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(scrollTimer);
      section.removeEventListener('scroll', scrolled, { capture: true });
      resize.disconnect();
      mutations.disconnect();
    };
  }, [section, detent, raise]);
  return acknowledge;
}

/** The detents a decision can raise the sheet from; full has nowhere higher to go. */
// oxlint-disable-next-line @typescript-eslint/no-restricted-types -- Vaul API
function raisableDetent(point: number | string | null): 'half' | undefined {
  return point === mobileDrawerOpenSnapPoint ? 'half' : undefined;
}

/** A decision or unseen failure waiting in this project's chats, for the Chat destination (I5). */
function useChatCue(): MobileWorkbenchDestinationCue | undefined {
  const { projectId } = useProject();
  const row = useProjectSidebarRow(projectId);
  // The row counts the checkout conflict and settings issues too; the status line owns those (I4).
  const chatsNeedingYou = row.attention - (row.conflicted ? 1 : 0) - row.settings;
  if (chatsNeedingYou > 0) {
    return {
      tone: 'attention',
      description: chatsNeedingYou === 1 ? 'A chat needs you' : `${chatsNeedingYou} chats need you`,
    };
  }
  if (row.failed > 0) {
    return { tone: 'failed', description: row.failed === 1 ? 'A chat failed' : `${row.failed} chats failed` };
  }
  return undefined;
}

/** The project page's surfaces: Chat, Parameters, Model and All on the bar; All lists every other registry pane. */
const projectSurfaceProfile: MobileSurfaceProfile = {
  destinations: projectWorkbenchDestinations,
  surfaceGroups: secondarySurfaceGroups,
  Surface: MobileSurface,
  pinnedSurface: 'chat',
  sheetTitle: 'Chat Interface',
  sheetDescription: 'Chat Interface - use navigation tabs to switch between panels',
};

export const ChatInterfaceMobile = memo(function (): React.JSX.Element {
  const state = useChatInterfaceState();
  const {
    isEditorReady,
    isLayoutRestored,
    activeTab,
    drawerOpen,
    handleDrawerChange,
    activeSnapPoint,
    handleSnapChange,
  } = state;
  /* E2c (`admissionOrder` flag): the layout ends the units it has no pane for. The urgent outputs are reported by the
   * transcript lane (`ChatHistoryGate`) while the sheet shows it, and otherwise by the shown workspace's own commit,
   * below the reveal and the session gate. Without the flag no ref exists. */
  const layoutCommitRef = useAdmissionCommitRef(layoutUnits, 'mobile.layout');
  const isTranscriptMounted = drawerOpen && activeTab === 'chat';
  const shellCommitRef = useAdmissionCommitRef(noUnits, 'mobile.shell', !isTranscriptMounted);
  const chatCue = useChatCue();
  const [viewerApi, setViewerApi] = useState<DockviewApi>();
  const [viewerFileActions, setViewerFileActions] = useState<ViewerFileActions>();
  const { viewRecords } = useProject();
  const viewerNames = useMemo(
    () => new Map([...viewRecords].map(([id, record]) => [id, viewName(record)])),
    [viewRecords],
  );
  const [section, setSection] = useState<HTMLElement>();

  // React keeps the pane in one portal; only its host DOM node moves with the drawer's transient slot.
  const [terminalHost, setTerminalHost] = useState<HTMLDivElement>();
  const [terminalSlot, setTerminalSlot] = useState<HTMLDivElement>();
  const attachTerminalSlot = useCallback<React.RefCallback<HTMLDivElement>>((element) => {
    setTerminalSlot(element ?? undefined);
    if (element) {
      setTerminalHost((host) => {
        if (host) {
          return host;
        }
        const container = document.createElement('div');
        container.className = 'size-full';
        return container;
      });
    }
  }, []);
  useEffect(() => {
    if (!terminalHost || !terminalSlot) {
      return;
    }
    terminalSlot.append(terminalHost);
    return () => {
      terminalHost.remove();
    };
  }, [terminalHost, terminalSlot]);
  // Closing the Terminal removes the portal, which ends its session.
  const closeTerminal = useCallback(
    (open: boolean) => {
      if (!open) {
        setTerminalHost(undefined);
        handleDrawerChange(false);
      }
    },
    [handleDrawerChange],
  );
  // The shell owns this pane above the drawer so hiding it preserves the session.
  const terminalSurfaceSlot = useCallback(
    (id: MobilePanelId) => (id === 'terminal' ? <div ref={attachTerminalSlot} className='size-full' /> : undefined),
    [attachTerminalSlot],
  );

  const raiseOneDetent = useCallback(() => {
    handleSnapChange(1);
  }, [handleSnapChange]);
  // The person moved the sheet (a drag or the grabber's keys): their detent holds over what is on screen now.
  const acknowledgeDecisions = useRaiseWhenClipped(
    section,
    drawerOpen ? raisableDetent(activeSnapPoint) : undefined,
    raiseOneDetent,
  );

  /* The frame hint mirrors the surface the editor machine holds, so the next load of this project draws its phone
   * frame with that tab selected and the sheet where it opens (A15c). Only once the editor state has loaded: before
   * that the surface is the default. */
  useLayoutEffect(() => {
    const hintKey = frameHintKey(globalThis.location.pathname);
    if (isEditorReady && hintKey !== undefined) {
      writePhoneFrameHint(hintKey, activeTab);
    }
  }, [isEditorReady, activeTab]);

  /* A sheet at full covers the viewer, which carries the open's status and failure: the sheet carries them instead
   * (its header's trailing slot and its body), and the covered viewer is inert (Progressive Loading Policy rule 17). */
  const isCovering = drawerOpen && activeTab !== 'viewer' && activeSnapPoint === 1;
  const wrapSheet = useCallback(
    (sheet: React.ReactNode) => (
      <CoveringSheetProvider isCovering={isCovering}>
        <SheetHeaderStatusContext.Provider value={isCovering ? coveringSheetStatus : undefined}>
          {sheet}
        </SheetHeaderStatusContext.Provider>
      </CoveringSheetProvider>
    ),
    [isCovering],
  );

  return (
    <>
      {/* The docks' stylesheet, loaded with the layout, as the desktop layout does: a sheet with a precedence holds its
          nearest boundary until it loads. Here that boundary is the layout's own, whose first render waits for this
          layout's chunk anyway and has no session yet. First rendered under the session gate instead (the viewer's
          dock), it would re-suspend that boundary after the session was acquired, and the hide would release and
          dispose it (Progressive Loading Policy rule 9). */}
      <DockviewStyles />
      {layoutCommitRef === undefined ? null : <span hidden ref={layoutCommitRef} />}
      <OpenWaitReveal isRevealed={isLayoutRestored}>
        {/* The chat's composer adopts the frame's native input (PL6) in the commit that shows the workspace: before it the
          workspace is drawn but not shown, and the frame's input is the one to type in. */}
        <handOffRevealContext.Provider value={isLayoutRestored}>
          <ChatInterfaceSessionGate fallback={<WorkspaceOpening />}>
            {/* The route's busy state while the workspace is drawn but not shown, outside it so it is exposed: the phone
             * frame is hidden from assistive technology, and the gates' marker is gone once the workspace mounts. */}
            {isLayoutRestored ? null : <WorkspaceOpening />}
            <MobileWorkbenchShell
              profile={projectSurfaceProfile}
              state={state}
              rootAttributes={{
                /* Until the stored layout is read the surface is the default, not this project's: the phone frame
                 * stands in for the workspace, which is drawn but not shown, and gives way to it in the commit the
                 * layout is restored (A15c, `PhoneFrame`). */
                'data-mobile-workspace': isLayoutRestored ? 'ready' : 'opening',
                /* The shown surface, once shown: the frame's composer box waits for the chat's composer to adopt its
                 * input and hides, keeping the text, while the sheet shows another surface (`WorkspaceFrame`). */
                'data-mobile-tab': isLayoutRestored ? activeTab : undefined,
              }}
              /* W2 (D2, EQ2 = H1): the project's top bar — sidebar, title with status line, Share. */
              topBar={<MobileProjectTopBar />}
              stage={
                <>
                  <ViewerDockview onApiChange={setViewerApi} onFileActionsChange={setViewerFileActions} />
                  <ProjectManifestIssueBanner />
                  <ProjectHeldCopyBanner />
                  {/* Renders the shared failure notice or WorkspaceUnavailableRecovery depending on which gate has
                      failed. See Audit R8 for rationale. */}
                  <ProjectUnavailableOverlay />
                </>
              }
              isStageInert={isCovering}
              wrapSheet={wrapSheet}
              surfaceSlot={terminalSurfaceSlot}
              /* The covered viewer's failure, over whatever the sheet shows (rule 21). */
              sheetOverlay={<CoveringSheetFailure />}
              sheetChildren={
                /* Rendered inside the drawer, so the Terminal's header is the drawer bar every pane has; its host node
                   is what moves into the drawer's slot. */
                terminalHost
                  ? createPortal(
                      <MobilePane id='terminal' onOpenChange={closeTerminal}>
                        <ProjectTerminalPane />
                      </MobilePane>,
                      terminalHost,
                    )
                  : null
              }
              chatCue={chatCue}
              viewerApi={viewerApi}
              viewerNames={viewerNames}
              fileActions={viewerFileActions}
              onSectionChange={setSection}
              onSnapChosen={acknowledgeDecisions}
            >
              {isTranscriptMounted || shellCommitRef === undefined ? null : <span hidden ref={shellCommitRef} />}
            </MobileWorkbenchShell>
          </ChatInterfaceSessionGate>
        </handOffRevealContext.Provider>
      </OpenWaitReveal>
    </>
  );
});
