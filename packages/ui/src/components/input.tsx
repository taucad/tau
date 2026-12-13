import type * as React from 'react';
import { cva } from 'class-variance-authority';
import type { VariantProps } from 'class-variance-authority';
import { cn } from '#utils/cn.js';

/**
 * A single-line field's outline at phone width (Mobile UI Policy, Rule 3): a 1px edge in the field's border colour and
 * the capsule's fully round ends. The one owner of that look: the text input's default variant and `SliderInput` (a
 * number field's slider) both draw it, so a slider row and a text row in one card share an edge and a shape. From
 * `md` up it draws nothing, and each field keeps its own corner and edge.
 *
 * @public
 *
 * @example <caption>Give a custom field the phone outline</caption>
 * ```typescript
 * import { phoneFieldOutlineClass } from '@taucad/ui/components/input';
 *
 * export const className = `bg-muted ${phoneFieldOutlineClass}`;
 * ```
 */
const phoneFieldOutlineClass = 'max-md:border max-md:shape-round';

/**
 * Build class names for Tau input variants. `default` is the bordered field, a capsule below `md`; `inline` is an edit-in-place field with
 * no border, background, shadow, radius or padding that takes its row's height, for a rename inside a tree row or a
 * comment row. Both keep the 16 px text size under a coarse pointer and the shared focus outline; a row that draws
 * its own focus outline turns the field's off with `focus-visible:outline-none` (`outline-hidden` sorts before the
 * shared outline and loses to it).
 *
 * @public
 *
 * @example <caption>Style an inline rename field</caption>
 * ```typescript
 * import { inputVariants } from '@taucad/ui/components/input';
 *
 * export const className = inputVariants({ variant: 'inline' });
 * ```
 */
const inputVariants = cva(
  'flex w-full min-w-0 text-sm transition-[box-shadow] outline-none file:inline-flex file:h-7 file:border-0 file:bg-transparent file:text-sm file:font-medium file:text-foreground placeholder:text-muted-foreground disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50 pointer-coarse:text-base focus-visible:focus-outline',
  {
    variants: {
      variant: {
        /* Rule 3: below `md` a single-line field is the capsule (`shape-round`), whatever its height; from `md` up it
           keeps the ladder's corner. A multi-line `Textarea` keeps its corner at every width. */
        default: cn(
          'h-8 rounded-md border border-input bg-background px-3 py-1 shadow-xs dark:bg-input/30 aria-invalid:border-feature',
          phoneFieldOutlineClass,
        ),
        inline: 'h-full rounded-none border-0 bg-transparent p-0 shadow-none',
      },
    },
    defaultVariants: {
      variant: 'default',
    },
  },
);

/**
 * Render a native input with Tau focus, invalid, and disabled states. Keyboard
 * behavior follows the selected HTML input type.
 *
 * @public
 * @param properties - Standard input properties.
 * @returns The native input.
 *
 * @example <caption>Create a named text input</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { Input } from '@taucad/ui/components/input';
 *
 * export const example = createElement(Input, { name: 'modelName', 'aria-label': 'Model name' });
 * ```
 *
 * @example <caption>Rename a file in place inside its tree row</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { Input } from '@taucad/ui/components/input';
 *
 * export const example = createElement(Input, {
 *   variant: 'inline',
 *   'aria-label': 'File name',
 *   className: 'flex-1 focus-visible:outline-none',
 * });
 * ```
 */
function Input({
  className,
  type,
  variant,
  ...properties
}: React.ComponentProps<'input'> & VariantProps<typeof inputVariants>): React.JSX.Element {
  return (
    <input
      type={type}
      data-slot='input'
      className={cn(
        inputVariants({ variant }),
        type === 'number' && ['[&::-webkit-inner-spin-button]:appearance-none'],
        className,
      )}
      {...(properties.autoComplete === 'off'
        ? /* Disable auto-complete on password managers */
          {
            // 1Password
            /* autoComplete: 'off' - Already passed through, documented for completeness  */
            // LastPass
            'data-lpignore': 'true',
            // Dashlane
            'data-form-type': 'other',
          }
        : {})}
      {...properties}
    />
  );
}

/**
 * The classes of a field's tap host (Mobile UI Policy, Rule 1): a bare `<input>` draws no pseudo-element, so its
 * wrapper is the `touch-target`, and a tap on the wrapper or its reach focuses the field ({@link focusHostField}).
 * Under a coarse pointer the wrapper isolates itself and lays its `::after` under its own content, so the field keeps
 * the taps it draws (a caret placed in its text) and the reach only takes the taps around it. Under a fine pointer
 * nothing is drawn or moved. `InputHost`, `InputGroup` and `SearchInput` compose it.
 *
 * @public
 */
const fieldHostClass = 'touch-target pointer-coarse:isolate pointer-coarse:after:-z-1';

/**
 * The attribute that marks a field's tap host; the Mobile UI probe reads a tap on the host as one on its first field.
 *
 * @public
 */
const fieldHostAttributes = { 'data-field-host': '' } as const;

/**
 * Focus a host's first field when a tap lands on the host itself or its reach, not on anything inside it.
 *
 * @public
 * @param event - The click on the host.
 */
function focusHostField(event: React.MouseEvent<HTMLElement>): void {
  if (event.target !== event.currentTarget) {
    return;
  }
  event.currentTarget.querySelector<HTMLElement>('input:not([type=hidden]), textarea')?.focus();
}

/**
 * Wrap a bare field as its tap host: under a coarse pointer it takes the reach a bar or `touch-reach-*` gives it, and a
 * tap on it or its reach focuses the field inside. It draws nothing, so the field keeps its drawn size.
 *
 * @public
 * @param properties - Standard div properties; the field is its child.
 * @returns The host around the field.
 *
 * @example <caption>Give a form field a 44px tap without changing its 36px box</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { Input, InputHost } from '@taucad/ui/components/input';
 *
 * export const example = createElement(
 *   InputHost,
 *   { className: 'touch-reach-y-1' },
 *   createElement(Input, { 'aria-label': 'Project name' }),
 * );
 * ```
 */
function InputHost({ className, onClick, ...properties }: React.ComponentProps<'div'>): React.JSX.Element {
  return (
    // oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- A pointer convenience: the field inside takes keyboard focus itself.
    <div
      data-slot='input-host'
      {...fieldHostAttributes}
      className={cn(fieldHostClass, className)}
      onClick={(event) => {
        onClick?.(event);
        focusHostField(event);
      }}
      {...properties}
    />
  );
}

export { Input, InputHost, inputVariants, fieldHostAttributes, fieldHostClass, focusHostField, phoneFieldOutlineClass };
