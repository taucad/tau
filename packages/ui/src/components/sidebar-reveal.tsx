import * as React from 'react';
import { createPortal } from 'react-dom';
import { cn } from '#utils/cn.js';
import { useHasHydrated, useOverlayContainer } from '#hooks/responsive-surface.js';

/*
 * The phone sidebar as a push-reveal (Mobile UI Policy Rule 11, OP70 with OP80): the sidebar is a still panel under the
 * page, and the page slides toward the inline end with one `transform`, keeping a strip of 18% of the width that is one
 * "Close sidebar" button.
 *
 * One moving part, by construction. The element that slides is the sidebar provider's wrapper: the whole page, its
 * chrome, and the page's own overlay root (`pageOverlayContext`), where every surface opened from the page mounts (the
 * docked chat drawer, its menus and sheets). Nothing else moves: the panel is not clipped or translated, it lies under
 * the wrapper (the wrapper is `z-[1]`, the panel `z-0`) and the page uncovers it; the strip is a still, transparent
 * target over the part of the viewport the open page keeps. A second animated edge (the panel's clip, a shadow, a
 * drawer left behind in the overlay root) cannot fall out of step with the page, because there is none.
 *
 * A scrim over the sidebar fades with the slide, 0.4 × (1 − progress); it has no edge, so it cannot read as a second
 * sliding part. The motion is the drawer's (OP62's curve, 0.5 s); reduced motion jumps. A drag on the strip, or from
 * the page's inline-start edge while closed, follows the pointer and settles by velocity, then position.
 */

/** How far the page slides: the sidebar layer's width. The strip left visible is the rest (18%, OP70 values). */
const revealDistance = '82vw';
/** The scrim's darkest opacity, over a sidebar that is nearly closed (Claude screens 55–56). */
const revealScrimOpacity = 0.4;
/** The pointer travel that turns a press into a drag. */
const dragThreshold = 8;
/** The page's inline-start band in which a drag opens the sidebar. */
const edgeZone = 16;
/** What Tab can reach inside the layer. */
const tabbableSelector =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
/** Pixels per ms: a release faster than this decides by its direction alone. */
const flickVelocity = 0.5;

/**
 * The classes that make the sidebar provider's wrapper the one sliding page at phone width (`data-sidebar-reveal`).
 * It is a viewport-sized box at the origin, so while its transform makes it the containing block of the fixed surfaces
 * inside it (the page's overlay root) they keep their geometry. It is opaque and above the panel (`z-[1]`), so the
 * panel shows only where the page has moved off it, and it carries the page's soft leading-edge shadow. Only the open
 * state has a transform.
 */
const revealPageClass = cn(
  'data-[sidebar-reveal]:relative data-[sidebar-reveal]:z-[1] data-[sidebar-reveal]:bg-background',
  'data-[sidebar-reveal]:shadow-[0_0_28px_rgb(0_0_0/0.1)]',
  'data-[sidebar-reveal]:transition-transform data-[sidebar-reveal]:duration-500 data-[sidebar-reveal]:ease-[cubic-bezier(0.32,0.72,0,1)] motion-reduce:transition-none',
  'data-[sidebar-reveal=open]:[transform:translate3d(var(--sidebar-reveal-distance),0,0)]',
);

/** The motion every moving part of the layer shares, off while a drag writes the frames. */
const revealMotion =
  'duration-500 ease-[cubic-bezier(0.32,0.72,0,1)] motion-reduce:transition-none group-data-[dragging]/sidebar-reveal:transition-none';

/** The drag's parts: the sliding page (the provider's wrapper) and the sidebar layer, whose scrim fades. */
type RevealParts = {
  page: HTMLElement | undefined;
  layer: HTMLElement | undefined;
};

type SidebarRevealValue = {
  /** Registers the sliding page: the provider's wrapper. */
  readonly setPage: React.RefCallback<HTMLElement>;
  /** Registers the sidebar layer. */
  readonly setLayer: React.RefCallback<HTMLElement>;
  /** Starts a drag from the strip (`open`) or from the page's edge (`closed`). */
  readonly startDrag: (event: PointerEvent | React.PointerEvent, from: 'open' | 'closed') => void;
  /** Whether the last pointer press on the strip was a drag, so its click does not close the sidebar again. */
  readonly takeDragClick: () => boolean;
};

/**
 * The push-reveal's drag and its parts, owned by the sidebar provider so the page and the layer share one drag.
 *
 * @param setOpen - Sets the phone sidebar's open state.
 * @returns The registration callbacks and the drag.
 */
function useSidebarRevealController(setOpen: (open: boolean) => void): SidebarRevealValue {
  const parts = React.useRef<RevealParts>({ page: undefined, layer: undefined });
  const wasDrag = React.useRef(false);

  const setPage = React.useCallback<React.RefCallback<HTMLElement>>((element) => {
    parts.current.page = element ?? undefined;
  }, []);
  const setLayer = React.useCallback<React.RefCallback<HTMLElement>>((element) => {
    parts.current.layer = element ?? undefined;
  }, []);
  const takeDragClick = React.useCallback(() => {
    const value = wasDrag.current;
    wasDrag.current = false;
    return value;
  }, []);

  const startDrag = React.useCallback(
    (event: PointerEvent | React.PointerEvent, from: 'open' | 'closed') => {
      const { page, layer } = parts.current;
      const panel = layer?.querySelector<HTMLElement>('[data-slot=sidebar-panel]');
      const scrim = layer?.querySelector<HTMLElement>('[data-slot=sidebar-scrim]');
      if (!page || !layer || !panel || !scrim || event.button !== 0) {
        return;
      }
      /* An edge drag opens the sidebar from the page only (its overlays included), never from a surface over it. */
      if (from === 'closed' && !(event.target instanceof Node && page.contains(event.target))) {
        return;
      }
      wasDrag.current = false;
      const view = layer.ownerDocument;
      const distance = panel.getBoundingClientRect().width;
      const startX = event.clientX;
      const startY = event.clientY;
      const origin = from === 'open' ? 1 : 0;
      const startState = from === 'open' ? 'open' : 'closed';
      let isDragging = false;
      let progress = origin;
      let last = { x: startX, t: event.timeStamp };
      let velocity = 0;

      /* The drag writes the one moving part, the page, and the scrim's fade; the panel never moves. */
      const apply = (value: number): void => {
        page.style.transition = 'none';
        page.style.transform = `translate3d(${String(value * distance)}px, 0, 0)`;
        scrim.style.opacity = String(revealScrimOpacity * (1 - value));
      };
      const clear = (): void => {
        page.style.transition = '';
        page.style.transform = '';
        scrim.style.opacity = '';
        delete layer.dataset['dragging'];
      };
      const move = (moved: PointerEvent): void => {
        const dx = moved.clientX - startX;
        if (!isDragging) {
          if (Math.abs(dx) < dragThreshold || Math.abs(dx) < Math.abs(moved.clientY - startY)) {
            return;
          }
          isDragging = true;
          layer.dataset['dragging'] = '';
        }
        progress = Math.min(1, Math.max(0, origin + dx / distance));
        if (moved.timeStamp > last.t) {
          velocity = (moved.clientX - last.x) / (moved.timeStamp - last.t);
        }
        last = { x: moved.clientX, t: moved.timeStamp };
        apply(progress);
      };
      const up = (): void => {
        view.removeEventListener('pointermove', move, true);
        view.removeEventListener('pointerup', up, true);
        view.removeEventListener('pointercancel', up, true);
        if (!isDragging) {
          return;
        }
        wasDrag.current = true;
        const isOpen = Math.abs(velocity) >= flickVelocity ? velocity > 0 : progress >= 0.5;
        /* The inline frames give way to the state's styles, whose transition runs on from where the pointer let go. */
        clear();
        /* An explicit close during the drag (Escape) wins: the release does not reopen what it closed. */
        if (layer.dataset['state'] !== startState) {
          return;
        }
        setOpen(isOpen);
      };
      view.addEventListener('pointermove', move, true);
      view.addEventListener('pointerup', up, true);
      view.addEventListener('pointercancel', up, true);
    },
    [setOpen],
  );

  return React.useMemo(
    () => ({ setPage, setLayer, startDrag, takeDragClick }),
    [setPage, setLayer, startDrag, takeDragClick],
  );
}

/**
 * Opens the sidebar by a drag from the page's inline-start edge while it is closed.
 *
 * @param reveal - The provider's reveal controller.
 * @param isEnabled - Whether the phone push-reveal is in use and closed.
 */
function useEdgeSwipe(reveal: SidebarRevealValue, isEnabled: boolean): void {
  React.useEffect(() => {
    if (!isEnabled) {
      return undefined;
    }
    const onPointerDown = (event: PointerEvent): void => {
      if (event.isPrimary && event.clientX < edgeZone) {
        reveal.startDrag(event, 'closed');
      }
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
    };
  }, [isEnabled, reveal]);
}

/**
 * Wraps Tab inside the open layer, as a dialog's focus scope does. The panel, focused on open, is a reverse boundary
 * too: Shift+Tab from it goes to the last control.
 *
 * @param event - The Tab key press.
 * @param layer - The open sidebar layer.
 */
function wrapTab(event: KeyboardEvent, layer: HTMLElement): void {
  const tabbable = [...layer.querySelectorAll<HTMLElement>(tabbableSelector)].filter(
    (element) => element.getClientRects().length > 0,
  );
  const first = tabbable[0];
  const last = tabbable.at(-1);
  if (!first || !last) {
    return;
  }
  const active = document.activeElement;
  const isOutside = !layer.contains(active);
  const isPanel = active instanceof HTMLElement && active.dataset['slot'] === 'sidebar-panel';
  if (event.shiftKey && (active === first || isOutside || isPanel)) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && (active === last || isOutside)) {
    event.preventDefault();
    first.focus();
  }
}

/**
 * The phone sidebar layer: the sidebar's still panel under the page with its scrim, and the still strip over the
 * page's visible edge. It is one modal region named "Sidebar": the page behind is inert while it is open. The layer's
 * own element has no box and no stacking context, so its panel can lie under the page and its strip over it.
 *
 * @param props - The open state, its setter, the reveal controller and the sidebar's content.
 * @returns The layer, portalled to the overlay root, or nothing on the server and until hydration has finished.
 */
function SidebarRevealLayer({
  isOpen,
  onOpenChange,
  reveal,
  side,
  children,
}: {
  readonly isOpen: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly reveal: SidebarRevealValue;
  readonly side: 'left' | 'right';
  readonly children: React.ReactNode;
}): React.ReactNode {
  const layer = React.useRef<HTMLDivElement>(null);
  const titleId = React.useId();
  const container = useOverlayContainer();
  const hasHydrated = useHasHydrated();
  const opener = React.useRef<HTMLElement | undefined>(undefined);
  /* Starts closed, so a layer that mounts open (the viewport narrowing below `md` with the sidebar open) takes focus. */
  const wasOpen = React.useRef(false);

  /* Focus moves into the sidebar on open and back to what opened it (the page's ☰) on close, unless something on the
     page has taken focus since (a link's route may focus its own field, such as a new chat's composer). */
  React.useEffect(() => {
    /* The layer mounts after hydration; a layer open in the first render takes focus then. */
    if (!hasHydrated || wasOpen.current === isOpen) {
      return;
    }
    wasOpen.current = isOpen;
    const element = layer.current;
    if (!element) {
      return;
    }
    if (isOpen) {
      opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
      element.querySelector<HTMLElement>('[data-slot=sidebar-panel]')?.focus({ preventScroll: true });
      return;
    }
    const focused = document.activeElement;
    const isFocusUnclaimed = !focused || focused === document.body || element.contains(focused);
    const target = opener.current?.isConnected
      ? opener.current
      : document.querySelector<HTMLElement>('[data-slot=sidebar-inset] [data-sidebar=trigger]');
    opener.current = undefined;
    if (isFocusUnclaimed) {
      target?.focus({ preventScroll: true });
    }
  }, [hasHydrated, isOpen]);

  /* Escape closes it, unless a surface opened from it (a menu drawer, the search sheet) owns the key. */
  React.useEffect(() => {
    if (!isOpen) {
      return undefined;
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      const target = event.target instanceof Node ? event.target : undefined;
      const isInside = target === undefined || target === document.body || layer.current?.contains(target) === true;
      if (event.key === 'Escape' && !event.defaultPrevented && isInside) {
        event.preventDefault();
        onOpenChange(false);
        return;
      }
      /* A modal region: Tab wraps inside it, as a dialog's focus scope does. */
      if (event.key === 'Tab' && !event.defaultPrevented && isInside && layer.current) {
        wrapTab(event, layer.current);
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [isOpen, onOpenChange]);

  const setLayer = React.useCallback<React.RefCallback<HTMLDivElement>>(
    (element) => {
      layer.current = element;
      reveal.setLayer(element);
    },
    [reveal],
  );

  if (!hasHydrated) {
    return undefined;
  }
  return createPortal(
    <div
      ref={setLayer}
      /* A dialog only while open: closed, it is no region at all, so `[role=dialog]` finds only open surfaces. */
      role={isOpen ? 'dialog' : undefined}
      aria-modal={isOpen ? 'true' : undefined}
      aria-labelledby={isOpen ? titleId : undefined}
      aria-hidden={isOpen ? undefined : true}
      inert={!isOpen}
      data-slot='sidebar'
      data-sidebar='sidebar'
      data-mobile='true'
      data-side={side}
      data-state={isOpen ? 'open' : 'closed'}
      // The sidebar's own shortcuts (toggle, search) still work inside it; other app shortcuts stay off (keyboard.tsx).
      data-shortcut-scope='sidebar'
      style={{ '--sidebar-reveal-distance': revealDistance } as React.CSSProperties}
      className={cn(
        'group/sidebar-reveal',
        /* Hidden once the close has played, shown at once on open or while a drag shows it. */
        'invisible transition-[visibility] delay-500 duration-0 data-[dragging]:visible data-[dragging]:delay-0 data-[state=open]:visible data-[state=open]:delay-0 motion-reduce:delay-0',
      )}
    >
      <div
        data-slot='sidebar-panel'
        tabIndex={-1}
        className={cn(
          /* Under the page (`z-0` below the wrapper's `z-[1]`) and still: the page's slide alone uncovers it. */
          'fixed inset-y-0 left-0 z-0 flex w-(--sidebar-reveal-distance) flex-col overflow-hidden bg-sidebar text-sidebar-foreground outline-none',
          /* OP71: the content edge the rows' icons, the section labels and the bottom bar share. */
          '[--sidebar-content-inset:calc(var(--spacing)*5.5)]',
        )}
      >
        {/* Named by a heading, as every other sheet is by its title: with the page behind hidden, assistive technology
            still finds a heading to navigate by (WCAG 2.4.1). */}
        <h2 id={titleId} className='sr-only'>
          Sidebar
        </h2>
        {children}
        <div
          aria-hidden
          data-slot='sidebar-scrim'
          className={cn(
            'pointer-events-none absolute inset-0 bg-black opacity-40 transition-opacity group-data-[state=open]/sidebar-reveal:opacity-0',
            revealMotion,
          )}
        />
      </div>
      {/* The open page's visible part: one still, transparent close target over it. The shadow is the page's own. */}
      <button
        type='button'
        aria-label='Close sidebar'
        data-slot='sidebar-strip'
        className={cn(
          /* `pan-y`: a horizontal drag stays the controller's, so the browser does not cancel it as a pan. */
          'fixed inset-y-0 right-0 z-50 w-[calc(100vw-var(--sidebar-reveal-distance))] cursor-default touch-pan-y outline-none focus-visible:focus-outline',
        )}
        onPointerDown={(event) => {
          reveal.startDrag(event, 'open');
        }}
        onClick={() => {
          if (!reveal.takeDragClick()) {
            onOpenChange(false);
          }
        }}
      />
    </div>,
    /* In the overlay root with every other overlay, not in <body> after it: overlays stack by the order they mount, so
       a sheet, drawer or menu opened from the sidebar (the phone search sheet) mounts after this layer and shows above
       it. In <body>, this layer came after the root and covered whatever opened from it at the same z-index. */
    container ?? document.body,
  );
}

export { revealDistance, revealPageClass, SidebarRevealLayer, useEdgeSwipe, useSidebarRevealController };
export type { SidebarRevealValue };
