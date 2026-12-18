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
import { useHasKeyboardProvider, useKeybinding } from '#components/keyboard.js';
import type { KeyCombination } from '#utils/keys.js';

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
  /**
   * Whether Cmd+F (Ctrl+F off macOS) focuses this field and selects its text, as a page's own find. The field takes
   * the shortcut only while it is shown, enabled and not behind a modal, and while focus is outside it and outside a
   * surface with its own find (a code editor, a terminal): a second press, or a press with nothing to take it, opens
   * the browser's find. Inert without a `KeyboardProvider` above it. Default: `false`.
   */
  readonly hasFindShortcut?: boolean;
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
    hasFindShortcut = false,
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
  const getInput = React.useCallback(() => inputReference.current ?? undefined, []);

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
      {hasFindShortcut ? <SearchFindShortcutSlot getInput={getInput} /> : null}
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

/** The page find shortcut: Cmd+F on macOS, Ctrl+F elsewhere. */
const findKeyCombination: KeyCombination = { key: 'f', modKey: true };

/* Surfaces that own Cmd+F as their own find: a code editor (CodeMirror) and a terminal keep it while they have focus. */
const ownFindSelector = '.cm-editor, [data-slot="terminal"]';

/**
 * Whether a field may take the find shortcut now. It is read once per Cmd+F press, never on render: the field must be
 * laid out and enabled, not under an `inert` or `aria-hidden` ancestor (a modal dialog hides everything behind it that
 * way), and focus must be outside it and outside a surface with its own find.
 *
 * @param input - The field, if it is mounted.
 * @returns Whether the press is the field's.
 */
function canTakeFindShortcut(input: HTMLInputElement | undefined): input is HTMLInputElement {
  if (input === undefined || !input.isConnected || input.disabled || input.readOnly) {
    return false;
  }
  const active = input.ownerDocument.activeElement;
  if (active === input || active?.closest(ownFindSelector)) {
    return false;
  }
  if (input.closest('[inert], [aria-hidden="true"]')) {
    return false;
  }
  return input.getClientRects().length > 0;
}

type SearchFindShortcutProperties = {
  readonly getInput: () => HTMLInputElement | undefined;
};

/**
 * The find shortcut where a keyboard service is mounted, and nothing elsewhere (an embedded host, an isolated test).
 * It is a leaf, so the keyboard context's updates re-render it alone, never the field.
 *
 * @param properties - How to read the field.
 * @returns The shortcut's registration, or nothing.
 */
function SearchFindShortcutSlot(properties: SearchFindShortcutProperties): React.ReactNode {
  return useHasKeyboardProvider() ? <SearchFindShortcut {...properties} /> : null;
}

/**
 * Registers the find shortcut for one field. It renders nothing and never re-renders its field: the keyboard service
 * holds one window listener, the handler and its gate read the field through a ref, and the options are fixed for the
 * field's life, so nothing re-registers while the field updates.
 *
 * @param properties - How to read the field.
 * @returns Nothing: the registration is the effect.
 */
function SearchFindShortcut({ getInput }: SearchFindShortcutProperties): React.ReactNode {
  const options = React.useMemo<Parameters<typeof useKeybinding>[2]>(
    () => ({
      /* The field decides for itself whether it is reachable (above): `app` scope would drop the shortcut inside the
         very dialog (Settings) whose search should take it. */
      scope: 'global',
      /* A field that cannot take it lets the next field, or the browser's own find, have the press. */
      enabled: () => canTakeFindShortcut(getInput()),
    }),
    [getInput],
  );
  const focusField = React.useCallback(() => {
    const input = getInput();
    if (input) {
      focusSearchField(input);
      input.select();
    }
  }, [getInput]);
  useKeybinding(findKeyCombination, focusField, options);
  return null;
}
