/**
 * The phone shell (Mobile UI Policy, Rules 5, 6, 6a and 14): a page's top bar, the model on the stage, one docked
 * drawer at a time over it and the floating bottom bar that opens them, with the All sheet for the rest. The project
 * page and the shared pages (the owned preview and a shared project) mount this one shell; each hands it a surface
 * profile, the data that differs between them: the bar's destinations, the surfaces All lists and each surface's body.
 * Nothing here knows which page it serves.
 */
import { Suspense, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { cn } from '@taucad/ui/utils/cn';
import { readSoftKeyboardFrame, subscribeVisualViewport } from '@taucad/ui/hooks/use-visual-viewport';
import { DensityProvider } from '@taucad/ui/components/density-context';
import { ControlSurface } from '@taucad/ui/components/control-surface';
import { Drawer, DrawerContent, DrawerTitle, DrawerDescription } from '@taucad/ui/components/drawer';
import { mobileDrawerDetentNames, mobileDrawerOpenSnapPoint } from '@taucad/ui-core/constants/editor.constants';
import type { MobilePanelId } from '@taucad/ui-core/constants/editor.constants';
import type { DockviewApi } from 'dockview-react';
import { PaneHeaderSlots } from '@taucad/workbench-panes/paneview/pane-header-slots';
import { ChatInterfaceNav, surfaceTitle } from '#routes/w.$workspace.$project/chat-interface-nav.js';
import type { SurfaceGroup } from '#routes/w.$workspace.$project/chat-interface-nav.js';
import { renderPaneTitleCapsule, TitleCapsule } from '#routes/w.$workspace.$project/title-capsule.js';
import { StageEntryProvider } from '#routes/w.$workspace.$project/stage-entry.js';
import type { ViewerFileActions } from '#routes/w.$workspace.$project/chat-viewer-dockview.js';
import { PaneWaitSkeleton } from '#routes/w.$workspace.$project/project-wait-skeleton.js';
import type { ProjectWaitShape } from '#routes/w.$workspace.$project/project-wait-skeleton.js';
import {
  mobileWorkbenchNavigationHeight,
  mobileWorkbenchNavigationHiddenHeight,
} from '#components/mobile-workbench-navigation.js';
import type {
  MobileWorkbenchDestination,
  MobileWorkbenchDestinationCue,
} from '#components/mobile-workbench-navigation.js';
import { browserTopBand } from '#lib/frame-hint.js';
import {
  FloatingPanel,
  FloatingPanelContent,
  FloatingPanelContentBody,
  SheetTitleContext,
  PaneHeader,
} from '#components/ui/floating-panel.js';

/**
 * What one page's phone shell shows, as data: the bottom bar's destinations, the surfaces the All sheet lists, and the
 * body of each surface. The project page and the shared pages differ here and nowhere else.
 */
export type MobileSurfaceProfile = Readonly<{
  /** The bottom bar's destinations, in order. All lists everything else. */
  destinations: readonly MobileWorkbenchDestination[];
  /** The All sheet's groups; each is further gated by flags and shipping, as the desktop launcher gates it. */
  surfaceGroups: readonly SurfaceGroup[];
  /** The body of a surface, rendered in the drawer while that surface is shown. */
  Surface: React.ComponentType<{ readonly id: MobilePanelId }>;
  /** The surface whose bottom control is pinned to the drawer's visible bottom (the chat's composer, OP83), if any. */
  pinnedSurface?: MobilePanelId;
  /** The drawer's accessible name and description. */
  sheetTitle: string;
  sheetDescription: string;
}>;

/** The shown surface and the drawer's detent, owned by the page (the project page keeps them in its editor record). */
export type MobileShellState = Readonly<{
  activeTab: MobilePanelId;
  drawerOpen: boolean;
  // oxlint-disable-next-line @typescript-eslint/no-restricted-types -- Vaul API
  snapPoints: Array<number | string>;
  // oxlint-disable-next-line @typescript-eslint/no-restricted-types -- Vaul API
  activeSnapPoint: number | string | null;
  handleTabChange: (value: string) => void;
  handleDrawerChange: (value: boolean) => void;
  // oxlint-disable-next-line @typescript-eslint/no-restricted-types -- Vaul API
  handleSnapChange: (value: number | string | null) => void;
}>;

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
export function MobileSurfaceWait({ id }: { readonly id: MobilePanelId }): React.ReactNode {
  const shape = mobileSurfaceShapes[id];
  return shape === undefined ? null : <PaneWaitSkeleton shape={shape} label={surfaceTitle(id)} />;
}

/**
 * A Workbench pane in the sheet: its title, a named Close, then the body the desktop pane renders (D4). The body's
 * contextual actions go to the header's ⋯ through the header slots, never a row of their own.
 */
export function MobilePane({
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
        <PaneHeaderSlots renderTitle={renderPaneTitleCapsule}>
          <PaneHeader title={title} />
          <FloatingPanelContentBody className='flex min-h-0 flex-col overflow-hidden p-0'>
            <Suspense fallback={<MobileSurfaceWait id={id} />}>{children}</Suspense>
          </FloatingPanelContentBody>
        </PaneHeaderSlots>
      </FloatingPanelContent>
    </FloatingPanel>
  );
}

/**
 * A snap point's visible height as a CSS length, or a fixed height. Full ends below the status bar (C2). A lower
 * detent's top sits `(1 - snap)` of the phone's whole screen height down the screen (`--screen-height`, less a
 * browser tab's `--screen-top-band`, both set pre-paint by the frame hint), so the viewer above it ends at the same
 * point on the screen in a Safari tab as in an installed app and the sheet takes what remains (operator,
 * 2026-12-11); vaul reaches it through {@link useVaulSnapPoints}.
 */
// oxlint-disable-next-line @typescript-eslint/no-restricted-types -- Vaul API
export function snapPointLength(point: number | string | null): string {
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

/** Every attribute the shell's root may carry for a page's own styling or probes. */
type RootAttributes = Readonly<Record<`data-${string}`, string | undefined>>;

export type MobileWorkbenchShellProperties = Readonly<{
  profile: MobileSurfaceProfile;
  state: MobileShellState;
  /** The page's top bar. */
  topBar: React.ReactNode;
  /** The model: the stage the drawer docks over, which runs under the floating bar. */
  stage: React.ReactNode;
  /** Whether the stage is covered and inert (a sheet at full that carries its status instead). */
  isStageInert?: boolean;
  rootAttributes?: RootAttributes;
  /** Rendered first inside the root, before the top bar: markers a page reports with. */
  children?: React.ReactNode;
  /** Wraps the drawer in the page's own providers (the project page's covering-sheet status). */
  wrapSheet?: (sheet: React.ReactNode) => React.ReactNode;
  /** Rendered inside the drawer, after its content (the project page's Terminal portal). */
  sheetChildren?: React.ReactNode;
  /** Rendered over the shown surface inside the sheet (the covered viewer's failure). */
  sheetOverlay?: React.ReactNode;
  /** A body the page renders in place of the profile's for a surface, or `undefined` (the Terminal's host slot). */
  surfaceSlot?: (id: MobilePanelId) => React.ReactNode;
  /** The section the shown surface renders in, as it mounts and unmounts. */
  onSectionChange?: (section: HTMLElement | undefined) => void;
  /** The person moved the open sheet (a drag or the grabber's keys). */
  onSnapChosen?: () => void;
  /** A decision or failure waiting in the chat, shown on Chat while another surface has the sheet (I5). */
  chatCue?: MobileWorkbenchDestinationCue;
  /** The stage's views, listed in All. */
  viewerApi?: DockviewApi;
  viewerNames?: ReadonlyMap<string, string>;
  fileActions?: ViewerFileActions;
}>;

/**
 * The phone shell: the page's top bar, the stage, one docked, non-modal drawer at a time over it (no scrim, so the model
 * stays lit while a pane changes it) and the floating bottom bar that opens each drawer (OP50, OP74, OP83).
 *
 * @param properties - The page's surface profile, its state and its slots.
 * @returns The shell.
 */
export function MobileWorkbenchShell({
  profile,
  state,
  topBar,
  stage,
  isStageInert = false,
  rootAttributes,
  children,
  wrapSheet,
  sheetChildren,
  sheetOverlay,
  surfaceSlot,
  onSectionChange,
  onSnapChosen,
  chatCue,
  viewerApi,
  viewerNames,
  fileActions,
}: MobileWorkbenchShellProperties): React.JSX.Element {
  const { activeTab, handleTabChange, drawerOpen, handleDrawerChange, snapPoints, activeSnapPoint, handleSnapChange } =
    state;
  const { Surface, destinations, surfaceGroups, pinnedSurface } = profile;
  const navigationRef = useRef<HTMLDivElement>(null);
  const sheetRef = useRef<HTMLDivElement>(null);
  const [section, setSection] = useState<HTMLElement>();
  const attachSection = useCallback<React.RefCallback<HTMLElement>>(
    (element) => {
      setSection(element ?? undefined);
      onSectionChange?.(element ?? undefined);
    },
    [onSectionChange],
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

  const chooseSnapPoint = useCallback(
    // oxlint-disable-next-line @typescript-eslint/no-restricted-types -- Vaul API
    (value: number | string | null): void => {
      // The person moved the sheet: vaul's reset after the sheet closes is not a move.
      if (drawerOpen) {
        onSnapChosen?.();
      }
      handleSnapChange(value);
    },
    [drawerOpen, handleSnapChange, onSnapChosen],
  );
  const vaulSnaps = useVaulSnapPoints(snapPoints, activeSnapPoint, chooseSnapPoint);

  /* The surface the drawer shows: the active one, and while the drawer closes to the Model view, the one it held, so
   * it slides down with its content on vaul's transition instead of emptying first (OP74). */
  const [shownTab, setShownTab] = useState(activeTab);
  if (activeTab !== 'viewer' && activeTab !== shownTab) {
    setShownTab(activeTab);
  }

  /* OP15: a surface opened from All names itself with a title capsule that opens All again, the pane switcher. */
  const [isAllOpen, setIsAllOpen] = useState(false);
  /* Everything but the bar's own destinations is reached through All, as the bar marks it. */
  const isAllSurface = shownTab !== 'viewer' && !destinations.includes(shownTab as MobileWorkbenchDestination);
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
  /* OP83: a pinned surface's bottom control is the drawer's bottom-pinned slot, so the surface fills the drawer and the
   * slot's lift keeps the control on the visible bottom; every other surface takes the detent's visible height. */
  const isPinnedSurface = pinnedSurface !== undefined && shownTab === pinnedSurface;
  const slotted = surfaceSlot?.(shownTab);

  const sheet = (
    <SheetTitleContext.Provider value={isAllSurface ? renderSwitcherTitle : undefined}>
      {/* OP61, narrowed for the workbench: only the grabber and the pane's header (its grab strip) drag the drawer,
        so the body's scrolling and its own gestures never move it; the header's controls keep their taps. */}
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
          {profile.sheetTitle}
        </DrawerTitle>
        <DrawerDescription className='sr-only' id='drawer-description'>
          {profile.sheetDescription}
        </DrawerDescription>

        {/* This docked panel shares interaction with the viewer. Always rendered: vaul runs its own open and close
          transitions from the controlled `open` (OP74), and switching surfaces while open swaps the content at the
          current snap. */}
        <DrawerContent
          /* OP26, OP50: full width, docked on the safe-area bottom over the hidden tab bar, square bottom corners and
             the concentric 39px top; on the one drawer ground (OP12). */
          placement='docked'
          ref={sheetRef}
          aria-labelledby='drawer-title'
          aria-describedby='drawer-description'
          className={cn(
            'flex-1',
            // The drawer is portalled out of the shell; the bar is hidden under it, so it docks on the safe area.
            mobileWorkbenchNavigationHiddenHeight,
            /* The chat's composer rests where the tab bar would, `--nav-gap` above the screen bottom (operator,
               2026-12-10): its pane stands on that gap rather than the whole safe area, so the composer stays inside
               the pane's clip at every detent. In a browser tab `--composer-floor` is 1px: the toolbar below is the
               gap (operator, 2026-12-11). */
            isPinnedSurface && 'data-[vaul-drawer-direction=bottom]:pb-[var(--composer-floor,var(--nav-gap))]',
            // C2: at full the box starts below the top safe area, as an owned drawer's does.
            'data-[vaul-drawer-direction=bottom]:max-h-[calc(100dvh-env(safe-area-inset-top))]',
            'data-[vaul-drawer-direction=bottom]:mt-0',
            // With the keyboard open the drawer stands on the keyboard's edge: no safe area under it.
            'data-[keyboard=open]:data-[vaul-drawer-direction=bottom]:pb-0',
            /* One colour from the grabber to the foot, which every pane's header and body paint too
               (`PaneHeader`, Rule 6a). A workbench pane stands on the drawer ground, as its pushed pages
               do, so its cards read against it (operator, 2026-12-11); the pinned surface keeps its own fill (its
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
              /* One surface by construction (Rule 6a): inside the drawer a pane's `bg-sidebar` and `bg-background`
                 both resolve to the drawer's surface, so no pane can paint a band of another ground under the header,
                 whatever it names. Cards and fields keep their edges. */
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
                {slotted === undefined ? (
                  <Suspense fallback={<MobileSurfaceWait id={shownTab} />}>
                    <Surface id={shownTab} />
                  </Suspense>
                ) : (
                  slotted
                )}
                {sheetOverlay}
              </div>
            </DensityProvider>
          </section>
        </DrawerContent>
        {sheetChildren}
      </Drawer>
    </SheetTitleContext.Provider>
  );

  return (
    <div
      {...rootAttributes}
      className={cn(
        'data-[mobile-workspace=opening]:invisible',
        'absolute inset-0 flex size-full flex-col overflow-hidden',
        /* OP50: the bar hides under an open drawer, which then docks on the safe area. */
        drawerOpen ? mobileWorkbenchNavigationHiddenHeight : mobileWorkbenchNavigationHeight,
        'md:hidden', // Hidden on desktop
        // No entrance on load (U9, LI5): the workspace paints in its final state over the phone frame's boxes.
      )}
    >
      {children}
      {topBar}
      {/* The stage, always visible. Its box changes size in one step: an animated size reallocates the canvas and every
        render target on each frame of the transition. */}
      <div
        className={cn(
          'relative min-h-0 flex-1',
          /* The viewer runs under the floating tab bar; its corner dock stays above the bar. */
          isViewerTab && '[&_[data-slot=viewer-controls-dock]]:mb-(--nav-offset)',
        )}
        inert={isStageInert || undefined}
        style={{
          paddingBottom: isViewerTab ? '0' : `calc(${sheetHeight})`,
        }}
      >
        {stage}
      </div>

      <StageEntryProvider viewerApi={viewerApi}>{wrapSheet ? wrapSheet(sheet) : sheet}</StageEntryProvider>

      {/* Navigation: floating at the bottom, hidden under an open drawer (OP50) and under the keyboard (OP11). */}
      <NavigationDock ref={navigationRef}>
        <ChatInterfaceNav
          activeTab={activeTab}
          destinations={destinations}
          surfaceGroups={surfaceGroups}
          isSheetOpen={drawerOpen}
          chatCue={chatCue}
          viewerApi={viewerApi}
          viewerNames={viewerNames}
          fileActions={fileActions}
          isAllOpen={isAllOpen}
          onAllOpenChange={setIsAllOpen}
          onTabChange={chooseSurface}
        />
      </NavigationDock>
    </div>
  );
}
