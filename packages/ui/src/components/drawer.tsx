import { useEmbeddedSurfaceContainer, useResponsiveSurfaceContainer } from '#hooks/responsive-surface.js';
import * as React from 'react';
import { createPortal } from 'react-dom';
import { ChevronLeft } from 'lucide-react';
import { CloseIcon } from '#components/close-icon.js';
import { Drawer as DrawerPrimitive } from 'vaul';
import { Button } from '#components/button.js';
import { Checkbox } from '#components/checkbox.js';
import { ControlSurface } from '#components/control-surface.js';
import { DensityProvider } from '#components/density-context.js';
import { HeaderBar } from '#components/header-bar.js';
import { RowLabel } from '#components/row-label.js';
import { headingVariants } from '#components/heading.variants.js';
import { cn } from '#utils/cn.js';
import { readSoftKeyboardFrame, subscribeVisualViewport } from '#hooks/use-visual-viewport.js';
import {
  PushPageHostProvider,
  usePushPageHost,
  usePushPageHostState,
  viewStackEnterClass,
} from '#components/view-stack.js';

const DrawerContext = React.createContext(false);

type SnapPoint = number | string;
type ActiveSnapPoint = React.ComponentProps<typeof DrawerPrimitive.Root>['activeSnapPoint'];

/**
 * How far a bottom drawer whose snaps the primitive owns reaches (Mobile UI Policy, Rule 5; OP48, OP49, OP69): `half`
 * when its content fits inside the 50% snap, so it has that one height and an upward drag meets vaul's resistance, and
 * `full` when it does not, so its snaps are 50% and full. A nested drawer reaches full when its parent does or its own
 * content needs it.
 *
 * @public
 */
type DrawerReach = 'half' | 'full';

/** What a drawer's content reports to its root: whether it fits in 50%, or that the site keeps its own geometry. */
type DrawerContentFit = 'fits' | 'overflows' | 'unowned';

/** The snap every bottom drawer opens at (OP49). */
const openingSnapPoint = 0.5;
/** The snaps of a drawer whose content needs more than 50% (OP69). One array, so vaul's offsets stay memoised. */
const fullReachSnapPoints: SnapPoint[] = [openingSnapPoint, 1];

type DrawerSnapState = {
  readonly points: SnapPoint[];
  readonly names: readonly string[] | undefined;
  readonly active: ActiveSnapPoint;
  readonly setActive: (point: ActiveSnapPoint) => void;
  /** Whether only the grabber and a grab strip drag the sheet (vaul's `handleOnly`). */
  readonly isHandleOnly: boolean;
  /** Whether the drawer slides from the bottom, the only direction whose snaps the primitive owns. */
  readonly isBottom: boolean;
  /** Whether the site passed its own `snapPoints`, so the primitive leaves them alone. */
  readonly isSiteSnapped: boolean;
  /** The primitive's reach while it owns the snaps; undefined while the site does. */
  readonly reach: DrawerReach | undefined;
  /** {@link DrawerContent} reports its fit once on open and again when its content or the viewport resizes. */
  readonly reportFit: (fit: DrawerContentFit) => void;
  /** Forget a measured overflow, so the next open measures afresh. */
  readonly resetFit: () => void;
};
const DrawerSnapContext = React.createContext<DrawerSnapState | undefined>(undefined);

/** The reach a nested drawer inherits: its top-level drawer's, or `full` under a site whose top snap is full. */
const DrawerReachContext = React.createContext<DrawerReach | undefined>(undefined);

type DrawerDetentNames = {
  /**
   * The spoken name of each detent, from the lowest, when its place alone does not say it: a drawer whose lowest
   * detent is half the screen names it `Half`. One name per snap point.
   */
  readonly detentNames?: readonly string[];
};

function useDrawerSnapState(
  properties: React.ComponentProps<typeof DrawerPrimitive.Root>,
  names: readonly string[] | undefined,
  isNested: boolean,
): DrawerSnapState {
  const inheritedReach = React.useContext(DrawerReachContext);
  const [fit, setFit] = React.useState<DrawerContentFit | undefined>(undefined);
  const isSiteSnapped = properties.snapPoints !== undefined;
  const isBottom = (properties.direction ?? 'bottom') === 'bottom';
  const isOwned = !isSiteSnapped && isBottom && fit !== undefined && fit !== 'unowned';
  /* A drawer that has overflowed once keeps its full snap until it closes, so a shrinking list never drops the snap the
     user is standing on. A nested drawer reaches full under a full-reach parent, and on its own when its content needs
     it: a parent that fits at 50% never caps a longer list under it at 50%. */
  const ownReach: DrawerReach = fit === 'overflows' ? 'full' : 'half';
  const reach = isOwned ? (isNested && inheritedReach === 'full' ? 'full' : ownReach) : undefined;
  const points = properties.snapPoints ?? (reach === 'full' ? fullReachSnapPoints : undefined);
  const [localPoint, setLocalPoint] = React.useState<ActiveSnapPoint>(properties.snapPoints?.[0] ?? null);
  const reportFit = React.useCallback((next: DrawerContentFit) => {
    setFit((current) => (current === 'overflows' && next === 'fits' ? current : next));
  }, []);
  const resetFit = React.useCallback(() => {
    setFit((current) => (current === 'overflows' ? 'fits' : current));
  }, []);
  const setActive = React.useCallback(
    (point: ActiveSnapPoint) => {
      setLocalPoint(point);
      properties.setActiveSnapPoint?.(point ?? null);
    },
    [properties.setActiveSnapPoint],
  );
  return {
    points: points ?? [],
    names,
    isHandleOnly: properties.handleOnly === true,
    isBottom,
    isSiteSnapped,
    reach,
    reportFit,
    resetFit,
    active: properties.activeSnapPoint === undefined ? (localPoint ?? points?.[0] ?? null) : properties.activeSnapPoint,
    setActive,
  };
}

/**
 * The open-change handler a drawer root passes to vaul: each open of a drawer whose snaps the primitive owns lands at
 * 50% again and measures its content afresh.
 */
function useOwnedOpenChange(
  snaps: DrawerSnapState,
  onOpenChange: ((open: boolean) => void) | undefined,
): (open: boolean) => void {
  const { isSiteSnapped, setActive, resetFit } = snaps;
  return React.useCallback(
    (open: boolean) => {
      if (open && !isSiteSnapped) {
        resetFit();
        setActive(openingSnapPoint);
      }
      onOpenChange?.(open);
    },
    [isSiteSnapped, setActive, resetFit, onOpenChange],
  );
}

/** The reach a drawer's descendants inherit: its own, or `full` when the site's top snap is the full screen. */
const inheritableReach = (snaps: DrawerSnapState): DrawerReach | undefined =>
  snaps.reach ?? (snaps.isSiteSnapped && snaps.points.at(-1) === 1 ? 'full' : undefined);

const readNoKeyboard = (): undefined => undefined;

const nonTextInputTypes = new Set([
  'button',
  'checkbox',
  'color',
  'file',
  'image',
  'radio',
  'range',
  'reset',
  'submit',
]);

function isTextEntry(target: EventTarget): boolean {
  if (target instanceof HTMLInputElement) {
    return !nonTextInputTypes.has(target.type);
  }
  return target instanceof HTMLTextAreaElement || (target instanceof HTMLElement && target.isContentEditable);
}

/**
 * Reports whether the caller is rendered inside a {@link Drawer}.
 *
 * @public
 * @example <caption>Adapt a component to a drawer context.</caption>
 * ```typescript
 * import { useIsInsideDrawer } from '@taucad/ui/components/drawer';
 *
 * const DrawerAware = () => useIsInsideDrawer() ? 'drawer' : 'page';
 * ```
 */
function useIsInsideDrawer(): boolean {
  return React.useContext(DrawerContext);
}

/**
 * Owns the open state and gesture lifecycle for a drawer. `repositionInputs` defaults to `false`:
 * {@link DrawerContent} keeps a focused field above the keyboard instead. `noBodyStyles` defaults to `true`: in Safari
 * vaul otherwise pins `<body>` with `position: fixed` and offsets while a drawer is open, to hold a scrolled document
 * in place, and each write restyles the whole application (I4). No Tau document scrolls under a drawer (the app's
 * `<html>` and `<body>` do not scroll, the agent viewer fills its frame), so there is nothing to hold; a host whose
 * document scrolls passes `noBodyStyles={false}`.
 *
 * @public
 * @example <caption>Open a drawer by default.</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { Drawer } from '@taucad/ui/components/drawer';
 *
 * createElement(Drawer, { defaultOpen: true });
 * ```
 */
function Drawer({
  repositionInputs = false,
  noBodyStyles = true,
  detentNames,
  ...properties
}: React.ComponentProps<typeof DrawerPrimitive.Root> & DrawerDetentNames): React.JSX.Element {
  /* Vaul sizes snap points from this container: the embedded surface, never the zero-size overlay root. */
  const container = useEmbeddedSurfaceContainer();
  const snaps = useDrawerSnapState(properties, detentNames, false);
  const onOpenChange = useOwnedOpenChange(snaps, properties.onOpenChange);
  const reach = inheritableReach(snaps);
  return (
    // oxlint-disable-next-line react/jsx-boolean-value -- we want to explicitly set the value to true
    <DrawerContext.Provider value={true}>
      {/* DrawerContent keeps a focused field above the keyboard. Vaul's own repositioning moves the
          drawer a second time on top of iOS's pan, and with snap points it counts the snap offset
          twice, so it pushes the field off screen. */}
      <DrawerSnapContext.Provider value={snaps}>
        <DrawerReachContext.Provider value={reach}>
          <DrawerPrimitive.Root
            data-slot='drawer'
            container={container}
            repositionInputs={repositionInputs}
            noBodyStyles={noBodyStyles}
            {...properties}
            {...(snaps.points.length > 0 ? { snapPoints: snaps.points } : {})}
            onOpenChange={onOpenChange}
            activeSnapPoint={snaps.active ?? null}
            setActiveSnapPoint={snaps.setActive}
          />
        </DrawerReachContext.Provider>
      </DrawerSnapContext.Provider>
    </DrawerContext.Provider>
  );
}

/**
 * Creates a drawer nested inside another drawer. The drawer under it keeps its size and position: vaul's
 * `Drawer.NestedRoot` scales the parent back while a nested drawer is open, so this renders a plain root marked
 * `nested` and never calls the parent's nested callbacks. Mobile drawers never shrink.
 *
 * @public
 * @example <caption>Render a nested drawer root.</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { DrawerNestedRoot } from '@taucad/ui/components/drawer';
 *
 * createElement(DrawerNestedRoot);
 * ```
 */
function DrawerNestedRoot({
  repositionInputs = false,
  detentNames,
  ...properties
}: React.ComponentProps<typeof DrawerPrimitive.NestedRoot> & DrawerDetentNames): React.JSX.Element {
  /* Vaul sizes snap points from this container: the embedded surface, never the zero-size overlay root. */
  const container = useEmbeddedSurfaceContainer();
  const snaps = useDrawerSnapState(properties, detentNames, true);
  const onOpenChange = useOwnedOpenChange(snaps, properties.onOpenChange);
  const reach = inheritableReach(snaps);
  return (
    <DrawerSnapContext.Provider value={snaps}>
      <DrawerReachContext.Provider value={reach}>
        <DrawerPrimitive.Root
          nested
          data-slot='drawer-nested-root'
          container={container}
          repositionInputs={repositionInputs}
          {...properties}
          {...(snaps.points.length > 0 ? { snapPoints: snaps.points } : {})}
          onOpenChange={onOpenChange}
          activeSnapPoint={snaps.active ?? null}
          setActiveSnapPoint={snaps.setActive}
        />
      </DrawerReachContext.Provider>
    </DrawerSnapContext.Provider>
  );
}

/**
 * Opens the nearest drawer when activated.
 *
 * @public
 * @example <caption>Render a drawer trigger.</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { DrawerTrigger } from '@taucad/ui/components/drawer';
 *
 * createElement(DrawerTrigger, null, 'Details');
 * ```
 */
function DrawerTrigger({ ...properties }: React.ComponentProps<typeof DrawerPrimitive.Trigger>): React.JSX.Element {
  return <DrawerPrimitive.Trigger data-slot='drawer-trigger' {...properties} />;
}

/**
 * Portals drawer content into the embedded surface, or else the application's overlay root.
 *
 * @public
 * @example <caption>Render content through the drawer portal.</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { DrawerPortal } from '@taucad/ui/components/drawer';
 *
 * createElement(DrawerPortal, null, createElement('div'));
 * ```
 */
function DrawerPortal({ ...properties }: React.ComponentProps<typeof DrawerPrimitive.Portal>): React.JSX.Element {
  const container = useResponsiveSurfaceContainer();
  return <DrawerPrimitive.Portal data-slot='drawer-portal' container={container} {...properties} />;
}

/**
 * Closes the nearest drawer when activated.
 *
 * @public
 * @example <caption>Render a drawer close control.</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { DrawerClose } from '@taucad/ui/components/drawer';
 *
 * createElement(DrawerClose, null, 'Done');
 * ```
 */
function DrawerClose({ ...properties }: React.ComponentProps<typeof DrawerPrimitive.Close>): React.JSX.Element {
  return <DrawerPrimitive.Close data-slot='drawer-close' {...properties} />;
}

/**
 * The spoken name of a detent: the drawer's own name for it when it gives one (`detentNames`), otherwise by its place:
 * the lowest is the peek, the tallest is full, and the one between three is half. Names, not percentages, so the same
 * detent reads the same at every viewport height.
 *
 * @param names - The drawer's names for its detents, from the lowest, if it names them.
 * @param index - The detent's place, from the lowest.
 * @param count - How many detents the drawer has.
 * @returns The detent's name, such as Peek, Half or Full.
 */
function detentName(names: readonly string[] | undefined, index: number, count: number): string {
  const named = names?.[index];
  if (named !== undefined) {
    return named;
  }
  if (index === 0) {
    return 'Peek';
  }
  if (index === count - 1) {
    return 'Full';
  }
  return count === 3 ? 'Half' : `Detent ${index + 1} of ${count}`;
}

/**
 * Supplies Vaul's draggable drawer handle. For multiple snap points it implements the APG slider pattern:
 * arrows step, Home/End select the extremes, and Enter/Space cycle without dismissing. The current detent is announced
 * by name (Peek, Half, Full). A tap never changes the detent (`preventCycle`, W1): dragging and the keys do.
 *
 * @public
 * @example <caption>Render a drawer handle.</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { DrawerHandle } from '@taucad/ui/components/drawer';
 *
 * createElement(DrawerHandle);
 * ```
 */
function DrawerHandle({
  onKeyDown,
  preventCycle = true,
  ...properties
}: React.ComponentProps<typeof DrawerPrimitive.Handle>): React.JSX.Element {
  const snaps = React.useContext(DrawerSnapContext);
  const adjustable = snaps !== undefined && snaps.points.length > 1;
  const index = adjustable ? Math.max(0, snaps.points.indexOf(snaps.active ?? snaps.points[0]!)) : 0;
  return (
    <DrawerPrimitive.Handle
      data-slot='drawer-handle'
      preventCycle={preventCycle}
      {...(adjustable
        ? {
            role: 'slider',
            tabIndex: 0,
            'aria-hidden': false,
            'aria-label': 'Drawer height',
            'aria-orientation': 'vertical',
            'aria-valuemin': 1,
            'aria-valuemax': snaps.points.length,
            'aria-valuenow': index + 1,
            'aria-valuetext': detentName(snaps.names, index, snaps.points.length),
          }
        : {})}
      {...properties}
      onKeyDown={(event) => {
        onKeyDown?.(event);
        if (event.defaultPrevented || !adjustable) {
          return;
        }
        const next =
          event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? snaps.points.length - 1
              : event.key === 'ArrowUp' || event.key === 'ArrowRight'
                ? Math.min(index + 1, snaps.points.length - 1)
                : event.key === 'ArrowDown' || event.key === 'ArrowLeft'
                  ? Math.max(index - 1, 0)
                  : event.key === 'Enter' || event.key === ' '
                    ? (index + 1) % snaps.points.length
                    : undefined;
        if (next === undefined) {
          return;
        }
        event.preventDefault();
        event.stopPropagation();
        snaps.setActive(snaps.points[next]);
      }}
    />
  );
}

/** A pointer that moves further than this between press and release dragged the sheet; its click is not a tap. */
const tapSlop = 8;

/** Whether an event's target is in the strip's own DOM, not in a surface portaled from it. */
const isInStrip = (event: React.SyntheticEvent): boolean =>
  event.target instanceof Node && event.currentTarget.contains(event.target);

/**
 * Vaul's hit area wraps a handle's children and is `aria-hidden`; a grab strip's children are the header, which stays
 * in the accessibility tree. React never writes the constant attribute again, so removing it once holds.
 */
// oxlint-disable-next-line @typescript-eslint/no-restricted-types -- React's ref callback API passes null on detach.
const exposeGrabStrip = (node: HTMLDivElement | null): void => {
  node?.querySelector(':scope > [data-vaul-handle-hitarea]')?.removeAttribute('aria-hidden');
};

/**
 * The header of a sheet that only its grabber drags (`handleOnly`) as its grab strip (I3, D4): a press anywhere on it,
 * on its controls (Close, Back, the title, the actions) as on the space between them, starts vaul's own drag, and the
 * sheet follows the finger to its snaps. A tap still activates the control under it; a press that moved further than
 * the tap slop dragged the sheet, and its click is swallowed before it reaches the control. Its controls never opt
 * out with `data-vaul-no-drag`.
 *
 * It is vaul's handle laid out as `display: contents`, so the header keeps its own box and its pointer events bubble
 * to the handle's press and move. The header takes no touch pan, so the browser never claims a touch that starts on it
 * for a scroll and cancels the drag. Outside a drawer it renders its children alone.
 *
 * @public
 * @example <caption>Make a sheet's header its grab strip.</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { DrawerGrabStrip } from '@taucad/ui/components/drawer';
 *
 * createElement(DrawerGrabStrip, null, createElement('div', null, 'Parameters'));
 * ```
 */
function DrawerGrabStrip({ children }: { readonly children: React.ReactNode }): React.ReactNode {
  const isInsideDrawer = React.useContext(DrawerContext);
  const pressedAt = React.useRef<{ readonly x: number; readonly y: number } | undefined>(undefined);
  const isDrag = React.useRef(false);
  if (!isInsideDrawer) {
    return children;
  }
  return (
    <DrawerPrimitive.Handle
      data-slot='drawer-grab-strip'
      data-drawer-grab-strip=''
      preventCycle
      /* Vaul names its handle decoration; this one holds the header, which stays in the accessibility tree. */
      aria-hidden={undefined}
      ref={exposeGrabStrip}
      /* The header takes no pan (`touch-none`): under a page that scrolls, a touch on it would otherwise start the
         browser's pan, which cancels the pointer after its first move and leaves the sheet where it was. */
      className='contents! [&>[data-vaul-handle-hitarea]]:contents! [&>[data-vaul-handle-hitarea]>*]:touch-none'
      onPointerDownCapture={(event) => {
        /* A surface a control opened is portaled out of the strip and reaches it only through React's tree. */
        pressedAt.current = isInStrip(event) ? { x: event.clientX, y: event.clientY } : undefined;
        isDrag.current = false;
      }}
      onPointerMoveCapture={(event) => {
        const start = pressedAt.current;
        if (start !== undefined && Math.hypot(event.clientX - start.x, event.clientY - start.y) > tapSlop) {
          isDrag.current = true;
        }
      }}
      onClickCapture={(event) => {
        const dragged = isDrag.current;
        pressedAt.current = undefined;
        isDrag.current = false;
        /* A keyboard activation (`detail` 0) is never a drag. */
        if (dragged && event.detail > 0 && isInStrip(event)) {
          event.preventDefault();
          event.stopPropagation();
        }
      }}
    >
      {children}
    </DrawerPrimitive.Handle>
  );
}

/**
 * The grabber of a drawer whose snaps the primitive owns and that reaches full (WCAG 2.5.7, Dragging Movements): a
 * button that toggles 50% and full, named for what it does ("Expand" at 50%, "Collapse" at full), with a 44px target
 * centred on the bar. A drag that starts on it still moves the sheet, and its click then changes nothing.
 */
function DrawerExpandButton({ snaps }: { readonly snaps: DrawerSnapState }): React.JSX.Element {
  const isFull = snaps.active === 1;
  const pressedAt = React.useRef<number | undefined>(undefined);
  const toggle = (): void => {
    snaps.setActive(isFull ? openingSnapPoint : 1);
  };
  return (
    <DrawerPrimitive.Handle
      data-slot='drawer-expand'
      preventCycle
      role='button'
      tabIndex={0}
      aria-hidden={false}
      aria-label={isFull ? 'Collapse' : 'Expand'}
      className={cn(
        /* 44px square at least, from the sheet's edge down over the header's centre, which holds only the title. */
        'absolute! top-0! left-1/2! z-1 m-0! h-11! w-20! -translate-x-1/2 opacity-100! bg-transparent!',
        '[&>[data-vaul-handle-hitarea]]:size-full! focus-visible:focus-outline rounded-full! outline-none',
      )}
      onPointerDown={(event) => {
        pressedAt.current = event.clientY;
      }}
      onClick={(event) => {
        const start = pressedAt.current;
        pressedAt.current = undefined;
        if (start !== undefined && event.detail > 0 && Math.abs(event.clientY - start) > tapSlop) {
          return;
        }
        toggle();
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          event.stopPropagation();
          toggle();
        }
      }}
    />
  );
}

/**
 * The grabber row: an 8px row whose bar sits 4px below the sheet's edge and ends where the row does, so no empty band
 * separates it from the header below. A header's actions then keep the same space above them as below.
 *
 * On a drawer whose snaps the primitive owns, the grabber is an Expand / Collapse button where the drawer reaches full,
 * and decorative where it has only its 50% snap (OP69): the whole sheet drags, so nothing else is needed. On a site's
 * own snaps the target starts 8px above the sheet's edge, so content docked above a sheet keeps 8px clear of it, and
 * spans the row. It reaches over the content below only as far as a site sets `--drawer-handle-reach` (0 by default):
 * in a sheet only the grabber drags, the header under the row drags as a {@link DrawerGrabStrip} of its own, controls
 * and all.
 */
function DrawerHandleIndicator({ className, ...properties }: React.ComponentProps<'div'>): React.JSX.Element {
  const snaps = React.useContext(DrawerSnapContext);
  const isOwned = snaps?.reach !== undefined;
  const hasExpand = snaps?.reach === 'full' && !snaps.isHandleOnly;
  return (
    <div
      data-slot='drawer-handle-row'
      className={cn(
        'relative hidden h-(--drawer-handle-height) shrink-0 group-data-[vaul-drawer-direction=bottom]/drawer-content:block',
        /* On an owned drawer the row stays on top while the content scrolls under it, and its button over the header. */
        isOwned ? 'sticky top-0 z-4 bg-(--drawer-surface)' : 'has-[:focus-visible]:focus-outline',
      )}
    >
      {hasExpand ? (
        <DrawerExpandButton snaps={snaps} />
      ) : (
        <DrawerHandle className='absolute! inset-x-0! -top-2! bottom-[calc(-1*var(--drawer-handle-reach))]! z-1 m-0! h-auto! w-full! opacity-0! [&>[data-vaul-handle-hitarea]]:size-full!' />
      )}
      <div
        data-slot='drawer-handle-indicator'
        className={cn(
          'pointer-events-none absolute inset-x-0 bottom-0 mx-auto h-1 w-15 rounded-full bg-accent',
          className,
        )}
        {...properties}
      />
    </div>
  );
}

/**
 * Dims the page behind an open drawer.
 *
 * @public
 * @example <caption>Render the drawer overlay.</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { DrawerOverlay } from '@taucad/ui/components/drawer';
 *
 * createElement(DrawerOverlay);
 * ```
 */
function DrawerOverlay({
  className,
  ...properties
}: React.ComponentProps<typeof DrawerPrimitive.Overlay>): React.JSX.Element {
  return (
    <DrawerPrimitive.Overlay
      data-slot='drawer-overlay'
      className={cn(
        'fixed inset-0 z-50 bg-black/50 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:animate-in data-[state=open]:fade-in-0',
        className,
      )}
      {...properties}
    />
  );
}

/**
 * Where a bottom drawer sits at phone width; see {@link DrawerContent}'s `placement`.
 *
 * @public
 */
type DrawerPlacement = 'docked' | 'floating';

/**
 * How a bottom drawer takes its height; see {@link DrawerContent}'s `fit`.
 *
 * @public
 */
type DrawerFit = 'snaps' | 'content';

/*
 * A bottom drawer's geometry per placement, on a site's own snaps or none. `docked` is full width on the bottom safe
 * area with the concentric top corners. `floating` stands 8px (`--drawer-inset`) inside the sides and above the
 * screen bottom (`--drawer-dock` adds a host's bar; none by default, operator 2026-12-10: the home indicator's safe area
 * is not added, so an installed app's bubble keeps the same 8px all round), with a border all round, top corners at `--drawer-top-radius` and
 * bottom corners at `--drawer-radius`; vaul's exit runs the extra distance and its `::after` (painted below a bottom
 * drawer in its own colour) is hidden, so the page shows in the gap. While the keyboard is open the bottom corners
 * square on its edge.
 */
const bottomPlacementClasses: Record<DrawerPlacement, string> = {
  docked: cn(
    'data-[vaul-drawer-direction=bottom]:inset-x-0 data-[vaul-drawer-direction=bottom]:bottom-0 data-[vaul-drawer-direction=bottom]:mt-24 data-[vaul-drawer-direction=bottom]:max-h-[80vh] data-[vaul-drawer-direction=bottom]:rounded-t-(--drawer-top-radius) data-[vaul-drawer-direction=bottom]:border-x data-[vaul-drawer-direction=bottom]:border-t',
    'data-[vaul-drawer-direction=bottom]:pb-[env(safe-area-inset-bottom)]',
  ),
  floating: cn(
    '[--drawer-inset:calc(var(--spacing)*2)]',
    'data-[vaul-drawer-direction=bottom]:inset-x-(--drawer-inset) data-[vaul-drawer-direction=bottom]:bottom-[calc(var(--drawer-inset)+var(--drawer-dock,0px))]',
    'data-[vaul-drawer-direction=bottom]:mt-24 data-[vaul-drawer-direction=bottom]:max-h-[80vh] data-[vaul-drawer-direction=bottom]:overflow-hidden data-[vaul-drawer-direction=bottom]:border data-[vaul-drawer-direction=bottom]:pb-0 data-[vaul-drawer-direction=bottom]:after:hidden',
    'data-[vaul-drawer-direction=bottom]:rounded-t-(--drawer-top-radius) data-[vaul-drawer-direction=bottom]:rounded-b-(--drawer-radius)',
    'data-[vaul-drawer-direction=bottom]:[--initial-transform:calc(100%+var(--drawer-inset)+var(--drawer-dock,0px))]',
    'data-[keyboard=open]:data-[vaul-drawer-direction=bottom]:rounded-b-none',
  ),
};

/*
 * The bottom edge of a `floating` drawer that reaches full, below its top snap. `--drawer-clip` cuts the box's own
 * bottom, border and all, off at the visible bottom, so the sheet would show a border on its sides and top only. This
 * ring paints the bottom border, in the box's own border colour, and its rounded corners on the clip line instead,
 * over the box's side borders (`-1px` puts it on the border box, not inside it). It fades out as the sheet reaches
 * full, where the box's own bottom border stands on the screen bottom, so it never scrolls with the content there;
 * vaul drags the sheet only once its content is scrolled to the top.
 */
const floatingFullReachEdgeClasses = cn(
  'data-[reach=full]:before:pointer-events-none data-[reach=full]:before:absolute data-[reach=full]:before:z-10',
  'data-[reach=full]:before:-inset-x-px data-[reach=full]:before:h-(--drawer-radius)',
  'data-[reach=full]:before:bottom-[calc(var(--drawer-clip,0px)-1px)]',
  'data-[reach=full]:before:border-x data-[reach=full]:before:border-b data-[reach=full]:before:border-t-0 data-[reach=full]:before:[border-color:inherit]',
  'data-[reach=full]:before:rounded-b-[calc(var(--drawer-radius)*var(--drawer-float))]',
  'data-[reach=full]:before:opacity-[min(1,calc(var(--drawer-float)*1000))]',
  'data-[keyboard=open]:before:hidden',
);

/*
 * A bottom drawer whose snaps the primitive owns (OP48, OP49, OP69, OP82, OP85, OP90). Its box runs from below the top
 * safe area to its placement's bottom when it reaches full, and from the 50% line when it has only that snap, so vaul's
 * 50% offset shows the same top either way. Nothing sizes it to its content (`mt-24 max-h-[80vh]` go).
 *
 * A `floating` drawer's visible surface floats at 50% and widens to full width at its top snap (OP82): its side inset,
 * bottom gap and bottom radius scale with `--drawer-float` (1 at 50% and below, 0 at full), which the drawer's
 * progress loop writes from vaul's translate during a drag or a snap transition, and its box is clipped by
 * `--drawer-clip`, the translate capped at the 50% snap's, so the rounded bottom shows on screen rather than the box's
 * own bottom running off it (OP90). At full the box reaches the screen bottom and its body pads the safe area once.
 */
const ownedReachClasses: Record<DrawerReach, string> = {
  full: 'top-[env(safe-area-inset-top)]',
  half: 'top-[calc(50%+env(safe-area-inset-top))]',
};
const ownedPlacementClasses: Record<DrawerPlacement, string> = {
  docked: cn('inset-x-0 bottom-0 rounded-t-(--drawer-top-radius) border-x border-t pb-[env(safe-area-inset-bottom)]'),
  floating: cn(
    '[--drawer-inset:calc(var(--spacing)*2)] [--drawer-float:1]',
    'right-[calc(var(--drawer-inset)*var(--drawer-float))] left-[calc(var(--drawer-inset)*var(--drawer-float))]',
    'bottom-[calc((var(--drawer-inset)+var(--drawer-dock,0px))*var(--drawer-float))]',
    'border after:hidden',
    'rounded-t-(--drawer-top-radius) rounded-b-[calc(var(--drawer-radius)*var(--drawer-float))]',
    /* The clip only cuts the bottom: its top corners stay square, since the box's own radius already rounds them, and a
       rounded clip over the 1px border antialiases the border's curve away. */
    '[clip-path:inset(0_0_var(--drawer-clip,0px)_0_round_0_0_calc(var(--drawer-radius)*var(--drawer-float))_calc(var(--drawer-radius)*var(--drawer-float)))]',
    /* At full the box stands on the screen bottom: its body ends above the home indicator, counted once (R3-1). */
    'pb-[calc(env(safe-area-inset-bottom)*(1-var(--drawer-float)))]',
    '[--initial-transform:calc(100%+var(--drawer-inset)+var(--drawer-dock,0px))]',
    'data-[keyboard=open]:rounded-b-none data-[keyboard=open]:[clip-path:none]',
    floatingFullReachEdgeClasses,
  ),
};

/** The vertical translate vaul has set on a drawer, from its computed transform (its drag, snap or open animation). */
function readTranslateY(element: HTMLElement): number {
  const { transform } = getComputedStyle(element);
  const values = /^matrix(3d)?\((.+)\)$/u.exec(transform);
  if (!values) {
    return 0;
  }
  const entries = values[2]!.split(',');
  /* `matrix(a, b, c, d, tx, ty)` or `matrix3d(…, tx, ty, tz, 1)`. */
  return Number.parseFloat(entries[values[1] ? 13 : 5] ?? '0') || 0;
}

/** Frames without movement after which the progress loop stops: a settled drawer does no work (A12 Cost). */
const settledFrames = 6;

type PinnedSlot = { readonly slot: HTMLElement; readonly lift: HTMLElement };

/**
 * Whether a push host's page headers are grab strips: true inside a docked sheet only its grabber drags, where the
 * pushed page's header moves the sheet as the pane's header does, Back and its other controls included.
 */
const PushPageStripContext = React.createContext(false);

/** A push host's own parts, which stay live while a page covers its content: the grabber, its release and the layer. */
const pushOverlayKeptSelector =
  '[data-slot=drawer-handle-row], [data-slot=drawer-release-close], [data-slot=push-page-layer]';

/**
 * The parts of a push host's content a page covers: its children but its own, with a {@link DrawerGrabStrip}'s header
 * in place of the strip, whose `display: contents` boxes neither paint nor fade.
 */
const pushOverlayCoveredSelector = `:scope > :not(${pushOverlayKeptSelector}):not([data-slot=drawer-grab-strip]), :scope > [data-slot=drawer-grab-strip] > [data-vaul-handle-hitarea] > *`;

/** Whether a {@link DrawerBar} is the header of a pushed page that is a grab strip. */
const DrawerBarStripContext = React.createContext(false);

type DrawerMotionOptions = {
  /** Whether the drawer floats with the primitive's full reach, so its geometry follows the translate (OP82, OP90). */
  readonly isFloating: boolean;
  /** The {@link DrawerPinnedBottom} slot and its lift spacer, if the drawer has one (A12). */
  readonly pinned: PinnedSlot | undefined;
  /** The push layer of a docked sheet on its site's snaps, whose foot follows the sheet's visible bottom. */
  readonly pushLayer: HTMLElement | undefined;
};

/**
 * The per-frame loop a drawer runs only while it moves (a press, vaul's snap transition, its open animation, a resize):
 * it reads vaul's translate and writes the floating geometry (`--drawer-float`, `--drawer-clip`) and the
 * {@link DrawerPinnedBottom} lift, each only when its value changes, and stops once the drawer has settled. A plain
 * controller owned by the content element's ref, not a React effect: it starts from the element's own events.
 *
 * @param element - The drawer's content element.
 * @param readOptions - Reads the drawer's current options each frame.
 * @returns `stop` ends the loop and removes its listeners; `wake` runs it again until the drawer settles (a slot that
 *   mounts after the drawer, such as a composer behind a lazy gate, takes its lift without waiting for a move).
 */
function startDrawerMotion(
  element: HTMLElement,
  readOptions: () => DrawerMotionOptions,
): { readonly stop: () => void; readonly wake: () => void } {
  let frame = 0;
  let still = 0;
  let previous = Number.NaN;
  let isPressed = false;
  let written = { float: '', clip: '', lift: '' };
  const write = (): number => {
    const { isFloating, pinned, pushLayer } = readOptions();
    const translate = Math.max(0, readTranslateY(element));
    if (pushLayer) {
      /* The sheet's box is the full screen, moved down by its translate: the layer ends where the screen does. */
      const bottom = `${translate}px`;
      if (pushLayer.style.bottom !== bottom) {
        pushLayer.style.bottom = bottom;
      }
    }
    const half = globalThis.innerHeight * openingSnapPoint;
    const clip = Math.min(translate, half);
    if (isFloating) {
      const float = half > 0 ? String(clip / half) : '1';
      const clipValue = `${clip}px`;
      if (float !== written.float) {
        // oxlint-disable-next-line tau-lint/no-style-custom-property-write -- the drawer's own element, whose descendants read it; once per changed frame value.
        element.style.setProperty('--drawer-float', float);
      }
      if (clipValue !== written.clip) {
        // oxlint-disable-next-line tau-lint/no-style-custom-property-write -- the drawer's own element, whose descendants read it; once per changed frame value.
        element.style.setProperty('--drawer-clip', clipValue);
      }
      written = { ...written, float, clip: clipValue };
    } else if (written.float !== '') {
      element.style.removeProperty('--drawer-float');
      element.style.removeProperty('--drawer-clip');
      written = { ...written, float: '', clip: '' };
    }
    if (pinned) {
      const cap = element.clientHeight - pinned.slot.offsetHeight;
      const lift = `${Math.max(0, Math.min(isFloating ? clip : translate, cap))}px`;
      if (lift !== written.lift) {
        pinned.lift.style.height = lift;
        written = { ...written, lift };
      }
    }
    return translate;
  };
  const tick = (): void => {
    const translate = write();
    still = translate === previous && !isPressed ? still + 1 : 0;
    previous = translate;
    frame = still > settledFrames ? 0 : requestAnimationFrame(tick);
  };
  const start = (): void => {
    still = 0;
    if (frame === 0) {
      frame = requestAnimationFrame(tick);
    }
  };
  const press = (): void => {
    isPressed = true;
    start();
  };
  const release = (): void => {
    isPressed = false;
    start();
  };
  start();
  element.addEventListener('pointerdown', press);
  globalThis.addEventListener('pointerup', release);
  globalThis.addEventListener('pointercancel', release);
  element.addEventListener('transitionrun', start);
  element.addEventListener('animationstart', start);
  globalThis.addEventListener('resize', start);
  const stop = (): void => {
    cancelAnimationFrame(frame);
    element.removeEventListener('pointerdown', press);
    globalThis.removeEventListener('pointerup', release);
    globalThis.removeEventListener('pointercancel', release);
    element.removeEventListener('transitionrun', start);
    element.removeEventListener('animationstart', start);
    globalThis.removeEventListener('resize', start);
  };
  return { stop, wake: start };
}

/**
 * The boxes a drawer's content lays out, and the `display: contents` wrappers between them and the content (a
 * `DrawerList`, the push layer a page renders into). A wrapper has no box, so a `ResizeObserver` on it never fires: what
 * it holds is watched instead, at any depth, and the wrapper's own children are watched for a view or page swapped in.
 *
 * @param element - The drawer's content.
 * @returns Its boxes, through any wrapper, and the wrappers.
 */
function contentBoxes(element: Element): { boxes: Element[]; wrappers: Element[] } {
  const boxes: Element[] = [];
  const wrappers: Element[] = [];
  const visit = (parent: Element): void => {
    for (const child of parent.children) {
      if (getComputedStyle(child).display === 'contents') {
        wrappers.push(child);
        visit(child);
      } else {
        boxes.push(child);
      }
    }
  };
  visit(element);
  return { boxes, wrappers };
}

/**
 * Measures whether a drawer's content fits inside its 50% snap (OP69): once on open and again whenever the content or
 * the viewport resizes, through one `ResizeObserver`, never per frame. The content is laid out at full height (OP79),
 * so what overflows the half-height box, and what its own scroll regions hide, is what does not fit.
 */
function useContentFit(
  element: HTMLDivElement | undefined,
  isOwned: boolean,
  reportFit: ((fit: DrawerContentFit) => void) | undefined,
): void {
  React.useLayoutEffect(() => {
    if (!reportFit || !element) {
      return undefined;
    }
    if (!isOwned) {
      reportFit('unowned');
      return undefined;
    }
    const measure = (): void => {
      let hidden = Math.max(0, element.scrollHeight - element.clientHeight);
      for (const descendant of element.querySelectorAll<HTMLElement>(
        '[data-slot=command-list], [data-drawer-scroll]',
      )) {
        hidden += Math.max(0, descendant.scrollHeight - descendant.clientHeight);
      }
      reportFit(hidden > 1 ? 'overflows' : 'fits');
    };
    if (typeof ResizeObserver === 'undefined') {
      return undefined;
    }
    const observer = new ResizeObserver(measure);
    /* A row added to the content, or a view or page swapped in under a wrapper, resizes nothing the observer watches
       yet: watch it, and measure. */
    const children = new MutationObserver(() => {
      observeBoxes();
      measure();
    });
    const observeBoxes = (): void => {
      observer.observe(element);
      const { boxes, wrappers } = contentBoxes(element);
      for (const box of boxes) {
        observer.observe(box);
      }
      for (const wrapper of wrappers) {
        children.observe(wrapper, { childList: true });
      }
    };
    measure();
    observeBoxes();
    children.observe(element, { childList: true });
    return () => {
      observer.disconnect();
      children.disconnect();
    };
  }, [element, isOwned, reportFit]);
}

/** The minimum downward drag before the release rule may close a drawer (OP84). */
const closeDragThreshold = 8;

/**
 * OP84's release rule, read before vaul's own: after a downward drag of at least 8px, a drawer whose visible height is
 * under half its 50% snap's closes in one motion, instead of vaul settling it on its nearest snap. A fling closes by
 * vaul's velocity threshold; otherwise vaul settles it.
 */
function useCloseOnLowRelease({
  element,
  close,
  isEnabled,
  isFloating,
  lowerSnap,
}: {
  readonly element: HTMLDivElement | undefined;
  readonly close: React.RefObject<HTMLButtonElement | undefined>;
  readonly isEnabled: boolean;
  readonly isFloating: boolean;
  /** The drawer's lower detent as a share of the viewport: 0.5, or a docked pane's adjusted half. */
  readonly lowerSnap: number;
}): void {
  React.useEffect(() => {
    if (!isEnabled || !element) {
      return undefined;
    }
    let startY: number | undefined;
    const press = (event: PointerEvent): void => {
      startY = event.clientY;
    };
    const release = (event: PointerEvent): void => {
      const start = startY;
      startY = undefined;
      if (start === undefined || event.clientY - start < closeDragThreshold) {
        return;
      }
      const translate = Math.max(0, readTranslateY(element));
      /* Vaul translates the box by `(1 - snap) × innerHeight` at a snap. */
      const half = globalThis.innerHeight * (1 - lowerSnap);
      const rect = element.getBoundingClientRect();
      const clip = isFloating ? Math.min(translate, half) : 0;
      /* What shows now, and what shows at the lower snap: the box less what vaul translates it by there. */
      const visible = Math.min(rect.bottom - clip, globalThis.innerHeight) - rect.top;
      const halfVisible = rect.height - half;
      if (halfVisible > 0 && visible < halfVisible / 2) {
        event.stopPropagation();
        close.current?.click();
      }
    };
    element.addEventListener('pointerdown', press, { capture: true });
    element.addEventListener('pointerup', release, { capture: true });
    return () => {
      element.removeEventListener('pointerdown', press, { capture: true });
      element.removeEventListener('pointerup', release, { capture: true });
    };
  }, [element, close, isEnabled, isFloating, lowerSnap]);
}

/** The resistance curve vaul gives a drag past a drawer's top detent: the lift for a drag of `distance` px. */
const dampenLift = (distance: number): number => Math.max(0, 8 * (Math.log(distance + 1) - 2));

/** The snap curve vaul moves with, so the spring back reads as the drawer's other motion. */
const liftReturnTransition = 'transform 0.5s cubic-bezier(0.32, 0.72, 0, 1)';

/** Whether a press starts on something that takes its own drag: a slider, a field, or content that scrolls. */
const isOwnDragTarget = (target: EventTarget | undefined, drawer: HTMLElement): boolean => {
  if (!(target instanceof Element)) {
    return true;
  }
  if (target.closest('[data-vaul-no-drag],input,textarea,select,[role=slider],[contenteditable=true]')) {
    return true;
  }
  for (let node: Element | undefined = target; node && node !== drawer; node = node.parentElement ?? undefined) {
    if (node.scrollHeight > node.clientHeight + 1 && getComputedStyle(node).overflowY !== 'visible') {
      return true;
    }
  }
  return false;
};

/**
 * A drawer that stops at 50% (its content fits) follows an upward drag with vaul's damped resistance and springs back
 * on release (OP69). vaul gives that lift only to a drag that first went down: from rest it hands an upward drag to the
 * content's scroll, which a fitting drawer does not have. Downward drags stay vaul's.
 */
function useHalfReachLift({
  element,
  isEnabled,
  wake,
}: {
  readonly element: HTMLDivElement | undefined;
  readonly isEnabled: boolean;
  readonly wake: () => void;
}): void {
  React.useEffect(() => {
    if (!isEnabled || !element) {
      return undefined;
    }
    let start: { readonly y: number; readonly pointerId: number } | undefined;
    let isLifted = false;
    const press = (event: PointerEvent): void => {
      start =
        event.isPrimary && event.button === 0 && !isOwnDragTarget(event.target ?? undefined, element)
          ? { y: event.clientY, pointerId: event.pointerId }
          : undefined;
    };
    const move = (event: PointerEvent): void => {
      if (start?.pointerId !== event.pointerId || element.classList.contains('vaul-dragging')) {
        return;
      }
      const lift = dampenLift(start.y - event.clientY);
      if (lift <= 0 && !isLifted) {
        return;
      }
      isLifted = lift > 0;
      element.style.transition = 'none';
      element.style.transform = `translate3d(0, ${-lift}px, 0)`;
      wake();
    };
    const release = (event: PointerEvent): void => {
      if (start?.pointerId !== event.pointerId) {
        return;
      }
      start = undefined;
      if (!isLifted) {
        return;
      }
      isLifted = false;
      element.style.transition = liftReturnTransition;
      element.style.transform = 'translate3d(0, 0, 0)';
      wake();
    };
    element.addEventListener('pointerdown', press, { capture: true });
    globalThis.addEventListener('pointermove', move);
    globalThis.addEventListener('pointerup', release);
    globalThis.addEventListener('pointercancel', release);
    return () => {
      element.removeEventListener('pointerdown', press, { capture: true });
      globalThis.removeEventListener('pointermove', move);
      globalThis.removeEventListener('pointerup', release);
      globalThis.removeEventListener('pointercancel', release);
    };
  }, [element, isEnabled, wake]);
}

type DrawerPinnedRegistry = {
  readonly register: (slot: PinnedSlot) => void;
  readonly unregister: (slot: PinnedSlot) => void;
};
const DrawerPinnedContext = React.createContext<DrawerPinnedRegistry | undefined>(undefined);

/**
 * Renders the draggable drawer surface. While a field inside a bottom drawer has the software
 * keyboard, the drawer fills the part of the screen the keyboard leaves visible, so the field
 * stays in view, and it exposes that state as `data-keyboard="open"`.
 *
 * A bottom drawer whose root has no `snapPoints` takes the primitive's (Mobile UI Policy, Rule 5): it opens at 50%,
 * measures its content and reaches full only when the content needs it, scrolls only at its top snap, and closes from
 * full in one motion when released low. Its grabber is an Expand / Collapse button where it reaches full.
 *
 * @public
 * @example <caption>Render drawer content.</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { DrawerContent } from '@taucad/ui/components/drawer';
 *
 * createElement(DrawerContent, null, 'Project details');
 * ```
 */
function DrawerContent({
  className,
  overlayClassName,
  placement = 'floating',
  fit = 'snaps',
  children,
  style,
  onFocus,
  onBlur,
  onEscapeKeyDown,
  ref,
  ...properties
}: React.ComponentProps<typeof DrawerPrimitive.Content> & {
  /** Classes for the overlay behind the drawer, such as a z-index that matches the content's. */
  readonly overlayClassName?: string;
  /**
   * Where a bottom drawer sits at phone width (Mobile UI Policy, Rule 5). `floating`, the default: inset 8px from the
   * sides and the bottom with every corner rounded at 50%, full width at its top snap, for every sheet. `docked`: full
   * width on the bottom safe area with square bottom corners, for the workbench drawers. Both take top corners
   * concentric with the header's chrome circles (`--drawer-top-radius`).
   */
  readonly placement?: DrawerPlacement;
  /**
   * How a bottom drawer takes its height. `snaps`, the default: the primitive owns its snaps, opening at 50% and
   * reaching full when the content needs it. `content`: no snaps (vaul's no-snap mode), the drawer as tall as its
   * content and never taller than the screen below its top safe area, so every row is on screen at open and a list
   * longer than that scrolls inside it (its `DrawerList` or `data-drawer-scroll` region). For a short choice list,
   * such as a menu, whose last row must be reachable without a drag.
   */
  readonly fit?: DrawerFit;
}): React.JSX.Element {
  const keyboardFrame = React.useSyncExternalStore(subscribeVisualViewport, readSoftKeyboardFrame, readNoKeyboard);
  const snaps = React.useContext(DrawerSnapContext);
  const isHandleOnly = snaps?.isHandleOnly === true;
  const [isEditing, setIsEditing] = React.useState(false);
  const keyboard = isEditing ? keyboardFrame : undefined;
  /* State, not a ref: vaul's portal mounts the content a render after this component, and the hooks wait for it. */
  const [contentElement, setContentElement] = React.useState<HTMLDivElement | undefined>(undefined);
  const closeReference = React.useRef<HTMLButtonElement | undefined>(undefined);
  const pinnedReference = React.useRef<PinnedSlot | undefined>(undefined);
  const [hasPinned, setHasPinned] = React.useState(false);
  /* A bottom drawer hosts pushed pages (OP19): a responsive picker or menu opened inside it replaces its content
     instead of stacking a second drawer, in a floating sheet and in a docked workbench pane alike. */
  const pushPages = usePushPageHostState();
  const isPushHost = snaps?.isBottom !== false;
  /* A docked pane on its site's snaps is a full-screen box moved down to its snap, and its content keeps state a
     `display: none` would drop (a thread's scroll position). Its pages cover the content instead of replacing it: the
     layer lies over the visible sheet, from under the grabber to the screen's bottom, and the content under it is
     invisible, so it is out of the tab order and the accessibility tree and keeps its layout and scroll. */
  const isPushOverlay = isPushHost && placement === 'docked' && snaps?.isSiteSnapped === true;
  const pushLayerReference = React.useRef<HTMLElement | undefined>(undefined);
  const { layerRef: attachPushLayer } = pushPages;
  const pushLayerCallback = React.useCallback<React.RefCallback<HTMLElement>>(
    (node) => {
      pushLayerReference.current = node ?? undefined;
      attachPushLayer(node);
    },
    [attachPushLayer],
  );

  /* The primitive owns a bottom drawer's snaps unless its site passed them or fits it to its content. */
  const isOwnable = snaps?.isBottom === true && !snaps.isSiteSnapped && fit === 'snaps';
  const isContentFit = fit === 'content' && snaps?.isBottom === true && !snaps.isSiteSnapped;
  const reach = isOwnable ? (snaps.reach ?? 'half') : undefined;
  const isFloating = reach !== undefined && placement === 'floating';
  const isAtTop = reach === 'half' || (reach === 'full' && snaps?.active === 1);
  useContentFit(contentElement, isOwnable, snaps?.reportFit);
  const motionOptions = React.useRef<DrawerMotionOptions>({
    isFloating: false,
    pinned: undefined,
    pushLayer: undefined,
  });
  React.useLayoutEffect(() => {
    motionOptions.current = {
      isFloating: isFloating && reach === 'full',
      pinned: pinnedReference.current,
      pushLayer: isPushOverlay ? pushLayerReference.current : undefined,
    };
  });
  const motion = React.useRef<ReturnType<typeof startDrawerMotion> | undefined>(undefined);
  const surfaceContainer = useEmbeddedSurfaceContainer();
  const previousReach = React.useRef(reach);
  /* A drawer whose reach turns full while it is open (a pushed view that overflows 50%, OP48, OP62) keeps its place.
     Its box moves up by the 50% it gains, and vaul only then snaps its translate to the 50% offset on its own curve, so
     the sheet would show at the top for a frame and ease back down. Before paint the translate takes up the box's move
     with no transition; vaul's snap then lands where the sheet already is. */
  React.useLayoutEffect(() => {
    const wasHalf = previousReach.current === 'half';
    previousReach.current = reach;
    if (!wasHalf || reach !== 'full' || !contentElement) {
      return;
    }
    const height = surfaceContainer?.getBoundingClientRect().height ?? globalThis.innerHeight;
    const translate = readTranslateY(contentElement) + height * openingSnapPoint;
    contentElement.style.transition = 'none';
    contentElement.style.transform = `translate3d(0, ${translate}px, 0)`;
    /* Commit that translate now: vaul sets its snap transition in the same task, and without a style flush between
       the browser would animate from the old translate (none) to this one, the jump this effect is here to stop. */
    contentElement.getBoundingClientRect();
    motion.current?.wake();
  }, [reach, contentElement, surfaceContainer]);
  /* Called with the node and then with null (React 18 and 19 alike), so the loop's lifetime is the element's. */
  const contentReferenceCallback = React.useCallback<React.RefCallback<HTMLDivElement>>(
    (node) => {
      motion.current?.stop();
      motion.current = node ? startDrawerMotion(node, () => motionOptions.current) : undefined;
      setContentElement(node ?? undefined);
      if (typeof ref === 'function') {
        ref(node);
      } else if (ref) {
        ref.current = node;
      }
    },
    [ref],
  );
  /* A slot that registers after the drawer mounted takes its lift now, not at the next move. */
  React.useLayoutEffect(() => {
    if (hasPinned) {
      motion.current?.wake();
    }
  }, [hasPinned]);
  /* A page pushed over a docked pane takes the sheet's visible height before it paints. */
  const { isPushed } = pushPages;
  React.useLayoutEffect(() => {
    const layer = pushLayerReference.current;
    if (isPushOverlay && isPushed && layer && contentElement) {
      layer.style.bottom = `${Math.max(0, readTranslateY(contentElement))}px`;
      motion.current?.wake();
    }
  }, [isPushOverlay, isPushed, contentElement]);
  /* The pane under a page over a docked pane keeps its box and its scroll, but is inert and transparent: never
     `visibility: hidden`, which its descendants inherit, so one with a visibility transition (the composer's collapse)
     would stay hidden for a frame after the page leaves and refuse the focus that returns to its trigger. Inert goes in
     the commit that removes the page, before its focus returns. */
  React.useLayoutEffect(() => {
    if (!isPushOverlay || !isPushed || !contentElement) {
      return undefined;
    }
    const covered = [...contentElement.querySelectorAll(pushOverlayCoveredSelector)].filter(
      (part): part is HTMLElement => part instanceof HTMLElement,
    );
    for (const child of covered) {
      child.inert = true;
    }
    return () => {
      for (const child of covered) {
        child.inert = false;
      }
    };
  }, [isPushOverlay, isPushed, contentElement]);
  /* A docked pane on its site's [half, 1] snaps (the workbench, closed being its Model view; its half moved up by the top
     safe area, such as [0.6, 1]) closes on the same release rule as a drawer the primitive owns (OP84), past the middle
     of its own lower snap: its box is the full screen, as an owned full-reach drawer's is. */
  const dockedLowerSnap =
    placement === 'docked' &&
    snaps?.isSiteSnapped === true &&
    snaps.points.length === 2 &&
    typeof snaps.points[0] === 'number' &&
    snaps.points[0] > 0 &&
    snaps.points[0] < 1 &&
    snaps.points[1] === 1
      ? snaps.points[0]
      : undefined;
  const hasReleaseClose = reach === 'full' || dockedLowerSnap !== undefined;
  useCloseOnLowRelease({
    element: contentElement,
    close: closeReference,
    isEnabled: hasReleaseClose,
    isFloating,
    lowerSnap: dockedLowerSnap ?? openingSnapPoint,
  });
  const wakeMotion = React.useCallback(() => {
    motion.current?.wake();
  }, []);
  useHalfReachLift({ element: contentElement, isEnabled: reach === 'half' && !isHandleOnly, wake: wakeMotion });

  const pinnedRegistry = React.useMemo<DrawerPinnedRegistry>(
    () => ({
      register(slot) {
        if (pinnedReference.current && pinnedReference.current.slot !== slot.slot) {
          console.warn('DrawerPinnedBottom: a drawer pins one slot; only the first is pinned.');
          return;
        }
        pinnedReference.current = slot;
        setHasPinned(true);
      },
      unregister(slot) {
        if (pinnedReference.current?.slot === slot.slot) {
          pinnedReference.current = undefined;
          setHasPinned(false);
        }
      },
    }),
    [],
  );

  /* Fitting the drawer to the frame can leave the field below the fold of a scrolling panel. */
  React.useEffect(() => {
    if (keyboard && document.activeElement instanceof HTMLElement) {
      document.activeElement.scrollIntoView({ block: 'nearest' });
    }
  }, [keyboard]);

  const frameStyle: Record<`--${string}`, string> | undefined = keyboard
    ? {
        '--keyboard-frame-bottom': `${globalThis.innerHeight - keyboard.bottom}px`,
        '--keyboard-frame-height': `${keyboard.bottom - keyboard.top}px`,
      }
    : undefined;

  return (
    <DrawerPortal data-slot='drawer-portal'>
      <DrawerOverlay className={overlayClassName} />
      <DrawerPrimitive.Content
        ref={contentReferenceCallback}
        data-slot='drawer-content'
        data-placement={placement}
        data-reach={reach}
        data-fit={isContentFit ? 'content' : undefined}
        data-snap={reach === undefined ? undefined : isAtTop ? 'top' : 'below'}
        data-keyboard={keyboard ? 'open' : undefined}
        data-pushed={isPushHost && pushPages.isPushed ? '' : undefined}
        style={frameStyle ? { ...style, ...frameStyle } : style}
        className={cn(
          /* One ground for every drawer (OP12): cards inside sit on `--drawer-card`. The drawer's own fill, under its
             grabber row, its sticky bar and its pinned slot, is `--drawer-surface`: the ground, unless a site whose
             content paints a surface of its own (a workbench pane) sets it to that surface, so the sheet reads as one
             colour from its grabber to its foot. */
          'group/drawer-content fixed z-50 flex h-auto flex-col [--drawer-surface:var(--drawer-ground)] bg-(--drawer-surface) [--drawer-handle-height:calc(var(--spacing)*2)]',
          /* A touch past concentric with the header's close button (its 22px radius plus its 16px inset). The
             border runs down its sides too, so the hairline follows the rounded corners instead of tapering out. */
          '[--drawer-radius:calc(var(--spacing)*11)]',
          /* Every drawer's header row (`DrawerBar`) is 60px: a 44px action with 8px above and below. A site whose strip
             is not a `DrawerGrabStrip` may reach the grabber's target down over it (`--drawer-handle-reach`). */
          '[--drawer-bar-height:calc(var(--spacing)*15)] [--drawer-handle-reach:0px]',
          /* A header that draws its own bottom hairline (`border-b`) takes the bar's 60px plus that 1px, so its row matches a
             `DrawerBar` followed by a `DrawerDivider` and every drawer's hairline sits at the same height. */
          '[--drawer-ruled-bar-height:calc(var(--drawer-bar-height)+1px)]',
          'select-none',
          /* A drawer scrolls vertically only, by design (Mobile UI Policy, Rule 5). `overflow-y: auto` alone turns
             `overflow-x` to `auto`, so a subpixel of overflow made the sheet a horizontal scroller that a sideways drag
             on a slider or a row panned, and iOS's rubber band slid the whole page sideways. The sheet, and every
             region inside it that scrolls vertically (a list, a page, a pane's body), clips its inline axis instead:
             `clip` stays `clip` beside a visible block axis and becomes `hidden` beside a scrolling one, so no touch,
             wheel or trackpad gesture moves it sideways. A region that scrolls sideways on purpose (a tab strip, a
             gallery) declares `overflow-x-auto` or `overflow-auto` and keeps it. */
          'overflow-x-clip',
          '[&_:is([data-drawer-scroll],[data-slot=drawer-list],[data-slot=command-list],.overflow-y-auto,.overflow-y-scroll):not(.overflow-auto,.overflow-scroll,.overflow-x-auto,.overflow-x-scroll)]:overflow-x-clip',
          /* A field is editable text even inside an unselectable drawer: WebKit inherits
             user-select, and iOS will not place a caret in an editor under user-select: none. */
          '[&_:is(input,textarea,[contenteditable=true])]:select-text',
          /* While a field has the keyboard, a bottom drawer fills the visible frame above it, at
             any snap point; the !s outrank the inline geometry vaul and callers set. */
          'data-[keyboard=open]:data-[vaul-drawer-direction=bottom]:bottom-(--keyboard-frame-bottom)!',
          'data-[keyboard=open]:data-[vaul-drawer-direction=bottom]:max-h-(--keyboard-frame-height)!',
          'data-[keyboard=open]:data-[vaul-drawer-direction=bottom]:transform-none!',
          /* A drawer is a touch surface: its list rows and their filter field take the touch row height. */
          '[&_[data-slot=command-item]]:min-h-touch-row [&_[data-slot=command-input]]:h-touch-row',
          /* The concentric top radius: a chrome circle's radius plus its inset from the sheet's outer edge (16px inside
             the 1px border), so the top corners follow the header's circles if either changes. */
          '[--drawer-top-radius:calc(var(--chrome-size)/2+var(--spacing)*4+1px)]',
          reach === undefined
            ? cn(
                bottomPlacementClasses[placement],
                /* Sized to its content (`fit='content'`): no top margin, capped at the screen below its top safe area
                   less the placement's bottom inset, and its list scrolls inside it. */
                isContentFit &&
                  'data-[vaul-drawer-direction=bottom]:mt-0 data-[vaul-drawer-direction=bottom]:max-h-[calc(100dvh-env(safe-area-inset-top)-var(--drawer-inset,0px)*2-var(--drawer-dock,0px))]',
              )
            : cn(
                ownedReachClasses[reach],
                ownedPlacementClasses[placement],
                /* Content is laid out at full height, never in a half-height scroller (OP79): the drawer scrolls
                   only at its top snap, its lists unclipped inside it, and its header stays on top. A drawer with a
                   pinned slot scrolls its own body instead (A12). */
                hasPinned ? 'overflow-hidden' : isAtTop ? 'overflow-y-auto overscroll-contain' : 'overflow-hidden',
                '[&_[data-slot=command-list]]:max-h-none [&_[data-slot=command-list]]:overflow-visible',
                '[&>[data-slot=drawer-bar]]:sticky [&>[data-slot=drawer-bar]]:top-(--drawer-handle-height) [&>[data-slot=drawer-bar]]:z-3 [&>[data-slot=drawer-bar]]:bg-(--drawer-surface)',
              ),
          /* While a page is pushed, it alone shows under the grabber; the content it replaces stays mounted. Under a
             docked pane's page the content also keeps its box, and the sheet takes the page's ground up to its grabber. */
          isPushOverlay
            ? '[&[data-pushed]>:not([data-slot=drawer-handle-row]):not([data-slot=drawer-release-close]):not([data-slot=push-page-layer])]:pointer-events-none [&[data-pushed]>:not([data-slot=drawer-handle-row]):not([data-slot=drawer-release-close]):not([data-slot=push-page-layer])]:opacity-0 [&[data-pushed]>[data-slot=drawer-grab-strip]>[data-vaul-handle-hitarea]>*]:pointer-events-none [&[data-pushed]>[data-slot=drawer-grab-strip]>[data-vaul-handle-hitarea]>*]:opacity-0 data-pushed:[--drawer-surface:var(--drawer-ground)]!'
            : '[&[data-pushed]>:not([data-slot=drawer-handle-row]):not([data-slot=drawer-release-close]):not([data-slot=push-page-layer])]:hidden',
          'data-[vaul-drawer-direction=top]:inset-x-0 data-[vaul-drawer-direction=top]:top-0 data-[vaul-drawer-direction=top]:mb-24 data-[vaul-drawer-direction=top]:max-h-[80vh] data-[vaul-drawer-direction=top]:rounded-b-(--drawer-radius) data-[vaul-drawer-direction=top]:border-x data-[vaul-drawer-direction=top]:border-b',
          'data-[vaul-drawer-direction=right]:inset-y-0 data-[vaul-drawer-direction=right]:right-0 data-[vaul-drawer-direction=right]:w-3/4 data-[vaul-drawer-direction=right]:border-l data-[vaul-drawer-direction=right]:sm:max-w-sm',
          'data-[vaul-drawer-direction=left]:inset-y-0 data-[vaul-drawer-direction=left]:left-0 data-[vaul-drawer-direction=left]:w-3/4 data-[vaul-drawer-direction=left]:border-r data-[vaul-drawer-direction=left]:sm:max-w-sm',
          className,
        )}
        onFocus={(event) => {
          setIsEditing(isTextEntry(event.target));
          onFocus?.(event);
        }}
        onBlur={(event) => {
          setIsEditing(false);
          onBlur?.(event);
        }}
        onEscapeKeyDown={(event) => {
          /* A pushed page takes Escape first: it closes its search, steps back a view or closes itself. */
          if (isPushHost && pushPages.handleEscape(event)) {
            return;
          }
          onEscapeKeyDown?.(event);
        }}
        {...properties}
      >
        <DrawerHandleIndicator />
        {hasReleaseClose ? (
          <DrawerPrimitive.Close
            ref={(node) => {
              closeReference.current = node ?? undefined;
            }}
            hidden
            tabIndex={-1}
            aria-hidden
            data-slot='drawer-release-close'
          />
        ) : null}
        {/* What a drawer opens starts without a surface, so its opener's never reaches it. */}
        <DrawerPinnedContext.Provider value={pinnedRegistry}>
          <PushPageHostProvider value={isPushHost ? pushPages.host : undefined}>
            {/* A page reads the strip from the tree it is rendered in, the content's, not from the layer it portals to. */}
            <PushPageStripContext.Provider value={isPushOverlay && isHandleOnly}>
              <DrawerBarStripContext.Provider value={false}>
                <ControlSurface surface={undefined}>{children}</ControlSurface>
              </DrawerBarStripContext.Provider>
            </PushPageStripContext.Provider>
            {isPushHost ? (
              <div
                ref={pushLayerCallback}
                data-slot='push-page-layer'
                className={
                  isPushOverlay
                    ? cn(
                        /* Over the visible sheet: from under the grabber row to the screen's bottom (its `bottom` is
                           the sheet's translate, written by the motion loop), above the safe area or on the keyboard.
                           It scrolls its page, whose header sticks to its top, and follows the sheet's top corners. */
                        'absolute inset-x-0 top-(--drawer-handle-height) hidden overflow-x-clip overflow-y-auto overscroll-contain bg-(--drawer-ground) group-data-pushed/drawer-content:block',
                        'rounded-t-[calc(var(--drawer-top-radius)-var(--drawer-handle-height))] pb-[env(safe-area-inset-bottom)] group-data-[keyboard=open]/drawer-content:pb-0',
                        '[&>*]:min-h-full [&>*]:[--drawer-handle-height:0px]',
                      )
                    : 'contents'
                }
              />
            ) : null}
          </PushPageHostProvider>
        </DrawerPinnedContext.Provider>
      </DrawerPrimitive.Content>
    </DrawerPortal>
  );
}

/**
 * A slot for a control that belongs to the screen's bottom rather than the drawer's content (A12, OP83), such as the
 * docked chat composer. The last child of a {@link DrawerContent}: it stays on the visible bottom while the drawer
 * rises to full or settles at 50%, holds while the drawer collapses until the drawer's visible top reaches it, then
 * travels down with it. The body above is the drawer's `flex-1 min-h-0` scroll region and never sits under it. It adds
 * no safe area of its own (R3-1) and no position prop: where it sits is the primitive's.
 *
 * @public
 * @example <caption>Pin a composer to a drawer's visible bottom.</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { DrawerPinnedBottom } from '@taucad/ui/components/drawer';
 *
 * createElement(DrawerPinnedBottom, { 'aria-label': 'Composer' }, 'Ask Tau');
 * ```
 */
function DrawerPinnedBottom({ className, ...properties }: React.ComponentProps<'div'>): React.JSX.Element {
  const registry = React.useContext(DrawerPinnedContext);
  if (registry === undefined) {
    throw new Error('DrawerPinnedBottom must be rendered inside a DrawerContent.');
  }
  const slotReference = React.useRef<HTMLDivElement>(null);
  const liftReference = React.useRef<HTMLDivElement>(null);
  React.useLayoutEffect(() => {
    const slot = slotReference.current;
    const lift = liftReference.current;
    if (!slot || !lift) {
      return undefined;
    }
    const pinned = { slot, lift };
    registry.register(pinned);
    return () => {
      registry.unregister(pinned);
    };
  }, [registry]);
  return (
    <>
      <div
        ref={slotReference}
        data-slot='drawer-pinned-bottom'
        className={cn('shrink-0 bg-(--drawer-surface)', className)}
        {...properties}
      />
      <div ref={liftReference} data-slot='drawer-pinned-lift' aria-hidden className='shrink-0' />
    </>
  );
}

/**
 * Groups a drawer title and description.
 *
 * @public
 * @example <caption>Render a drawer header.</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { DrawerHeader } from '@taucad/ui/components/drawer';
 *
 * createElement(DrawerHeader, null, 'Project details');
 * ```
 */
function DrawerHeader({ className, ...properties }: React.ComponentProps<'div'>): React.JSX.Element {
  return <div data-slot='drawer-header' className={cn('flex flex-col gap-1.5 p-4', className)} {...properties} />;
}

/**
 * The size and shape of every drawer header action (close, back, more): a 44px circle with a single border. Shared with
 * header buttons that are not a {@link DrawerAction}, such as a phone pane header's buttons.
 *
 * @public
 * @example <caption>Size a pane button as a drawer action.</caption>
 * ```typescript
 * import { drawerActionClass } from '@taucad/ui/components/drawer';
 *
 * const className = drawerActionClass;
 * ```
 */
const drawerActionClass = 'size-11 min-h-11 min-w-11 shrink-0 rounded-full! border bg-(--chrome-fill) p-0 shadow-xs';

/**
 * The header row of every drawer: its title and its actions on one 60px row (`--drawer-bar-height`), inset 16px, so a
 * menu, a switcher and a phone pane all share one header. With `start` or `end` it lays out as a {@link HeaderBar}:
 * the title centred between chrome controls (44px at phone width) that cast the sheet header's soft shadow.
 *
 * @public
 * @example <caption>Render a drawer's header row.</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { DrawerBar } from '@taucad/ui/components/drawer';
 *
 * createElement(DrawerBar, null, 'Project details');
 * ```
 *
 * @example <caption>Render a drawer header with Close at the start.</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { DrawerAction, DrawerBar } from '@taucad/ui/components/drawer';
 *
 * createElement(DrawerBar, { start: createElement(DrawerAction, { 'aria-label': 'Close' }) }, 'Select model');
 * ```
 */
function DrawerBar({
  className,
  start,
  end,
  children,
  ...properties
}: React.ComponentProps<'div'> & {
  /** The controls at the inline start (Close or Back). With `start` or `end` the row lays out as a `HeaderBar`. */
  readonly start?: React.ReactNode;
  /** The controls at the inline end (a magnifier, reset, ⋯ or Close). */
  readonly end?: React.ReactNode;
}): React.JSX.Element {
  /* The header of a page pushed over a docked pane drags the sheet, as the pane's header does. */
  const isGrabStrip = React.useContext(DrawerBarStripContext);
  const bar =
    start === undefined && end === undefined ? (
      <div
        data-slot='drawer-bar'
        className={cn('flex min-h-(--drawer-bar-height) shrink-0 items-center gap-2 px-4 py-2', className)}
        {...properties}
      >
        {children}
      </div>
    ) : (
      <HeaderBar
        data-slot='drawer-bar'
        data-sheet-header=''
        start={start}
        end={end}
        className={cn(
          'min-h-(--drawer-bar-height) py-2',
          /* A sheet header's chrome circles cast the reference's soft shadow; page headers keep `shadow-xs`. */
          'max-md:[&_:is([data-slot=button],[data-slot=drawer-action])]:[box-shadow:var(--sheet-control-shadow)]',
          className,
        )}
        {...properties}
      >
        {children}
      </HeaderBar>
    );
  return isGrabStrip ? <DrawerGrabStrip>{bar}</DrawerGrabStrip> : bar;
}

/**
 * The title type of a drawer's header row ({@link DrawerBar}).
 *
 * @public
 * @example <caption>Style a drawer's title.</caption>
 * ```typescript
 * import { drawerBarTitleClass } from '@taucad/ui/components/drawer';
 *
 * const className = drawerBarTitleClass;
 * ```
 */
const drawerBarTitleClass = 'min-w-0 flex-1 truncate text-base font-medium';

/**
 * A drawer header's icon action (close, back, more), sized and shaped by {@link drawerActionClass}.
 *
 * @public
 * @example <caption>Render a drawer's close action.</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { DrawerAction } from '@taucad/ui/components/drawer';
 *
 * createElement(DrawerAction, { 'aria-label': 'Close' });
 * ```
 */
function DrawerAction({ className, ...properties }: React.ComponentProps<typeof Button>): React.JSX.Element {
  return (
    <Button
      data-slot='drawer-action'
      variant='outline'
      size='icon'
      /* A sheet header's chrome circle casts the reference's soft shadow (OP60), wherever its header puts it. */
      className={cn(drawerActionClass, 'max-md:[box-shadow:var(--sheet-control-shadow)]', className)}
      {...properties}
    />
  );
}

/**
 * Aligns actions at the bottom of a drawer.
 *
 * @public
 * @example <caption>Render a drawer footer.</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { DrawerFooter } from '@taucad/ui/components/drawer';
 *
 * createElement(DrawerFooter, null, 'Actions');
 * ```
 */
function DrawerFooter({ className, children, ...properties }: React.ComponentProps<'div'>): React.JSX.Element {
  return (
    <div data-slot='drawer-footer' className={cn('mt-auto flex flex-col gap-2 p-4', className)} {...properties}>
      {/* As a dialog's footer: its actions (Cancel among them) are chrome capsules at phone width (Rule 3). */}
      <ControlSurface surface='chrome' controlSize='chrome'>
        {children}
      </ControlSurface>
    </div>
  );
}

/**
 * Provides the accessible name for a drawer.
 *
 * @public
 * @example <caption>Name a drawer.</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { DrawerTitle } from '@taucad/ui/components/drawer';
 *
 * createElement(DrawerTitle, null, 'Project details');
 * ```
 */
function DrawerTitle({
  className,
  ...properties
}: React.ComponentProps<typeof DrawerPrimitive.Title>): React.JSX.Element {
  return (
    <DrawerPrimitive.Title
      data-slot='drawer-title'
      className={cn(headingVariants({ variant: 'item' }), 'text-foreground', className)}
      {...properties}
    />
  );
}

/**
 * Provides supporting text for a drawer.
 *
 * @public
 * @example <caption>Describe a drawer.</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { DrawerDescription } from '@taucad/ui/components/drawer';
 *
 * createElement(DrawerDescription, null, 'Inspect project metadata.');
 * ```
 */
function DrawerDescription({
  className,
  ...properties
}: React.ComponentProps<typeof DrawerPrimitive.Description>): React.JSX.Element {
  return (
    <DrawerPrimitive.Description
      data-slot='drawer-description'
      className={cn('text-sm text-muted-foreground', className)}
      {...properties}
    />
  );
}

/**
 * The list every phone drawer of rows draws its rows in, so they all share one look: a hairline between rows, from
 * where a row's text starts to its inline padding (`drawer-row-dividers`). A responsive combobox's options and a
 * responsive menu's items use it; mark each row with {@link drawerRowAttributes}. Desktop popovers and menus never
 * render it, so they keep their own style.
 *
 * @public
 * @example <caption>List two rows in a drawer.</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { DrawerList, drawerRowAttributes } from '@taucad/ui/components/drawer';
 *
 * createElement(
 *   DrawerList,
 *   null,
 *   createElement('button', { ...drawerRowAttributes, className: 'relative' }, 'Rename'),
 *   createElement('button', { ...drawerRowAttributes, className: 'relative' }, 'Delete'),
 * );
 * ```
 */
function DrawerList({ className, children, ...properties }: React.ComponentProps<'div'>): React.JSX.Element {
  return (
    <div
      data-slot='drawer-list'
      data-density='sheet'
      className={cn(
        'drawer-row-dividers',
        /* A list of rows in a drawer is the sheet tier (Rule 13; OP37): its rows take the row text. */
        '[&_:is([data-slot=command-item],[data-drawer-row])]:text-(length:--text-row) [&_:is([data-slot=command-item],[data-drawer-row])]:leading-(--text-row--line-height)',
        className,
      )}
      {...properties}
    >
      {/* A list of rows in a drawer is the sheet tier (Rule 13): its badges, fields and rows size to it (OP37, OP45). */}
      <DensityProvider density='sheet'>{children}</DensityProvider>
    </div>
  );
}

/**
 * Marks an element as a row of a {@link DrawerList}, so a row after it draws its divider. The row must be positioned
 * (`relative`); `--drawer-row-inset`, `--drawer-row-icon` and `--drawer-row-gap` set where the divider starts, or
 * `--drawer-row-text-start` pins it.
 *
 * @public
 * @example <caption>Mark a row.</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { drawerRowAttributes } from '@taucad/ui/components/drawer';
 *
 * createElement('button', { ...drawerRowAttributes, className: 'relative' }, 'Rename');
 * ```
 */
const drawerRowAttributes = { 'data-drawer-row': '' } as const;

/**
 * The shape of a drawer row, shared by every drawer of rows (a responsive menu, a chat switcher, a project sheet): a
 * full-width touch row with 1rem inline padding, a 1rem icon and a 0.75rem gap, so its icon lines up with the header's
 * title at 16px, its text at 44px, and its divider (see {@link DrawerList}) starts under that text.
 *
 * @public
 * @example <caption>Shape a drawer row.</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { drawerRowAttributes, drawerRowClass } from '@taucad/ui/components/drawer';
 *
 * createElement('button', { ...drawerRowAttributes, className: `relative flex ${drawerRowClass}` }, 'Rename');
 * ```
 */
const drawerRowClass =
  'min-h-touch-row w-full shrink-0 gap-3 rounded-none px-4 text-left text-(length:--text-row) leading-(--text-row--line-height) [--drawer-row-gap:0.75rem] [--drawer-row-icon:1rem] [--drawer-row-inset:1rem] [&_svg:not([class*=size-])]:size-4';

/**
 * The list item around a {@link drawerRowClass} button, when the item, not the button, is the marked row: it is
 * positioned and carries the row's geometry, so its divider and highlight land where the button's icon and text do.
 *
 * @public
 * @example <caption>Mark a list item that wraps a row button.</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { drawerListItemClass, drawerRowAttributes } from '@taucad/ui/components/drawer';
 *
 * createElement('li', { ...drawerRowAttributes, className: drawerListItemClass });
 * ```
 */
const drawerListItemClass = 'relative [--drawer-row-gap:0.75rem] [--drawer-row-icon:1rem] [--drawer-row-inset:1rem]';

/**
 * A drawer hairline. `header` sits under a {@link DrawerBar} across the drawer's full width, edge to edge, as an iOS
 * navigation bar's hairline does; `group` parts groups of {@link drawerRowClass} rows, from the rows' text to their
 * right inset.
 *
 * @public
 * @example <caption>Divide a drawer's header from its rows.</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { DrawerDivider } from '@taucad/ui/components/drawer';
 *
 * createElement(DrawerDivider, { variant: 'header' });
 * ```
 */
function DrawerDivider({
  variant = 'header',
  className,
  ...properties
}: React.ComponentProps<'div'> & { readonly variant?: 'header' | 'group' }): React.JSX.Element {
  return (
    <div
      aria-hidden
      data-slot='drawer-divider'
      className={cn('h-px shrink-0 bg-border', variant === 'group' && 'my-1 mr-4 ml-11', className)}
      {...properties}
    />
  );
}

/**
 * The card of a {@link DrawerGroup} without its dividers, for rows that draw their own (a {@link DrawerList}'s rows, as
 * a responsive menu's cards do): the card fill on the drawer's ground, 16px from its sides, a `--control-edge` border
 * where the fill cannot carry its edge.
 *
 * @public
 * @example <caption>Draw a card around a drawer list's rows.</caption>
 * ```typescript
 * import { drawerGroupCardClass } from '@taucad/ui/components/drawer';
 *
 * const className = drawerGroupCardClass;
 * ```
 */
const drawerGroupCardClass =
  'mx-4 shrink-0 overflow-hidden rounded-xl bg-(--drawer-card) edge-needed:border edge-needed:border-(--control-edge)';

/**
 * A rounded group card of rows in a drawer (Mobile UI Policy, Rule 5): the card fill (`--drawer-card`) on the drawer's
 * darker ground (`--drawer-ground`), 16px from the drawer's sides and from the next card. A hairline parts each row
 * marked with {@link drawerRowAttributes} from the one before it, from the row's text (past a 20px leading icon and its
 * gap) to the card's trailing content edge. Where the card's fill cannot carry its edge (the Black and High contrast
 * themes, `prefers-contrast: more`, forced colours) it keeps a `--control-edge` border.
 *
 * @public
 * @example <caption>Group two rows in a card.</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { DrawerGroup, drawerRowAttributes } from '@taucad/ui/components/drawer';
 *
 * createElement(
 *   DrawerGroup,
 *   null,
 *   createElement('button', drawerRowAttributes, 'Rename'),
 *   createElement('button', drawerRowAttributes, 'Duplicate'),
 * );
 * ```
 */
function DrawerGroup({ className, ...properties }: React.ComponentProps<'div'>): React.JSX.Element {
  return (
    <div
      data-slot='drawer-group'
      className={cn(
        'drawer-group-dividers',
        drawerGroupCardClass,
        '[[data-slot=drawer-group]+&]:mt-4',
        '[--drawer-group-gap:0.75rem] [--drawer-group-icon:1.25rem] [--drawer-group-inset:1rem]',
        className,
      )}
      {...properties}
    />
  );
}

/**
 * The optional muted label above a {@link DrawerGroup}, lined up with its rows' text.
 *
 * @public
 * @example <caption>Label a group of rows.</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { DrawerGroupLabel } from '@taucad/ui/components/drawer';
 *
 * createElement(DrawerGroupLabel, null, 'Effort');
 * ```
 */
function DrawerGroupLabel({ className, ...properties }: React.ComponentProps<'div'>): React.JSX.Element {
  return (
    <div
      data-slot='drawer-group-label'
      className={cn('mx-4 mt-4 mb-2 px-4 text-sm font-medium text-muted-foreground first:mt-0', className)}
      {...properties}
    />
  );
}

/**
 * Properties of {@link DrawerCheckboxRow}.
 *
 * @public
 */
type DrawerCheckboxRowProperties = Omit<React.ComponentProps<'label'>, 'children' | 'onChange'> & {
  /** The title: it names the checkbox. */
  readonly children: React.ReactNode;
  /** A muted line under the title, which describes the checkbox. */
  readonly description?: React.ReactNode;
  readonly isChecked: boolean;
  readonly onIsCheckedChange?: (isChecked: boolean) => void;
  readonly isDisabled?: boolean;
};

/**
 * A row of a {@link DrawerGroup} card that turns one option on or off with a checkbox (Mobile UI Policy, Rules 1 and
 * 5): the checkbox leads, in the row's icon slot, and the title and description follow it as every drawer row's text
 * does, so the card's divider starts where the title starts. The whole row is the checkbox's label, so a tap anywhere
 * on it toggles; the checkbox keeps its own focus, Space toggles it, and the row lights while pressed or while the
 * checkbox has keyboard focus, as a drawer row does.
 *
 * @param properties - The checked state, its change handler, the title, an optional description and the label's own
 *   properties.
 * @returns A label that holds the checkbox, its title and its description.
 *
 * @public
 * @example <caption>A destination choice in a drawer card.</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { DrawerCheckboxRow, DrawerGroup } from '@taucad/ui/components/drawer';
 *
 * createElement(DrawerGroup, null, createElement(DrawerCheckboxRow, { isChecked: true }, 'Download to disk'));
 * ```
 */
function DrawerCheckboxRow({
  children,
  description,
  isChecked,
  onIsCheckedChange,
  isDisabled = false,
  className,
  ...properties
}: DrawerCheckboxRowProperties): React.JSX.Element {
  const id = React.useId();
  const isDescribed = description !== undefined && description !== null && description !== false;
  return (
    <label
      {...drawerRowAttributes}
      data-slot='drawer-checkbox-row'
      data-disabled={isDisabled ? '' : undefined}
      className={cn(
        'relative flex items-center outline-hidden select-none',
        drawerRowClass,
        isDescribed && 'py-2.5',
        isDisabled ? 'cursor-not-allowed text-muted-foreground' : 'cursor-action',
        className,
      )}
      {...properties}
    >
      <RowLabel
        icon={
          <Checkbox
            checked={isChecked}
            disabled={isDisabled}
            aria-labelledby={`${id}-title`}
            {...(isDescribed ? { 'aria-describedby': `${id}-description` } : {})}
            onCheckedChange={(checked) => {
              onIsCheckedChange?.(checked === true);
            }}
          />
        }
        description={isDescribed ? description : undefined}
        titleId={`${id}-title`}
        descriptionId={`${id}-description`}
        className='flex-1'
      >
        {children}
      </RowLabel>
    </label>
  );
}

/** The elements a pushed page's opening focus can land on, in document order. */
const pushPageFocusSelector =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/*
 * A header button keeps its own Enter: the page's body may be a list whose Enter chooses its highlighted row.
 */
const keepHeaderEnter = (event: React.KeyboardEvent<HTMLButtonElement>): void => {
  if (event.key === 'Enter') {
    event.stopPropagation();
  }
};

/**
 * Properties of {@link DrawerPushPage}.
 *
 * @public
 */
type DrawerPushPageProperties = Omit<React.ComponentProps<'section'>, 'title'> & {
  /** The page's heading, centred in its header, and its accessible name. */
  readonly title: string;
  /**
   * What the header draws in the title's place, such as the title with its status (a progress glyph and a count);
   * `title` stays the page's accessible name. Only the page's own header shows it.
   */
  readonly heading?: React.ReactNode;
  /** Step back: close the page, or first step back a view inside it. */
  readonly onBack: () => void;
  /** The Back control's accessible name. */
  readonly backLabel?: string;
  /** The header's end control (a reset, ⋯); the host's Close by default where it offers one (Settings). */
  readonly end?: React.ReactNode;
  /**
   * A header of the page's own in place of Back, title and end, such as a picker's search header (OP91); `false` when
   * the body draws it (a list whose header holds its own search field).
   */
  readonly header?: React.ReactNode;
  /**
   * Take an Escape pressed while the page is on top. Steps back by default.
   *
   * @returns Whether the page used it.
   */
  readonly onEscape?: () => boolean;
  /** Where focus lands when the page opens; the page's first tab stop by default, else the page itself. */
  readonly initialFocus?: (page: HTMLElement) => HTMLElement | undefined;
  /**
   * The control that opened the page, which takes focus back when it closes: a picker's or menu's trigger. Read at the
   * close. By default, what held focus as the page opened, which a tap does not always give: iOS Safari focuses no
   * button it taps.
   */
  readonly returnFocus?: () => HTMLElement | undefined;
  /**
   * Called after the page closes, before focus returns to what opened it.
   *
   * @returns Whether the caller moved focus itself.
   */
  readonly onClosed?: () => boolean;
};

/**
 * A page pushed over its host's content (OP19, OP93): the drawer a responsive picker or menu opens in, or the Settings
 * page. It slides in from the inline end in the same surface, with a chrome Back at its header's start and its title
 * centred, and keeps the surface's height; under reduced motion it cross-fades, with no slide. Pages stack to any
 * depth: one opened from a page pushes on top, and only the top page shows. Focus moves into the page on open and
 * returns to what opened it on close. Outside a push host it renders nothing; use {@link usePushPageHost} to choose
 * another form there.
 *
 * @param props - The title, the step back and the body.
 * @returns The page, portalled into its host.
 *
 * @public
 * @example <caption>Push a page from a row inside a drawer.</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { DrawerPushPage } from '@taucad/ui/components/drawer';
 *
 * createElement(DrawerPushPage, { title: 'Unit', onBack: () => undefined }, 'Millimetres');
 * ```
 */
function DrawerPushPage({
  title,
  heading,
  onBack,
  backLabel = 'Back',
  end,
  header,
  onEscape,
  initialFocus,
  returnFocus,
  onClosed,
  className,
  children,
  ...properties
}: DrawerPushPageProperties): React.JSX.Element | undefined {
  const host = usePushPageHost();
  const isGrabStrip = React.useContext(PushPageStripContext);
  const id = React.useId();
  const titleId = `${id}-title`;
  const pageReference = React.useRef<HTMLElement>(null);
  const handlers = React.useRef({ onBack, onEscape, onClosed, initialFocus, returnFocus });
  handlers.current = { onBack, onEscape, onClosed, initialFocus, returnFocus };
  const { open: openPage, remove: removePage } = host ?? {};
  const isTop = host?.pages.at(-1) === id;
  const hasEntered = host?.pages.includes(id) ?? false;

  React.useLayoutEffect(() => {
    if (openPage === undefined || removePage === undefined) {
      return undefined;
    }
    /* What opened the page takes focus back when it closes (Close, Back, Escape, a choice), unless focus has moved on
       outside the host. */
    const { activeElement } = document;
    const focusedAtOpen = activeElement instanceof HTMLElement ? activeElement : undefined;
    openPage({
      key: id,
      onEscape() {
        const { onEscape: escape, onBack: back } = handlers.current;
        if (escape) {
          return escape();
        }
        back();
        return true;
      },
    });
    return () => {
      removePage(id, () => {
        if (handlers.current.onClosed?.() === true) {
          return;
        }
        const origin = handlers.current.returnFocus?.() ?? focusedAtOpen;
        const focused = document.activeElement;
        /* Lost: on nothing, or on a container around the opener (a dialog's focus trap takes it when the page goes). */
        const isFocusLost =
          focused === null || !focused.isConnected || (origin !== undefined && focused.contains(origin));
        if (isFocusLost && origin?.isConnected) {
          origin.focus({ preventScroll: true });
        }
      });
    };
  }, [id, openPage, removePage]);

  /* Focus moves into the page once it shows: the body's first stop, not the header's Back. */
  React.useEffect(() => {
    const page = pageReference.current;
    if (!hasEntered || !page) {
      return;
    }
    const body = page.querySelector<HTMLElement>('[data-slot=push-page-body]');
    const target =
      handlers.current.initialFocus?.(page) ?? body?.querySelector<HTMLElement>(pushPageFocusSelector) ?? page;
    target.focus({ preventScroll: true });
  }, [hasEntered]);

  /* Back on top after the page above it closes: the mirror of its push, from the inline start. */
  const wasCovered = React.useRef(false);
  React.useEffect(() => {
    const page = pageReference.current;
    if (!hasEntered || !page) {
      return;
    }
    if (!isTop) {
      wasCovered.current = true;
      return;
    }
    if (wasCovered.current) {
      wasCovered.current = false;
      const isReduced = globalThis.matchMedia('(prefers-reduced-motion: reduce)').matches;
      if (typeof page.animate === 'function') {
        /* Under reduced motion the page cross-fades back, with no slide (OP19). */
        page.animate(
          isReduced
            ? [{ opacity: 0 }, { opacity: 1 }]
            : [
                { opacity: 0, transform: 'translateX(-0.5rem)' },
                { opacity: 1, transform: 'none' },
              ],
          {
            duration: 150,
            easing: isReduced ? 'linear' : 'ease-out',
          },
        );
      }
    }
  }, [hasEntered, isTop]);

  if (host?.layer === undefined) {
    return undefined;
  }
  const { close } = host;
  const endControl =
    end ??
    (close ? (
      <DrawerAction type='button' aria-label='Close' onKeyDown={keepHeaderEnter} onClick={close}>
        <CloseIcon aria-hidden className='size-5' strokeWidth={1.5} />
      </DrawerAction>
    ) : (
      <span aria-hidden className='size-11' />
    ));
  return createPortal(
    <section
      ref={pageReference}
      data-slot='push-page'
      {...(heading === undefined ? { 'aria-labelledby': titleId } : { 'aria-label': title })}
      tabIndex={-1}
      hidden={!isTop}
      className={cn(
        /* A page is the ground: a list shared with a popover (a command) paints no surface of its own here, so its
           rows' cards sit on the ground as a drawer's do (Rule 5). */
        'flex min-h-0 flex-1 flex-col bg-(--drawer-ground) outline-none [&_[data-slot=command]]:bg-transparent',
        viewStackEnterClass('forward'),
        className,
      )}
      {...properties}
    >
      <DrawerBarStripContext.Provider value={isGrabStrip}>
        {header ?? (
          <>
            <DrawerBar
              data-slot='push-page-header'
              className='sticky top-[var(--drawer-handle-height,0px)] z-3 bg-(--drawer-ground)'
              start={
                <DrawerAction type='button' aria-label={backLabel} onKeyDown={keepHeaderEnter} onClick={onBack}>
                  <ChevronLeft aria-hidden className='size-6 -translate-x-[0.5px]' strokeWidth={1.25} />
                </DrawerAction>
              }
              end={endControl}
            >
              <h2 id={titleId} className={cn(drawerBarTitleClass, 'text-center')}>
                {heading ?? title}
              </h2>
            </DrawerBar>
            <DrawerDivider />
          </>
        )}
        {header === undefined ? null : (
          <h2 id={titleId} className='sr-only'>
            {title}
          </h2>
        )}
        <div data-slot='push-page-body' className='flex min-h-0 flex-1 flex-col'>
          {children}
        </div>
      </DrawerBarStripContext.Provider>
    </section>,
    host.layer,
  );
}

export {
  drawerActionClass,
  drawerBarTitleClass,
  DrawerGrabStrip,
  DrawerAction,
  DrawerBar,
  DrawerCheckboxRow,
  Drawer,
  DrawerNestedRoot,
  DrawerPushPage,
  DrawerPortal,
  DrawerOverlay,
  DrawerTrigger,
  DrawerClose,
  DrawerHandle,
  DrawerContent,
  DrawerHeader,
  DrawerFooter,
  DrawerTitle,
  DrawerDescription,
  DrawerList,
  DrawerDivider,
  DrawerGroup,
  DrawerGroupLabel,
  drawerGroupCardClass,
  DrawerPinnedBottom,
  drawerListItemClass,
  drawerRowAttributes,
  drawerRowClass,
  useIsInsideDrawer,
};
export type { DrawerCheckboxRowProperties, DrawerFit, DrawerPlacement, DrawerPushPageProperties, DrawerReach };
