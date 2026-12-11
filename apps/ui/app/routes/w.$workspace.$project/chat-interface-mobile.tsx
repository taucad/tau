import {
  memo,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { createPortal } from 'react-dom';
import type { DockviewApi } from 'dockview-react';
import { ChatHistory } from '#routes/w.$workspace.$project/chat-history.js';
import { ProjectUnavailableOverlay } from '#routes/w.$workspace.$project/project-unavailable-overlay.js';
import { ProjectManifestIssueBanner } from '#routes/w.$workspace.$project/project-manifest-issue-banner.js';
import { cn } from '@taucad/ui/utils/cn';
import { readSoftKeyboardFrame, subscribeVisualViewport } from '@taucad/ui/hooks/use-visual-viewport';
import { DensityProvider } from '@taucad/ui/components/density-context';
import { useAdmissionCommitRef } from '#hooks/use-admission.js';
import { ChatInterfaceNav, surfaceTitle } from '#routes/w.$workspace.$project/chat-interface-nav.js';
import { TitleCapsule } from '#routes/w.$workspace.$project/title-capsule.js';
import { ControlSurface } from '@taucad/ui/components/control-surface';
import {
  mobileWorkbenchNavigationHeight,
  mobileWorkbenchNavigationHiddenHeight,
} from '#components/mobile-workbench-navigation.js';
import type { MobileWorkbenchDestinationCue } from '#components/mobile-workbench-navigation.js';
import { mobileDrawerDetentNames, mobileDrawerOpenSnapPoint } from '@taucad/ui-core/constants/editor.constants';
import type { MobilePanelId } from '@taucad/ui-core/constants/editor.constants';
import { useChatInterfaceState } from '#routes/w.$workspace.$project/use-chat-interface-state.js';
import { viewName } from '#workbench-records/view-titles.js';
import { DockviewStyles } from '#components/panes/dockview-styles.js';
import { ViewerDockview } from '#routes/w.$workspace.$project/chat-viewer-dockview.js';
import type { ViewerFileActions } from '#routes/w.$workspace.$project/chat-viewer-dockview.js';
import { Drawer, DrawerContent, DrawerTitle, DrawerDescription } from '@taucad/ui/components/drawer';
import { ChatHistoryGate, ChatInterfaceSessionGate } from '#routes/w.$workspace.$project/focused-chat-gate.js';
import { WorkspaceOpening } from '#routes/w.$workspace.$project/workspace-frame.js';
import { OpenWaitReveal, PaneWaitSkeleton } from '#routes/w.$workspace.$project/project-wait-skeleton.js';
import { handOffRevealContext } from '#components/hand-off/hand-off-store.js';
import type { ProjectWaitShape } from '#routes/w.$workspace.$project/project-wait-skeleton.js';
import { browserTopBand, frameHintKey, writePhoneFrameHint } from '#lib/frame-hint.js';
import {
  FloatingPanel,
  FloatingPanelContent,
  FloatingPanelContentBody,
  SheetHeaderStatusContext,
  SheetTitleContext,
  PaneHeader,
} from '#components/ui/floating-panel.js';
import { PaneHeaderSlots } from '@taucad/workbench-panes/paneview/pane-header-slots';
import {
  CoveringSheetFailure,
  CoveringSheetProvider,
  CoveringSheetStatus,
} from '#routes/w.$workspace.$project/covering-sheet.js';
import { useFeature } from '#flags/use-feature.js';
import { useProject } from '#hooks/use-project.js';
import { useProjectSidebarRow } from '#hooks/use-sidebar-status.js';
import { MobileProjectTopBar } from '#routes/w.$workspace.$project/mobile-project-top-bar.js';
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

/** Each surface's content shape while its code arrives (Progressive Loading Policy rule 15); none for a shapeless one. */
const mobileSurfaceShapes: Readonly<Partial<Record<MobilePanelId, ProjectWaitShape>>> = {
  chat: 'transcript',
  files: 'tree',
  parameters: 'fields',
  editor: 'code',
  details: 'fields',
  converter: 'fields',
  share: 'list',
  revisions: 'list',
  'model-tree': 'tree',
  kinematics: 'list',
  print: 'fields',
  agents: 'list',
  jobs: 'list',
  kernel: 'list',
  console: 'list',
};

/** A surface's body while its code arrives: its shape on the open's clock, or nothing for a shapeless surface. */
function MobileSurfaceWait({ id }: { readonly id: MobilePanelId }): React.ReactNode {
  const shape = mobileSurfaceShapes[id];
  return shape === undefined ? null : <PaneWaitSkeleton shape={shape} label={surfaceTitle(id)} />;
}

/**
 * A Workbench pane in the sheet: its title, a named Close, then the body the desktop pane renders (D4). The body's
 * contextual actions go to the header's ⋯ through the header slots, never a row of their own.
 */
function MobilePane({
  id,
  children,
  onOpenChange,
}: {
  readonly onOpenChange?: (open: boolean) => void;
  readonly id: MobilePanelId;
  readonly children: React.ReactNode;
}): React.ReactNode {
  const title = surfaceTitle(id);
  return (
    <FloatingPanel isOpen side='right' onOpenChange={onOpenChange}>
      <FloatingPanelContent>
        {/* The header hosts the body's contextual actions: a body hands them to the bar's ⋯ (`PaneHeaderMenuFill`)
            instead of drawing a toolbar of its own under the header (Rule 6a). */}
        <PaneHeaderSlots>
          <PaneHeader title={title} />
          <FloatingPanelContentBody className='flex min-h-0 flex-col overflow-hidden p-0'>
            <Suspense fallback={<MobileSurfaceWait id={id} />}>{children}</Suspense>
          </FloatingPanelContentBody>
        </PaneHeaderSlots>
      </FloatingPanelContent>
    </FloatingPanel>
  );
}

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

/**
 * A snap point's visible height as a CSS length, or a fixed height. Full ends below the status bar (C2). A lower
 * detent's top sits `(1 - snap)` of the phone's whole screen height down the screen (`--screen-height`, less a
 * browser tab's `--screen-top-band`, both set pre-paint by the frame hint), so the viewer above it ends at the same
 * point on the screen in a Safari tab as in an installed app and the sheet takes what remains (operator,
 * 2026-12-11); vaul reaches it through {@link useVaulSnapPoints}.
 */
// oxlint-disable-next-line @typescript-eslint/no-restricted-types -- Vaul API
function snapPointLength(point: number | string | null): string {
  if (typeof point === 'string') {
    return point;
  }
  return Number(point) === 1
    ? '100dvh - env(safe-area-inset-top)'
    : `min(100dvh - ${1 - Number(point)} * var(--screen-height, 100dvh) + var(--screen-top-band, 0px), 100dvh - env(safe-area-inset-top))`;
}

/** The top safe area in CSS pixels, read once per change of the probes below; 0 on the server and before a measure. */
let measuredTopInset: number | undefined;

/**
 * Hidden fixed probes whose boxes follow the top safe area and the dynamic viewport. An installed iOS app can report a
 * zero inset at launch and correct it later without a `resize`, and Safari can move its bars the same way, so the half
 * detent is recomputed whenever either box changes rather than read once (operator, 2026-12-11).
 */
const viewportProbes = new Map<'inset' | 'viewport', HTMLElement>();
const probeStyles = {
  inset: 'position:fixed;top:0;left:0;width:0;height:env(safe-area-inset-top);visibility:hidden;pointer-events:none',
  viewport: 'position:fixed;top:0;left:0;width:0;height:100dvh;visibility:hidden;pointer-events:none',
} as const;

const readProbe = (kind: 'inset' | 'viewport'): HTMLElement => {
  let probe = viewportProbes.get(kind);
  if (!probe?.isConnected) {
    probe = document.createElement('div');
    probe.setAttribute('aria-hidden', 'true');
    probe.style.cssText = probeStyles[kind];
    document.body.append(probe);
    viewportProbes.set(kind, probe);
  }
  return probe;
};

const readTopInset = (): number => {
  measuredTopInset ??= readProbe('inset').getBoundingClientRect().height;
  return measuredTopInset;
};

/** The half detent in vaul's terms. The sheet's top sits half the phone's whole screen height down the screen, at the
 * same point in a Safari tab as in an installed app ({@link browserTopBand}), and the sheet takes the remaining
 * viewport (operator, 2026-12-11). Vaul translates the sheet by `(1 - snap) × innerHeight` from its box's top, which starts
 * below the top safe area, so the snap is the sheet's height plus that inset over the viewport, kept short of full. */
const readVaulHalfSnapPoint = (): number => {
  const viewport = window.innerHeight;
  const topInset = readTopInset();
  const screenHeight = Math.max(window.screen.height || viewport, viewport);
  const band = browserTopBand(screenHeight, viewport, globalThis.matchMedia('(display-mode: browser)').matches);
  const sheet = Math.min(viewport - (1 - mobileDrawerOpenSnapPoint) * screenHeight + band, viewport - topInset);
  return Math.min((sheet + topInset) / viewport, maxVaulHalfSnapPoint);
};
/** The highest the half detent goes, so it stays a detent apart from full on a short viewport. */
const maxVaulHalfSnapPoint = 0.9;
const readServerVaulHalfSnapPoint = (): number => mobileDrawerOpenSnapPoint;
const subscribeViewportResize = (onChange: () => void): (() => void) => {
  const handleChange = (): void => {
    measuredTopInset = undefined;
    // The CSS lengths read the band the frame hint set before paint; a resize moves Safari's bars, so refresh it.
    const band = `${browserTopBand(window.screen.height, window.innerHeight, globalThis.matchMedia('(display-mode: browser)').matches)}px`;
    const root = document.documentElement.style;
    if (root.getPropertyValue('--screen-top-band') !== band) {
      // oxlint-disable-next-line tau-lint/no-style-custom-property-write -- the document root on a viewport resize that moves Safari's bars, not a gesture.
      root.setProperty('--screen-top-band', band);
    }
    onChange();
  };
  const observer = new ResizeObserver(handleChange);
  observer.observe(readProbe('inset'));
  observer.observe(readProbe('viewport'));
  window.addEventListener('resize', handleChange);
  return () => {
    observer.disconnect();
    window.removeEventListener('resize', handleChange);
  };
};

/**
 * The sheet's snaps as vaul takes them: the half detent moved up by the top safe area's share (see
 * {@link readVaulHalfSnapPoint}), so its visible height is half the viewport. The state keeps the plain detents (0.5
 * and 1), which the frame hint stores; only vaul sees the moved half.
 *
 * @param snapPoints - The plain detents.
 * @param activeSnapPoint - The plain active detent.
 * @param onChange - Takes a plain detent.
 * @returns Vaul's snap points, active snap point and change handler.
 */
function useVaulSnapPoints(
  // oxlint-disable-next-line @typescript-eslint/no-restricted-types -- Vaul API
  snapPoints: Array<number | string>,
  // oxlint-disable-next-line @typescript-eslint/no-restricted-types -- Vaul API
  activeSnapPoint: number | string | null,
  // oxlint-disable-next-line @typescript-eslint/no-restricted-types -- Vaul API
  onChange: (value: number | string | null) => void,
): {
  // oxlint-disable-next-line @typescript-eslint/no-restricted-types -- Vaul API
  readonly snapPoints: Array<number | string>;
  // oxlint-disable-next-line @typescript-eslint/no-restricted-types -- Vaul API
  readonly activeSnapPoint: number | string | null;
  // oxlint-disable-next-line @typescript-eslint/no-restricted-types -- Vaul API
  readonly setActiveSnapPoint: (value: number | string | null) => void;
} {
  const half = useSyncExternalStore(subscribeViewportResize, readVaulHalfSnapPoint, readServerVaulHalfSnapPoint);
  const toVaul = useCallback(
    // oxlint-disable-next-line @typescript-eslint/no-restricted-types -- Vaul API
    (point: number | string | null) => (point === mobileDrawerOpenSnapPoint ? half : point),
    [half],
  );
  const vaulSnapPoints = useMemo(() => snapPoints.map((point) => toVaul(point) ?? point), [snapPoints, toVaul]);
  const setActiveSnapPoint = useCallback(
    // oxlint-disable-next-line @typescript-eslint/no-restricted-types -- Vaul API
    (value: number | string | null) => {
      onChange(value === half ? mobileDrawerOpenSnapPoint : value);
    },
    [half, onChange],
  );
  return { snapPoints: vaulSnapPoints, activeSnapPoint: toVaul(activeSnapPoint), setActiveSnapPoint };
}

/* E2c: the phone has the viewer's pane and no pane of its own for the workbench and `other` units. */
const layoutUnits = ['workbench', 'other'] as const;
const noUnits = [] as const;

/**
 * A sheet that starts where it rests. Vaul paints a sheet with snap points first at `--initial-transform` (100%, below
 * the screen), then moves it to its detent, `--snap-point-height`, with a transition once its effects run: on load that
 * is a slide up the whole sheet (M3). Starting at the detent leaves the move nothing to travel.
 */
const restingEntrance: Record<`--${string}`, string> = { '--initial-transform': 'var(--snap-point-height)' };

const textEntryInputTypes = new Set(['text', 'search', 'email', 'url', 'tel', 'password', 'number']);

/** Escape inside a field or the code editor belongs to that control (clear, close a suggestion), not to the sheet. */
function isEditingTarget(target: EventTarget | undefined): boolean {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  if (target instanceof HTMLInputElement) {
    return textEntryInputTypes.has(target.type);
  }
  return target instanceof HTMLTextAreaElement || target.isContentEditable || target.closest('.cm-editor') !== null;
}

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

const readIsSoftKeyboardOpen = (): boolean => readSoftKeyboardFrame() !== undefined;
const readNoSoftKeyboard = (): boolean => false;

/**
 * The bottom navigation's fixed dock, hidden while a software keyboard is up (OP11): Safari pans the page to show a
 * focused field, which would lift the nav over the composer, and the keyboard covers the bar wherever the field is.
 * The dock reads the soft-keyboard store itself and says it as `data-keyboard`, so a keyboard re-renders the dock only
 * and no rule on `:root` tests the drawers (I7, S1 of `docs/research/app-styling-performance.md`).
 *
 * @param props - The dock's ref and the navigation.
 * @returns The dock.
 */
function NavigationDock({
  ref,
  children,
}: {
  readonly ref: React.Ref<HTMLDivElement>;
  readonly children: React.ReactNode;
}): React.JSX.Element {
  const isKeyboardOpen = useSyncExternalStore(subscribeVisualViewport, readIsSoftKeyboardOpen, readNoSoftKeyboard);
  return (
    <div
      ref={ref}
      data-slot='mobile-navigation-dock'
      data-keyboard={isKeyboardOpen ? 'open' : undefined}
      className='pointer-events-none fixed right-0 bottom-0 left-0 z-40 data-[keyboard=open]:hidden'
    >
      {children}
    </div>
  );
}

export const ChatInterfaceMobile = memo(function (): React.JSX.Element {
  const {
    isEditorReady,
    isLayoutRestored,
    activeTab,
    handleTabChange,
    drawerOpen,
    handleDrawerChange,
    snapPoints,
    activeSnapPoint,
    handleSnapChange,
  } = useChatInterfaceState();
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
  const navigationRef = useRef<HTMLDivElement>(null);
  const sheetRef = useRef<HTMLDivElement>(null);
  const [section, setSection] = useState<HTMLElement>();
  const attachSection = useCallback<React.RefCallback<HTMLElement>>((element) => {
    setSection(element ?? undefined);
  }, []);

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

  /* M3: the sheet the workspace loads with (a surface restored from storage) is already where it rests, so it appears
   * there instead of sliding up from below the screen. Until that first presentation ends or the person chooses a
   * surface, the sheet's entrance starts at vaul's resting offset; every later opening answers a gesture and slides. */
  const [entersAtRest, setEntersAtRest] = useState(true);
  const [wasOpen, setWasOpen] = useState(drawerOpen);
  if (wasOpen !== drawerOpen) {
    setWasOpen(drawerOpen);
    if (!drawerOpen) {
      setEntersAtRest(false);
    }
  }

  // A surface the person chooses takes focus; one restored from storage or opened by the app does not.
  const surfaceToFocus = useRef<MobilePanelId | undefined>(undefined);
  const chooseSurface = useCallback(
    (id: MobilePanelId) => {
      // Choosing the open surface changes nothing, so no focus is owed to a later, app-opened visit.
      const isUnchanged = id === activeTab && drawerOpen;
      surfaceToFocus.current = id === 'viewer' || isUnchanged ? undefined : id;
      setEntersAtRest(false);
      handleTabChange(id);
    },
    [activeTab, drawerOpen, handleTabChange],
  );
  useEffect(() => {
    if (surfaceToFocus.current === activeTab && drawerOpen && section) {
      surfaceToFocus.current = undefined;
      section.focus({ preventScroll: true });
    }
  }, [activeTab, drawerOpen, section]);

  const raiseOneDetent = useCallback(() => {
    handleSnapChange(1);
  }, [handleSnapChange]);
  const acknowledgeDecisions = useRaiseWhenClipped(
    section,
    drawerOpen ? raisableDetent(activeSnapPoint) : undefined,
    raiseOneDetent,
  );
  const chooseSnapPoint = useCallback(
    // oxlint-disable-next-line @typescript-eslint/no-restricted-types -- Vaul API
    (value: number | string | null): void => {
      // The person moved the sheet (a drag or the grabber's keys): their detent holds over what is on screen now. Vaul's
      // reset after the sheet closes is not a move.
      if (drawerOpen) {
        acknowledgeDecisions();
      }
      handleSnapChange(value);
    },
    [acknowledgeDecisions, drawerOpen, handleSnapChange],
  );
  const vaulSnaps = useVaulSnapPoints(snapPoints, activeSnapPoint, chooseSnapPoint);

  /* The frame hint mirrors the surface the editor machine holds, so the next load of this project draws its phone
   * frame with that tab selected and the sheet where it opens (A15c). Only once the editor state has loaded: before
   * that the surface is the default. */
  useLayoutEffect(() => {
    const hintKey = frameHintKey(globalThis.location.pathname);
    if (isEditorReady && hintKey !== undefined) {
      writePhoneFrameHint(hintKey, activeTab);
    }
  }, [isEditorReady, activeTab]);

  /* The surface the drawer shows: the active one, and while the drawer closes to the Model view, the one it held, so
   * it slides down with its content on vaul's transition instead of emptying first (OP74). */
  const [shownTab, setShownTab] = useState(activeTab);
  if (activeTab !== 'viewer' && activeTab !== shownTab) {
    setShownTab(activeTab);
  }

  /* OP15: a surface opened from All names itself with a title capsule that opens All again, the pane switcher. */
  const [isAllOpen, setIsAllOpen] = useState(false);
  /* Everything but the bar's own destinations (Chat, Parameters, Model) is reached through All, as the bar marks it. */
  const isAllSurface = shownTab !== 'chat' && shownTab !== 'parameters' && shownTab !== 'viewer';
  const renderSwitcherTitle = useCallback(
    (title: string) => (
      <ControlSurface surface='chrome' controlSize='chrome'>
        <TitleCapsule
          title={title}
          data-slot='pane-switcher'
          aria-haspopup='dialog'
          aria-expanded={isAllOpen}
          aria-description='Switch surface'
          onClick={() => {
            setIsAllOpen(true);
          }}
        />
      </ControlSurface>
    ),
    [isAllOpen],
  );

  const isViewerTab = activeTab === 'viewer';
  const sheetHeight = snapPointLength(activeSnapPoint);
  /* OP83: the chat's composer is the drawer's bottom-pinned slot, so the chat fills the drawer and the slot's lift
   * keeps the composer on the visible bottom; every other surface takes the detent's visible height. */
  const isPinnedSurface = shownTab === 'chat';
  /* A sheet at full covers the viewer, which carries the open's status and failure: the sheet carries them instead
   * (its header's trailing slot and its body), and the covered viewer is inert (Progressive Loading Policy rule 17). */
  const isCovering = drawerOpen && !isViewerTab && activeSnapPoint === 1;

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
            <div
              /* Until the stored layout is read the surface is the default, not this project's: the phone frame stands in for
               * the workspace, which is drawn but not shown, and gives way to it in the commit the layout is restored
               * (A15c, `PhoneFrame`). */
              data-mobile-workspace={isLayoutRestored ? 'ready' : 'opening'}
              /* The shown surface, once shown: the frame's composer box waits for the chat's composer to adopt its input and
               * hides, keeping the text, while the sheet shows another surface (`WorkspaceFrame`). */
              data-mobile-tab={isLayoutRestored ? activeTab : undefined}
              className={cn(
                'data-[mobile-workspace=opening]:invisible',
                // --nav-height is the height of the navigation tabs
                'absolute inset-0 flex size-full flex-col overflow-hidden',
                /* OP50: the bar hides under an open drawer, which then docks on the safe area. */
                drawerOpen ? mobileWorkbenchNavigationHiddenHeight : mobileWorkbenchNavigationHeight,
                'md:hidden', // Hidden on desktop
                // No entrance on load (U9, LI5): the workspace paints in its final state over the phone frame's boxes.
              )}
            >
              {isTranscriptMounted || shellCommitRef === undefined ? null : <span hidden ref={shellCommitRef} />}
              {/* W2 (D2, EQ2 = H1): the project's top bar — sidebar, title with status line, Share. */}
              <MobileProjectTopBar />
              {/* Main viewer - always visible. Its box changes size in one step: an animated size
          reallocates the canvas and every render target on each frame of the transition. */}
              <div
                className={cn(
                  'relative min-h-0 flex-1',
                  /* The viewer runs under the floating tab bar; its corner dock stays above the bar. */
                  isViewerTab && '[&_[data-slot=viewer-controls-dock]]:mb-(--nav-offset)',
                )}
                inert={isCovering || undefined}
                style={{
                  paddingBottom: isViewerTab ? '0' : `calc(${sheetHeight})`,
                }}
              >
                <ViewerDockview onApiChange={setViewerApi} onFileActionsChange={setViewerFileActions} />
                <ProjectManifestIssueBanner />

                {/* Renders the shared failure notice or WorkspaceUnavailableRecovery
            depending on which gate has failed. See Audit R8 for rationale. */}
                <ProjectUnavailableOverlay />
              </div>

              <CoveringSheetProvider isCovering={isCovering}>
                <SheetHeaderStatusContext.Provider value={isCovering ? coveringSheetStatus : undefined}>
                  <SheetTitleContext.Provider value={isAllSurface ? renderSwitcherTitle : undefined}>
                    {/* OP61, narrowed for the workbench: only the grabber and the pane's header (its grab strip) drag
                      the drawer, so the body's scrolling and its own gestures never move it; the header's controls
                      keep their taps. */}
                    <Drawer
                      handleOnly
                      modal={false}
                      open={drawerOpen}
                      snapPoints={vaulSnaps.snapPoints}
                      detentNames={mobileDrawerDetentNames}
                      activeSnapPoint={vaulSnaps.activeSnapPoint}
                      setActiveSnapPoint={vaulSnaps.setActiveSnapPoint}
                      onOpenChange={handleDrawerChange}
                    >
                      <DrawerTitle className='sr-only' id='drawer-title'>
                        Chat Interface
                      </DrawerTitle>
                      <DrawerDescription className='sr-only' id='drawer-description'>
                        Chat Interface - use navigation tabs to switch between panels
                      </DrawerDescription>

                      {/* This docked panel shares interaction with the viewer. Always rendered: vaul runs its own open
                        and close transitions from the controlled `open` (OP74), and switching surfaces while open swaps
                        the content at the current snap. */}
                      <DrawerContent
                        /* OP26, OP50: full width, docked on the safe-area bottom over the hidden tab bar, square bottom
                           corners and the concentric 39px top; on the one drawer ground (OP12). */
                        placement='docked'
                        ref={sheetRef}
                        aria-labelledby='drawer-title'
                        aria-describedby='drawer-description'
                        className={cn(
                          'flex-1',
                          // The drawer is portalled out of the shell; the bar is hidden under it, so it docks on the safe area.
                          mobileWorkbenchNavigationHiddenHeight,
                          /* The chat's composer rests where the tab bar would, `--nav-gap` above the screen bottom
                             (operator, 2026-12-10): its pane stands on that gap rather than the whole safe area, so the
                             composer stays inside the pane's clip at every detent. In a browser tab `--composer-floor`
                             is 1px: the toolbar below is the gap (operator, 2026-12-11). */
                          isPinnedSurface &&
                            'data-[vaul-drawer-direction=bottom]:pb-[var(--composer-floor,var(--nav-gap))]',
                          // C2: at full the box starts below the top safe area, as an owned drawer's does.
                          'data-[vaul-drawer-direction=bottom]:max-h-[calc(100dvh-env(safe-area-inset-top))]',
                          'data-[vaul-drawer-direction=bottom]:mt-0',
                          // With the keyboard open the drawer stands on the keyboard's edge: no safe area under it.
                          'data-[keyboard=open]:data-[vaul-drawer-direction=bottom]:pb-0',
                          /* One colour from the grabber to the foot, which every pane's header and body paint too
                             (`PaneHeader`, Rule 6a). A workbench pane stands on the drawer ground, as its pushed pages
                             do, so its cards read against it (operator, 2026-12-11); the chat keeps its own fill (its
                             `bg-sidebar/50` over `bg-background`, as one solid colour) under the transcript. */
                          isPinnedSurface
                            ? '[--drawer-surface:color-mix(in_srgb,var(--sidebar-background)_50%,var(--background))]'
                            : '[--drawer-surface:var(--drawer-ground)]',
                        )}
                        style={{
                          height: '100%',
                          ...(entersAtRest ? restingEntrance : undefined),
                        }}
                        onEscapeKeyDown={(event) => {
                          if (isEditingTarget(event.target ?? undefined)) {
                            event.preventDefault();
                          }
                        }}
                        onCloseAutoFocus={(event) => {
                          // Closing returns focus to the nav's current destination (the Model), not to the page.
                          event.preventDefault();
                          const focused = document.activeElement;
                          if (!focused || focused === document.body || sheetRef.current?.contains(focused)) {
                            navigationRef.current?.querySelector<HTMLElement>('[aria-current="page"]')?.focus();
                          }
                        }}
                      >
                        {/* The active surface, named by its title; the nav's destinations are buttons, not tabs. */}
                        <section
                          ref={attachSection}
                          tabIndex={-1}
                          aria-label={surfaceTitle(shownTab)}
                          data-slot='mobile-surface'
                          className={cn(
                            'flex flex-col p-0 outline-none',
                            /* One surface by construction (Rule 6a): inside the drawer a pane's `bg-sidebar` and
                               `bg-background` both resolve to the drawer's surface, so no pane can paint a band of
                               another ground under the header, whatever it names. Cards and fields keep their edges. */
                            '[--background:var(--drawer-surface)] [--sidebar-background:var(--drawer-surface)]',
                            // A pinned surface fills the drawer; its slot's lift keeps the composer on screen (OP83).
                            isPinnedSurface && 'min-h-0 flex-1',
                            // Its top corners follow the sheet's, less the grabber row above them, so the panel stays inside the curve.
                            'overflow-hidden rounded-t-[calc(var(--drawer-top-radius)-var(--drawer-handle-height))]',
                            // While typing, the drawer is the frame above the keyboard and the panel fills it.
                            'group-data-[keyboard=open]/drawer-content:h-auto! group-data-[keyboard=open]/drawer-content:min-h-0 group-data-[keyboard=open]/drawer-content:flex-1',
                          )}
                          style={
                            isPinnedSurface
                              ? undefined
                              : {
                                  // The visible sheet less its grabber row, its 1px top border and the safe area under its foot.
                                  height: `calc(${sheetHeight} - var(--drawer-handle-height) - var(--nav-offset) - 1px)`,
                                }
                          }
                        >
                          {/* OP37: a workbench pane's rows, labels and fields take the pane tier (Rule 13). */}
                          <DensityProvider density='pane'>
                            <div className='relative flex min-h-0 flex-1 flex-col'>
                              {shownTab === 'terminal' ? (
                                <div ref={attachTerminalSlot} className='size-full' />
                              ) : (
                                <Suspense fallback={<MobileSurfaceWait id={shownTab} />}>
                                  <MobileSurface id={shownTab} />
                                </Suspense>
                              )}
                              {/* The covered viewer's failure, over whatever the sheet shows (rule 21). */}
                              <CoveringSheetFailure />
                            </div>
                          </DensityProvider>
                        </section>
                      </DrawerContent>
                      {/* Rendered inside the drawer, so the Terminal's header is the drawer bar every pane has; its
                          host node is what moves into the drawer's slot. */}
                      {terminalHost
                        ? createPortal(
                            <MobilePane id='terminal' onOpenChange={closeTerminal}>
                              <ProjectTerminalPane />
                            </MobilePane>,
                            terminalHost,
                          )
                        : null}
                    </Drawer>
                  </SheetTitleContext.Provider>
                </SheetHeaderStatusContext.Provider>
              </CoveringSheetProvider>

              {/* Navigation tabs: sticky to the bottom, hidden under an open drawer (OP50) and under the keyboard (OP11). */}
              <NavigationDock ref={navigationRef}>
                <ChatInterfaceNav
                  activeTab={activeTab}
                  isSheetOpen={drawerOpen}
                  chatCue={chatCue}
                  viewerApi={viewerApi}
                  viewerNames={viewerNames}
                  fileActions={viewerFileActions}
                  isAllOpen={isAllOpen}
                  onAllOpenChange={setIsAllOpen}
                  onTabChange={chooseSurface}
                />
              </NavigationDock>
            </div>
          </ChatInterfaceSessionGate>
        </handOffRevealContext.Provider>
      </OpenWaitReveal>
    </>
  );
});
