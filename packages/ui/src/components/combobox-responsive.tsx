import type { ReactNode } from 'react';
import React from 'react';
import type { ClassValue } from 'clsx';
import { ChevronRight, XIcon } from 'lucide-react';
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
  useViewStack,
  ViewStackBackContent,
  viewStackEnterClass,
} from '#components/view-stack.js';
import type { ViewStack } from '#components/view-stack.js';
import { Loader } from '#components/loader.js';
import { ComboBoxBackAction, ComboBoxSearchHeader, resolveSearchEnabled } from '#components/combobox-search.js';
import type { ComboBoxSearchSetting } from '#components/combobox-search.js';

/** A phone list laid out at the drawer's full height, under its header (OP79); the drawer scrolls it at its top snap. */
/** The elements a popover's opening focus can land on: its tab stops, in document order. */
const tabbableSelector =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

const drawerListHeight = 'calc(100dvh - env(safe-area-inset-top) - var(--drawer-bar-height) - var(--spacing) * 6)';

const coarsePointerQuery = '(pointer: coarse)';
const subscribeCoarsePointer = (onChange: () => void): (() => void) => {
  if (typeof globalThis.matchMedia !== 'function') {
    return () => undefined;
  }
  const query = globalThis.matchMedia(coarsePointerQuery);
  query.addEventListener('change', onChange);
  return () => {
    query.removeEventListener('change', onChange);
  };
};
const readCoarsePointer = (): boolean =>
  typeof globalThis.matchMedia === 'function' && globalThis.matchMedia(coarsePointerQuery).matches;
const readNoCoarsePointer = (): boolean => false;

/** Whether the primary pointer is a finger: a touch sheet opens with no highlighted row (re-review sN5). */
function useIsCoarsePointer(): boolean {
  return React.useSyncExternalStore(subscribeCoarsePointer, readCoarsePointer, readNoCoarsePointer);
}

type GroupedItems<T> = {
  name: string;
  items: T[];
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
   * `false` hides this view's own search control while it is open (OP89). Its items still count toward the levels
   * above and a search typed there lists them (OP94).
   */
  readonly isSearchEnabled?: false;
};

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

type ComboBoxResponsiveProperties<T> = Omit<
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
  /** Rendered below the command list (outside keyboard navigation). */
  readonly footer?: ReactNode;
  /** Rows that open sub-views of more items in the same popover or drawer. Not combined with virtualization. */
  readonly subViews?: ReadonlyArray<ComboBoxSubView<T>>;
  /** Controlled search text; omit to let the list own it. */
  readonly search?: string;
  readonly onSearchChange?: (search: string) => void;
};

/**
 * A searchable single-choice list: a popover above the trigger on wide screens and a drawer on mobile.
 * Opened from inside another drawer, the drawer stacks on it and offers a Back control.
 *
 * @param props - Items, the selected value, labels and the trigger.
 * @returns The responsive combobox.
 *
 * @public
 */
export function ComboBoxResponsive<T>({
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
  footer,
  subViews,
  search,
  onSearchChange,
  ...properties
}: ComboBoxResponsiveProperties<T>): React.JSX.Element {
  const stack = useViewStack<string>('root');
  const [uncontrolledOpen, setUncontrolledOpen] = React.useState(false);
  const isControlled = isOpenProperty !== undefined;
  const open = isControlled ? isOpenProperty : uncontrolledOpen;
  const isMobile = useIsMobile();
  const isCoarsePointer = useIsCoarsePointer();
  const isInsideDrawer = useIsInsideDrawer();
  const isNested = isNestedProperty ?? isInsideDrawer;
  const openPath = subViewPath(subViews ?? [], stack.views);
  const openSubView = openPath.at(-1);
  const backTitle = openPath.at(-2)?.title ?? title;
  /* Search per level (OP91, OP92 (2)): the open level decides from its own subtree; `false` on a view hides its field. */
  const isLevelSearchEnabled =
    resolveSearchEnabled(isSearchEnabled, openSubView ?? { groupedItems, subViews: subViews ?? [] }, {
      isPaged: onLoadMore !== undefined,
    }) && openSubView?.isSearchEnabled !== false;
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
    const shouldClose = shouldCloseOnSelect?.(resolved) ?? true;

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
      closeFocusReference.current = onClose !== undefined;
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
          <XIcon aria-hidden className='size-5' strokeWidth={1.5} />
        </DrawerAction>
      </DrawerClose>
    );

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
                  {openSubView?.title ?? title}
                </DrawerTitle>
              </DrawerBar>
              <DrawerDivider />
            </>
          )}
          <DrawerDescription className='sr-only' id='drawer-description'>
            {description}
          </DrawerDescription>
          <DrawerList
            /* The list's Command grows with its rows and lets its header stick to the drawer's top as the sheet scrolls (OP79). */
            className='drawer-command-rows drawer-command-cards contents drawer-inset-hairlines [&_[data-slot=command]]:h-auto [&_[data-slot=command]]:overflow-visible'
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
              /* A phone's list is laid out at the drawer's full height (OP79): at 50% the rest waits below the
                 screen, and the drawer reaches full to show it. */
              virtualizationHeight={drawerListHeight}
              isLoadingMore={isLoadingMore}
              onLoadMore={onLoadMore}
              subViews={subViews}
              stack={stack}
              search={currentSearch}
              parentTitle={backTitle}
              isBackInHeader
              isTouchSheet={isCoarsePointer}
              onSearchChange={setCurrentSearch}
              header={
                isLevelSearchEnabled ? (
                  <ComboBoxSearchHeader
                    title={openSubView?.title ?? title}
                    titleId='drawer-title'
                    start={drawerStart}
                    isSearchEnabled
                    isSearchOpen={isSheetSearchShown}
                    search={currentSearch}
                    placeholder={searchPlaceHolder}
                    onSearchOpenChange={setIsSearchOpen}
                    onSearchChange={setCurrentSearch}
                  />
                ) : undefined
              }
            />
            {footer}
          </DrawerList>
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
        <>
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
            stack={stack}
            search={currentSearch}
            parentTitle={backTitle}
            isKeyboardList
            onSearchChange={setCurrentSearch}
          />
          {footer}
        </>
      </PopoverContent>
    </Popover>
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
  stack,
  search: searchProperty,
  onSearchChange,
  parentTitle,
  isBackInHeader = false,
  header,
  isTouchSheet = false,
  isKeyboardList = false,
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
}) {
  const [ownSearch, setOwnSearch] = React.useState('');
  const search = searchProperty ?? ownSearch;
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
        </CommandList>
      </Command>
    );
  }

  return (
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
            onSelect={() => {
              onPick(item);
            }}
          >
            {renderLabel(item, selectedItem)}
          </CommandItem>
        );
      }}
      getValue={getValue}
    />
  );
}

/** The cmdk values of the rows the list adds; item values are the caller's. */
const viewValue = (id: string): string => `combobox-sub-view:${id}`;
const backValue = 'combobox-view-back';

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
}: {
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
  const { returnedTo, depth } = stack;
  React.useEffect(() => {
    if (returnedTo !== undefined) {
      setHighlighted(returnedTo);
    }
  }, [returnedTo, depth]);
  /* A search group's key tells same-title groups apart; a level's own groups are keyed by name. */
  const groups: ReadonlyArray<GroupedItems<T> & Readonly<{ key?: string }>> = isSearching
    ? searchGroups({ groups: levelGroups, subViews: levelSubViews }, search, { getValue, getKeywords })
    : levelGroups.filter((group) => group.items.length > 0);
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
          <CommandGroup forceMount className={menuViewHeaderClass}>
            <CommandItem
              forceMount
              value={backValue}
              data-slot='combobox-view-back'
              aria-label={`Back to ${parentTitle}`}
              className={menuViewBackClass}
              onSelect={() => {
                stack.pop();
              }}
            >
              <ViewStackBackContent />
            </CommandItem>
          </CommandGroup>
        ) : null}
        {groups.map((group) => (
          <CommandGroup key={group.key ?? group.name} heading={group.name}>
            {group.items.map((item) => renderItem(group.name, item))}
          </CommandGroup>
        ))}
        {isSearching || levelSubViews.length === 0 ? null : (
          <CommandGroup data-slot='combobox-sub-views' className={menuViewFooterClass}>
            {levelSubViews.map((subView) => (
              <CommandItem
                key={subView.id}
                value={viewValue(subView.id)}
                keywords={[subView.title]}
                data-slot='combobox-sub-view-trigger'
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
      </CommandList>
    </Command>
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
  items: { readonly getValue: (item: T) => string; readonly getKeywords: ((item: T) => readonly string[]) | undefined },
): Array<SearchGroup<T>> {
  const { groups: levelGroups, subViews: levelSubViews } = level;
  const { getValue, getKeywords } = items;
  const seen = new Set<string>();
  const score = (keywords: readonly string[], item: T): number =>
    defaultFilter?.(getValue(item), search, [...keywords, ...(getKeywords?.(item) ?? [])]) ?? 0;
  const matching = (groups: ReadonlyArray<GroupedItems<T>>, extra: readonly string[]): Array<GroupedItems<T>> =>
    groups.map((group) => ({
      name: group.name,
      items: group.items.filter((item) => {
        const value = getValue(item);
        if (seen.has(value) || score([group.name, ...extra], item) <= 0) {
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
