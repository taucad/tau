import { Search } from 'lucide-react';
import { CloseIcon } from '@taucad/ui/components/close-icon';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  createContext,
  useContext,
} from 'react';
import { defaultFilter } from 'cmdk';
import { useVirtualizer } from '@tanstack/react-virtual';
import { Topic } from '@taucad/events';
import { Fragment } from 'react/jsx-runtime';
import { useNavigate } from 'react-router';
import { Button } from '@taucad/ui/components/button';
import {
  Command,
  CommandDialog,
  CommandInput,
  CommandList,
  CommandEmpty,
  CommandItem,
} from '@taucad/ui/components/command';
import {
  Drawer,
  DrawerBar,
  DrawerClose,
  DrawerContent,
  DrawerDescription,
  DrawerTitle,
  DrawerTrigger,
} from '@taucad/ui/components/drawer';
import { ControlSurface } from '@taucad/ui/components/control-surface';
import { searchSurfaceFrame, useSearchSurface } from '@taucad/ui/components/search-surface';
import { useKeybinding } from '@taucad/ui/components/keyboard';
import { KeyShortcut } from '@taucad/ui/components/key-shortcut';
import type { KeyCombination } from '@taucad/ui/utils/keys';
import { menuGroupHeadingClass, menuItemLayoutClass } from '@taucad/ui/components/menu.variants';
import { cn } from '@taucad/ui/utils/cn';
import { useTypedMatches } from '#hooks/use-typed-matches.js';
import { SidebarMenuButton, SidebarMenuItem, useSidebar } from '#components/ui/sidebar.js';
import { ProjectNavigationCommandItems } from '#components/nav/project-navigation-command-items.js';

/**
 * The page's palette registry: each registration id's items, and their aggregate for the open palette.
 *
 * It is a store, not React state, so a registration renders nothing while the palette is closed: on a project open
 * the route's items register again as their facts arrive, and as provider state every one re-rendered the sidebar's
 * Search trigger and the closed dialog under it (UI review U2). Only the open palette's results subscribe.
 */
type CommandPaletteRegistry = {
  readonly registerItems: (id: string, items: CommandPaletteItem[]) => void;
  readonly unregisterItems: (id: string) => void;
  readonly subscribe: (listener: () => void) => () => void;
  readonly getItems: () => CommandPaletteItem[];
};

/**
 * Creates an empty palette registry.
 * @returns The registry.
 */
function createCommandPaletteRegistry(): CommandPaletteRegistry {
  const itemsById = new Map<string, CommandPaletteItem[]>();
  const changes = new Topic<void>({ name: 'command-palette-registry' });
  let aggregate: CommandPaletteItem[] | undefined;

  const publish = (): void => {
    aggregate = undefined;
    changes.emit();
  };

  return {
    registerItems(id, items) {
      // Defensive: `useCommandPaletteItems` unregisters an id before it registers it again, so it never repeats one.
      if (itemsById.get(id) === items) {
        return;
      }
      /* A bare call keeps a present id in place, as a `Map` keeps a key. Through `useCommandPaletteItems`, a change
       * unregisters then registers, so the id moves to the end of its depth, as it did before this was a store. */
      itemsById.set(id, items);
      publish();
    },
    unregisterItems(id) {
      if (itemsById.delete(id)) {
        publish();
      }
    },
    subscribe(listener) {
      return changes.subscribe(listener);
    },
    getItems() {
      // Child route commands first: sort the registrations by route depth (slashes in the id), deeper first.
      aggregate ??= [...itemsById.entries()]
        .sort(([idA], [idB]) => (idB.match(/\//g) ?? []).length - (idA.match(/\//g) ?? []).length)
        .flatMap(([, items]) => items);
      return aggregate;
    },
  };
}

const CommandPaletteContext = createContext<CommandPaletteRegistry | undefined>(undefined);

/**
 * The registered items, for the open palette's results only.
 * @returns Every registered item, child routes' first.
 */
function useRegisteredCommandPaletteItems(): CommandPaletteItem[] {
  const registry = useContext(CommandPaletteContext);
  if (!registry) {
    throw new Error('The command palette must be rendered within CommandPaletteProvider');
  }
  return useSyncExternalStore(registry.subscribe, registry.getItems, registry.getItems);
}

/**
 * Hook for creating and registering command palette items
 * @param matchId - Unique identifier for this registration (typically match.id from the route)
 * @param factory - Function that creates the command palette items
 * @param dependencies - Dependencies array for memoization
 */
export function useCommandPaletteItems(
  matchId: string,
  factory: () => CommandPaletteItem[],
  dependencies: React.DependencyList,
): void {
  const context = useContext(CommandPaletteContext);

  if (!context) {
    throw new Error('useCommandPaletteItems must be used within CommandPaletteProvider');
  }

  // oxlint-disable-next-line react-hooks/exhaustive-deps -- dependencies are provided by caller
  const items = useMemo(factory, dependencies);

  useEffect(() => {
    context.registerItems(matchId, items);
    return () => {
      context.unregisterItems(matchId);
    };
  }, [context, matchId, items]);
}

export type CommandPaletteItem = {
  id: string;
  label: string;
  /** Muted line under the label that tells similarly named items apart. */
  detail?: string;
  searchValue?: string;
  group: string;
  icon: React.JSX.Element;
  action?: () => void;
  disabled?: boolean;
  shortcut?: string;
  link?: string;
  visible?: boolean;
  /** One of the recent projects the phone search sheet lists before anything is typed (OP95), in this order. */
  isRecent?: boolean;
  /** A recovery action (a failed read's Retry): the phone search sheet lists it before anything is typed, above Recents. */
  isRecovery?: boolean;
};

/**
 * The 80 × 60 frame for a project or example image in a search result: the whole 4:3 thumbnail,
 * or `fallback` while there is none.
 */
export function CommandPaletteThumbnail({
  src,
  fallback,
}: {
  readonly src?: string;
  readonly fallback?: React.ReactNode;
}): React.JSX.Element {
  return (
    <span
      data-slot='command-palette-thumbnail'
      className='flex h-15 w-20 items-center justify-center overflow-hidden rounded-xs bg-muted ring-1 ring-border'
    >
      {src ? <img src={src} alt='' className='size-full object-contain' /> : fallback}
    </span>
  );
}

function CommandPaletteItemLabel({
  item,
  isTitleOnly = false,
}: {
  readonly item: CommandPaletteItem;
  /** The phone sheet's rows are the title alone (OP101). */
  readonly isTitleOnly?: boolean;
}): React.JSX.Element {
  return (
    <div className={cn(menuItemLayoutClass, 'min-w-0')}>
      {/* A title-only row keeps the drawer's 44px row: a project's thumbnail shrinks to 28px. */}
      <span
        className={cn(
          'shrink-0',
          isTitleOnly && '[&_[data-slot=command-palette-thumbnail]]:h-7 [&_[data-slot=command-palette-thumbnail]]:w-9',
        )}
      >
        {item.icon}
      </span>
      {item.detail && !isTitleOnly ? (
        <div className='flex min-w-0 flex-col'>
          <span className='truncate'>{item.label}</span>
          <span className='truncate text-xs text-muted-foreground'>{item.detail}</span>
        </div>
      ) : (
        <span className={cn(isTitleOnly && 'truncate')}>{item.label}</span>
      )}
    </div>
  );
}

/** The phone search sheet's field: every entry to "Search projects and commands" opens it below `md` (OP95). */
const searchSheetPlaceholder = 'Search projects and commands';

/*
 * OP100: the sheet header's search field is the chrome capsule at the one phone field height (36 px, 2026-12-14), the
 * row text, and a 20 px glyph inset 8 px, as the shared `SearchInput` draws it in a `sheet`; the field is cmdk's own so
 * the list keeps its keyboard. Its height outranks the drawer's touch-row height for command fields (`!`).
 */
const searchSheetFieldClass =
  'h-(--field-search-size)! rounded-full pl-[calc((var(--field-search-size)-1.25rem)/2+1.75rem)] text-(length:--text-row) text-ellipsis [box-shadow:var(--sheet-control-shadow)] placeholder:text-(length:--text-row) pointer-coarse:text-(length:--text-row)';

const commandValue = (item: CommandPaletteItem): string => `${item.searchValue ?? item.label} ${item.id}`;

type CommandPaletteRow =
  | { readonly kind: 'heading'; readonly key: string; readonly group: string }
  | {
      readonly kind: 'item';
      readonly key: string;
      readonly item: CommandPaletteItem;
    };

/**
 * Ranks items the way cmdk would — drop non-matches, then order each group and the
 * groups by best score — so the list only mounts the rows in view instead of handing
 * cmdk every item to filter.
 * @param items - Every registered palette item.
 * @param search - The current query; empty keeps registration order.
 * @returns Flat heading and item rows for the virtualized list.
 */
export function rankCommandPaletteRows(items: readonly CommandPaletteItem[], search: string): CommandPaletteRow[] {
  const groups = new Map<
    string,
    {
      score: number;
      matches: Array<{ item: CommandPaletteItem; score: number }>;
    }
  >();

  for (const item of items) {
    if (item.visible === false) {
      continue;
    }
    const score = search ? (defaultFilter?.(commandValue(item), search) ?? 0) : 1;
    if (score <= 0) {
      continue;
    }
    const group = groups.get(item.group) ?? { score: 0, matches: [] };
    group.matches.push({ item, score });
    group.score = Math.max(group.score, score);
    groups.set(item.group, group);
  }

  return [...groups]
    .sort(([, left], [, right]) => right.score - left.score)
    .flatMap(([name, group]): CommandPaletteRow[] => [
      { kind: 'heading', key: `group-${name}`, group: name },
      ...group.matches
        .sort((left, right) => right.score - left.score)
        .map(
          ({ item }): CommandPaletteRow => ({
            kind: 'item',
            key: item.id,
            item,
          }),
        ),
    ]);
}

/** The heading the phone search sheet lists its recent projects under before anything is typed (OP95). */
const recentsGroup = 'Recents';

/**
 * The phone search sheet's rows: with an empty query any recovery actions under their groups, then one "Recents" group
 * of recent projects; once typing, the ranked rows of {@link rankCommandPaletteRows}.
 * @param items - Every registered palette item.
 * @param search - The current query.
 * @returns Flat heading and item rows for the virtualized list.
 */
export function rankSearchSheetRows(items: readonly CommandPaletteItem[], search: string): CommandPaletteRow[] {
  if (search) {
    return rankCommandPaletteRows(items, search);
  }
  const recovery = items.filter((item) => item.isRecovery === true && item.visible !== false);
  const recents = items.filter((item) => item.isRecent === true && item.visible !== false);
  return [
    ...rankCommandPaletteRows(recovery, ''),
    ...(recents.length === 0
      ? []
      : [
          { kind: 'heading', key: `group-${recentsGroup}`, group: recentsGroup } as const,
          ...recents.map((item): CommandPaletteRow => ({ kind: 'item', key: item.id, item })),
        ]),
  ];
}

type CommandPaletteResultsProperties = {
  readonly onRun: (item: CommandPaletteItem) => void;
  /** Sizes the result list; the dialog keeps the list's own maximum height. */
  readonly listClassName?: string;
  /**
   * The phone search sheet (OP95, OP100): the field is the header's chrome capsule beside this control (its Close), the
   * rows are titles in a drawer's geometry, and an empty query lists the recent projects.
   */
  readonly inputAction?: React.ReactNode;
};

/**
 * Mounted only while the dialog is open, so the query resets on every open. It is the registry's only reader, so a
 * registration while the palette is closed renders nothing.
 */
export function CommandPaletteResults({
  onRun,
  listClassName,
  inputAction,
}: CommandPaletteResultsProperties): React.JSX.Element {
  const items = useRegisteredCommandPaletteItems();
  const [search, setSearch] = useState('');
  const listRef = useRef<HTMLDivElement>(null);
  // A field with an action is the phone search sheet's header, so the results take a drawer's row geometry.
  const isDrawer = inputAction !== undefined;
  const rows = useMemo(
    () => (isDrawer ? rankSearchSheetRows(items, search) : rankCommandPaletteRows(items, search)),
    [isDrawer, items, search],
  );

  /*
   * Rows mount only around the viewport. The item overscan also keeps the next rows
   * mounted, because cmdk's arrow keys can only move to an item that is in the DOM.
   */
  // oxlint-disable-next-line react/incompatible-library -- TanStack Virtual returns mutable functions that cannot be compiler-memoized safely.
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => listRef.current,
    estimateSize: (index) => {
      const row = rows[index];
      // Detailed rows are projects and examples, which lead with a 60 px tall thumbnail.
      return row?.kind === 'item' ? (row.item.detail ? 68 : 30) : 24;
    },
    getItemKey: (index) => rows[index]?.key ?? index,
    overscan: 8,
  });

  const onSearchChange = (value: string): void => {
    setSearch(value);
    virtualizer.scrollToOffset(0);
  };

  return (
    <>
      {inputAction ? (
        /* OP100: the shared sheet header, the chrome capsule field in its title place and Close at its end; no hairline
           under it. The field is the list's own, so arrows and Enter drive the rows. */
        <DrawerBar className='[&_[data-slot=command-input-wrapper]]:min-w-0 [&_[data-slot=command-input-wrapper]]:flex-1 [&_[data-slot=command-input-wrapper]]:p-0 [&_[data-slot=command-input-wrapper]]:touch-reach-y-1 [&_[data-slot=command-input-wrapper]>svg]:left-[calc((var(--field-search-size)-1.25rem)/2)] [&_[data-slot=command-input-wrapper]>svg]:size-5 [&_[data-slot=command-input-wrapper]>svg]:text-muted-foreground [&_[data-slot=command-input-wrapper]>svg]:opacity-100'>
          <CommandInput
            autoFocus
            placeholder={searchSheetPlaceholder}
            value={search}
            className={searchSheetFieldClass}
            onValueChange={onSearchChange}
          />
          {inputAction}
        </DrawerBar>
      ) : (
        <CommandInput
          className='h-9 border-0 bg-transparent px-3 text-base text-ellipsis shadow-none focus-visible:outline-none dark:bg-transparent'
          placeholder='Search projects, chats, and actions…'
          value={search}
          onValueChange={onSearchChange}
        />
      )}
      <CommandList ref={listRef} className={cn('py-0', isDrawer && 'drawer-row-dividers', listClassName)}>
        {/* An empty query in the sheet lists the recents, or nothing yet: no "no results" before a search. */}
        {rows.length === 0 && (search || !isDrawer) ? <CommandEmpty>No results found.</CommandEmpty> : null}
        <div className='relative w-full' style={{ height: virtualizer.getTotalSize() }}>
          {virtualizer.getVirtualItems().map((virtualRow) => {
            const row = rows[virtualRow.index];
            return row ? (
              <div
                key={virtualRow.key}
                ref={virtualizer.measureElement}
                data-index={virtualRow.index}
                className={cn(
                  'absolute inset-x-0 top-0',
                  !isDrawer && 'px-1',
                  row.kind === 'heading' ? 'pt-1' : 'pb-0.5',
                )}
                style={{ transform: `translateY(${virtualRow.start}px)` }}
              >
                {row.kind === 'heading' ? (
                  <div className={cn(menuGroupHeadingClass, isDrawer && 'px-4')}>{row.group}</div>
                ) : (
                  <CommandItem
                    // In a drawer, a row's icon sits under the header's 16px edge and its text at 44px, as a menu row's.
                    className={cn(isDrawer && 'rounded-none px-4 [&>div]:gap-3')}
                    value={commandValue(row.item)}
                    disabled={row.item.disabled}
                    onSelect={() => {
                      onRun(row.item);
                    }}
                  >
                    <CommandPaletteItemLabel item={row.item} isTitleOnly={isDrawer} />
                    {row.item.shortcut ? <KeyShortcut className='ml-auto'>{row.item.shortcut}</KeyShortcut> : null}
                  </CommandItem>
                )}
              </div>
            ) : null;
          })}
        </div>
      </CommandList>
    </>
  );
}

/**
 * Closes the palette, then follows the item's link or runs its action.
 * @param onOpenChange - The palette's open setter.
 * @returns The handler for a picked item.
 */
function useRunCommand(onOpenChange: (isOpen: boolean) => void): (item: CommandPaletteItem) => void {
  const navigate = useNavigate();

  return useCallback(
    (item: CommandPaletteItem) => {
      onOpenChange(false);
      if (item.link) {
        void navigate(item.link);
      } else if (!item.disabled && item.action) {
        item.action();
      }
    },
    [navigate, onOpenChange],
  );
}

type CommandPaletteProperties = {
  readonly isOpen: boolean;
  readonly onOpenChange: (isOpen: boolean) => void;
};

/** Runs `onUnmount` when the dialog content leaves, after its exit animation. */
function OnContentUnmount({ onUnmount }: { readonly onUnmount: () => void }): undefined {
  useEffect(() => onUnmount, [onUnmount]);
  return undefined;
}

type CommandPaletteDialogProperties = CommandPaletteProperties & {
  readonly onContentUnmount: () => void;
};

function CommandPalette({ isOpen, onOpenChange, onContentUnmount }: CommandPaletteDialogProperties): React.JSX.Element {
  const runCommand = useRunCommand(onOpenChange);

  return (
    <CommandDialog
      open={isOpen}
      shouldFilter={false}
      onOpenChange={onOpenChange}
      contentClassName='*:data-[slot=dialog-close]:hidden [&_[data-slot=command-input-wrapper]>svg]:hidden'
    >
      <OnContentUnmount onUnmount={onContentUnmount} />
      <CommandPaletteResults onRun={runCommand} />
    </CommandDialog>
  );
}

const commandKeyCombination = {
  key: 'k',
  modKey: true,
} as const satisfies KeyCombination;

/** The wide-screen trigger: a labelled Search row with its shortcut, opening the palette dialog. */
function CommandPaletteTrigger({ isOpen, onOpenChange }: CommandPaletteProperties): React.JSX.Element {
  /*
   * `CommandDialog` has no Radix trigger, so on close it would leave focus on the page body. The
   * opener is the Search row, or whatever had focus when the shortcut fired.
   */
  const opener = useRef<HTMLElement | undefined>(undefined);

  /* Layout effects run before the dialog's focus scope moves focus into the field. */
  useLayoutEffect(() => {
    if (isOpen && !opener.current && document.activeElement instanceof HTMLElement) {
      opener.current = document.activeElement;
    }
  }, [isOpen]);

  const returnFocus = useCallback(() => {
    const element = opener.current;
    opener.current = undefined;
    // After the focus scope's own unmount handling; focus an item's action moved elsewhere stays there.
    setTimeout(() => {
      const isFocusLost = !document.activeElement || document.activeElement === document.body;
      if (isFocusLost && element?.isConnected) {
        element.focus();
      }
    }, 0);
  }, []);

  return (
    <SidebarMenuItem>
      {/* Rule 11: a plain row like New, Projects and More. Rule 8 (F7): it opens a dialog, so it says so and whether it is
          open. Rule 9: its hint shows on hover and keyboard focus; the row carries the shortcut. */}
      <SidebarMenuButton
        aria-label='Search'
        aria-haspopup='dialog'
        aria-expanded={isOpen}
        aria-keyshortcuts='Meta+K Control+K'
        onClick={(event) => {
          // Safari does not focus a clicked button, so name the row as the opener rather than reading focus.
          opener.current = event.currentTarget;
          onOpenChange(true);
        }}
      >
        <Search aria-hidden className='size-4 shrink-0' />
        <span className='flex-1 whitespace-nowrap'>Search</span>
        <KeyShortcut
          aria-hidden
          variant='ghost'
          reveal='row'
          className='ml-2 shrink-0'
          combination={commandKeyCombination}
        />
      </SidebarMenuButton>
      <CommandPalette isOpen={isOpen} onContentUnmount={returnFocus} onOpenChange={onOpenChange} />
    </SidebarMenuItem>
  );
}

/**
 * The phone search sheet (OP95, OP99–OP101): the sidebar header's Search circle opens it at full height, edge to edge
 * under the status bar with the drawer's top radius, never at the 50% snap. Its header is the shared sheet header with
 * the field focused and Close at the end; a drag down or Close closes it.
 */
function CommandPaletteMobile({ isOpen, onOpenChange }: CommandPaletteProperties): React.JSX.Element {
  const runCommand = useRunCommand(onOpenChange);
  const surfaceReference = useSearchSurface<HTMLDivElement>();

  return (
    <Drawer autoFocus open={isOpen} snapPoints={[1]} onOpenChange={onOpenChange}>
      <DrawerTrigger asChild>
        <Button variant='ghost' size='icon' aria-label='Search' className='shrink-0'>
          <Search aria-hidden />
        </Button>
      </DrawerTrigger>
      <DrawerContent
        ref={surfaceReference}
        placement='docked'
        data-slot='command-palette-sheet'
        /* The sheet fills the visual viewport below the status bar, so its field stays at the top of the visible screen
           while the keyboard is open (Mobile UI Policy, Rule 5). It publishes the viewport on itself while open. */
        className={cn('data-[vaul-drawer-direction=bottom]:mt-0', searchSurfaceFrame('safe-area'))}
      >
        <DrawerTitle className='sr-only'>Search</DrawerTitle>
        <DrawerDescription className='sr-only'>
          Navigate to any project or chat, or run an available action.
        </DrawerDescription>
        {/* cmdk names its field from this label (`aria-labelledby`), not from an `aria-label` on the field. */}
        <Command shouldFilter={false} label={searchSheetPlaceholder} className='min-h-0 flex-1 bg-transparent'>
          <CommandPaletteResults
            listClassName='max-h-none min-h-0 flex-1'
            inputAction={
              <ControlSurface surface='chrome' controlSize='chrome'>
                <DrawerClose asChild>
                  <Button
                    variant='ghost'
                    size='icon'
                    aria-label='Close'
                    className='shrink-0 [box-shadow:var(--sheet-control-shadow)]'
                  >
                    <CloseIcon aria-hidden />
                  </Button>
                </DrawerClose>
              </ControlSurface>
            }
            onRun={runCommand}
          />
        </Command>
      </DrawerContent>
    </Drawer>
  );
}

/**
 * Owns the palette registry for the whole page.
 *
 * It sits above both the sidebar — which renders the trigger — and the composed
 * route providers, so a route's items can register from inside its own
 * providers (see `RouteCommandPaletteItems`).
 * @param properties - The subtree that registers and consumes palette items.
 * @returns The registry provider.
 */
export function CommandPaletteProvider({ children }: { readonly children: React.ReactNode }): React.JSX.Element {
  const [registry] = useState(createCommandPaletteRegistry);

  return <CommandPaletteContext.Provider value={registry}>{children}</CommandPaletteContext.Provider>;
}

/**
 * Registers the matched routes' command palette items.
 *
 * These are invisible components, but they may read their own route's context,
 * so they render inside the composed route providers rather than beside the
 * trigger in the sidebar. The focused project's items register from its
 * `FocusedProjectView` instead (A11).
 * @returns The matched routes' registration components.
 */
export function RouteCommandPaletteItems(): React.JSX.Element {
  const commandPaletteMatches = useTypedMatches((handles) => handles.commandPalette);

  return (
    <>
      {commandPaletteMatches.map((match) => (
        <Fragment key={match.id}>{match.handle.commandPalette?.(match)}</Fragment>
      ))}
    </>
  );
}

/**
 * Sidebar search entry point: one palette over every registered item, opened by its trigger or the
 * shortcut. Wide screens get the labelled Search row and the palette dialog; the phone sidebar sheet
 * gets a Search icon for its header and the palette as a full-height sheet.
 * @returns The palette trigger for the current layout.
 */
export function Commands(): React.JSX.Element {
  const { isMobile } = useSidebar();
  const [open, setOpen] = useState(false);

  useKeybinding(
    commandKeyCombination,
    () => {
      setOpen((previous) => !previous);
    },
    // Search is the phone sidebar sheet's own control, so its shortcut works inside that dialog.
    { allowedScopes: ['sidebar'] },
  );

  return (
    <>
      {open ? <ProjectNavigationCommandItems /> : null}
      {isMobile ? (
        <CommandPaletteMobile isOpen={open} onOpenChange={setOpen} />
      ) : (
        <CommandPaletteTrigger isOpen={open} onOpenChange={setOpen} />
      )}
    </>
  );
}
