import { useEmbeddedSurfaceContainer, useOverlayContainer } from '#hooks/responsive-surface.js';
import * as React from 'react';
import { createPortal } from 'react-dom';
import { DropdownMenu as DropdownMenuPrimitive, Slot as SlotPrimitive } from 'radix-ui';
import { CheckIcon, ChevronRightIcon, CircleIcon, MinusIcon } from 'lucide-react';
import { CloseIcon } from '#components/close-icon.js';
import { ComboBoxBackAction } from '#components/combobox-search.js';
import { cn } from '#utils/cn.js';
import {
  Drawer,
  DrawerAction,
  DrawerBar,
  DrawerClose,
  DrawerContent,
  DrawerList,
  DrawerNestedRoot,
  DrawerPushPage,
  DrawerTitle,
  DrawerTrigger,
  drawerBarTitleClass,
  DrawerDivider,
  drawerGroupCardClass,
  drawerRowAttributes,
  drawerRowClass,
  useIsInsideDrawer,
} from '#components/drawer.js';
import type { DrawerFit } from '#components/drawer.js';
import { useIsMobile } from '#hooks/use-mobile.js';
import { Switch, SwitchIndicator } from '#components/switch.js';
import { ToggleGroup, ToggleGroupItem } from '#components/toggle-group.js';
import {
  menuItemVariants,
  menuContentVariants,
  menuLabelVariants,
  menuSeparatorVariants,
  menuViewTriggerChevronClass,
  menuShortcutClass,
  menuSideAlignOffset,
  menuItemLayoutClass,
  menuItemIconClass,
  menuSwitchRowVariants,
  menuViewBackClass,
} from '#components/menu.variants.js';
import { SwitchRowLabel } from '#components/switch-row-label.js';
import {
  usePushPageHost,
  useViewStack,
  viewStackBackRowClass,
  viewStackEnterClass,
  ViewStackBackContent,
} from '#components/view-stack.js';
import type { ViewStack } from '#components/view-stack.js';
import { MenuBackdropContext, OverlayBackdrop, closeOnBackdrop } from '#components/overlay-backdrop.js';
import {
  dropdownMenuDrawerContext as DropdownMenuDrawerContext,
  useIsDropdownMenuDrawer,
} from '#hooks/dropdown-menu-drawer.js';
import { interactiveHostContext as InteractiveHostContext } from '#hooks/interactive-host.js';

/**
 * Owns the open state and focus lifecycle for a dropdown menu.
 *
 * @public
 * @example <caption>Open a dropdown menu by default.</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { DropdownMenu } from '@taucad/ui/components/dropdown-menu';
 *
 * createElement(DropdownMenu, { defaultOpen: true });
 * ```
 */
function DropdownMenu({
  isResponsive = true,
  ...properties
}: React.ComponentProps<typeof DropdownMenuPrimitive.Root> & {
  /**
   * Open the items in a bottom drawer on a phone, as `ComboBoxResponsive` does; wide screens keep the menu. On by
   * default (Mobile UI Policy, Rule 10): no menu opens as a popover under `md`. Every part has a drawer form: items,
   * checkbox, radio and switch items as touch rows, a submenu as a sub-view that replaces the items, as it does in the
   * menu, and labels, separators, groups and shortcuts as they are. Name the drawer with the content's `drawerTitle`;
   * `false` keeps the menu at every width, for a menu that is not a choice list (a context menu's own surface).
   */
  readonly isResponsive?: boolean;
}): React.JSX.Element {
  const isMobile = useIsMobile();
  return (
    // The trigger and every row are already controls, so a part that is a button elsewhere renders as content here.
    <InteractiveHostContext.Provider value>
      {/* Each menu owns its drawer's header: a menu nested in another's drawer never takes over the outer header. Its
          own drawer provides the header again (DropdownMenuDrawerContent). */}
      <DropdownMenuDrawerHeaderContext.Provider value={undefined}>
        {isResponsive && isMobile ? (
          <DropdownMenuDrawer {...properties} />
        ) : (
          // A menu inside a responsive menu's drawer is a menu again: its parts must not take the drawer's forms.
          <DropdownMenuDrawerContext.Provider value={undefined}>
            <DropdownMenuPopoverRoot {...properties} />
          </DropdownMenuDrawerContext.Provider>
        )}
      </DropdownMenuDrawerHeaderContext.Provider>
    </InteractiveHostContext.Provider>
  );
}

/**
 * A menu that opens as a popover. Unless the caller chooses `modal`, it is non-modal with a backdrop (R1): Radix's
 * modality writes to the document (a scroll-lock `<style>`, `pointer-events: none` on `<body>`, `aria-hidden` on every
 * other part of the page), and each write restyles the whole application. The backdrop under the content gives what
 * modality gave the pointer instead: an outside press only closes the menu, and focus returns to the trigger. The
 * keyboard is unchanged: the menu takes focus, Tab stays in it, Escape closes it and returns focus. A caller that passes
 * `modal` gets Radix's own behaviour for that value, without the backdrop.
 */
function DropdownMenuPopoverRoot({
  modal,
  open: openProperty,
  defaultOpen = false,
  onOpenChange,
  ...properties
}: React.ComponentProps<typeof DropdownMenuPrimitive.Root>): React.JSX.Element {
  const [uncontrolledOpen, setUncontrolledOpen] = React.useState(defaultOpen);
  const open = openProperty ?? uncontrolledOpen;
  const setOpen = React.useCallback(
    (next: boolean) => {
      if (openProperty === undefined) {
        setUncontrolledOpen(next);
      }
      onOpenChange?.(next);
    },
    [openProperty, onOpenChange],
  );
  const backdrop = React.useMemo(
    () =>
      modal === undefined
        ? {
            isOpen: open,
            close() {
              setOpen(false);
            },
          }
        : undefined,
    [modal, open, setOpen],
  );
  return (
    <MenuBackdropContext.Provider value={backdrop}>
      <DropdownMenuPrimitive.Root
        data-slot='dropdown-menu'
        {...properties}
        modal={modal ?? false}
        open={open}
        onOpenChange={setOpen}
      />
    </MenuBackdropContext.Provider>
  );
}

/**
 * Selects a drawer row as a menu item selects: `onSelect` gets a cancelable select event, and the drawer closes unless
 * it was prevented.
 */
function selectDrawerRow(onSelect: ((event: Event) => void) | undefined, close: () => void): void {
  const select = new Event('menu.itemSelect', { cancelable: true });
  onSelect?.(select);
  if (!select.defaultPrevented) {
    close();
  }
}

/* A checkbox or radio row in a drawer is an iOS grouped choice: its text starts where every row's does (past its icon,
   if it has one), and its check trails the row in the text colour, as a picker's does, so its dividers line up with the card's. The
   label is wrapped, so a leading icon is still the row's first part and a bare label never counts the check as one. */
const drawerChoiceLabelClass = 'flex min-w-0 flex-1 items-center gap-(--drawer-row-gap)';
const drawerChoiceCheckClass = 'pointer-events-none ml-auto size-5 shrink-0 stroke-[2.5] text-foreground';

/* A row that holds its own controls (a toggle group) and does nothing itself: it draws no highlight of its own, and
   pressing one of its controls keeps its dividers (`data-drawer-row-static`). */
const drawerStaticRowClass = 'relative [--drawer-row-highlight:transparent]';

/** Hands a node to a ref the caller passed, as React would: a callback ref is called, an object ref is set. */
function assignRef<T>(
  ref: React.Ref<T> | undefined,
  // oxlint-disable-next-line @typescript-eslint/no-restricted-types -- React hands a ref null when its node unmounts.
  value: T | null,
): void {
  if (typeof ref === 'function') {
    ref(value);
  } else if (ref) {
    ref.current = value;
  }
}

/** A responsive menu pushed as a page of the floating drawer or page it opens in (OP19): its open state. */
type DropdownMenuPageState = { readonly open: boolean; readonly setOpen: (open: boolean) => void };

const DropdownMenuPageContext = React.createContext<DropdownMenuPageState | undefined>(undefined);

/**
 * The first item a menu's opening focus lands on, so the keys reach the items at once. Never a tooltip's trigger: focus
 * opens its tooltip, which must wait for the person's own tap, hover or keyboard focus.
 */
const firstDrawerItemSelector =
  '[data-slot=dropdown-menu-drawer-items] :is(button, a[href]):not(:disabled, [aria-disabled=true], [tabindex="-1"], [data-tooltip-trigger])';

/**
 * A responsive menu on a phone: the same open state, held by a drawer. One opened from inside a floating drawer or the
 * Settings page pushes its items as a page there (OP19, OP93); one opened from any other drawer (a docked pane) stacks
 * its own drawer on it (R3-2).
 */
function DropdownMenuDrawer({
  open: openProperty,
  defaultOpen = false,
  onOpenChange,
  children,
}: React.ComponentProps<typeof DropdownMenuPrimitive.Root>): React.JSX.Element {
  const [uncontrolledOpen, setUncontrolledOpen] = React.useState(defaultOpen);
  const isInsideDrawer = useIsInsideDrawer();
  const triggerRef = React.useRef<HTMLElement | undefined>(undefined);
  const open = openProperty ?? uncontrolledOpen;
  const setOpen = React.useCallback(
    (next: boolean) => {
      if (openProperty === undefined) {
        setUncontrolledOpen(next);
      }
      onOpenChange?.(next);
    },
    [openProperty, onOpenChange],
  );
  const context = React.useMemo(
    () => ({
      close() {
        setOpen(false);
      },
      triggerRef,
    }),
    [setOpen],
  );
  const pushHost = usePushPageHost();
  const page = React.useMemo(() => ({ open, setOpen }), [open, setOpen]);
  if (pushHost !== undefined) {
    return (
      <DropdownMenuDrawerContext.Provider value={context}>
        <DropdownMenuPageContext.Provider value={page}>{children}</DropdownMenuPageContext.Provider>
      </DropdownMenuDrawerContext.Provider>
    );
  }
  const DrawerRoot = isInsideDrawer ? DrawerNestedRoot : Drawer;
  return (
    <DropdownMenuDrawerContext.Provider value={context}>
      <DrawerRoot open={open} onOpenChange={setOpen}>
        {children}
      </DrawerRoot>
    </DropdownMenuDrawerContext.Provider>
  );
}

/**
 * Portals dropdown-menu content into the application's overlay root.
 *
 * @public
 * @example <caption>Render content through a dropdown portal.</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { DropdownMenuPortal } from '@taucad/ui/components/dropdown-menu';
 *
 * createElement(DropdownMenuPortal, null, createElement('div'));
 * ```
 */
function DropdownMenuPortal({
  ...properties
}: React.ComponentProps<typeof DropdownMenuPrimitive.Portal>): React.JSX.Element {
  const drawer = React.useContext(DropdownMenuDrawerContext);
  if (drawer) {
    // A drawer's rows are already in its portal.
    return <DropdownMenuDrawerPortal>{properties.children}</DropdownMenuDrawerPortal>;
  }
  return <DropdownMenuPopoverPortal {...properties} />;
}

/**
 * A popover menu's portal: the overlay container unless the caller names one.
 *
 * @param properties - Radix portal properties.
 * @returns The Radix portal, mounted in the overlay container.
 */
function DropdownMenuPopoverPortal(
  properties: React.ComponentProps<typeof DropdownMenuPrimitive.Portal>,
): React.JSX.Element {
  const container = useOverlayContainer();
  return <DropdownMenuPrimitive.Portal data-slot='dropdown-menu-portal' container={container} {...properties} />;
}

/** A responsive menu's portal in its drawer: nothing of its own, since the drawer's rows are already portaled. */
function DropdownMenuDrawerPortal({ children }: { readonly children?: React.ReactNode }): React.JSX.Element {
  return <div className='contents'>{children}</div>;
}

/**
 * Opens the nearest dropdown menu when activated.
 *
 * @public
 * @example <caption>Render a dropdown trigger.</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { DropdownMenuTrigger } from '@taucad/ui/components/dropdown-menu';
 *
 * createElement(DropdownMenuTrigger, null, 'Options');
 * ```
 */
function DropdownMenuTrigger({
  className,
  ...properties
}: React.ComponentProps<typeof DropdownMenuPrimitive.Trigger>): React.JSX.Element {
  const drawer = React.useContext(DropdownMenuDrawerContext);
  const page = React.useContext(DropdownMenuPageContext);
  if (drawer && page) {
    const { ref, asChild, onClick, ...trigger } = properties;
    const Trigger = asChild ? SlotPrimitive.Slot : 'button';
    return (
      <Trigger
        // oxlint-disable-next-line @typescript-eslint/no-restricted-types -- React hands a ref null when its node unmounts.
        ref={(node: HTMLButtonElement | null) => {
          drawer.triggerRef.current = node ?? undefined;
          assignRef(ref, node);
        }}
        type={asChild ? undefined : 'button'}
        data-slot='dropdown-menu-trigger'
        aria-haspopup='dialog'
        aria-expanded={page.open}
        data-state={page.open ? 'open' : 'closed'}
        className={cn('outline-none focus-visible:focus-outline', className)}
        {...trigger}
        onClick={(event: React.MouseEvent<HTMLButtonElement>) => {
          onClick?.(event);
          if (!event.defaultPrevented) {
            page.setOpen(!page.open);
          }
        }}
      />
    );
  }
  if (drawer) {
    const { ref, ...trigger } = properties;
    return (
      <DrawerTrigger
        ref={(node) => {
          drawer.triggerRef.current = node ?? undefined;
          assignRef(ref, node);
        }}
        data-slot='dropdown-menu-trigger'
        className={cn('outline-none focus-visible:focus-outline', className)}
        {...trigger}
      />
    );
  }
  return (
    <DropdownMenuPrimitive.Trigger
      data-slot='dropdown-menu-trigger'
      className={cn('outline-none focus-visible:focus-outline', className)}
      {...properties}
    />
  );
}

type DropdownMenuViewState = {
  readonly stack: ViewStack<string>;
  /** Where sub-views render: inside the menu, after its own items, so they share one focus scope. */
  readonly host: HTMLElement | undefined;
  /** What the root view is called, for the Back row's accessible name. */
  readonly rootTitle: string;
};

const DropdownMenuViewContext = React.createContext<DropdownMenuViewState | undefined>(undefined);

/** The sub-view shown in a phone drawer, which its header names, with Back in place of Close (OP19, Rule 6). */
type DropdownMenuDrawerHeaderView = {
  readonly id: string;
  readonly title: string;
  readonly parentLabel: string;
  readonly back: () => void;
};

/** Lets the sub-view on top hand its title and Back to the drawer's header. */
const DropdownMenuDrawerHeaderContext = React.createContext<
  ((view: DropdownMenuDrawerHeaderView | undefined, id: string) => void) | undefined
>(undefined);

/**
 * The menu's view stack: the caller's items as the root view, hidden while a sub-view is open, and the host the
 * sub-views render into.
 */
function DropdownMenuViews({
  stack,
  rootTitle,
  children,
}: {
  readonly stack: ViewStack<string>;
  readonly rootTitle: string;
  readonly children: React.ReactNode;
}): React.JSX.Element {
  const [host, setHost] = React.useState<HTMLElement | undefined>(undefined);
  const views = React.useMemo(() => ({ stack, host, rootTitle }), [stack, host, rootTitle]);
  const drawer = React.useContext(DropdownMenuDrawerContext);
  return (
    <DropdownMenuViewContext.Provider value={views}>
      <div
        data-slot='dropdown-menu-root-view'
        hidden={stack.depth > 0}
        className={
          stack.depth > 0
            ? undefined
            : drawer
              ? /* A drawer's root view returns from the left on a step back, mirroring the push (OP19). */
                cn('flex flex-col gap-4', viewStackEnterClass(stack.direction === 'back' ? 'back' : 'none'))
              : 'contents'
        }
      >
        {drawer ? <DropdownMenuDrawerCards>{children}</DropdownMenuDrawerCards> : children}
      </div>
      <div
        ref={(node) => {
          setHost(node ?? undefined);
        }}
        data-slot='dropdown-menu-view-host'
        className='contents'
      />
    </DropdownMenuViewContext.Provider>
  );
}

/** Escape steps back one sub-view before it closes the menu. */
const stepBackOnEscape =
  (stack: ViewStack<string>, onEscapeKeyDown: ((event: KeyboardEvent) => void) | undefined) =>
  (event: KeyboardEvent): void => {
    if (stack.pop()) {
      event.preventDefault();
      return;
    }
    onEscapeKeyDown?.(event);
  };

/**
 * Renders the positioned surface for dropdown-menu items. A submenu inside it opens as a sub-view in the same surface.
 *
 * @public
 * @example <caption>Render dropdown content.</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { DropdownMenuContent } from '@taucad/ui/components/dropdown-menu';
 *
 * createElement(DropdownMenuContent, { side: 'bottom' });
 * ```
 */
function DropdownMenuContent({
  className,
  sideOffset = 4,
  side,
  alignOffset,
  onClick,
  drawerTitle = 'Options',
  drawerFit = 'snaps',
  drawerHeaderEnd,
  isPrerendered = false,
  children,
  onEscapeKeyDown,
  onInteractOutside,
  ...properties
}: React.ComponentProps<typeof DropdownMenuPrimitive.Content> & {
  /**
   * The heading of a responsive menu's drawer on a phone, which also names it. Every responsive menu should name it
   * after what it holds (`Help`, the row's name); `Options` is only the fallback.
   */
  readonly drawerTitle?: string;
  /**
   * How a responsive menu's drawer takes its height on a phone (`DrawerContent`'s `fit`). `snaps`, the default, opens
   * at 50% and reaches full when the items need it; `content` sizes the drawer to its items, capped at the screen, so a
   * menu whose last item must be tappable at open shows every item without a drag.
   */
  readonly drawerFit?: DrawerFit;
  /**
   * A control at the end of a phone drawer's header, such as a reset (OP17): Close moves to the start and the title is
   * centred between them (Rule 6). Wide screens never render it.
   */
  readonly drawerHeaderEnd?: React.ReactNode;
  /**
   * Keep the menu mounted after its first open, hidden while closed, with a fresh copy rendered at idle priority after
   * each close, so opening it again mounts nothing. Nothing renders before the first open, and every open still starts
   * at the root view. For a costly menu opened often; only a non-modal popover menu takes it (a phone drawer and a
   * `modal` menu ignore it).
   */
  readonly isPrerendered?: boolean;
}): React.JSX.Element | undefined {
  const backdrop = React.useContext(MenuBackdropContext);
  const drawer = React.useContext(DropdownMenuDrawerContext);
  const page = React.useContext(DropdownMenuPageContext);
  const stack = useViewStack<string>('root');
  if (drawer && page) {
    if (!page.open) {
      return undefined;
    }
    return (
      <DrawerPushPage
        data-slot='dropdown-menu-page'
        title={drawerTitle}
        onBack={() => {
          if (!stack.pop()) {
            drawer.close();
          }
        }}
        end={drawerHeaderEnd}
        initialFocus={(element) => element.querySelector<HTMLElement>(firstDrawerItemSelector) ?? undefined}
      >
        <DropdownMenuDrawerItems title={drawerTitle}>
          <DropdownMenuViews stack={stack} rootTitle={drawerTitle}>
            {children}
          </DropdownMenuViews>
        </DropdownMenuDrawerItems>
      </DrawerPushPage>
    );
  }
  if (drawer) {
    return (
      <DropdownMenuDrawerContent
        title={drawerTitle}
        fit={drawerFit}
        headerEnd={drawerHeaderEnd}
        triggerRef={drawer.triggerRef}
        onCloseAutoFocus={properties.onCloseAutoFocus}
        onEscapeKeyDown={stepBackOnEscape(stack, onEscapeKeyDown)}
      >
        <DropdownMenuViews stack={stack} rootTitle={drawerTitle}>
          {children}
        </DropdownMenuViews>
      </DropdownMenuDrawerContent>
    );
  }
  const surface = {
    ...properties,
    className,
    sideOffset,
    side,
    alignOffset,
    onClick,
    onEscapeKeyDown,
    onInteractOutside,
    rootTitle: drawerTitle,
    children,
  };
  if (isPrerendered && backdrop) {
    return <DropdownMenuPrerenderedSurface isOpen={backdrop.isOpen} {...surface} />;
  }
  return <DropdownMenuPopoverSurface hasBackdrop={backdrop?.isOpen === true} isPrerendered={false} {...surface} />;
}

/**
 * Which prerendered copy of a menu to show, for `DropdownMenuContent`'s `isPrerendered`: none before the first open,
 * then a copy key that advances on each close. A new key makes React render the next copy fresh while the menu is
 * hidden, at idle priority, so the next open reveals it without mounting anything.
 *
 * @internal
 * @param open - Whether the menu is open.
 * @returns The key of the copy to render, or `undefined` before the first open.
 */
function usePrerenderedCopy(open: boolean): number | undefined {
  const [state, setState] = React.useState<{ readonly open: boolean; readonly copy: number | undefined }>({
    open,
    copy: open ? 0 : undefined,
  });
  if (state.open !== open) {
    const copy = open ? (state.copy ?? 0) : state.copy === undefined ? undefined : state.copy + 1;
    setState({ open, copy });
    return copy;
  }
  return state.copy;
}

type DropdownMenuPopoverSurfaceProps = React.ComponentProps<typeof DropdownMenuPrimitive.Content> & {
  /** What the root view is called, for a sub-view's Back row. */
  readonly rootTitle: string;
};

/**
 * A popover menu kept mounted after its first open (`isPrerendered`). While closed it sits in a hidden Activity,
 * which disconnects its effects, so its dismissable layer, focus scope and positioning do nothing; the hide runs the
 * focus scope's cleanup, which returns focus to the trigger as an unmount does. Each close swaps in a fresh copy (a new
 * key), so every open starts at the root view with a new roving tab stop and new sub-view state.
 */
function DropdownMenuPrerenderedSurface({
  isOpen,
  ...surface
}: DropdownMenuPopoverSurfaceProps & { readonly isOpen: boolean }): React.JSX.Element | undefined {
  const copy = usePrerenderedCopy(isOpen);
  if (copy === undefined) {
    return undefined;
  }
  return (
    <React.Activity mode={isOpen ? 'visible' : 'hidden'}>
      {/* The backdrop and the content are one copy, the backdrop first: both are z-50, so it must sit under it. */}
      <React.Fragment key={copy}>
        <DropdownMenuPopoverSurface hasBackdrop isPrerendered {...surface} />
      </React.Fragment>
    </React.Activity>
  );
}

/** A popover menu's surface: its backdrop, if any, then its positioned content with the view stack. */
function DropdownMenuPopoverSurface({
  hasBackdrop,
  isPrerendered,
  rootTitle,
  className,
  sideOffset,
  side,
  alignOffset,
  onClick,
  children,
  onEscapeKeyDown,
  onInteractOutside,
  onCloseAutoFocus,
  ...properties
}: DropdownMenuPopoverSurfaceProps & {
  readonly hasBackdrop: boolean;
  readonly isPrerendered: boolean;
}): React.JSX.Element {
  const container = useOverlayContainer();
  const surfaceContainer = useEmbeddedSurfaceContainer();
  const backdrop = React.useContext(MenuBackdropContext);
  const stack = useViewStack<string>('root');
  const resolvedAlignOffset = alignOffset ?? (side === 'left' || side === 'right' ? menuSideAlignOffset : undefined);
  /* Radix's portal waits an effect to fall back to the body, and a hidden Activity runs none, so a prerendered copy
     names its container at once: the backdrop's, which mounts in the same commit, before it. */
  const portalContainer = isPrerendered && typeof document !== 'undefined' ? (container ?? document.body) : container;

  return (
    <>
      {/* Before the content's portal, which mounts a frame later (in the same commit, when prerendered), so the
          content paints above it. */}
      {hasBackdrop ? <OverlayBackdrop container={container} /> : undefined}
      <DropdownMenuPrimitive.Portal container={portalContainer} forceMount={isPrerendered || undefined}>
        <DropdownMenuPrimitive.Content
          collisionBoundary={surfaceContainer}
          data-slot='dropdown-menu-content'
          sideOffset={sideOffset}
          side={side}
          alignOffset={resolvedAlignOffset}
          className={cn(
            menuContentVariants(),
            'max-h-(--radix-dropdown-menu-content-available-height) origin-(--radix-dropdown-menu-content-transform-origin) overflow-x-hidden overflow-y-auto',
            className,
          )}
          {...properties}
          forceMount={isPrerendered || undefined}
          onCloseAutoFocus={(event: Event) => {
            /* The stack outlives the content: a sub-view left open by an outside press must not survive the close,
               since the next open's submenus take new ids and none would match it (an empty menu). */
            stack.reset();
            onCloseAutoFocus?.(event);
          }}
          onEscapeKeyDown={stepBackOnEscape(stack, onEscapeKeyDown)}
          onInteractOutside={closeOnBackdrop(backdrop, onInteractOutside)}
          onClick={(event: React.MouseEvent<HTMLDivElement>) => {
            // Prevent clicks inside portaled dropdown content from bubbling to
            // ancestor DrawerHandle elements, which would cycle snap points via
            // vaul's handleStartCycle.
            event.stopPropagation();
            onClick?.(event);
          }}
        >
          <DropdownMenuViews stack={stack} rootTitle={rootTitle}>
            {children}
          </DropdownMenuViews>
        </DropdownMenuPrimitive.Content>
      </DropdownMenuPrimitive.Portal>
    </>
  );
}

/**
 * A responsive menu's drawer: its title and a circular Close, then the items as touch rows.
 */
function DropdownMenuDrawerContent({
  title,
  headerEnd,
  triggerRef,
  children,
  onCloseAutoFocus,
  onEscapeKeyDown,
  fit,
}: Pick<React.ComponentProps<typeof DrawerContent>, 'children' | 'fit' | 'onCloseAutoFocus' | 'onEscapeKeyDown'> & {
  readonly title: string;
  readonly headerEnd?: React.ReactNode;
  readonly triggerRef: React.RefObject<HTMLElement | undefined>;
}): React.JSX.Element {
  const [view, setView] = React.useState<DropdownMenuDrawerHeaderView | undefined>(undefined);
  const setHeaderView = React.useCallback((next: DropdownMenuDrawerHeaderView | undefined, id: string) => {
    setView((current) => next ?? (current?.id === id ? undefined : current));
  }, []);
  const start = view ? (
    <ComboBoxBackAction label={`Back to ${view.parentLabel}`} onBack={view.back} />
  ) : (
    <DrawerClose asChild>
      <DrawerAction aria-label='Close'>
        <CloseIcon aria-hidden className='size-4' />
      </DrawerAction>
    </DrawerClose>
  );
  const shownTitle = view?.title ?? title;
  return (
    <DrawerContent
      aria-describedby={undefined}
      fit={fit}
      onCloseAutoFocus={(event) => {
        onCloseAutoFocus?.(event);
        if (!event.defaultPrevented) {
          // The drawer returns focus to its trigger itself.
          return;
        }
        /* A menu that keeps focus from returning (its item may open what takes focus next) leaves it on the page in a
           drawer, where nothing moves it: back to the trigger, unless something took it or the trigger is gone. */
        const focused = document.activeElement;
        const drawer = event.currentTarget instanceof HTMLElement ? event.currentTarget : undefined;
        const isFocusLost = !focused || focused === document.body || drawer?.contains(focused) === true;
        if (isFocusLost && triggerRef.current?.isConnected) {
          triggerRef.current.focus({ preventScroll: true });
        }
      }}
      onEscapeKeyDown={onEscapeKeyDown}
      onOpenAutoFocus={(event) => {
        // As a menu opens: focus on its first item that can take it, so the keys reach the items at once.
        event.preventDefault();
        const drawer = event.currentTarget instanceof HTMLElement ? event.currentTarget : undefined;
        const first = drawer?.querySelector<HTMLElement>(firstDrawerItemSelector);
        (first ?? drawer)?.focus({ preventScroll: true });
      }}
    >
      {/* Rule 6's sheet header: Close at the start, the title centred, the end control (or its room) at the end. */}
      {/* In a sub-view: Back at the start and the sub-view's title; the end control belongs to the root view. */}
      <DrawerBar start={start} end={(view ? undefined : headerEnd) ?? <span aria-hidden className='size-11' />}>
        <DrawerTitle className={cn(drawerBarTitleClass, 'text-center')}>{shownTitle}</DrawerTitle>
      </DrawerBar>
      <DrawerDivider />
      <DropdownMenuDrawerItems title={title}>
        <DropdownMenuDrawerHeaderContext.Provider value={setHeaderView}>
          {children}
        </DropdownMenuDrawerHeaderContext.Provider>
      </DropdownMenuDrawerItems>
    </DrawerContent>
  );
}

/**
 * A responsive menu's items in its drawer or page: a dialog's group of buttons. Checkbox, radio and switch rows use the
 * plain `checkbox`, `radio` and `switch` roles, since the `menuitem*` roles need a `menu` parent that a drawer does not
 * have.
 */
function DropdownMenuDrawerItems({
  title,
  children,
}: {
  readonly title: string;
  readonly children: React.ReactNode;
}): React.JSX.Element {
  return (
    <DrawerList
      role='group'
      aria-label={title}
      data-slot='dropdown-menu-drawer-items'
      data-drawer-scroll=''
      className='flex min-h-0 flex-col gap-4 overflow-y-auto pt-2 pb-4'
    >
      {children}
    </DrawerList>
  );
}

/**
 * A drawer card's rows: Rule 5's 20px leading icon, its divider starting past it (OP29). A row whose icon sits in a
 * leading label (a switch, a toggle group, a settings sub-view or number row) takes the same icon and gap, so every
 * row's text, and the divider under it, starts on one line.
 */
const drawerMenuCardRowsClass =
  'flex flex-col [&_[data-drawer-row]]:[--drawer-row-icon:1.25rem] [&_[data-drawer-row]>svg:first-child]:size-5 [&_[data-drawer-row]>span:first-child]:gap-[var(--drawer-row-gap,0.75rem)] [&_[data-drawer-row]>span:first-child>svg:first-child]:size-5';

/** One card of a menu's drawer: its optional label above it and its rows. */
type DrawerMenuSection = { label?: React.ReactNode; rows: React.ReactNode[]; group?: React.ReactNode };

/** A menu's children with its fragments opened, so a fragment's separators and labels part cards too. */
function flattenMenuChildren(children: React.ReactNode, keyPrefix = ''): React.ReactNode[] {
  return React.Children.toArray(children).flatMap((child) => {
    if (!React.isValidElement<{ children?: React.ReactNode }>(child)) {
      return [child];
    }
    const key = `${keyPrefix}${String(child.key)}`;
    /* A fragment's own children are keyed from `.0` again, so each takes its fragment's key as a prefix. */
    return child.type === React.Fragment
      ? flattenMenuChildren(child.props.children, `${key}/`)
      : [keyPrefix === '' ? child : React.cloneElement(child, { key })];
  });
}

/** A section's key: its label's, group's or first row's, else its place. */
const sectionKey = (section: DrawerMenuSection, index: number): string => {
  const first = section.label ?? section.group ?? section.rows[0];
  return React.isValidElement(first) && first.key !== null ? `section-${first.key}` : `section-index-${index}`;
};

/** Whether a child is one of the menu parts that ends a card. */
const isMenuPart = (child: React.ReactNode, part: React.ElementType): boolean =>
  React.isValidElement(child) && child.type === part;

/**
 * A menu's items as a phone drawer draws them (Rule 5, OP2): grouped cards on the drawer's ground, 16px apart, never a
 * separator between them. A separator ends a card, a label starts one above it, and a group or radio group draws its
 * own cards; every other child is a row of the current card.
 */
function DropdownMenuDrawerCards({ children }: { readonly children?: React.ReactNode }): React.JSX.Element {
  const sections: DrawerMenuSection[] = [];
  let current: DrawerMenuSection = { rows: [] };
  const close = (): void => {
    if (current.label !== undefined || current.rows.length > 0 || current.group !== undefined) {
      sections.push(current);
    }
    current = { rows: [] };
  };
  for (const child of flattenMenuChildren(children)) {
    if (isMenuPart(child, DropdownMenuSeparator)) {
      close();
    } else if (isMenuPart(child, DropdownMenuLabel)) {
      close();
      current.label = child;
    } else if (isMenuPart(child, DropdownMenuGroup) || isMenuPart(child, DropdownMenuRadioGroup)) {
      if (current.rows.length > 0 || current.group !== undefined) {
        close();
      }
      current.group = child;
      close();
    } else {
      if (current.group !== undefined) {
        close();
      }
      current.rows.push(child);
    }
  }
  close();
  return (
    <>
      {sections.map((section, index) => (
        /* A section is keyed by its first part, so a section that leaves the menu does not remount the ones after it
           (and an open sub-view in them); only a section with no keyed part falls back to its place. */
        <div key={sectionKey(section, index)} data-slot='dropdown-menu-drawer-section' className='flex flex-col'>
          {section.label}
          {section.group}
          {section.rows.length > 0 ? (
            <div data-slot='dropdown-menu-drawer-card' className={cn(drawerGroupCardClass, drawerMenuCardRowsClass)}>
              {section.rows}
            </div>
          ) : null}
        </div>
      ))}
    </>
  );
}

/**
 * Groups related dropdown-menu items.
 *
 * @public
 * @example <caption>Render a menu group.</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { DropdownMenuGroup } from '@taucad/ui/components/dropdown-menu';
 *
 * createElement(DropdownMenuGroup);
 * ```
 */
function DropdownMenuGroup({
  className,
  ...properties
}: React.ComponentProps<typeof DropdownMenuPrimitive.Group>): React.JSX.Element {
  const drawer = React.useContext(DropdownMenuDrawerContext);
  if (drawer) {
    const { asChild: _asChild, children, ...group } = properties;
    return (
      <div role='group' data-slot='dropdown-menu-group' className={cn('flex flex-col gap-4', className)} {...group}>
        <DropdownMenuDrawerCards>{children}</DropdownMenuDrawerCards>
      </div>
    );
  }
  return (
    <DropdownMenuPrimitive.Group
      data-slot='dropdown-menu-group'
      className={cn('flex flex-col gap-0.5', className)}
      {...properties}
    />
  );
}

/**
 * Represents one selectable dropdown-menu action.
 *
 * @public
 * @example <caption>Render a destructive menu item.</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { DropdownMenuItem } from '@taucad/ui/components/dropdown-menu';
 *
 * createElement(DropdownMenuItem, { variant: 'destructive' }, 'Delete');
 * ```
 */
function DropdownMenuItem({
  className,
  isInset,
  variant = 'default',
  ...properties
}: React.ComponentProps<typeof DropdownMenuPrimitive.Item> & {
  readonly isInset?: boolean;
  readonly variant?: 'default' | 'destructive';
}): React.JSX.Element {
  const drawer = React.useContext(DropdownMenuDrawerContext);
  if (drawer) {
    return (
      <DropdownMenuDrawerItem
        className={className}
        isInset={isInset}
        variant={variant}
        close={drawer.close}
        {...properties}
      />
    );
  }
  return (
    <DropdownMenuPrimitive.Item
      data-slot='dropdown-menu-item'
      data-inset={isInset}
      data-variant={variant}
      className={cn(menuItemVariants({ variant, inset: isInset }), className)}
      {...properties}
    />
  );
}

/**
 * A menu item as a drawer's touch row. It selects as a menu item does: `onSelect` runs after `onClick`, and the drawer
 * closes unless either prevented the default.
 */
function DropdownMenuDrawerItem({
  className,
  isInset,
  variant,
  close,
  asChild = false,
  disabled = false,
  onSelect,
  onClick,
  textValue: _textValue,
  ...properties
}: React.ComponentProps<typeof DropdownMenuPrimitive.Item> & {
  readonly isInset?: boolean;
  readonly variant: 'default' | 'destructive';
  readonly close: () => void;
}): React.JSX.Element {
  const Comp = asChild ? SlotPrimitive.Slot : 'button';
  return (
    <Comp
      data-slot='dropdown-menu-item'
      {...drawerRowAttributes}
      data-inset={isInset}
      data-variant={variant}
      data-disabled={disabled ? '' : undefined}
      type={asChild ? undefined : 'button'}
      disabled={asChild ? undefined : disabled}
      aria-disabled={disabled || undefined}
      className={cn(
        menuItemVariants({ variant, inset: isInset, highlight: 'focusVisible' }),
        drawerRowClass,
        className,
      )}
      {...(properties as React.ComponentProps<'button'>)}
      // A disabled link is out of the tab order, as a disabled button is.
      tabIndex={asChild && disabled ? -1 : properties.tabIndex}
      onClick={(event: React.MouseEvent<HTMLButtonElement>) => {
        if (disabled) {
          // A disabled button fires no click; a disabled link must not follow its href either.
          event.preventDefault();
          return;
        }
        // The caller's handler is typed for the menu's div item; in a drawer the row is a button (or its child).
        onClick?.(event as unknown as React.MouseEvent<HTMLDivElement>);
        if (event.defaultPrevented) {
          return;
        }
        selectDrawerRow(onSelect, close);
      }}
    />
  );
}

/**
 * Represents a checkable dropdown-menu option.
 *
 * @public
 * @example <caption>Render a checked menu option.</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { DropdownMenuCheckboxItem } from '@taucad/ui/components/dropdown-menu';
 *
 * createElement(DropdownMenuCheckboxItem, { checked: true }, 'Grid');
 * ```
 */
function DropdownMenuCheckboxItem({
  className,
  children,
  checked,
  indicator = 'leading',
  ...properties
}: React.ComponentProps<typeof DropdownMenuPrimitive.CheckboxItem> & {
  /**
   * Where a menu draws the check: `leading` reserves an inset column before the label, which plain rows line up with
   * through `isInset`; `trailing` draws it at the row's end, as a drawer always does, so the row starts flush with
   * plain rows beside it. A drawer ignores it.
   */
  readonly indicator?: 'leading' | 'trailing';
}): React.JSX.Element {
  const drawer = React.useContext(DropdownMenuDrawerContext);
  if (drawer) {
    return (
      <DropdownMenuDrawerCheckboxItem className={className} checked={checked} close={drawer.close} {...properties}>
        {children}
      </DropdownMenuDrawerCheckboxItem>
    );
  }
  if (indicator === 'trailing') {
    return (
      <DropdownMenuPrimitive.CheckboxItem
        data-slot='dropdown-menu-checkbox-item'
        className={cn(menuItemVariants({}), className)}
        checked={checked}
        {...properties}
      >
        {children}
        <DropdownMenuPrimitive.ItemIndicator className='pointer-events-none ml-auto flex items-center'>
          <CheckIcon className='size-4' />
        </DropdownMenuPrimitive.ItemIndicator>
      </DropdownMenuPrimitive.CheckboxItem>
    );
  }
  return (
    <DropdownMenuPrimitive.CheckboxItem
      data-slot='dropdown-menu-checkbox-item'
      className={cn(menuItemVariants({ inset: true }), 'pr-2', className)}
      checked={checked}
      {...properties}
    >
      <span className='pointer-events-none absolute left-2 flex size-3.5 items-center justify-center'>
        <DropdownMenuPrimitive.ItemIndicator>
          <CheckIcon className='size-4' />
        </DropdownMenuPrimitive.ItemIndicator>
      </span>
      {children}
    </DropdownMenuPrimitive.CheckboxItem>
  );
}

/**
 * A checkbox item as a drawer's touch row (`checkbox`): choosing it toggles it, as a menu's does, then closes
 * the drawer unless `onSelect` prevented that.
 */
function DropdownMenuDrawerCheckboxItem({
  className,
  children,
  checked = false,
  onCheckedChange,
  onSelect,
  onClick,
  disabled = false,
  close,
  asChild: _asChild,
  textValue: _textValue,
  ...properties
}: React.ComponentProps<typeof DropdownMenuPrimitive.CheckboxItem> & {
  readonly close: () => void;
}): React.JSX.Element {
  const isIndeterminate = checked === 'indeterminate';
  return (
    <button
      type='button'
      role='checkbox'
      aria-checked={isIndeterminate ? 'mixed' : checked}
      data-slot='dropdown-menu-checkbox-item'
      {...drawerRowAttributes}
      data-state={isIndeterminate ? 'indeterminate' : checked ? 'checked' : 'unchecked'}
      data-disabled={disabled ? '' : undefined}
      disabled={disabled}
      className={cn(menuItemVariants({ highlight: 'focusVisible' }), drawerRowClass, className)}
      {...(properties as React.ComponentProps<'button'>)}
      onClick={(event) => {
        onClick?.(event as unknown as React.MouseEvent<HTMLDivElement>);
        if (event.defaultPrevented) {
          return;
        }
        // As a menu's: the toggle happens even when `onSelect` keeps the menu open.
        selectDrawerRow((select) => {
          onSelect?.(select);
          onCheckedChange?.(isIndeterminate ? true : !checked);
        }, close);
      }}
    >
      <span className={drawerChoiceLabelClass}>{children}</span>
      {isIndeterminate ? (
        <MinusIcon aria-hidden data-slot='dropdown-menu-checkbox-item-indicator' className={drawerChoiceCheckClass} />
      ) : checked ? (
        <CheckIcon aria-hidden data-slot='dropdown-menu-checkbox-item-indicator' className={drawerChoiceCheckClass} />
      ) : null}
    </button>
  );
}

/** A drawer's radio group: its value and how a row changes it. */
const DropdownMenuDrawerRadioContext = React.createContext<
  Pick<React.ComponentProps<typeof DropdownMenuPrimitive.RadioGroup>, 'value' | 'onValueChange'> | undefined
>(undefined);

/**
 * Coordinates a mutually exclusive set of radio menu items.
 *
 * @public
 * @example <caption>Control a radio menu group.</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { DropdownMenuRadioGroup } from '@taucad/ui/components/dropdown-menu';
 *
 * createElement(DropdownMenuRadioGroup, { value: 'compact' });
 * ```
 */
function DropdownMenuRadioGroup({
  className,
  ...properties
}: React.ComponentProps<typeof DropdownMenuPrimitive.RadioGroup>): React.JSX.Element {
  const drawer = React.useContext(DropdownMenuDrawerContext);
  if (drawer) {
    return <DropdownMenuDrawerRadioGroup className={className} {...properties} />;
  }
  return (
    <DropdownMenuPrimitive.RadioGroup
      data-slot='dropdown-menu-radio-group'
      className={cn('flex flex-col gap-0.5', className)}
      {...properties}
    />
  );
}

/** A radio group in a drawer: a `radiogroup` of `radio` rows that share its value. */
function DropdownMenuDrawerRadioGroup({
  className,
  value,
  onValueChange,
  asChild: _asChild,
  children,
  ...properties
}: React.ComponentProps<typeof DropdownMenuPrimitive.RadioGroup>): React.JSX.Element {
  const radio = React.useMemo(() => ({ value, onValueChange }), [value, onValueChange]);
  return (
    <DropdownMenuDrawerRadioContext.Provider value={radio}>
      <div
        role='radiogroup'
        data-slot='dropdown-menu-radio-group'
        className={cn('flex flex-col gap-4', className)}
        {...(properties as React.ComponentProps<'div'>)}
      >
        <DropdownMenuDrawerCards>{children}</DropdownMenuDrawerCards>
      </div>
    </DropdownMenuDrawerRadioContext.Provider>
  );
}

/**
 * Represents one value in a dropdown radio group.
 *
 * @public
 * @example <caption>Render a radio menu item.</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { DropdownMenuRadioItem } from '@taucad/ui/components/dropdown-menu';
 *
 * createElement(DropdownMenuRadioItem, { value: 'compact' }, 'Compact');
 * ```
 */
function DropdownMenuRadioItem({
  className,
  children,
  ...properties
}: React.ComponentProps<typeof DropdownMenuPrimitive.RadioItem>): React.JSX.Element {
  const drawer = React.useContext(DropdownMenuDrawerContext);
  const radio = React.useContext(DropdownMenuDrawerRadioContext);
  if (drawer) {
    const { value, onSelect, onClick, disabled = false, asChild: _asChild, textValue: _textValue, ...row } = properties;
    const isChecked = radio?.value === value;
    return (
      <button
        type='button'
        role='radio'
        aria-checked={isChecked}
        data-slot='dropdown-menu-radio-item'
        {...drawerRowAttributes}
        data-state={isChecked ? 'checked' : 'unchecked'}
        data-disabled={disabled ? '' : undefined}
        disabled={disabled}
        className={cn(menuItemVariants({ highlight: 'focusVisible' }), drawerRowClass, className)}
        {...(row as React.ComponentProps<'button'>)}
        onClick={(event) => {
          onClick?.(event as unknown as React.MouseEvent<HTMLDivElement>);
          if (event.defaultPrevented) {
            return;
          }
          selectDrawerRow((select) => {
            onSelect?.(select);
            radio?.onValueChange?.(value);
          }, drawer.close);
        }}
      >
        <span className={drawerChoiceLabelClass}>{children}</span>
        {isChecked ? (
          <CheckIcon aria-hidden data-slot='dropdown-menu-radio-item-indicator' className={drawerChoiceCheckClass} />
        ) : null}
      </button>
    );
  }
  return (
    <DropdownMenuPrimitive.RadioItem
      data-slot='dropdown-menu-radio-item'
      className={cn(menuItemVariants({ inset: true }), 'pr-2', className)}
      {...properties}
    >
      <span
        data-slot='dropdown-menu-radio-item-indicator'
        className='pointer-events-none absolute left-2 flex size-3.5 items-center justify-center'
      >
        <DropdownMenuPrimitive.ItemIndicator>
          <CircleIcon className='size-2 fill-current' />
        </DropdownMenuPrimitive.ItemIndicator>
      </span>
      {children}
    </DropdownMenuPrimitive.RadioItem>
  );
}

/**
 * Keeps a dropdown open while toggling a boolean setting. It shares its row classes and label
 * layout with `SwitchRow`, the same row for surfaces that are not a dropdown menu.
 *
 * @public
 * @example <caption>Render a switch-backed menu setting.</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { DropdownMenuSwitchItem } from '@taucad/ui/components/dropdown-menu';
 *
 * createElement(DropdownMenuSwitchItem, { isChecked: true }, 'Snap to grid');
 * ```
 */
function DropdownMenuSwitchItem({
  className,
  children,
  icon,
  description,
  isChecked,
  onIsCheckedChange,
  ...properties
}: Omit<React.ComponentProps<typeof DropdownMenuPrimitive.Item>, 'onSelect'> & {
  /** A leading icon, drawn before the title (and beside both lines when there is a description). */
  readonly icon?: React.ReactNode;
  /** A second line under the title. */
  readonly description?: React.ReactNode;
  readonly isChecked: boolean;
  readonly onIsCheckedChange?: (checked: boolean) => void;
}): React.JSX.Element {
  const id = React.useId();
  const drawer = React.useContext(DropdownMenuDrawerContext);
  if (drawer) {
    const { onClick, disabled = false, asChild: _asChild, textValue: _textValue, ...row } = properties;
    // The row is the control (`switch`); the switch only shows its state. Toggling keeps the drawer open.
    return (
      <button
        type='button'
        role='switch'
        aria-checked={isChecked}
        aria-labelledby={`${id}-title`}
        {...(description === undefined ? {} : { 'aria-describedby': `${id}-description` })}
        data-slot='dropdown-menu-switch-item'
        {...drawerRowAttributes}
        data-disabled={disabled ? '' : undefined}
        disabled={disabled}
        className={cn(
          menuItemVariants({ highlight: 'focusVisible' }),
          menuSwitchRowVariants({ described: description !== undefined }),
          drawerRowClass,
          className,
        )}
        {...(row as React.ComponentProps<'button'>)}
        onClick={(event) => {
          onClick?.(event as unknown as React.MouseEvent<HTMLDivElement>);
          if (!event.defaultPrevented) {
            onIsCheckedChange?.(!isChecked);
          }
        }}
      >
        <SwitchRowLabel
          icon={icon}
          description={description}
          titleId={`${id}-title`}
          descriptionId={`${id}-description`}
        >
          {children}
        </SwitchRowLabel>
        <SwitchIndicator isChecked={isChecked} />
      </button>
    );
  }
  return (
    <DropdownMenuPrimitive.Item
      data-slot='dropdown-menu-switch-item'
      className={cn(menuItemVariants(), menuSwitchRowVariants({ described: description !== undefined }), className)}
      onSelect={(event) => {
        event.preventDefault();
        onIsCheckedChange?.(!isChecked);
      }}
      {...properties}
    >
      <SwitchRowLabel icon={icon} description={description} titleId={`${id}-title`} descriptionId={`${id}-description`}>
        {children}
      </SwitchRowLabel>
      <Switch
        checked={isChecked}
        aria-labelledby={`${id}-title`}
        {...(description === undefined ? {} : { 'aria-describedby': `${id}-description` })}
        onCheckedChange={onIsCheckedChange}
      />
    </DropdownMenuPrimitive.Item>
  );
}

type ToggleOption<T extends string> = {
  value: T;
  label: React.ReactNode;
  ariaLabel?: string;
};

type DropdownMenuToggleGroupItemProperties<T extends string> = {
  readonly className?: string;
  readonly children: React.ReactNode;
  readonly infoTooltip?: React.ReactNode;
  readonly value: T;
  readonly options: Array<ToggleOption<T>>;
  readonly onValueChange?: (value: T) => void;
};

/**
 * Keeps a dropdown open while selecting one value from a compact toggle group.
 *
 * @public
 * @example <caption>Render a compact density selector.</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { DropdownMenuToggleGroupItem } from '@taucad/ui/components/dropdown-menu';
 *
 * const DensityMenuItem = DropdownMenuToggleGroupItem<'compact' | 'cozy'>;
 * const options: Array<{ value: 'compact' | 'cozy'; label: string }> = [
 *   { value: 'compact', label: 'Compact' },
 *   { value: 'cozy', label: 'Cozy' },
 * ];
 * createElement(DensityMenuItem, { value: 'compact', options, children: 'Density' });
 * ```
 */
function DropdownMenuToggleGroupItem<T extends string>({
  className,
  children,
  infoTooltip,
  value,
  options,
  onValueChange,
}: DropdownMenuToggleGroupItemProperties<T>): React.JSX.Element {
  const isInDrawer = useIsDropdownMenuDrawer();
  const labelId = React.useId();
  const handleValueChange = React.useCallback(
    (newValue: string) => {
      if (newValue) {
        onValueChange?.(newValue as T);
      }
    },
    [onValueChange],
  );

  return (
    <div
      data-slot='dropdown-menu-toggle-group-item'
      {...(isInDrawer ? { ...drawerRowAttributes, 'data-drawer-row-static': '' } : {})}
      className={cn(
        'flex items-center justify-between',
        /* In a drawer it is a touch row with the drawer's geometry; the row itself does nothing, so it takes no
           highlight, and its options are touch-sized. */
        isInDrawer ? cn(drawerRowClass, drawerStaticRowClass) : 'px-3 py-1.5',
        className,
      )}
    >
      <span
        id={labelId}
        className={cn(
          menuItemLayoutClass,
          menuItemIconClass,
          /* In a drawer its label takes the row's text size, as every row's does. */
          !isInDrawer && 'text-sm',
          isInDrawer && "[&_svg:not([class*='size-'])]:size-4",
        )}
      >
        {children}
        {infoTooltip}
      </span>
      {/* In a drawer the group is the card's segmented capsule track (Rule 4, S8f); in the menu, joined outline segments. */}
      <ToggleGroup
        type='single'
        variant={isInDrawer ? undefined : 'outline'}
        surface={isInDrawer ? 'card' : undefined}
        aria-labelledby={labelId}
        value={value}
        className='font-semibold'
        onValueChange={handleValueChange}
      >
        {options.map((option) => (
          <ToggleGroupItem
            key={option.value}
            value={option.value}
            aria-label={option.ariaLabel ?? option.value}
            className={cn('flex-1', !isInDrawer && 'h-7')}
          >
            {option.label}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
    </div>
  );
}

/**
 * Labels a group of dropdown-menu items.
 *
 * @public
 * @example <caption>Render an inset menu label.</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { DropdownMenuLabel } from '@taucad/ui/components/dropdown-menu';
 *
 * createElement(DropdownMenuLabel, { isInset: true }, 'View');
 * ```
 */
function DropdownMenuLabel({
  className,
  isInset,
  ...properties
}: React.ComponentProps<typeof DropdownMenuPrimitive.Label> & {
  readonly isInset?: boolean;
}): React.JSX.Element {
  const drawer = React.useContext(DropdownMenuDrawerContext);
  if (drawer) {
    const { asChild: _asChild, ...label } = properties;
    return (
      <div
        data-slot='dropdown-menu-label'
        data-inset={isInset}
        /* The muted label above its card, lined up with the card's rows' text (Rule 5). */
        className={cn('mx-4 px-4 pb-2 text-sm font-medium text-muted-foreground', className)}
        {...label}
      />
    );
  }
  return (
    <DropdownMenuPrimitive.Label
      data-slot='dropdown-menu-label'
      data-inset={isInset}
      className={cn(menuLabelVariants({ inset: isInset }), className)}
      {...properties}
    />
  );
}

/**
 * Visually separates dropdown-menu groups.
 *
 * @public
 * @example <caption>Render a menu separator.</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { DropdownMenuSeparator } from '@taucad/ui/components/dropdown-menu';
 *
 * createElement(DropdownMenuSeparator);
 * ```
 */
function DropdownMenuSeparator({
  className,
  ...properties
}: React.ComponentProps<typeof DropdownMenuPrimitive.Separator>): React.ReactNode {
  const drawer = React.useContext(DropdownMenuDrawerContext);
  if (drawer) {
    /* A drawer's separator parts cards as spacing: the menu's cards end a card at one they can see
       (`DropdownMenuDrawerCards`). One that renders sits inside a card, in a component the menu cannot see into, where
       the rows' own dividers already part it from its neighbours, so it draws nothing: never a second line. */
    return null;
  }
  return (
    <DropdownMenuPrimitive.Separator
      data-slot='dropdown-menu-separator'
      className={cn(menuSeparatorVariants(), className)}
      {...properties}
    />
  );
}

/**
 * Displays a keyboard shortcut beside a dropdown-menu item.
 *
 * @public
 * @example <caption>Show a menu shortcut.</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { DropdownMenuShortcut } from '@taucad/ui/components/dropdown-menu';
 *
 * createElement(DropdownMenuShortcut, null, '⌘D');
 * ```
 */
function DropdownMenuShortcut({ className, ...properties }: React.ComponentProps<'span'>): React.JSX.Element {
  return <span data-slot='dropdown-menu-shortcut' className={cn(menuShortcutClass, className)} {...properties} />;
}

/**
 * Owns the open state of a submenu, a sub-view of its menu that replaces the menu's items while open.
 *
 * @public
 * @example <caption>Create a nested menu branch.</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { DropdownMenuSub } from '@taucad/ui/components/dropdown-menu';
 *
 * createElement(DropdownMenuSub);
 * ```
 */
function DropdownMenuSub({
  open: openProperty,
  defaultOpen = false,
  onOpenChange,
  children,
}: Pick<React.ComponentProps<typeof DropdownMenuPrimitive.Sub>, 'open' | 'defaultOpen' | 'onOpenChange' | 'children'>):
  | React.JSX.Element
  | undefined {
  const views = React.useContext(DropdownMenuViewContext);
  const parent = React.useContext(DropdownMenuSubContext);
  const id = React.useId();
  const [title, setTitle] = React.useState<string | undefined>(undefined);
  const stack = views?.stack;
  const isOpen = stack?.views.includes(id) ?? false;
  const isTop = stack?.view === id;
  const setOpen = React.useCallback(
    (next: boolean, origin?: HTMLElement) => {
      if (!stack) {
        return;
      }
      if (next && !stack.views.includes(id)) {
        stack.push(id, { origin });
      } else if (!next && stack.view === id) {
        stack.pop();
      }
    },
    [stack, id],
  );
  /* Every move reports, whichever way it came: the trigger, the Back row, Escape or the caller's value. */
  const wasOpen = React.useRef(isOpen);
  React.useEffect(() => {
    if (wasOpen.current !== isOpen) {
      wasOpen.current = isOpen;
      onOpenChange?.(isOpen);
    }
  }, [isOpen, onOpenChange]);
  const wantsOpen = openProperty ?? (defaultOpen ? true : undefined);
  React.useEffect(() => {
    if (wantsOpen !== undefined && wantsOpen !== isOpen) {
      setOpen(wantsOpen);
    }
    // Only a change of the caller's value moves the stack; the stack's own moves report through onOpenChange.
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- see above
  }, [wantsOpen]);
  const sub = React.useMemo(
    () => ({ id, isOpen, isTop, title, setTitle, setOpen, parentTitle: parent?.title }),
    [id, isOpen, isTop, title, setOpen, parent?.title],
  );
  return <DropdownMenuSubContext.Provider value={sub}>{children}</DropdownMenuSubContext.Provider>;
}

type DropdownMenuSubState = {
  readonly id: string;
  /** The sub-view is on the stack, at the top or under a deeper one. */
  readonly isOpen: boolean;
  /** The sub-view is the one shown. */
  readonly isTop: boolean;
  /** The sub-view's title, from its trigger: it names the sub-view's group, and its Back row's `Back to` target. */
  readonly title: string | undefined;
  readonly setTitle: (title: string | undefined) => void;
  readonly setOpen: (open: boolean, origin?: HTMLElement) => void;
  /** The title of the sub-view this one opens from, if any. */
  readonly parentTitle: string | undefined;
};

/**
 * A submenu is a sub-view of its menu (UX policy §7): its trigger replaces the menu's items with its own and a Back
 * row, in one focus scope, on pointer and touch alike. Right-click context menus keep flyouts.
 */
const DropdownMenuSubContext = React.createContext<DropdownMenuSubState | undefined>(undefined);

/**
 * The text a trigger names its sub-view with: its `textValue`, else its first text, else its whole text.
 */
const triggerTitle = (element: HTMLElement, textValue: string | undefined): string =>
  textValue ?? (element.querySelector('span') ?? element).textContent.trim();

/**
 * Opens a submenu's items in place of the menu's, as a sub-view with a Back row.
 *
 * @public
 * @example <caption>Render a nested-menu trigger.</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { DropdownMenuSubTrigger } from '@taucad/ui/components/dropdown-menu';
 *
 * createElement(DropdownMenuSubTrigger, null, 'More');
 * ```
 */
function DropdownMenuSubTrigger({
  className,
  isInset,
  children,
  textValue,
  ...properties
}: Omit<React.ComponentProps<typeof DropdownMenuPrimitive.Item>, 'onSelect'> & {
  readonly isInset?: boolean;
}): React.JSX.Element {
  const drawer = React.useContext(DropdownMenuDrawerContext);
  const sub = React.useContext(DropdownMenuSubContext);
  const open = (element: HTMLElement): void => {
    sub?.setTitle(triggerTitle(element, textValue));
    sub?.setOpen(true, element);
  };
  const chevron = <ChevronRightIcon aria-hidden className={menuViewTriggerChevronClass} />;
  /* A sub-view opened without a tap on its trigger (an `open` sub, a restored view) still has the trigger's title. */
  const triggerRef = React.useRef<HTMLElement | undefined>(undefined);
  const hasTitle = sub?.title !== undefined;
  const setSubTitle = sub?.setTitle;
  React.useLayoutEffect(() => {
    if (!hasTitle && setSubTitle && triggerRef.current) {
      setSubTitle(triggerTitle(triggerRef.current, textValue));
    }
  }, [hasTitle, setSubTitle, textValue]);
  if (drawer) {
    const { onClick, disabled = false, asChild: _asChild, ref, ...row } = properties;
    return (
      <button
        ref={(node) => {
          triggerRef.current = node ?? undefined;
          assignRef(ref as React.Ref<HTMLButtonElement> | undefined, node);
        }}
        type='button'
        aria-haspopup='true'
        data-slot='dropdown-menu-sub-trigger'
        {...drawerRowAttributes}
        data-inset={isInset}
        data-disabled={disabled ? '' : undefined}
        disabled={disabled}
        className={cn(menuItemVariants({ inset: isInset, highlight: 'focusVisible' }), drawerRowClass, className)}
        {...(row as React.ComponentProps<'button'>)}
        onClick={(event) => {
          onClick?.(event as unknown as React.MouseEvent<HTMLDivElement>);
          if (!event.defaultPrevented) {
            open(event.currentTarget);
          }
        }}
      >
        {children}
        {chevron}
      </button>
    );
  }
  return (
    <DropdownMenuPrimitive.Item
      aria-haspopup='true'
      data-slot='dropdown-menu-sub-trigger'
      data-inset={isInset}
      textValue={textValue}
      className={cn(menuItemVariants({ inset: isInset }), className)}
      {...properties}
      // oxlint-disable-next-line @typescript-eslint/no-restricted-types -- React hands a ref null when its node unmounts.
      ref={(node: HTMLDivElement | null) => {
        triggerRef.current = node ?? undefined;
        assignRef(properties.ref, node);
      }}
      onSelect={(event) => {
        // Opening a sub-view keeps the menu open.
        event.preventDefault();
        if (event.currentTarget instanceof HTMLElement) {
          open(event.currentTarget);
        }
      }}
    >
      {children}
      {chevron}
    </DropdownMenuPrimitive.Item>
  );
}

/** Focus a new sub-view's checked row, else its first row after Back. */
const focusFirstRow = (view: HTMLElement | undefined): void => {
  const rows = [
    ...(view?.querySelectorAll<HTMLElement>(
      ':is([role^=menuitem], button, a[href]):not([data-slot=dropdown-menu-view-back], :disabled, [data-disabled])',
    ) ?? []),
  ].filter((row) => row.closest('[data-slot=dropdown-menu-sub-content]') === view);
  const row = rows.find((candidate) => candidate.dataset['state'] === 'checked') ?? rows[0];
  row?.focus({ preventScroll: true });
};

/**
 * A submenu's items as a sub-view: while open they replace the menu's items, under a Back row that reads "Back" and is
 * named `Back to <parent>`. The sub-view's group keeps its title, so assistive technology still names the view; a view
 * whose rows do not say what it is shows its own heading. Escape and the Back row step back to the row that opened it.
 *
 * @public
 * @example <caption>Render nested menu content.</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { DropdownMenuSubContent } from '@taucad/ui/components/dropdown-menu';
 *
 * createElement(DropdownMenuSubContent);
 * ```
 */
function DropdownMenuSubContent({
  className,
  children,
  title: titleProperty,
}: {
  readonly className?: string;
  readonly children?: React.ReactNode;
  /** The sub-view's title, which names its group for assistive technology; defaults to the trigger's text. */
  readonly title?: string;
}): React.JSX.Element | undefined {
  const drawer = React.useContext(DropdownMenuDrawerContext);
  const views = React.useContext(DropdownMenuViewContext);
  const sub = React.useContext(DropdownMenuSubContext);
  const setHeaderView = React.useContext(DropdownMenuDrawerHeaderContext);
  const viewRef = React.useRef<HTMLDivElement>(null);
  const isTop = sub?.isTop ?? false;
  const direction = views?.stack.direction ?? 'none';
  const subId = sub?.id ?? '';
  const subTitle = titleProperty ?? sub?.title ?? '';
  const subParentLabel = sub?.parentTitle ?? views?.rootTitle ?? '';
  const setSubOpen = sub?.setOpen;
  React.useEffect(() => {
    if (isTop && direction === 'forward') {
      focusFirstRow(viewRef.current ?? undefined);
    }
  }, [isTop, direction]);
  /* In a drawer the header names the sub-view on top and its Back steps back (OP19, Rule 6). */
  React.useEffect(() => {
    if (!setHeaderView || !isTop || !setSubOpen) {
      return undefined;
    }
    setHeaderView(
      {
        id: subId,
        title: subTitle,
        parentLabel: subParentLabel,
        back: () => {
          setSubOpen(false);
        },
      },
      subId,
    );
    return () => {
      setHeaderView(undefined, subId);
    };
  }, [setHeaderView, isTop, subId, subTitle, subParentLabel, setSubOpen]);
  if (!sub?.isOpen || !views?.host) {
    return undefined;
  }
  const title = titleProperty ?? sub.title ?? '';
  const parentLabel = sub.parentTitle ?? views.rootTitle;
  const back = (): void => {
    sub.setOpen(false);
  };
  const backRow = drawer ? (
    <button
      type='button'
      data-slot='dropdown-menu-view-back'
      aria-label={`Back to ${parentLabel}`}
      {...drawerRowAttributes}
      className={cn(menuItemVariants({ highlight: 'focusVisible' }), menuViewBackClass, drawerRowClass)}
      onClick={back}
    >
      <ViewStackBackContent />
    </button>
  ) : (
    <DropdownMenuPrimitive.Item
      data-slot='dropdown-menu-view-back'
      aria-label={`Back to ${parentLabel}`}
      textValue={title}
      className={viewStackBackRowClass}
      onSelect={(event) => {
        event.preventDefault();
        back();
      }}
    >
      <ViewStackBackContent />
    </DropdownMenuPrimitive.Item>
  );
  return createPortal(
    <div
      ref={viewRef}
      role='group'
      aria-label={title}
      data-slot='dropdown-menu-sub-content'
      hidden={!isTop}
      className={cn('flex flex-col', drawer ? 'gap-4' : 'gap-0.5', isTop && viewStackEnterClass(direction), className)}
    >
      {drawer ? (
        /* A drawer's Back is in its header when the header can take it; a drawer page keeps the row. */
        <DropdownMenuDrawerCards>
          {setHeaderView ? null : backRow}
          {setHeaderView ? null : <DropdownMenuSeparator />}
          {children}
        </DropdownMenuDrawerCards>
      ) : (
        <>
          {backRow}
          <DropdownMenuSeparator />
          {children}
        </>
      )}
    </div>,
    views.host,
  );
}

export {
  DropdownMenu,
  DropdownMenuPortal,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuItem,
  DropdownMenuCheckboxItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSwitchItem,
  DropdownMenuToggleGroupItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubTrigger,
  DropdownMenuSubContent,
};
