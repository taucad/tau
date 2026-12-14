import { Search } from 'lucide-react';
import { CloseIcon } from '#components/close-icon.js';
import React from 'react';
import { Input, InputHost } from '#components/input.js';
import { Button } from '#components/button.js';
import { useControlSize } from '#components/control-surface.js';
import type { ControlSize } from '#components/control-surface.js';
import { useDensity } from '#components/density-context.js';
import { fieldHeightClass } from '#components/field-size.variants.js';
import type { FieldSize } from '#components/field-size.variants.js';
import { KeyShortcut } from '#components/key-shortcut.js';
import { cn } from '#utils/cn.js';
import { focusSearchField, useSearchFieldAutoFocus } from '#components/search-surface.js';

/**
 * Properties of {@link SearchInput}.
 *
 * @public
 */
export type SearchInputProperties = {
  /**
   * The current search value
   */
  readonly value?: string;
  /**
   * Additional className for the container
   */
  readonly containerClassName?: string;
  /**
   * Callback function called when the clear button is clicked
   */
  readonly onClear: () => void;
  /**
   * Optional keyboard shortcut to display when input is not focused
   */
  readonly keyboardShortcut?: string;
  /** Visual treatment for the input surface. */
  readonly variant?: 'default' | 'transparent';
  /**
   * Its type at phone width (Mobile UI Policy, Rule 2): both are 36px, one field height on a phone (a `header`
   * placement is the one 44px search, and always `chrome`). `chrome` (a page
   * or sheet search) takes the row text and a 20px glyph inset 8px, `control` (a pane search) 16px text and a 16px
   * glyph inset 10px. From
   * `md` up the field keeps the desktop's size under every pointer (Rule 10, compact touch).
   * Defaults to its container's control size, then to its density (`sheet` is chrome, `pane` control), else `control`.
   */
  readonly controlSize?: ControlSize;
  /**
   * Its drawn height from `md` up, on the field scale: `default` (32px, a page or dialog search) or `dense` (28px under
   * a fine pointer, a pane search; 32px under a coarse one).
   */
  readonly fieldSize?: FieldSize;
  /**
   * Where the search sits (Mobile UI Policy, Rule 2; operator, 2026-12-14). `inline` (the default) is a search on a
   * page, in a sheet's body or in a pane: it is a 36px capsule at phone width, like every field. `header` is the search
   * in a modal surface's header (Settings, the search sheet, a picker's open search), beside a 44px X close: it is a
   * 44px capsule (`--field-header-search-size`) with the row text, so the field and its X are one height. From `md` up
   * both keep the desktop field. Use it through `HeaderSearch`, which pairs it with the X.
   */
  readonly placement?: SearchPlacement;
} & Omit<React.ComponentProps<typeof Input>, 'type' | 'variant'>;

/**
 * Where a {@link SearchInput} sits: `inline` on a page, in a sheet's body or in a pane, or `header` in a modal header.
 *
 * @public
 */
export type SearchPlacement = 'inline' | 'header';

/* A header search draws the 44px header size: it sets the search height its field, glyph and clear read. */
const headerSearchSizeClass = 'max-md:[--field-search-size:var(--field-header-search-size)]';

/* The field, its glyph and its clear button at phone width; from `md` up each keeps today's classes. A field's text is
   never under 16px, where iOS zooms on focus. The row text restates itself under a coarse pointer, because the
   field's own `pointer-coarse:text-base` sorts after a `max-md:` class. */
const searchInputSizeClasses: Record<
  ControlSize,
  { readonly input: string; readonly glyph: string; readonly clear: string }
> = {
  /* A page or sheet search draws `--field-search-size` (36, one field height on a phone; 44 for a `header` search:
     operator 2026-12-14) with its 20px glyph inset (height − 20) / 2 at phone width. From `md` up a touch tablet keeps the desktop field, as a fine
     pointer does (Rule 10, compact touch: the 2026-12-08 decision supersedes OP33's 44px field on a touch tablet); its
     text is the field's 16px there, so iOS does not zoom on focus. */
  chrome: {
    input:
      'max-md:pl-[calc((var(--field-search-size)-1.25rem)/2+1.75rem)] max-md:not-placeholder-shown:pr-[calc((var(--field-search-size)-1.75rem)/2+2.25rem)] max-md:text-(length:--text-row) max-md:pointer-coarse:text-(length:--text-row) max-md:placeholder:text-(length:--text-row)',
    glyph: 'max-md:left-[calc((var(--field-search-size)-1.25rem)/2)] max-md:size-5',
    /* The clear is concentric with the capsule's end: a 28px circle inset (height − 28) / 2 from the top, bottom and
       end (4px at 36, 8px at 44); the typed text stops 4px before it. */
    clear: 'max-md:right-[calc((var(--field-search-size)-1.75rem)/2)] max-md:size-7',
  },
  control: {
    input: 'max-md:pl-8.5 max-md:not-placeholder-shown:pr-9 max-md:text-base max-md:placeholder:text-base',
    glyph: 'max-md:left-2.5',
    /* A 24px circle inset (36 − 24) / 2 = 6px, from the field height; the typed text stops 6px before it. */
    clear: '',
  },
};

/**
 * A search field with a leading glyph and a clear control that returns focus to the field. `autoFocus` focuses it
 * with `preventScroll` (a search surface's shared behaviour), so opening a search on a phone never scrolls the field
 * out of view.
 *
 * @param props - Input properties, the value and the clear handler.
 * @returns The search field.
 *
 * @public
 */
export const SearchInput = React.forwardRef<HTMLInputElement, SearchInputProperties>(function (
  {
    value = '',
    containerClassName,
    className,
    placeholder = 'Search…',
    onClear,
    keyboardShortcut,
    variant = 'default',
    controlSize,
    fieldSize,
    placement = 'inline',
    autoFocus,
    ...properties
  },
  reference,
) {
  const contextControlSize = useControlSize();
  const density = useDensity();
  const resolvedControlSize =
    placement === 'header'
      ? 'chrome'
      : (controlSize ??
        contextControlSize ??
        (density === 'sheet' ? 'chrome' : density === 'pane' ? 'control' : undefined));
  const sizeClasses = searchInputSizeClasses[resolvedControlSize ?? 'control'];
  /* The field scale's height, set on the host too, so the clear can sit concentric with the capsule's end. */
  const heightClass = fieldHeightClass({ fieldSize, controlSize: resolvedControlSize, kind: 'search' });
  const inputReference = React.useRef<HTMLInputElement>(null);
  React.useImperativeHandle(reference, () => inputReference.current!);
  const fieldReference = useSearchFieldAutoFocus(autoFocus, inputReference);

  const handlePointerDown = (event: React.MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
  };

  return (
    /* The field's tap host (Rule 1): a tap on it or its reach focuses the field. */
    <InputHost
      className={cn(
        'relative w-full',
        placement === 'header' && headerSearchSizeClass,
        heightClass,
        containerClassName,
      )}
    >
      <Input
        ref={fieldReference}
        autoComplete='off'
        type='search'
        controlSize={resolvedControlSize}
        fieldSize={fieldSize}
        placeholder={placeholder}
        value={value}
        className={cn(
          // eslint-disable-next-line tau-lint/no-raw-text-size-in-density -- the owner: the desktop placeholder size, which the density classes above replace at phone width.
          'peer/search-input pr-2 pl-8 not-placeholder-shown:pr-8 placeholder:text-sm placeholder-shown:truncate focus:placeholder:opacity-0 [&::-webkit-search-cancel-button]:appearance-none',
          keyboardShortcut && 'placeholder-shown:pr-14',
          variant === 'transparent' && 'bg-transparent dark:bg-transparent',
          sizeClasses.input,
          className,
        )}
        {...properties}
      />
      <Search
        className={cn(
          'pointer-events-none absolute top-1/2 left-2 size-4 -translate-y-1/2 text-muted-foreground',
          sizeClasses.glyph,
        )}
      />
      {keyboardShortcut ? (
        <KeyShortcut className='pointer-events-none absolute top-1/2 right-2 -translate-y-1/2 peer-not-placeholder-shown/search-input:invisible peer-focus-within/search-input:invisible'>
          {keyboardShortcut}
        </KeyShortcut>
      ) : null}
      <Button
        variant='secondary'
        size='icon-xs'
        glyph='sm'
        /* The field's own inset control keeps its size inside a chrome or sheet surface. */
        surface='none'
        shape='round'
        /* A search is the capsule at every width (Rule 3), so the clear is a circle concentric with its end: as far
           from the end as from the top and bottom, (height − 24) / 2 (4px in a 32px field, 2 in a 28px one, 6 at
           `control`), and 4 at `chrome` for its 28px circle. */
        className={cn(
          'absolute top-1/2 right-[calc((var(--field-height)-1.5rem)/2)] -translate-y-1/2 bg-neutral/10 text-muted-foreground peer-placeholder-shown/search-input:invisible hover:bg-neutral/20 hover:text-foreground',
          sizeClasses.clear,
        )}
        type='button'
        aria-label='Clear search'
        onClick={() => {
          onClear();
          // Clearing hides this button, so focus would otherwise fall to the document body.
          focusSearchField(inputReference.current ?? undefined);
        }}
        onPointerDown={handlePointerDown}
      >
        <CloseIcon />
      </Button>
    </InputHost>
  );
});
