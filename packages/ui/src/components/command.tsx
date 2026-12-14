import * as React from 'react';
import { Command as CommandPrimitive } from 'cmdk';
import { SearchIcon } from 'lucide-react';
import { cn } from '#utils/cn.js';
import { useIsCoarsePointer } from '#hooks/use-coarse-pointer.js';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '#components/dialog.js';
import {
  menuGroupHeadingSelectorClass,
  menuItemVariants,
  menuSearchWrapperClass,
  menuSeparatorVariants,
  menuShortcutClass,
} from '#components/menu.variants.js';
import { useSearchFieldAutoFocus } from '#components/search-surface.js';
import { InputHost } from '#components/input.js';

type PrimitiveDivProps = React.ComponentPropsWithRef<'div'> & { readonly asChild?: boolean };
type CommandProps = PrimitiveDivProps &
  Partial<Record<'loop' | 'disablePointerSelection' | 'vimBindings', boolean>> & {
    readonly label?: string;
    readonly shouldFilter?: boolean;
    readonly filter?: (value: string, search: string, keywords?: string[]) => number;
    readonly defaultValue?: string;
    readonly value?: string;
    readonly onValueChange?: (value: string) => void;
  };
type CommandInputProps = Omit<React.ComponentPropsWithRef<'input'>, 'onChange' | 'type' | 'value'> & {
  readonly asChild?: boolean;
  readonly value?: string;
  readonly onValueChange?: (search: string) => void;
};
type CommandListProps = PrimitiveDivProps & { readonly label?: string };
/** A part's slot is its own: a drawer styles its rows, cards and separators by it, so a caller cannot rename one. */
type OwnSlot = { readonly 'data-slot'?: never };
type CommandGroupProps = PrimitiveDivProps &
  OwnSlot &
  Partial<Record<'forceMount', boolean>> & {
    readonly heading?: React.ReactNode;
    readonly value?: string;
  };
type CommandSeparatorProps = PrimitiveDivProps & OwnSlot & Partial<Record<'alwaysRender', boolean>>;
type CommandItemProps = Omit<PrimitiveDivProps, 'onSelect'> &
  OwnSlot &
  Partial<Record<'disabled' | 'forceMount', boolean>> & {
    readonly onSelect?: (value: string) => void;
    readonly value?: string;
    readonly keywords?: string[];
  };

/**
 * Provides a searchable command collection with roving keyboard focus.
 *
 * @public
 * @example <caption>Render a command palette.</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { Command } from '@taucad/ui/components/command';
 *
 * createElement(Command);
 * ```
 */
function Command({
  className,
  value,
  onValueChange,
  onKeyDownCapture,
  onInputCapture,
  ...properties
}: CommandProps): React.JSX.Element {
  /* Under a finger no row is highlighted when the list opens (re-review sN5): the fill reads as "selected", and cmdk
     would light the first row on its own. A list whose caller owns the highlight (`value`) decides for itself; any
     other holds cmdk's pick back until the keyboard moves the highlight or a search is typed, after which cmdk
     highlights the best match so Enter or Go runs it. */
  const isCoarsePointer = useIsCoarsePointer();
  /* A ref as well as state: the arrow key or keystroke that releases the hold is the same event in which cmdk picks a
     row, before React re-renders. */
  const releasedRef = React.useRef(false);
  const [isHighlightReleased, setIsHighlightReleased] = React.useState(false);
  /* The cmdk store records its own pick even when the list is controlled, and only re-reads `value` when the prop
     changes. So the list owns the highlight under a finger: a held list answers each pick by flipping between two blank
     values ('' and ' ', both trimmed to ''), which makes cmdk clear the row it just lit; a released one keeps cmdk's pick. */
  const [heldValue, setHeldValue] = React.useState('');
  const [highlighted, setHighlighted] = React.useState('');
  const isOwnHighlight = isCoarsePointer && value === undefined;
  const ownValue = isHighlightReleased ? highlighted : heldValue;
  const release = (): void => {
    releasedRef.current = true;
    setIsHighlightReleased(true);
  };

  return (
    <CommandPrimitive
      data-slot='command'
      className={cn(
        'flex size-full flex-col overflow-hidden rounded-[inherit] bg-popover text-popover-foreground',
        className,
      )}
      {...properties}
      {...(isOwnHighlight ? { value: ownValue } : value === undefined ? {} : { value })}
      onValueChange={(next) => {
        if (isOwnHighlight) {
          if (!releasedRef.current) {
            if (next.trim() !== '') {
              setHeldValue((current) => (current === '' ? ' ' : ''));
            }

            return;
          }

          setHighlighted(next);
        }

        onValueChange?.(next);
      }}
      onKeyDownCapture={(event) => {
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          release();
        }

        onKeyDownCapture?.(event);
      }}
      onInputCapture={(event) => {
        release();
        onInputCapture?.(event);
      }}
    />
  );
}

/**
 * Presents a {@link Command} collection in a modal dialog.
 *
 * @public
 * @example <caption>Open a command dialog.</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { CommandDialog } from '@taucad/ui/components/command';
 *
 * createElement(CommandDialog, { defaultOpen: true, title: 'Navigate' });
 * ```
 */
function CommandDialog({
  title = 'Command Palette',
  description = 'Search for a command to run…',
  contentClassName,
  shouldFilter,
  children,
  ...properties
}: React.ComponentProps<typeof Dialog> & {
  readonly title?: string;
  readonly description?: string;
  readonly contentClassName?: string;
  /** Pass `false` when the caller filters and ranks items itself, such as a virtualized list. */
  readonly shouldFilter?: boolean;
}): React.JSX.Element {
  return (
    <Dialog {...properties}>
      <DialogHeader className='sr-only'>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>{description}</DialogDescription>
      </DialogHeader>
      <DialogContent scroll='contained' className={cn('overflow-hidden p-0', contentClassName)}>
        <Command
          shouldFilter={shouldFilter}
          className='[&_[cmdk-group]:not([hidden])_~[cmdk-group]]:pt-0 [&_[cmdk-input-wrapper]_svg]:size-4'
        >
          {children}
        </Command>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Filters command items as the user types. `autoFocus` focuses it with `preventScroll` (a search surface's shared
 * behaviour), so opening a search on a phone never scrolls the field out of view.
 *
 * @public
 * @example <caption>Render a command search field.</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { Command, CommandInput } from '@taucad/ui/components/command';
 *
 * createElement(Command, null, createElement(CommandInput, { placeholder: 'Search commands' }));
 * ```
 */
function CommandInput({ className, autoFocus, ref, ...properties }: CommandInputProps): React.JSX.Element {
  const fieldReference = useSearchFieldAutoFocus(autoFocus, ref);
  return (
    /* The field's tap host: a tap on the reach a header gives it (`touch-reach-*`) focuses the field. */
    <InputHost data-slot='command-input-wrapper' className={menuSearchWrapperClass}>
      <SearchIcon className='pointer-events-none absolute top-1/2 left-3 size-4 shrink-0 -translate-y-1/2 opacity-50' />
      <CommandPrimitive.Input
        ref={fieldReference}
        data-slot='command-input'
        className={cn(
          /* A search: the capsule at every width (Rule 3). */
          'flex h-7 w-full min-w-0 shape-round border border-input bg-(--field-fill) py-1 pr-2 pl-8 text-sm shadow-xs transition-[box-shadow] outline-none placeholder:text-muted-foreground disabled:cursor-not-allowed disabled:opacity-50 pointer-coarse:text-base dark:bg-input/30',
          'focus-visible:focus-outline',
          className,
        )}
        {...properties}
      />
    </InputHost>
  );
}

/**
 * Provides the scrollable container for command results.
 *
 * @public
 * @example <caption>Render a command result list.</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { Command, CommandList } from '@taucad/ui/components/command';
 *
 * createElement(Command, null, createElement(CommandList));
 * ```
 */
function CommandList({ className, ...properties }: CommandListProps): React.JSX.Element {
  return (
    <CommandPrimitive.List
      data-slot='command-list'
      className={cn('flex max-h-100 flex-col gap-0.5 overflow-x-hidden overflow-y-auto', className)}
      {...properties}
    />
  );
}

/**
 * Displays feedback when no command matches the query.
 *
 * @public
 * @example <caption>Render an empty command state.</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { CommandEmpty } from '@taucad/ui/components/command';
 *
 * createElement(CommandEmpty, null, 'No results');
 * ```
 */
function CommandEmpty({ className, ...properties }: PrimitiveDivProps): React.JSX.Element {
  return (
    <CommandPrimitive.Empty
      data-slot='command-empty'
      className={cn(
        'm-1 flex h-full flex-col items-center justify-center rounded-xs border border-dashed px-2 py-4 text-center text-sm text-muted-foreground',
        className,
      )}
      {...properties}
    />
  );
}

/**
 * Groups related command items under an optional heading.
 *
 * @public
 * @example <caption>Render a named command group.</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { CommandGroup } from '@taucad/ui/components/command';
 *
 * createElement(CommandGroup, { heading: 'File' });
 * ```
 */
function CommandGroup({ className, ...properties }: CommandGroupProps): React.JSX.Element {
  return (
    <CommandPrimitive.Group
      className={cn(
        'overflow-hidden p-1 text-foreground [&_[cmdk-group-items]]:flex [&_[cmdk-group-items]]:flex-col [&_[cmdk-group-items]]:gap-0.5',
        menuGroupHeadingSelectorClass,
        className,
      )}
      {...properties}
      /* Last, so a caller cannot rename it: a drawer lays out its cards by this slot (`drawer-command-cards`). */
      data-slot='command-group'
    />
  );
}

/**
 * Visually separates command groups.
 *
 * @public
 * @example <caption>Render a command separator.</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { CommandSeparator } from '@taucad/ui/components/command';
 *
 * createElement(CommandSeparator);
 * ```
 */
function CommandSeparator({ className, ...properties }: CommandSeparatorProps): React.JSX.Element {
  return (
    <CommandPrimitive.Separator
      className={cn(menuSeparatorVariants(), className)}
      {...properties}
      /* Last, so a caller cannot rename it: a drawer's cards part by spacing and hide it by this slot. */
      data-slot='command-separator'
    />
  );
}

/**
 * Represents one selectable command result.
 *
 * @public
 * @example <caption>Render a command item.</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { CommandItem } from '@taucad/ui/components/command';
 *
 * createElement(CommandItem, { value: 'new-file' }, 'New file');
 * ```
 */
function CommandItem({ className, ...properties }: CommandItemProps): React.JSX.Element {
  return (
    <CommandPrimitive.Item
      className={cn(
        menuItemVariants({ highlight: 'selected' }),
        // Cmdk sets data-disabled="false" on ALL non-disabled items, but Tailwind's data-disabled: matches bare attribute presence.
        // Reset base data-disabled: styles, then re-apply only for truly disabled items via data-[disabled=true]:
        'data-disabled:pointer-events-auto data-disabled:text-inherit data-disabled:opacity-100 data-[disabled=true]:pointer-events-none data-[disabled=true]:text-muted-foreground/50 data-[disabled=true]:opacity-50',
        className,
      )}
      {...properties}
      /* Last, so a caller cannot rename it: a drawer gives every row its row text, inset and divider by this slot
         (`DrawerList`, `drawer-row-dividers`, `drawer-command-rows`). */
      data-slot='command-item'
    />
  );
}

/**
 * Displays a keyboard shortcut beside a command item.
 *
 * @public
 * @example <caption>Show a command shortcut.</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { CommandShortcut } from '@taucad/ui/components/command';
 *
 * createElement(CommandShortcut, null, '⌘K');
 * ```
 */
function CommandShortcut({ className, ...properties }: React.ComponentProps<'span'>): React.JSX.Element {
  return <span data-slot='command-shortcut' className={cn(menuShortcutClass, className)} {...properties} />;
}

export {
  Command,
  CommandDialog,
  CommandInput,
  CommandList,
  CommandEmpty,
  CommandGroup,
  CommandItem,
  CommandShortcut,
  CommandSeparator,
};
