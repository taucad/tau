import type { ReactNode } from 'react';
import React from 'react';
import type { ClassValue } from 'clsx';
import { CheckIcon, ChevronRight, TriangleAlert } from 'lucide-react';
import { CloseIcon } from '#components/close-icon.js';
import { Slot as SlotPrimitive } from 'radix-ui';
import { Virtuoso } from 'react-virtuoso';
import { defaultFilter } from 'cmdk';
import { useIsMobile } from '#hooks/use-mobile.js';
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '#components/command.js';
import {
  Drawer,
  DrawerAction,
  DrawerBar,
  DrawerClose,
  DrawerNestedRoot,
  DrawerContent,
  DrawerPushPage,
  DrawerDescription,
  DrawerDivider,
  DrawerList,
  DrawerTitle,
  DrawerTrigger,
  drawerBarTitleClass,
  useIsInsideDrawer,
} from '#components/drawer.js';
import { Popover, PopoverContent, PopoverTrigger } from '#components/popover.js';
import { cn } from '#utils/cn.js';
import { useIsCoarsePointer } from '#hooks/use-coarse-pointer.js';
import {
  comboboxViewTriggerClass,
  menuGroupHeadingClass,
  menuViewBackClass,
  menuViewFooterClass,
  menuViewHeaderClass,
  menuViewTriggerChevronClass,
} from '#components/menu.variants.js';
import {
  stepBackOnEmptySearch,
  usePushPageHost,
  useViewStack,
  ViewStackBackContent,
  viewStackEnterClass,
} from '#components/view-stack.js';
import type { ViewStack } from '#components/view-stack.js';
import { Loader } from '#components/loader.js';
import { ComboBoxBackAction, ComboBoxSearchHeader, resolveSearchEnabled } from '#components/combobox-search.js';
import type { ComboBoxSearchLevel, ComboBoxSearchSetting } from '#components/combobox-search.js';
import { Badge } from '#components/badge.js';
import { MoreIcon } from '#components/more-icon.js';

/** A phone list laid out at the drawer's full height, under its header (OP79); the drawer scrolls it at its top snap. */
/** The elements a popover's opening focus can land on: its tab stops, in document order. */
const tabbableSelector =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

const drawerListHeight = 'calc(100dvh - env(safe-area-inset-top) - var(--drawer-bar-height) - var(--spacing) * 6)';

type GroupedItems<T> = {
  /** The group's heading, and its key unless it has one; empty for a group with no heading. */
  name: string;
  items: T[];
  /** Tells groups apart where headings repeat or are empty. */
  key?: string;
  /** A muted note below the group's card (OP20). */
  footnote?: string;
};

/**
 * A row that opens more items in place of the list, under a Back row (UX policy §7). A search typed on a level lists
 * the matches of every level under it, each sub-view's under its title (OP94).
 *
 * @public
 */
export type ComboBoxSubView<T> = {
  readonly id: string;
  /** The row's content in the parent list. */
  readonly label: ReactNode;
  /** The sub-view's name: a search term of the row that opens it. Its Back row reads "Back". */
  readonly title: string;
  readonly groupedItems: ReadonlyArray<GroupedItems<T>>;
  /** Sub-views pushed from this one, in the same popover or drawer. */
  readonly subViews?: ReadonlyArray<ComboBoxSubView<T>>;
  /**
   * This view's own search setting while it is open, in place of the list's: `false` hides its search control (OP89),
   * `'auto'` or `true` gives a long view a search under a level that has none (a short list's "More formats"). Its
   * items still count toward the levels above and a search typed there lists them (OP94).
   */
  readonly isSearchEnabled?: ComboBoxSearchSetting;
};

/**
 * A row that acts rather than chooses ("Add models", "Connect a folder…"): the list draws it after its choices, in a
 * group of its own. On a phone each group is a drawer card of standard rows (the row height, padding and type of the
 * choices, its icon in the row's icon slot); on a desktop it is the menu's closing band, pinned under the choices while
 * they scroll. The keyboard reaches it with the choices' arrows and Enter. Selecting it runs `onSelect` and leaves the
 * list open: an action that leaves the list closes it.
 *
 * @public
 */
export type ComboBoxAction = {
  /** Tells actions apart; unique in the list. */
  // oxlint-disable-next-line tau-lint/branded-id-signature -- a caller's key for a row of this list, minted by no authority and crossing no boundary.
  readonly id: string;
  /** The row's name, its text. */
  readonly label: string;
  /** The row's leading icon, from Tau's shared icons as its desktop counterpart (OP29). */
  readonly icon?: ReactNode;
  readonly onSelect: () => void;
  readonly isDisabled?: boolean;
};

/**
 * One card of {@link ComboBoxAction} rows: separate concerns ("Grant access", then "Connect a folder…" and "Manage
 * locations…") are separate groups, so separate cards on a phone and separate bands on a desktop.
 *
 * @public
 */
export type ComboBoxActionGroup = {
  /** Tells groups apart; unique in the list. */
  // oxlint-disable-next-line tau-lint/branded-id-signature -- a caller's key for a row of this list, minted by no authority and crossing no boundary.
  readonly id: string;
  readonly actions: readonly ComboBoxAction[];
};

/** A sub-view a row opens itself (a rich row's chevron, value or ⋯), with no trigger row of its own. */
type InlineSubView<T> = ComboBoxSubView<T> & { readonly isInline: true };

const isInlineView = <T,>(subView: ComboBoxSubView<T>): boolean => 'isInline' in subView && subView.isInline === true;

/**
 * A level as the search rule counts it: options and actions only, never a row that only opens a view (OP91).
 *
 * @param level - The level's groups and sub-views.
 * @param isNavigation - Whether an item only opens a view.
 * @returns The level without its navigation rows.
 */
function searchableLevel<T>(
  level: {
    readonly groupedItems: ReadonlyArray<GroupedItems<T>>;
    readonly subViews?: ReadonlyArray<ComboBoxSubView<T>>;
  },
  isNavigation: ((item: T) => boolean) | undefined,
): ComboBoxSearchLevel {
  return {
    groupedItems:
      isNavigation === undefined
        ? level.groupedItems
        : level.groupedItems.map((group) => ({ items: group.items.filter((item) => !isNavigation(item)) })),
    subViews: (level.subViews ?? []).map((subView) => searchableLevel(subView, isNavigation)),
  };
}

/**
 * The chain of sub-views the stack has open, root first: each id is looked up among the children of the view before
 * it, so two branches can each hold a view with the same local id. Empty at the root; it stops at an unknown id.
 */
function subViewPath<T>(
  subViews: ReadonlyArray<ComboBoxSubView<T>>,
  ids: readonly string[],
): Array<ComboBoxSubView<T>> {
  const path: Array<ComboBoxSubView<T>> = [];
  let level = subViews;
  for (const id of ids) {
    const next = level.find((subView) => subView.id === id);
    if (next === undefined) {
      break;
    }
    path.push(next);
    level = next.subViews ?? [];
  }
  return path;
}

/**
 * The properties of {@link ComboBoxResponsive}'s item form: the caller's items, grouped, drawn by `renderLabel`.
 *
 * @public
 */
export type ComboBoxResponsiveProperties<T> = Omit<
  React.HTMLAttributes<HTMLDivElement>,
  'defaultValue' | 'onSelect' | 'value'
> & {
  readonly groupedItems: Array<GroupedItems<T>>;
  readonly renderLabel: (item: T, selectedItem: T | undefined) => ReactNode;
  readonly children: ReactNode;
  readonly getValue: (item: T) => string;
  /** Additional human-readable search terms that are distinct from the stable item value. */
  readonly getKeywords?: (item: T) => readonly string[];
  /** Controlled selection (`selectedItem` in `renderLabel` + checkmark alignment). Mirrors parent source of truth — no internal snapshot stalemate. */
  readonly value?: T | undefined;
  readonly onSelect?: (value: string) => void;
  /**
   * Called when the popover or drawer is dismissed without a choice, where it would hand focus back to its trigger,
   * to move focus elsewhere instead (a composer's editor). A page pushed inside a drawer (OP19) returns focus to its
   * trigger and does not call it.
   */
  readonly onClose?: () => void;
  /** Controlled open state. When provided, parent owns open/close. */
  readonly isOpen?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
  /**
   * The className for the popover/drawer content.
   */
  readonly className?: string;
  readonly popoverProperties?: React.ComponentProps<typeof PopoverContent>;
  readonly drawerProperties?: React.ComponentProps<typeof DrawerContent>;
  readonly placeholder?: string;
  readonly searchPlaceHolder?: string;
  readonly asChildLabel?: boolean;
  readonly labelClassName?: string;
  readonly isDisabled?: (item: T) => boolean;
  readonly emptyListMessage?: ReactNode;
  readonly title: string;
  readonly description: string;
  /**
   * Whether the list searches (OP91): `'auto'` (the default) turns search on for an open level whose subtree holds
   * more than 8 items, or whenever the list pages in more (`onLoadMore`); `true` and `false` force it. In a drawer the
   * search is a header magnifier that opens the field; in a popover an inline field.
   */
  readonly isSearchEnabled?: ComboBoxSearchSetting;
  readonly withVirtualization?: boolean;
  readonly virtualizationHeight?: number;
  readonly isLoadingMore?: boolean;
  readonly onLoadMore?: () => void;
  /**
   * Stack the mobile drawer on the drawer it opens from, with a Back control above the list.
   * Defaults to whether the combobox renders inside a drawer.
   */
  readonly isNested?: boolean;
  /**
   * Callback to determine if the combobox should close after selecting an item.
   * Receives the selected item value. Return true to close, false to keep open.
   * Defaults to always closing.
   */
  readonly shouldCloseOnSelect?: (value: string) => boolean;
  /**
   * Rows that act rather than choose, after the choices at the list's first level, in groups of their own (see
   * {@link ComboBoxAction}). A search hides them, as it hides the rows that open sub-views. A picker never draws its
   * own row, band or button below the list: what it would put there is an action.
   */
  readonly actions?: readonly ComboBoxActionGroup[];
  /** Rows that open sub-views of more items in the same popover or drawer. Not combined with virtualization. */
  readonly subViews?: ReadonlyArray<ComboBoxSubView<T>>;
  /** Controlled search text; omit to let the list own it. */
  readonly search?: string;
  readonly onSearchChange?: (search: string) => void;
};

type ComboBoxListProperties<T> = ComboBoxResponsiveProperties<T> & {
  /** The sub-view an item opens in place of being chosen (a rich row's chevron), if any. */
  readonly getSubViewOf?: (item: T) => string | undefined;
};

/** The list itself, in a popover, a drawer or a pushed page; both public forms render it. */
function ComboBoxList<T>({
  groupedItems,
  renderLabel,
  children,
  getValue,
  getKeywords,
  value,
  onSelect,
  onClose,
  isOpen: isOpenProperty,
  onOpenChange,
  className,
  popoverProperties,
  drawerProperties,
  placeholder = 'Set item',
  searchPlaceHolder = 'Filter items…',
  asChildLabel = false,
  labelClassName,
  isDisabled,
  emptyListMessage = 'No results found.',
  title,
  description,
  isSearchEnabled = 'auto',
  withVirtualization = false,
  virtualizationHeight = 300,
  isLoadingMore = false,
  onLoadMore,
  isNested: isNestedProperty,
  shouldCloseOnSelect,
  actions,
  subViews,
  search,
  onSearchChange,
  getSubViewOf,
  ...properties
}: ComboBoxListProperties<T>): React.JSX.Element {
  const stack = useViewStack<string>('root');
  const [uncontrolledOpen, setUncontrolledOpen] = React.useState(false);
  const isControlled = isOpenProperty !== undefined;
  const open = isControlled ? isOpenProperty : uncontrolledOpen;
  const isMobile = useIsMobile();
  const isCoarsePointer = useIsCoarsePointer();
  const isInsideDrawer = useIsInsideDrawer();
  const isNested = isNestedProperty ?? isInsideDrawer;
  /* Inside a drawer (a floating sheet or a docked pane) or the Settings page a phone list pushes a page there, never
     a second drawer (OP19, OP93); `isNested={false}` keeps its own drawer. */
  const pushHost = usePushPageHost();
  const isPage = isMobile && pushHost !== undefined && isNestedProperty !== false;
  const openPath = subViewPath(subViews ?? [], stack.views);
  const openSubView = openPath.at(-1);
  const backTitle = openPath.at(-2)?.title ?? title;
  /* Search per level (OP91, OP92 (2)): the open level decides from its own subtree; `false` on a view hides its field. */
  const isNavigation = React.useMemo(
    () => (getSubViewOf === undefined ? undefined : (item: T): boolean => getSubViewOf(item) !== undefined),
    [getSubViewOf],
  );
  const isLevelSearchEnabled = resolveSearchEnabled(
    openSubView?.isSearchEnabled ?? isSearchEnabled,
    searchableLevel(openSubView ?? { groupedItems, subViews: subViews ?? [] }, isNavigation),
    { isPaged: onLoadMore !== undefined },
  );
  const [ownSearch, setOwnSearch] = React.useState('');
  const currentSearch = search ?? ownSearch;
  const setCurrentSearch = React.useCallback(
    (next: string): void => {
      if (search === undefined) {
        setOwnSearch(next);
      }
      onSearchChange?.(next);
    },
    [search, onSearchChange],
  );
  /* A sheet's header is the search field once its magnifier is tapped. */
  const [isSearchOpen, setIsSearchOpen] = React.useState(false);
  /* A query already typed, or handed in by a controlled caller, shows in the header's field rather than behind the
     magnifier, so the filter it applies is never hidden. */
  const isSheetSearchShown = isSearchOpen || (isMobile && isLevelSearchEnabled && currentSearch !== '');
  const selectionMadeReference = React.useRef(false);
  const pointerDismissedReference = React.useRef(false);
  const closeFocusReference = React.useRef(false);
  const pageTriggerReference = React.useRef<HTMLElement>(null);
  /* `onClose` runs where the surface hands focus back: called on the close
     itself, the popover or drawer would move focus to its trigger right after. */
  const handleCloseAutoFocus = (event: Event): void => {
    if (closeFocusReference.current) {
      closeFocusReference.current = false;
      event.preventDefault();
      onClose?.();
    }
  };

  const setOpen = React.useCallback(
    (next: boolean) => {
      if (!isControlled) {
        setUncontrolledOpen(next);
      }

      onOpenChange?.(next);
    },
    [isControlled, onOpenChange],
  );

  const handleSelect = (item: T) => {
    const resolved = getValue(item);
    /* A page in Settings stays open on a choice, so the check moves where the user can see it (OP93). */
    const shouldClose = shouldCloseOnSelect?.(resolved) ?? !(isPage && pushHost.isKeptOnSelect);

    if (shouldClose) {
      selectionMadeReference.current = true;
      setOpen(false);
    }

    onSelect?.(resolved);
  };

  const { reset } = stack;
  React.useEffect(() => {
    if (!open) {
      reset();
      setIsSearchOpen(false);
    }
  }, [open, reset]);

  /*
   * A closed list, or a level whose search is off, keeps no query: the next open starts unfiltered, and no level lists
   * matches for a query it has no field to clear. A controlled search is cleared through its setter.
   */
  const wasOpen = React.useRef(open);
  React.useEffect(() => {
    const isClosing = wasOpen.current && !open;
    wasOpen.current = open;
    if ((isClosing || !isLevelSearchEnabled) && currentSearch !== '') {
      setCurrentSearch('');
    }
  }, [open, isLevelSearchEnabled, currentSearch, setCurrentSearch]);

  /* Opening a level whose search is off closes the field. */
  React.useEffect(() => {
    if (!isLevelSearchEnabled) {
      setIsSearchOpen(false);
    }
  }, [isLevelSearchEnabled]);

  const closeSearch = (): void => {
    setCurrentSearch('');
    setIsSearchOpen(false);
  };

  /** Escape closes an open search field, then steps back one sub-view, before it closes the list. */
  const stepBackOnEscape = (event: KeyboardEvent): void => {
    if (isSheetSearchShown) {
      closeSearch();
      event.preventDefault();
      return;
    }
    if (stack.pop()) {
      event.preventDefault();
    }
  };

  const handleOpenChange = (isOpen: boolean) => {
    // Pointer dismissal owns the next focus target. Refocusing the composer here
    // races a sibling picker opening from the same click and closes it again.
    if (!isOpen && !selectionMadeReference.current && !pointerDismissedReference.current && open) {
      /* A page hands focus back to its trigger, never to `onClose` (below). */
      closeFocusReference.current = onClose !== undefined && !isPage;
    }

    // Reset the selection flag when opening
    if (isOpen) {
      selectionMadeReference.current = false;
      pointerDismissedReference.current = false;
    }

    setOpen(isOpen);
  };

  /* The sheet header's start: Back in a sub-view or in a picker stacked on another drawer, else Close. Enter presses
     it, never the list's highlighted row, when the header sits inside the list. */
  const drawerStart =
    openSubView !== undefined || isNested ? (
      <ComboBoxBackAction
        label={openSubView ? `Back to ${backTitle}` : 'Back'}
        onBack={() => {
          if (!stack.pop()) {
            handleOpenChange(false);
          }
        }}
      />
    ) : (
      <DrawerClose asChild>
        <DrawerAction
          type='button'
          aria-label='Close'
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.stopPropagation();
            }
          }}
        >
          <CloseIcon aria-hidden className='size-5' strokeWidth={1.5} />
        </DrawerAction>
      </DrawerClose>
    );

  const levelTitle = openSubView?.title ?? title;
  const stepBack = (): void => {
    if (!stack.pop()) {
      handleOpenChange(false);
    }
  };
  /* The phone list, in a drawer or a pushed page: laid out at full height (OP79), its header inside the list when the
     level searches, so arrows and Enter reach the rows from the field. */
  const sheetList = (header: ReactNode, options: { readonly isPage: boolean }): React.JSX.Element => (
    <ComboBoxSheetList isPage={options.isPage}>
      <ItemList
        groupedItems={groupedItems}
        onPick={handleSelect}
        selectedItem={value}
        renderLabel={renderLabel}
        getValue={getValue}
        getKeywords={getKeywords}
        searchPlaceHolder={searchPlaceHolder}
        asChildLabel={asChildLabel}
        labelClassName={labelClassName}
        isDisabled={isDisabled}
        emptyListMessage={emptyListMessage}
        isSearchEnabled={isLevelSearchEnabled}
        withVirtualization={withVirtualization}
        /* A phone's list is laid out at the drawer's full height (OP79): at 50% the rest waits below the
           screen, and the drawer reaches full to show it. */
        virtualizationHeight={drawerListHeight}
        isLoadingMore={isLoadingMore}
        onLoadMore={onLoadMore}
        subViews={subViews}
        getSubViewOf={getSubViewOf}
        stack={stack}
        search={currentSearch}
        parentTitle={backTitle}
        isBackInHeader
        isTouchSheet={isCoarsePointer}
        /* A page has no drawer to take its opening focus: the list holds it, so arrows and Enter reach the rows. */
        isKeyboardList={options.isPage}
        onSearchChange={setCurrentSearch}
        header={header}
        actions={actions}
      />
    </ComboBoxSheetList>
  );

  if (isPage) {
    const backLabel = openSubView ? `Back to ${backTitle}` : 'Back';
    /* What a caller marks its popover or drawer with (a composer's focus scope) marks the page too. */
    const pageMarks = Object.fromEntries(Object.entries(properties).filter(([key]) => key.startsWith('data-')));
    return (
      <>
        <SlotPrimitive.Slot
          ref={pageTriggerReference}
          aria-haspopup='dialog'
          aria-expanded={open}
          data-state={open ? 'open' : 'closed'}
          onClick={() => {
            handleOpenChange(!open);
          }}
        >
          {children}
        </SlotPrimitive.Slot>
        {open ? (
          <DrawerPushPage
            {...pageMarks}
            data-slot='combobox-page'
            title={levelTitle}
            backLabel={backLabel}
            onBack={stepBack}
            header={isLevelSearchEnabled ? false : undefined}
            onEscape={() => {
              if (isSheetSearchShown) {
                closeSearch();
              } else {
                stepBack();
              }
              return true;
            }}
            initialFocus={(page) => page.querySelector<HTMLElement>('[data-slot=command][tabindex="-1"]') ?? undefined}
            /* However it closes (Back, Escape, a choice), the page returns focus to its trigger, as a drawer does
               (Mobile UI Policy, Rule 5), unless what it chose moved focus on. `onClose` is not called: what it would
               focus (a composer's editor) sits under this page, or under the page this one was pushed from. */
            returnFocus={() => pageTriggerReference.current ?? undefined}
          >
            <span className='sr-only'>{description}</span>
            {sheetList(
              isLevelSearchEnabled ? (
                <ComboBoxSearchHeader
                  title={levelTitle}
                  start={<ComboBoxBackAction label={backLabel} onBack={stepBack} />}
                  isSearchEnabled
                  isSearchOpen={isSheetSearchShown}
                  search={currentSearch}
                  placeholder={searchPlaceHolder}
                  onSearchOpenChange={setIsSearchOpen}
                  onSearchChange={setCurrentSearch}
                />
              ) : undefined,
              { isPage: true },
            )}
          </DrawerPushPage>
        ) : null}
      </>
    );
  }

  if (isMobile) {
    const DrawerRoot = isNested ? DrawerNestedRoot : Drawer;

    return (
      <DrawerRoot open={open} onOpenChange={handleOpenChange}>
        <DrawerTrigger asChild>{children}</DrawerTrigger>
        <DrawerContent
          aria-labelledby='drawer-title'
          aria-describedby='drawer-description'
          {...properties}
          {...drawerProperties}
          /* A caller's width is for the popover; the drawer spans the screen. */
          className={cn('[&_[data-slot=command]]:bg-transparent', className, 'w-auto', drawerProperties?.className)}
          onCloseAutoFocus={(event) => {
            drawerProperties?.onCloseAutoFocus?.(event);
            handleCloseAutoFocus(event);
          }}
          onEscapeKeyDown={(event) => {
            stepBackOnEscape(event);
            if (!event.defaultPrevented) {
              drawerProperties?.onEscapeKeyDown?.(event);
            }
          }}
        >
          {/* Rule 6's sheet header: a chrome Close (Back in a sub-view, or in a picker stacked on another drawer)
              at the start, the centred title, and a hairline under it. A level that searches draws it inside the list
              instead, with its magnifier at the end (OP91). */}
          {isLevelSearchEnabled ? null : (
            <>
              <DrawerBar data-slot='combobox-drawer-header' start={drawerStart} end={<span aria-hidden />}>
                <DrawerTitle className={cn(drawerBarTitleClass, 'text-center')} id='drawer-title'>
                  {levelTitle}
                </DrawerTitle>
              </DrawerBar>
              <DrawerDivider />
            </>
          )}
          <DrawerDescription className='sr-only' id='drawer-description'>
            {description}
          </DrawerDescription>
          {sheetList(
            isLevelSearchEnabled ? (
              <ComboBoxSearchHeader
                title={levelTitle}
                titleId='drawer-title'
                start={drawerStart}
                isSearchEnabled
                isSearchOpen={isSheetSearchShown}
                search={currentSearch}
                placeholder={searchPlaceHolder}
                onSearchOpenChange={setIsSearchOpen}
                onSearchChange={setCurrentSearch}
              />
            ) : undefined,
            { isPage: false },
          )}
        </DrawerContent>
      </DrawerRoot>
    );
  }

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>{children}</PopoverTrigger>
      <PopoverContent
        {...properties}
        {...popoverProperties}
        className={cn('w-50 overflow-hidden p-0', className, popoverProperties?.className)}
        onPointerDownOutside={(event) => {
          popoverProperties?.onPointerDownOutside?.(event);
          pointerDismissedReference.current = !event.defaultPrevented;
        }}
        onOpenAutoFocus={(event) => {
          popoverProperties?.onOpenAutoFocus?.(event);
          /* With no search field, focus must land inside the list's Command root, where cmdk reads arrows and Enter.
             The popover's own first stop (a row's action button) already is; otherwise the root takes focus. A caller
             that keeps focus where it was (a hover peek) has prevented this already. */
          if (!event.defaultPrevented && !isLevelSearchEnabled) {
            const content = event.currentTarget;
            const list =
              content instanceof HTMLElement ? content.querySelector<HTMLElement>('[data-slot=command]') : undefined;
            const firstStop =
              content instanceof HTMLElement ? content.querySelector<HTMLElement>(tabbableSelector) : undefined;
            if (list && !(firstStop && list.contains(firstStop))) {
              event.preventDefault();
              list.focus({ preventScroll: true });
            }
          }
        }}
        onCloseAutoFocus={(event) => {
          popoverProperties?.onCloseAutoFocus?.(event);
          handleCloseAutoFocus(event);
        }}
        onEscapeKeyDown={(event) => {
          stepBackOnEscape(event);
          if (!event.defaultPrevented) {
            popoverProperties?.onEscapeKeyDown?.(event);
          }
        }}
      >
        <ItemList
          groupedItems={groupedItems}
          onPick={handleSelect}
          selectedItem={value}
          renderLabel={renderLabel}
          getValue={getValue}
          getKeywords={getKeywords}
          searchPlaceHolder={searchPlaceHolder}
          asChildLabel={asChildLabel}
          labelClassName={labelClassName}
          isDisabled={isDisabled}
          emptyListMessage={emptyListMessage}
          isSearchEnabled={isLevelSearchEnabled}
          withVirtualization={withVirtualization}
          virtualizationHeight={virtualizationHeight}
          isLoadingMore={isLoadingMore}
          onLoadMore={onLoadMore}
          subViews={subViews}
          getSubViewOf={getSubViewOf}
          stack={stack}
          search={currentSearch}
          parentTitle={backTitle}
          isKeyboardList
          onSearchChange={setCurrentSearch}
          actions={actions}
        />
      </PopoverContent>
    </Popover>
  );
}

/**
 * A badge on a rich row (OP20, OP47): `neutral` for a qualifier such as "Recommended", `warning` amber with an icon.
 *
 * @public
 */
export type ComboBoxBadge = { readonly text: string; readonly tone?: 'neutral' | 'warning' };

/**
 * A rich row's leading slot: an icon (OP29: the row's desktop icon) or an avatar.
 *
 * @public
 */
export type ComboBoxRowLeading = { readonly icon: ReactNode } | { readonly avatar: ReactNode };

/**
 * A rich row's one trailing slot (A9).
 *
 * @public
 */
export type ComboBoxRowTrailing =
  /** The selected row's check; the row whose `value` is the list's `value` draws it too. */
  | { readonly kind: 'check' }
  /**
   * The current value of what the row sets, its badge before the full, never truncated value ("Effort [Recommended]
   * Medium", OP81). With `view` the row opens that view and draws a chevron after the value.
   */
  | { readonly kind: 'value'; readonly text: string; readonly badge?: ComboBoxBadge; readonly view?: ComboBoxView }
  /** A ⋯ button that opens its own groups as a view; choosing one of them calls `onSelect` with its value. */
  | { readonly kind: 'action'; readonly label: string; readonly items: readonly ComboBoxGroup[] }
  /** A chevron: the row opens `view` in place of being chosen. */
  | { readonly kind: 'chevron'; readonly view: ComboBoxView };

/**
 * A rich row (A9): a leading slot, the title with an optional badge, one muted description line and one trailing slot.
 * Its `value` is what `onSelect` receives and what the list's `value` names; values are unique across the list and its
 * views.
 *
 * @public
 */
export type ComboBoxRow = {
  readonly value: string;
  readonly title: string;
  /** One muted line under the title. */
  readonly description?: string;
  /** After the title, when it qualifies the option ("Medium [Recommended]"). */
  readonly badge?: ComboBoxBadge;
  readonly leading?: ComboBoxRowLeading;
  readonly trailing?: ComboBoxRowTrailing;
  /** More search terms; the title and description already count. */
  readonly keywords?: readonly string[];
  readonly isDisabled?: boolean;
};

/**
 * A card of rows with an optional muted label above it and a footnote below it (OP2, OP20).
 *
 * @public
 */
export type ComboBoxGroup = {
  /** Tells the group apart from the others of its level. */
  readonly key: string;
  readonly label?: string;
  readonly rows: readonly ComboBoxRow[];
  readonly footnote?: string;
};

/**
 * A view a row opens in the same popover, drawer or page (OP19): data, so no surface writes navigation code.
 * `isSearchEnabled: false` hides its own search control while it is open (OP89); its rows still count above (OP94).
 *
 * @public
 */
export type ComboBoxView = {
  /** Tells the view apart from the others its level opens. */
  readonly key: string;
  readonly title: string;
  readonly groups: readonly ComboBoxGroup[];
  readonly isSearchEnabled?: false;
};

/**
 * The properties of {@link ComboBoxResponsive}'s rich-row form (A9): `groups` of data rows in place of items and
 * `renderLabel`, and `value` naming the selected row's value.
 *
 * @public
 */
export type ComboBoxResponsiveRowsProperties = Omit<
  ComboBoxResponsiveProperties<ComboBoxRow>,
  | 'groupedItems'
  | 'renderLabel'
  | 'getValue'
  | 'getKeywords'
  | 'value'
  | 'isDisabled'
  | 'subViews'
  | 'withVirtualization'
  | 'virtualizationHeight'
  | 'isLoadingMore'
  | 'onLoadMore'
  | 'asChildLabel'
> & {
  readonly groups: readonly ComboBoxGroup[];
  /** The selected row's value: it draws the check. */
  readonly value?: string;
};

/** The view a row's ⋯ opens, beside the row's own level. */
const actionViewId = (rowValue: string): string => `combobox-row-actions:${rowValue}`;

/** The view a row opens in place of being chosen: a chevron's, or a value's that names one. */
const rowView = (row: ComboBoxRow): ComboBoxView | undefined => {
  const { trailing } = row;
  if (trailing?.kind === 'chevron') {
    return trailing.view;
  }
  return trailing?.kind === 'value' ? trailing.view : undefined;
};

/** A level of rich rows in the list's item form: its groups as items, the views its rows open as inline sub-views. */
function rowsLevel(groups: readonly ComboBoxGroup[]): {
  groupedItems: Array<GroupedItems<ComboBoxRow>>;
  subViews: Array<InlineSubView<ComboBoxRow>>;
} {
  const subViews: Array<InlineSubView<ComboBoxRow>> = [];
  for (const row of groups.flatMap((group) => group.rows)) {
    const view = rowView(row);
    if (view) {
      subViews.push({
        id: view.key,
        label: view.title,
        title: view.title,
        ...rowsLevel(view.groups),
        ...(view.isSearchEnabled === false ? { isSearchEnabled: false } : {}),
        isInline: true,
      });
    }
    if (row.trailing?.kind === 'action') {
      const { label, items } = row.trailing;
      subViews.push({ id: actionViewId(row.value), label, title: label, ...rowsLevel(items), isInline: true });
    }
  }
  return {
    groupedItems: groups.map((group) => ({
      name: group.label ?? '',
      key: group.key,
      items: [...group.rows],
      ...(group.footnote === undefined ? {} : { footnote: group.footnote }),
    })),
    subViews,
  };
}

/** Find a row by value anywhere in the groups and the views their rows open. */
function findRow(groups: readonly ComboBoxGroup[], value: string | undefined): ComboBoxRow | undefined {
  if (value === undefined) {
    return undefined;
  }
  for (const row of groups.flatMap((group) => group.rows)) {
    if (row.value === value) {
      return row;
    }
    const nested =
      findRow(rowView(row)?.groups ?? [], value) ??
      (row.trailing?.kind === 'action' ? findRow(row.trailing.items, value) : undefined);
    if (nested) {
      return nested;
    }
  }
  return undefined;
}

const rowValue = (row: ComboBoxRow): string => row.value;
const rowKeywords = (row: ComboBoxRow): readonly string[] => [
  row.title,
  ...(row.description === undefined ? [] : [row.description]),
  ...(row.keywords ?? []),
];
const isRowDisabled = (row: ComboBoxRow): boolean => row.isDisabled === true;
const rowSubView = (row: ComboBoxRow): string | undefined => rowView(row)?.key;

/** Opens a view of the list from inside a row (a ⋯ button), so a row stays data. */
const ComboBoxViewOpenerContext = React.createContext<((view: string, returnKey: string) => void) | undefined>(
  undefined,
);

/** A badge after a row's title or before its value. */
function ComboBoxRowBadge({ badge }: { readonly badge: ComboBoxBadge }): React.JSX.Element {
  return (
    <Badge data-slot='combobox-row-badge' variant={badge.tone === 'warning' ? 'warning' : 'muted'}>
      {badge.tone === 'warning' ? <TriangleAlert aria-hidden /> : null}
      {badge.text}
    </Badge>
  );
}

/** {@link ComboBoxResponsive}'s rich-row form: its groups laid out as the item form's groups and inline sub-views. */
function ComboBoxRows({ groups, value, ...properties }: ComboBoxResponsiveRowsProperties): React.JSX.Element {
  const level = React.useMemo(() => rowsLevel(groups), [groups]);
  const selectedRow = React.useMemo(() => findRow(groups, value), [groups, value]);
  return (
    <ComboBoxList<ComboBoxRow>
      {...properties}
      groupedItems={level.groupedItems}
      subViews={level.subViews}
      value={selectedRow}
      getValue={rowValue}
      getKeywords={rowKeywords}
      isDisabled={isRowDisabled}
      getSubViewOf={rowSubView}
      renderLabel={(row, selected) => <ComboBoxRowContent row={row} isSelected={selected?.value === row.value} />}
    />
  );
}

/**
 * A searchable single-choice list: a popover above the trigger on wide screens and a drawer on mobile. Opened from
 * inside a bottom drawer (a floating sheet or a docked workbench pane) or the Settings page on mobile, it pushes a
 * page there instead (OP19, OP93); from inside a side or top drawer, its drawer stacks on it with a Back control.
 *
 * Two forms: items with `groupedItems`, `getValue` and `renderLabel`; or A9's rich rows, `groups` of data rows (title,
 * description, badge, leading icon, a trailing check, value, ⋯ or chevron) with `value` naming the selected row's value.
 * A chevron row's view pushes in the same surface, to any depth.
 *
 * @param props - Items or groups of rows, the selected value, labels and the trigger.
 * @returns The responsive combobox.
 *
 * @public
 */
export function ComboBoxResponsive(props: ComboBoxResponsiveRowsProperties): React.JSX.Element;
/**
 * A searchable single-choice list of the caller's items, drawn by `renderLabel`.
 *
 * @param props - Items, the selected value, labels and the trigger.
 * @returns The responsive combobox.
 *
 * @public
 */
export function ComboBoxResponsive<T>(props: ComboBoxResponsiveProperties<T>): React.JSX.Element;
/**
 * A searchable single-choice list: a popover above the trigger on wide screens and a drawer on mobile, in either form.
 *
 * @param props - The rich-row or the item form's properties.
 * @returns The responsive combobox.
 *
 * @public
 */
export function ComboBoxResponsive<T>(
  props: ComboBoxResponsiveRowsProperties | ComboBoxResponsiveProperties<T>,
): React.JSX.Element {
  if ('groups' in props) {
    return <ComboBoxRows {...props} />;
  }
  return <ComboBoxList {...props} />;
}

/**
 * The content of a rich row (A9), the one row every picker, menu drawer and sheet draws: a leading icon or avatar, the
 * title with its badge and a muted description, and one trailing slot. Selection draws the check, not a fill. It sits
 * inside the list's own row element, so it keeps that element's role and focus model; in a drawer its divider starts
 * at its text, past the leading slot (OP59).
 *
 * @param props - The row and whether it is the selected one.
 * @returns The row's content.
 *
 * @public
 * @example <caption>A model row with a description.</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { ComboBoxRowContent } from '@taucad/ui/components/combobox-responsive';
 *
 * createElement(ComboBoxRowContent, { row: { value: 'm', title: 'Model', description: 'Fast' }, isSelected: true });
 * ```
 */
export function ComboBoxRowContent({
  row,
  isSelected = false,
}: {
  readonly row: ComboBoxRow;
  readonly isSelected?: boolean;
}): React.JSX.Element {
  const openView = React.useContext(ComboBoxViewOpenerContext);
  const { leading, trailing } = row;
  const isChecked =
    trailing?.kind === 'check' || (isSelected && (trailing === undefined || trailing.kind === 'action'));
  return (
    <span data-slot='combobox-row' className='flex w-full min-w-0 items-center gap-[var(--drawer-row-gap,0.5rem)]'>
      {leading === undefined ? null : (
        <span
          data-slot='combobox-row-leading'
          className={cn(
            'flex shrink-0 items-center justify-center',
            'icon' in leading
              ? 'w-[var(--drawer-row-icon,0.875rem)] [&_svg]:size-full'
              : 'size-6 overflow-hidden rounded-full',
          )}
        >
          {'icon' in leading ? leading.icon : leading.avatar}
        </span>
      )}
      <span className='flex min-w-0 flex-1 flex-col'>
        <span className='flex min-w-0 items-center gap-2'>
          <span data-slot='combobox-row-title' className='truncate'>
            {row.title}
          </span>
          {row.badge === undefined ? null : <ComboBoxRowBadge badge={row.badge} />}
        </span>
        {row.description === undefined ? null : (
          <span data-slot='combobox-row-description' className='truncate text-xs text-muted-foreground'>
            {row.description}
          </span>
        )}
      </span>
      {trailing?.kind === 'value' ? (
        <span data-slot='combobox-row-value' className='ml-auto flex shrink-0 items-center gap-2 text-muted-foreground'>
          {trailing.badge === undefined ? null : <ComboBoxRowBadge badge={trailing.badge} />}
          <span className='whitespace-nowrap'>{trailing.text}</span>
          {trailing.view === undefined ? null : <ChevronRight aria-hidden className={menuViewTriggerChevronClass} />}
        </span>
      ) : null}
      {isChecked ? <CheckIcon aria-hidden data-slot='combobox-row-check' className='ml-auto size-4 shrink-0' /> : null}
      {trailing?.kind === 'chevron' ? (
        <ChevronRight aria-hidden className={cn('ml-auto', menuViewTriggerChevronClass)} />
      ) : null}
      {trailing?.kind === 'action' ? (
        <button
          type='button'
          data-slot='combobox-row-action'
          aria-label={trailing.label}
          className={cn(
            'relative -my-1 flex size-7 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:focus-outline',
            /* A 44px hit area under a finger (Rule 1), without growing the row. */
            'touch-target touch-reach-2',
            !isChecked && 'ml-auto',
          )}
          onPointerDown={(event) => {
            event.stopPropagation();
          }}
          onClick={(event) => {
            /* The row itself chooses; its ⋯ opens the row's actions instead. */
            event.stopPropagation();
            event.preventDefault();
            openView?.(actionViewId(row.value), row.value);
          }}
        >
          <MoreIcon aria-hidden className='size-4' />
        </button>
      ) : null}
    </span>
  );
}

function ItemList<T>({
  groupedItems,
  onPick,
  selectedItem,
  renderLabel,
  getValue,
  getKeywords,
  searchPlaceHolder,
  asChildLabel: labelAsChild,
  labelClassName,
  isDisabled,
  emptyListMessage,
  isSearchEnabled = true,
  withVirtualization = false,
  virtualizationHeight = 300,
  isLoadingMore = false,
  onLoadMore,
  subViews,
  getSubViewOf,
  stack,
  search: searchProperty,
  onSearchChange,
  parentTitle,
  isBackInHeader = false,
  header,
  isTouchSheet = false,
  isKeyboardList = false,
  actions = noActions,
}: {
  readonly groupedItems: Array<GroupedItems<T>>;
  readonly onPick: (item: T) => void;
  readonly selectedItem: T | undefined;
  readonly renderLabel: (item: T, selectedItem: T | undefined) => ReactNode;
  readonly getValue: (item: T) => string;
  readonly getKeywords?: (item: T) => readonly string[];
  readonly searchPlaceHolder: string;
  readonly asChildLabel?: boolean;
  readonly labelClassName?: ClassValue;
  readonly isDisabled?: (item: T) => boolean;
  readonly emptyListMessage?: ReactNode;
  readonly isSearchEnabled?: boolean;
  readonly withVirtualization?: boolean;
  /** Pixels, or a CSS length such as `60dvh`. */
  readonly virtualizationHeight?: number | string;
  readonly isLoadingMore?: boolean;
  readonly onLoadMore?: () => void;
  readonly subViews?: ReadonlyArray<ComboBoxSubView<T>>;
  readonly getSubViewOf?: (item: T) => string | undefined;
  readonly stack: ViewStack<string>;
  readonly search?: string;
  readonly onSearchChange?: (search: string) => void;
  /** The list's name, for the Back row's accessible name. */
  readonly parentTitle: string;
  /** A nested drawer's header carries Back, so a sub-view draws no Back row of its own. */
  readonly isBackInHeader?: boolean;
  /** A sheet's header, in place of the inline search field (OP91); inside the list, so arrows and Enter reach it. */
  readonly header?: ReactNode;
  /** A sheet under a finger: no row is highlighted until an arrow key moves the highlight (re-review sN5). */
  readonly isTouchSheet?: boolean;
  /** A popover: with no search field, the list itself takes focus, so arrows and Enter reach its rows. */
  readonly isKeyboardList?: boolean;
  readonly actions?: readonly ComboBoxActionGroup[];
}) {
  const [ownSearch, setOwnSearch] = React.useState('');
  const search = searchProperty ?? ownSearch;
  const { push } = stack;
  const openView = React.useCallback(
    (view: string, returnKey: string): void => {
      push(view, { returnKey });
    },
    [push],
  );
  /* A row that opens a view pushes it rather than being chosen. */
  const pick = (item: T): void => {
    const view = getSubViewOf?.(item);
    if (view === undefined) {
      onPick(item);
    } else {
      stack.push(view, { returnKey: getValue(item) });
    }
  };
  const setSearch = (next: string): void => {
    if (searchProperty === undefined) {
      setOwnSearch(next);
    }
    onSearchChange?.(next);
  };
  const searchControl =
    header ??
    (isSearchEnabled ? (
      <CommandInput placeholder={searchPlaceHolder} value={search} onValueChange={setSearch} />
    ) : null);
  /* With no field to type in, the Command root holds focus: cmdk reads arrows and Enter on it. */
  const listReference = React.useRef<HTMLDivElement>(null);
  const isListFocused = isKeyboardList && searchControl === null;
  const listFocus = isListFocused ? { ref: listReference, tabIndex: -1, className: 'outline-none' } : {};
  /* The popover's open focus lands on the list (below); a later step into a level without a field, which unmounts
     the field that held focus, moves it to the list, unless focus is elsewhere on the page. */
  const isFirstLevel = React.useRef(true);
  React.useEffect(() => {
    if (isFirstLevel.current) {
      isFirstLevel.current = false;
      return;
    }
    const list = listReference.current;
    const surface = list?.closest('[data-slot=popover-content]');
    const active = document.activeElement;
    const isFocusLost = active === null || active === document.body || (surface?.contains(active) ?? false);
    if (isListFocused && list !== null && !list.contains(active) && isFocusLost) {
      list.focus({ preventScroll: true });
    }
  }, [isListFocused, stack.view]);
  const lastSearchLoad = React.useRef('');
  const nonEmptyGroups = React.useMemo(() => groupedItems.filter((group) => group.items.length > 0), [groupedItems]);

  type FlatItem =
    | { type: 'item'; item: T; groupName: string; value: string; keywords: readonly string[] }
    | { type: 'header'; groupName: string };

  // Flatten all items from all groups for virtualization, including group headers
  const flattenedItems = React.useMemo((): FlatItem[] => {
    return nonEmptyGroups.flatMap((group) => [
      { type: 'header', groupName: group.name } as const,
      ...group.items.map(
        (item) =>
          ({
            type: 'item',
            item,
            groupName: group.name,
            value: getValue(item),
            keywords: getKeywords?.(item) ?? [],
          }) as const,
      ),
    ]);
  }, [nonEmptyGroups, getKeywords, getValue]);

  // Filter items based on search
  const filteredItems = React.useMemo((): FlatItem[] => {
    if (!search || !withVirtualization) {
      return flattenedItems;
    }

    const searchLower = search.toLowerCase();

    // Filter items and track which groups still have items
    const filteredItemEntries = flattenedItems.filter(
      (entry) =>
        entry.type === 'item' &&
        (entry.value.toLowerCase().includes(searchLower) ||
          entry.groupName.toLowerCase().includes(searchLower) ||
          entry.keywords.some((keyword) => keyword.toLowerCase().includes(searchLower))),
    );

    // Get unique group names that have matching items
    const groupsWithItems = new Set(filteredItemEntries.map((entry) => (entry as { groupName: string }).groupName));

    // Include headers only for groups that have matching items
    return flattenedItems.filter(
      (entry) =>
        (entry.type === 'header' && groupsWithItems.has(entry.groupName)) ||
        (entry.type === 'item' &&
          (entry.value.toLowerCase().includes(searchLower) ||
            entry.groupName.toLowerCase().includes(searchLower) ||
            entry.keywords.some((keyword) => keyword.toLowerCase().includes(searchLower)))),
    );
  }, [flattenedItems, search, withVirtualization]);

  React.useEffect(() => {
    const key = `${search}\0${String(flattenedItems.length)}`;
    if (
      withVirtualization &&
      search !== '' &&
      filteredItems.length === 0 &&
      onLoadMore !== undefined &&
      !isLoadingMore &&
      lastSearchLoad.current !== key
    ) {
      lastSearchLoad.current = key;
      const searchLoadTimeout = globalThis.setTimeout(onLoadMore, 150);
      return () => {
        globalThis.clearTimeout(searchLoadTimeout);
      };
    }
    return undefined;
  }, [filteredItems.length, flattenedItems.length, isLoadingMore, onLoadMore, search, withVirtualization]);

  // Render individual item or group header
  const renderItem = React.useCallback(
    (index: number) => {
      const itemData = filteredItems[index];
      if (!itemData) {
        return undefined;
      }

      // Render group header
      if (itemData.type === 'header') {
        return (
          <div
            key={`header-${itemData.groupName}`}
            data-slot='combobox-group-heading'
            className={menuGroupHeadingClass}
          >
            {itemData.groupName}
          </div>
        );
      }

      const { item, value, keywords } = itemData;

      return (
        <CommandItem
          key={value}
          asChild={labelAsChild}
          value={value}
          keywords={[itemData.groupName, ...keywords]}
          className={cn(labelClassName)}
          disabled={isDisabled?.(item)}
          onSelect={() => {
            onPick(item);
          }}
        >
          {renderLabel(item, selectedItem)}
        </CommandItem>
      );
    },
    [filteredItems, labelAsChild, labelClassName, isDisabled, renderLabel, selectedItem, onPick],
  );

  if (withVirtualization) {
    return (
      <Command shouldFilter={false} {...listFocus}>
        {searchControl}
        <CommandList>
          {filteredItems.length === 0 ? (
            <CommandEmpty className='mx-2'>{emptyListMessage}</CommandEmpty>
          ) : (
            <Virtuoso
              style={{
                height: typeof virtualizationHeight === 'number' ? `${virtualizationHeight}px` : virtualizationHeight,
              }}
              totalCount={filteredItems.length}
              itemContent={renderItem}
              endReached={onLoadMore}
              // Virtuoso's List component doesn't handle vertical padding correctly due to
              // absolute positioning used for virtualization. Use Header/Footer for vertical
              // spacing instead.
              components={{
                List: (properties) => (
                  <div {...properties} data-slot='combobox-virtual-list' className='flex flex-col gap-0.5 px-1' />
                ),
                Header: () => <div className='h-1' />,
                Footer: isLoadingMore
                  ? () => (
                      <div className='flex items-center gap-2 p-2 text-sm text-muted-foreground'>
                        <Loader />
                        <span>Loading more…</span>
                      </div>
                    )
                  : () => <div className='h-1' />,
              }}
            />
          )}
          <ComboBoxActionGroups groups={actions} isHidden={search !== ''} />
        </CommandList>
      </Command>
    );
  }

  return (
    <ComboBoxViewOpenerContext.Provider value={openView}>
      <NestedItemList
        groupedItems={groupedItems}
        subViews={subViews ?? []}
        stack={stack}
        search={search}
        searchControl={searchControl}
        listFocus={listFocus}
        emptyListMessage={emptyListMessage}
        parentTitle={parentTitle}
        isBackInHeader={isBackInHeader}
        isTouchSheet={isTouchSheet}
        getKeywords={getKeywords}
        isDisabled={isDisabled}
        getSubViewOf={getSubViewOf}
        actions={actions}
        renderItem={(group, item) => {
          const value = getValue(item);
          return (
            <CommandItem
              key={value}
              asChild={labelAsChild}
              value={value}
              keywords={[group, ...(getKeywords?.(item) ?? [])]}
              className={cn(labelClassName)}
              disabled={isDisabled?.(item)}
              aria-haspopup={getSubViewOf?.(item) === undefined ? undefined : 'true'}
              onSelect={() => {
                pick(item);
              }}
            >
              {renderLabel(item, selectedItem)}
            </CommandItem>
          );
        }}
        getValue={getValue}
      />
    </ComboBoxViewOpenerContext.Provider>
  );
}

/** A group's muted footnote below its card (OP20); a drawer moves it to the card's text edge. */
const comboboxGroupFootnoteClass = 'px-2 pt-1 pb-2 text-xs text-muted-foreground';

/** The cmdk values of the rows the list adds; item values are the caller's. */
const viewValue = (id: string): string => `combobox-sub-view:${id}`;
const backValue = 'combobox-view-back';

/** A highlight that names no row: what a touch list holds after a step, so cmdk lights nothing (see `clearHighlight`). */
const noRowValue = 'combobox-no-row:';

/** Merge groups of the same name, keeping first-seen order and dropping repeated items. */
function mergeGroups<T>(groups: ReadonlyArray<GroupedItems<T>>, getValue: (item: T) => string): Array<GroupedItems<T>> {
  const seen = new Set<string>();
  const merged = new Map<string, T[]>();
  for (const group of groups) {
    const items = merged.get(group.name) ?? [];
    merged.set(group.name, items);
    for (const item of group.items) {
      const value = getValue(item);
      if (!seen.has(value)) {
        seen.add(value);
        items.push(item);
      }
    }
  }
  return [...merged].map(([name, items]) => ({ name, items })).filter((group) => group.items.length > 0);
}

/**
 * Order a search's groups and their items by the best match first, scored as cmdk filters them. cmdk does not reorder
 * grouped items itself, so without this the first group in layout order takes the highlight and Enter: typing "jscad"
 * would pick OpenCascade, whose keywords match loosely, over JSCAD. Ties keep layout order.
 */
function rankGroups<T>(
  groups: ReadonlyArray<GroupedItems<T>>,
  search: string,
  score: (group: string, item: T) => number,
): Array<GroupedItems<T>> {
  if (search === '') {
    return [...groups];
  }
  const ranked = groups.map((group) => {
    const items = group.items
      .map((item, index) => ({ item, index, score: score(group.name, item) }))
      .sort((a, b) => b.score - a.score || a.index - b.index);
    return { group: { name: group.name, items: items.map(({ item }) => item) }, best: items[0]?.score ?? 0 };
  });
  return ranked
    .map((entry, index) => ({ ...entry, index }))
    .sort((a, b) => b.best - a.best || a.index - b.index)
    .map(({ group }) => group);
}

/** Whether the row with this value is among the groups and can't be chosen. */
function isValueDisabled<T>(
  groups: ReadonlyArray<GroupedItems<T>>,
  value: string | undefined,
  options: Readonly<{ getValue: (item: T) => string; isDisabled: ((item: T) => boolean) | undefined }>,
): boolean {
  if (!value || options.isDisabled === undefined) {
    return false;
  }
  const item = groups.flatMap((group) => group.items).find((candidate) => options.getValue(candidate) === value);
  return item !== undefined && options.isDisabled(item);
}

/**
 * The list with its sub-views: the open level's groups and a row per sub-view under it; a sub-view's Back row; or,
 * while searching, the matches of the open level and of every level under it, each sub-view's under its title (OP94).
 * Backspace in an empty search steps back, as Escape does.
 */
function NestedItemList<T>({
  groupedItems,
  subViews,
  stack,
  search,
  searchControl,
  listFocus,
  emptyListMessage,
  renderItem,
  getValue,
  getKeywords,
  isDisabled,
  parentTitle,
  isBackInHeader,
  isTouchSheet,
  getSubViewOf,
  actions,
}: {
  readonly getSubViewOf: ((item: T) => string | undefined) | undefined;
  /** The list's actions, drawn at its first level. */
  readonly actions: readonly ComboBoxActionGroup[];
  readonly parentTitle: string;
  readonly isBackInHeader: boolean;
  readonly isTouchSheet: boolean;
  readonly getKeywords: ((item: T) => readonly string[]) | undefined;
  readonly isDisabled: ((item: T) => boolean) | undefined;
  readonly groupedItems: ReadonlyArray<GroupedItems<T>>;
  readonly subViews: ReadonlyArray<ComboBoxSubView<T>>;
  readonly stack: ViewStack<string>;
  readonly search: string;
  readonly searchControl: ReactNode;
  /** The Command root's focus props when it holds focus in place of a search field. */
  readonly listFocus: Readonly<{ ref?: React.Ref<HTMLDivElement>; tabIndex?: number; className?: string }>;
  readonly emptyListMessage: ReactNode;
  readonly renderItem: (group: string, item: T) => React.JSX.Element;
  readonly getValue: (item: T) => string;
}): React.JSX.Element {
  const view = subViewPath(subViews, stack.views).at(-1);
  const levelGroups = view?.groupedItems ?? groupedItems;
  const levelSubViews = view?.subViews ?? (view === undefined ? subViews : []);
  const isSearching = search !== '';
  /* The cmdk list highlights rows itself: a step back highlights the row that opened the view, an open the view's first item. */
  /* Under a finger nothing is highlighted until the keyboard moves the highlight: cmdk's own pick of the first row is
     held back, since Rule 4's fill means "selected" and the check marks the selection. */
  const [highlighted, setHighlighted] = React.useState<string | undefined>(isTouchSheet ? '' : undefined);
  const isKeyboardHighlight = React.useRef(!isTouchSheet);
  const highlight = (value: string): void => {
    if (isKeyboardHighlight.current) {
      setHighlighted(value);
    }
  };
  /*
   * Under a finger a step into or out of a view lights no row. A tap on a row sets cmdk's own value even while the list
   * is controlled, cmdk re-reads the controlled value only when it changes, and an empty value lets it pick the new
   * view's first row: so each clear names a fresh value that matches no row.
   */
  const clearCount = React.useRef(0);
  const clearHighlight = (): void => {
    clearCount.current += 1;
    setHighlighted(`${noRowValue}${clearCount.current}`);
  };
  const { returnedTo, depth } = stack;
  React.useEffect(() => {
    /* A step back lights the row it left for the keyboard. */
    if (returnedTo === undefined) {
      return;
    }
    if (isKeyboardHighlight.current) {
      setHighlighted(returnedTo);
    } else {
      clearHighlight();
    }
  }, [returnedTo, depth]);
  /* A search group's key tells same-title groups apart; a level's own groups are keyed by name. */
  const groups: ReadonlyArray<GroupedItems<T>> = isSearching
    ? searchGroups({ groups: levelGroups, subViews: levelSubViews }, search, {
        getValue,
        getKeywords,
        isNavigation: getSubViewOf === undefined ? undefined : (item) => getSubViewOf(item) !== undefined,
      })
    : levelGroups.filter((group) => group.items.length > 0);
  /* Only sub-views without a row of their own get a trigger row; a rich row opens its own. */
  const triggerSubViews = levelSubViews.filter((subView) => !isInlineView(subView));
  const isFooterShown =
    !isSearching &&
    (triggerSubViews.length > 0 || (view === undefined && actions.some((group) => group.actions.length > 0)));
  /* A search highlights its best match that can be chosen, so Enter picks it from any field, the sheet header's included. */
  const firstMatch = isSearching
    ? groups.flatMap((group) => group.items).find((item) => !(isDisabled?.(item) ?? false))
    : undefined;
  const firstMatchValue = firstMatch === undefined ? undefined : getValue(firstMatch);
  /* With no match left to choose (every one disabled, or none), nothing stays highlighted, so Enter picks nothing. */
  /* The highlighted row turning disabled re-runs the same rule, so a row that can't be chosen never stays lit. */
  const isHighlightDisabled = isSearching && isValueDisabled(groups, highlighted, { getValue, isDisabled });
  React.useEffect(() => {
    if (isSearching) {
      /* '' keeps the list controlled with no row, where `undefined` would hand the highlight back to cmdk. */
      setHighlighted(firstMatchValue ?? '');
    }
  }, [isSearching, firstMatchValue, search, isHighlightDisabled]);
  const open = (subView: ComboBoxSubView<T>): void => {
    stack.push(subView.id, { returnKey: viewValue(subView.id) });
    const first = subView.groupedItems.find((group) => group.items.length > 0)?.items[0];
    if (!isKeyboardHighlight.current) {
      clearHighlight();
      return;
    }
    setHighlighted(
      first === undefined ? (subView.subViews?.[0] ? viewValue(subView.subViews[0].id) : backValue) : getValue(first),
    );
  };
  return (
    <Command
      shouldFilter={false}
      {...listFocus}
      {...(highlighted === undefined ? {} : { value: highlighted })}
      onValueChange={highlight}
      onKeyDownCapture={(event) => {
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          isKeyboardHighlight.current = true;
        }
      }}
      onKeyDown={stepBackOnEmptySearch(search, stack.pop)}
    >
      {searchControl}
      <CommandList key={stack.view} className={viewStackEnterClass(stack.direction)}>
        <CommandEmpty className='mx-2'>{emptyListMessage}</CommandEmpty>
        {view && !isBackInHeader && !isSearching ? (
          /* Back stays under the search field while the view scrolls, as the footer stays over its foot. */
          <ComboBoxPinnedRows edge='top' data-combobox-part='view-header'>
            <CommandGroup forceMount className={menuViewHeaderClass}>
              <CommandItem
                forceMount
                value={backValue}
                data-combobox-part='view-back'
                aria-label={`Back to ${parentTitle}`}
                className={menuViewBackClass}
                onSelect={() => {
                  stack.pop();
                }}
              >
                <ViewStackBackContent />
              </CommandItem>
            </CommandGroup>
          </ComboBoxPinnedRows>
        ) : null}
        {groups.map((group) => (
          <React.Fragment key={group.key ?? group.name}>
            <CommandGroup heading={group.name === '' ? undefined : group.name}>
              {group.items.map((item) => renderItem(group.name, item))}
            </CommandGroup>
            {group.footnote === undefined || isSearching ? null : (
              <p data-slot='combobox-group-footnote' className={comboboxGroupFootnoteClass}>
                {group.footnote}
              </p>
            )}
          </React.Fragment>
        ))}
        {/* The rows that close the level (its sub-views' triggers, then the first level's actions) are its footer: in a
            popover pinned under the choices while they scroll, in a sheet laid out in the flow. A search hides them. */}
        {isFooterShown ? (
          <ComboBoxPinnedRows edge='bottom' isPinned={!isBackInHeader} data-combobox-part='view-footer'>
            {triggerSubViews.length === 0 ? null : (
              <CommandGroup data-combobox-part='sub-views' className={menuViewFooterClass}>
                {triggerSubViews.map((subView) => (
                  <CommandItem
                    key={subView.id}
                    value={viewValue(subView.id)}
                    keywords={[subView.title]}
                    data-combobox-part='sub-view-trigger'
                    aria-haspopup='true'
                    className={comboboxViewTriggerClass}
                    onSelect={() => {
                      open(subView);
                    }}
                  >
                    {subView.label}
                    <ChevronRight aria-hidden className={menuViewTriggerChevronClass} />
                  </CommandItem>
                ))}
              </CommandGroup>
            )}
            <ComboBoxActionGroups groups={actions} isShown={view === undefined} />
          </ComboBoxPinnedRows>
        ) : null}
      </CommandList>
    </Command>
  );
}

const noActions: readonly ComboBoxActionGroup[] = [];

/**
 * Rows pinned to an edge of a command list while its other rows scroll: a sub-view's Back under the search field, a
 * level's footer ("More kernels", "Add models") over its foot. The rows stay in the list, so arrows and Enter reach them
 * as any row; the list's scroll padding on that edge is the rows' height, kept current through one `ResizeObserver`, so
 * cmdk's scroll into view stops clear of them. Unpinned (a sheet, whose drawer scrolls its rows), they sit in the flow.
 *
 * @param props - The edge to pin to, whether to pin, and the rows.
 * @returns The rows, pinned to the edge.
 *
 * @public
 * @example <caption>Pin a list's "More models" row under its choices.</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { ComboBoxPinnedRows } from '@taucad/ui/components/combobox-responsive';
 *
 * createElement(ComboBoxPinnedRows, { edge: 'bottom' }, 'More models');
 * ```
 */
export function ComboBoxPinnedRows({
  edge,
  isPinned = true,
  className,
  ...properties
}: React.ComponentProps<'div'> & {
  /** The list's edge the rows stay on. */
  readonly edge: 'top' | 'bottom';
  /** Whether the rows stay on the edge; `false` lays them out in the flow. */
  readonly isPinned?: boolean;
}): React.JSX.Element {
  const [element, setElement] = React.useState<HTMLDivElement | undefined>(undefined);
  const ref = React.useCallback<React.RefCallback<HTMLDivElement>>((node) => {
    setElement(node ?? undefined);
  }, []);
  React.useEffect(() => {
    const list = element?.closest<HTMLElement>('[data-slot=command-list]');
    if (!isPinned || element === undefined || !list || typeof ResizeObserver === 'undefined') {
      return undefined;
    }
    const property = edge === 'top' ? 'scrollPaddingTop' : 'scrollPaddingBottom';
    const observer = new ResizeObserver(() => {
      list.style[property] = `${element.offsetHeight}px`;
    });
    observer.observe(element);
    return () => {
      observer.disconnect();
      list.style[property] = '';
    };
  }, [element, edge, isPinned]);
  return (
    <div
      data-slot='combobox-pinned-rows'
      data-edge={edge}
      data-pinned={isPinned ? '' : undefined}
      className={cn(isPinned && ['sticky z-10 bg-popover', edge === 'top' ? 'top-0' : 'bottom-0'], className)}
      {...properties}
      ref={ref}
    />
  );
}

/**
 * The phone sheet every command list in a drawer is drawn in, a responsive combobox's and any sheet built on `Command`
 * (the composer's agent and model sheet): the drawer list's row text (`DrawerList`, the sheet tier), each group a card
 * on the drawer's ground with its heading above it (`drawer-command-cards`), the rows at the drawer's 16px edge
 * (`drawer-command-rows`), the actions as cards in the flow (`drawer-command-actions`), and the `Command` as tall as
 * its rows, so the drawer, not a capped list inside it, scrolls them (OP79). A list drawn outside it keeps a popover's
 * smaller type and its own scroller, the failure this owner exists to rule out.
 *
 * @param props - The drawer list's own properties, its rows as children, and whether the sheet is a pushed page.
 * @returns A drawer list laying out the command lists inside it as the sheet tier.
 *
 * @public
 * @example <caption>Draw a command list in a phone drawer.</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { ComboBoxSheetList } from '@taucad/ui/components/combobox-responsive';
 *
 * createElement(ComboBoxSheetList, null, 'rows');
 * ```
 */
export function ComboBoxSheetList({
  isPage = false,
  className,
  ...properties
}: React.ComponentProps<typeof DrawerList> & {
  /** Whether the sheet is a page pushed in a drawer, whose own content does not size its command lists. */
  readonly isPage?: boolean;
}): React.JSX.Element {
  return (
    <DrawerList
      {...properties}
      /* The list's Command grows with its rows and lets its header stick to the drawer's top as the sheet scrolls (OP79). */
      className={cn(
        'drawer-command-rows drawer-command-cards drawer-command-actions contents drawer-inset-hairlines [&_[data-slot=command]]:h-auto [&_[data-slot=command]]:overflow-visible',
        isPage &&
          '[&_[data-slot=command-item]]:min-h-touch-row [&_[data-slot=command-list]]:max-h-none [&_[data-slot=command-list]]:overflow-visible',
        className,
      )}
    />
  );
}

/** The cmdk value of an action's row. */
const actionValue = (id: string): string => `combobox-action:${id}`;

/**
 * A list's actions (see {@link ComboBoxAction}): each group a command group, so a drawer draws it as a card of standard
 * rows (`drawer-command-cards`), its rows the shared rich row, so an icon sits in the row's icon slot. In a popover
 * each group is the menu's closing band, pinned under the choices by the {@link ComboBoxPinnedRows} footer that holds
 * it; a sheet, whose header carries Back, lays its cards out in the flow.
 *
 * @param props - The action groups, whether the level shows them, and whether a search hides them.
 * @returns The actions, or nothing when no group has an action to show.
 *
 * @public
 * @example <caption>Close a model list with its Add models action.</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { ComboBoxActionGroups } from '@taucad/ui/components/combobox-responsive';
 *
 * createElement(ComboBoxActionGroups, {
 *   groups: [{ id: 'add', actions: [{ id: 'add-models', label: 'Add models', onSelect: () => undefined }] }],
 * });
 * ```
 */
export function ComboBoxActionGroups({
  groups,
  isShown = true,
  isHidden = false,
}: {
  readonly groups: readonly ComboBoxActionGroup[];
  /** Whether the open level draws actions: the list's first. */
  readonly isShown?: boolean;
  /** Whether a search hides them. */
  readonly isHidden?: boolean;
}): React.JSX.Element | undefined {
  const shown = isShown && !isHidden ? groups.filter((group) => group.actions.length > 0) : [];
  if (shown.length === 0) {
    return undefined;
  }
  return (
    <div data-combobox-part='actions'>
      {shown.map((group) => (
        <CommandGroup key={group.id} data-combobox-part='action-group' className={menuViewFooterClass}>
          {group.actions.map((action) => (
            <CommandItem
              key={action.id}
              value={actionValue(action.id)}
              data-combobox-part='action'
              disabled={action.isDisabled}
              onSelect={action.onSelect}
            >
              <ComboBoxRowContent
                row={{
                  value: action.id,
                  title: action.label,
                  ...(action.icon === undefined ? {} : { leading: { icon: action.icon } }),
                }}
              />
            </CommandItem>
          ))}
        </CommandGroup>
      ))}
    </div>
  );
}

/** A group of search results, keyed apart from its title. */
type SearchGroup<T> = GroupedItems<T> & Readonly<{ key: string }>;

/**
 * A level's search results: its own matches by group, best first, then each sub-view's under its title, depth first.
 * An item is listed once, at the first level that has it.
 *
 * @param level - The open level's groups and the sub-views under it.
 * @param search - The search text.
 * @param items - How an item's value and keywords are read.
 * @returns The groups that match, own level first.
 */
function searchGroups<T>(
  level: { readonly groups: ReadonlyArray<GroupedItems<T>>; readonly subViews: ReadonlyArray<ComboBoxSubView<T>> },
  search: string,
  items: {
    readonly getValue: (item: T) => string;
    readonly getKeywords: ((item: T) => readonly string[]) | undefined;
    /** A row that only opens a view is navigation, never a match (OP91): its view's items are. */
    readonly isNavigation?: ((item: T) => boolean) | undefined;
  },
): Array<SearchGroup<T>> {
  const { groups: levelGroups, subViews: levelSubViews } = level;
  const { getValue, getKeywords, isNavigation } = items;
  const seen = new Set<string>();
  const score = (keywords: readonly string[], item: T): number =>
    defaultFilter?.(getValue(item), search, [...keywords, ...(getKeywords?.(item) ?? [])]) ?? 0;
  const matching = (groups: ReadonlyArray<GroupedItems<T>>, extra: readonly string[]): Array<GroupedItems<T>> =>
    groups.map((group) => ({
      name: group.name,
      items: group.items.filter((item) => {
        const value = getValue(item);
        if (isNavigation?.(item) === true || seen.has(value) || score([group.name, ...extra], item) <= 0) {
          return false;
        }
        seen.add(value);
        return true;
      }),
    }));
  const own = rankGroups(mergeGroups(matching(levelGroups, []), getValue), search, (group, item) =>
    score([group], item),
  );
  const nested: Array<SearchGroup<T>> = [];
  const visit = (subView: ComboBoxSubView<T>, trail: readonly string[], ids: readonly string[]): void => {
    const path = [...ids, subView.id];
    const items = matching(subView.groupedItems, [...trail, subView.title]).flatMap((group) => group.items);
    if (items.length > 0) {
      nested.push({ name: subView.title, items, key: `view:${path.join('/')}` });
    }
    for (const child of subView.subViews ?? []) {
      visit(child, [...trail, subView.title], path);
    }
  };
  for (const subView of levelSubViews) {
    visit(subView, [], []);
  }
  /* A group's title is for display; its key tells this level's group from a sub-view's of the same title. */
  return [...own.map((group) => ({ ...group, key: `level:${group.name}` })), ...nested].filter(
    (group) => group.items.length > 0,
  );
}
