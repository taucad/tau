import * as React from 'react';
import { ChevronLeft, Search } from 'lucide-react';
import { Button } from '#components/button.js';
import { CommandInput } from '#components/command.js';
import { DrawerAction, DrawerBar, DrawerTitle } from '#components/drawer.js';

/**
 * Whether a picker searches (Mobile UI Policy, OP91): `'auto'` turns search on above {@link comboBoxSearchThreshold}
 * searchable items in the open level's subtree; `true` and `false` force it.
 *
 * @public
 */
export type ComboBoxSearchSetting = boolean | 'auto';

/**
 * The most searchable items a level shows without a search control (OP91).
 *
 * @public
 */
export const comboBoxSearchThreshold = 8;

/**
 * A level of a picker as the search rule sees it: its options, and the levels under it.
 *
 * @public
 */
export type ComboBoxSearchLevel = {
  readonly groupedItems: ReadonlyArray<{ readonly items: readonly unknown[] }>;
  readonly subViews?: readonly ComboBoxSearchLevel[];
};

/**
 * Count the searchable items of a level's subtree: its options and those of every level under it, a level whose own
 * search is off included (R3-3). A row that only opens a level is navigation and does not count.
 *
 * @param level - The open level.
 * @returns The number of searchable items.
 *
 * @public
 */
export function countSearchableItems(level: ComboBoxSearchLevel): number {
  const own = level.groupedItems.reduce((total, group) => total + group.items.length, 0);
  return own + (level.subViews ?? []).reduce((total, subView) => total + countSearchableItems(subView), 0);
}

/**
 * Resolve a picker's search setting for its open level (OP91, OP92 (2)). A paged list searches whenever it is
 * `'auto'`, because its loaded count is not its length.
 *
 * @param setting - The picker's setting.
 * @param level - The open level and its subtree.
 * @param options - Whether the list pages in more items.
 * @returns Whether the open level shows a search control.
 *
 * @public
 * @example <caption>Decide whether a level of 9 options searches.</caption>
 * ```typescript
 * import { resolveSearchEnabled } from '@taucad/ui/components/combobox-search';
 *
 * const isOn = resolveSearchEnabled('auto', { groupedItems: [{ items: [1, 2, 3, 4, 5, 6, 7, 8, 9] }] }); // true
 * ```
 */
export function resolveSearchEnabled(
  setting: ComboBoxSearchSetting,
  level: ComboBoxSearchLevel,
  options: { readonly isPaged?: boolean } = {},
): boolean {
  if (setting !== 'auto') {
    return setting;
  }
  return (options.isPaged ?? false) || countSearchableItems(level) > comboBoxSearchThreshold;
}

/**
 * Properties of {@link ComboBoxSearchHeader}.
 *
 * @public
 */
export type ComboBoxSearchHeaderProperties = {
  /** The level's title, centred at rest. */
  readonly title: React.ReactNode;
  /**
   * The id the sheet's `aria-labelledby` names. With it the title is the sheet's `DrawerTitle`; without it a view's
   * heading inside a sheet that has its own title.
   */
  readonly titleId?: React.ComponentProps<typeof DrawerTitle>['id'];
  /** The start control (Back), if any. */
  readonly start?: React.ReactNode;
  /** Whether the open level searches: the magnifier shows only then. */
  readonly isSearchEnabled: boolean;
  /** Whether the header is the search field. */
  readonly isSearchOpen: boolean;
  readonly onSearchOpenChange: (isOpen: boolean) => void;
  readonly search: string;
  readonly onSearchChange: (search: string) => void;
  readonly placeholder: string;
};

/*
 * The header sits in the list, not as the drawer's direct child, so it carries the drawer header's stickiness itself:
 * at the top snap it stays under the handle while the rows scroll (OP79).
 */
const stickyHeaderClassName =
  'sticky top-(--drawer-handle-height) z-3 bg-(--drawer-ground) motion-safe:animate-in motion-safe:fade-in';

/*
 * The header sits inside the list's `Command`, whose Enter chooses the highlighted row; a header button keeps its own
 * Enter, so Enter on Search, Cancel or Back presses the button.
 */
const keepEnter = (event: React.KeyboardEvent<HTMLButtonElement>): void => {
  if (event.key === 'Enter') {
    event.stopPropagation();
  }
};

/**
 * A sheet's header with search per level (OP91): the title between Back and a 44 px magnifier circle in the end slot.
 * Render it inside the list's `Command`: its field is the list's own, so arrows and Enter reach the rows.
 * The magnifier turns the header into the focused search field with Cancel at its end; Cancel clears the search,
 * restores the title and returns focus to the magnifier. The sheet routes Escape here first through
 * `onSearchOpenChange(false)`.
 *
 * @param props - The title, start control, search state and its handlers.
 * @returns The header row.
 *
 * @public
 * @example <caption>A sheet header that searches.</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { ComboBoxSearchHeader } from '@taucad/ui/components/combobox-search';
 *
 * createElement(ComboBoxSearchHeader, {
 *   title: 'Add context',
 *   titleId: 'drawer-title',
 *   isSearchEnabled: true,
 *   isSearchOpen: false,
 *   onSearchOpenChange: () => undefined,
 *   search: '',
 *   onSearchChange: () => undefined,
 *   placeholder: 'Search',
 * });
 * ```
 */
export function ComboBoxSearchHeader({
  title,
  titleId,
  start,
  isSearchEnabled,
  isSearchOpen,
  onSearchOpenChange,
  search,
  onSearchChange,
  placeholder,
}: ComboBoxSearchHeaderProperties): React.JSX.Element {
  const magnifierReference = React.useRef<HTMLButtonElement>(null);
  const wasOpen = React.useRef(isSearchOpen);
  React.useEffect(() => {
    /* Closing the field hands focus back to the magnifier it opened from. */
    if (wasOpen.current && !isSearchOpen) {
      magnifierReference.current?.focus();
    }
    wasOpen.current = isSearchOpen;
  }, [isSearchOpen]);

  const heading = (className: string): React.JSX.Element =>
    titleId === undefined ? (
      <h3 className={className}>{title}</h3>
    ) : (
      <DrawerTitle className={className} id={titleId}>
        {title}
      </DrawerTitle>
    );

  if (isSearchEnabled && isSearchOpen) {
    return (
      <DrawerBar data-slot='combobox-search-header' className={stickyHeaderClassName}>
        {heading('sr-only')}
        {/* The list's own field, so arrows and Enter drive the rows; drawn as the chrome search (36 px, the one
            phone field height, row text, a 20 px glyph inset 8); its height outranks the drawer's touch-row
            height for command fields (`!`). */}
        <div className='min-w-0 flex-1 [&_[data-slot=command-input-wrapper]]:p-0 [&_[data-slot=command-input-wrapper]]:touch-reach-y-1 [&_[data-slot=command-input-wrapper]>svg]:left-[calc((var(--field-search-size)-1.25rem)/2)] [&_[data-slot=command-input-wrapper]>svg]:size-5'>
          <CommandInput
            autoFocus
            aria-label={placeholder}
            placeholder={placeholder}
            value={search}
            className='h-(--field-search-size)! rounded-full pl-[calc((var(--field-search-size)-1.25rem)/2+1.75rem)] text-(length:--text-row) pointer-coarse:text-(length:--text-row)'
            onValueChange={onSearchChange}
          />
        </div>
        <Button
          type='button'
          variant='ghost'
          controlSize='chrome'
          /* Rule 3: a sheet's text action is a capsule at phone width. */
          shape='round'
          className='shrink-0 px-2'
          onKeyDown={keepEnter}
          onClick={() => {
            onSearchChange('');
            onSearchOpenChange(false);
          }}
        >
          Cancel
        </Button>
      </DrawerBar>
    );
  }

  return (
    <DrawerBar
      data-slot='combobox-drawer-header'
      className={stickyHeaderClassName}
      start={start ?? <span aria-hidden className='size-11' />}
      end={
        isSearchEnabled ? (
          <DrawerAction
            ref={magnifierReference}
            type='button'
            aria-label='Search'
            data-slot='combobox-search-trigger'
            onKeyDown={keepEnter}
            onClick={() => {
              onSearchOpenChange(true);
            }}
          >
            <Search className='size-5' aria-hidden />
          </DrawerAction>
        ) : (
          <span aria-hidden className='size-11' />
        )
      }
    >
      {heading('text-base font-medium')}
    </DrawerBar>
  );
}

/**
 * The Back circle at a sheet header's start: optically centred chevron (the open side's two stroke ends outweigh the
 * point, so a half-pixel nudge left and a lighter stroke settle it).
 *
 * @param props - The accessible name and the step back.
 * @returns The Back control.
 *
 * @public
 * @example <caption>A Back control.</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { ComboBoxBackAction } from '@taucad/ui/components/combobox-search';
 *
 * createElement(ComboBoxBackAction, { label: 'Back to Add context', onBack: () => undefined });
 * ```
 */
export function ComboBoxBackAction({
  label,
  onBack,
}: {
  readonly label: string;
  readonly onBack: () => void;
}): React.JSX.Element {
  return (
    <DrawerAction type='button' aria-label={label} onKeyDown={keepEnter} onClick={onBack}>
      <ChevronLeft className='size-6 -translate-x-[0.5px]' strokeWidth={1.25} />
    </DrawerAction>
  );
}
