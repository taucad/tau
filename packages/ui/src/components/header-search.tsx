import * as React from 'react';
import { cn } from '#utils/cn.js';
import { CloseIcon } from '#components/close-icon.js';
import { CommandInput } from '#components/command.js';
import { DrawerAction } from '#components/drawer.js';

/*
 * A search in a header (Mobile UI Policy, Rule 2: a header search is the one field at 44px; operator, 2026-12-14): the search
 * sheet, a picker sheet's header search and Settings search are one shape. The field is a capsule at the 44px chrome height
 * (`--field-header-search-size`), and an X circle at the same height closes the search. The row owns the capsule and the X,
 * so no site draws its own field geometry or a text Cancel.
 */

/* A list's own field (cmdk) in the row: it fills the row, with its glyph inset (height − 20) / 2 from the capsule's
   start, as `SearchInput` draws a chrome search. */
const commandFieldWrapperClass =
  '[&_[data-slot=command-input-wrapper]]:min-w-0 [&_[data-slot=command-input-wrapper]]:flex-1 [&_[data-slot=command-input-wrapper]]:p-0 [&_[data-slot=command-input-wrapper]>svg]:left-[calc((var(--field-search-size)-1.25rem)/2)] [&_[data-slot=command-input-wrapper]>svg]:size-5 [&_[data-slot=command-input-wrapper]>svg]:text-muted-foreground [&_[data-slot=command-input-wrapper]>svg]:opacity-100';

/* The row sets the header search height (44px at phone width) for every field in it, so the field and its X are one
   height by design; a page search outside a header keeps the 36px field. */
const headerSearchSizeClass = 'max-md:[--field-search-size:var(--field-header-search-size)]';

/* Every field in the row casts the sheet controls' soft shadow (OP60, OP100), as the X beside it does. */
const fieldShadowClass =
  'max-md:[&_:is(input[type=search],[data-slot=command-input])]:[box-shadow:var(--sheet-control-shadow)]';

/**
 * The row of a header search: the field, then {@link HeaderSearchClose}. The field and the X are both 44px at phone
 * width; from `md` up the field keeps the desktop's size.
 *
 * @public
 * @example <caption>A sheet header's search over a cmdk list.</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { HeaderSearch, HeaderSearchClose, HeaderSearchCommandInput } from '@taucad/ui/components/header-search';
 *
 * createElement(
 *   HeaderSearch,
 *   null,
 *   createElement(HeaderSearchCommandInput, { placeholder: 'Search' }),
 *   createElement(HeaderSearchClose, { onClick: () => undefined }),
 * );
 * ```
 */
function HeaderSearch({ className, ...properties }: React.ComponentProps<'div'>): React.JSX.Element {
  return (
    <div
      data-slot='header-search'
      className={cn(
        'flex min-w-0 flex-1 items-center gap-2',
        headerSearchSizeClass,
        commandFieldWrapperClass,
        fieldShadowClass,
        className,
      )}
      {...properties}
    />
  );
}

/**
 * A list's own search field (cmdk's `CommandInput`) drawn as the header search: a capsule at the header search height,
 * with the row text. Its height outranks a drawer's touch-row height for command fields.
 *
 * @public
 * @example <caption>The field of a picker sheet's header search.</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { HeaderSearchCommandInput } from '@taucad/ui/components/header-search';
 *
 * createElement(HeaderSearchCommandInput, { placeholder: 'Search kernels' });
 * ```
 */
function HeaderSearchCommandInput({
  className,
  ...properties
}: React.ComponentProps<typeof CommandInput>): React.JSX.Element {
  return (
    <CommandInput
      className={cn(
        'h-(--field-search-size)! rounded-full pl-[calc((var(--field-search-size)-1.25rem)/2+1.75rem)] text-(length:--text-row) text-ellipsis placeholder:text-(length:--text-row) pointer-coarse:text-(length:--text-row)',
        className,
      )}
      {...properties}
    />
  );
}

/**
 * The X circle that closes a header search: the sheet header's 44px chrome circle with its soft shadow. It is named
 * "Close search" unless the caller names it otherwise (the search sheet's X closes the sheet, so it is "Close").
 *
 * @public
 * @example <caption>Close a header search.</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { HeaderSearchClose } from '@taucad/ui/components/header-search';
 *
 * createElement(HeaderSearchClose, { onClick: () => undefined });
 * ```
 */
function HeaderSearchClose({
  'aria-label': ariaLabel = 'Close search',
  children,
  ...properties
}: Omit<React.ComponentProps<typeof DrawerAction>, 'className'>): React.JSX.Element {
  return (
    <DrawerAction type='button' data-slot='header-search-close' aria-label={ariaLabel} glyph='lg' {...properties}>
      {children ?? <CloseIcon aria-hidden strokeWidth={1.5} />}
    </DrawerAction>
  );
}

export { HeaderSearch, HeaderSearchClose, HeaderSearchCommandInput };
