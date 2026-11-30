import type * as React from 'react';
import { cva } from 'class-variance-authority';
import type { VariantProps } from 'class-variance-authority';
import { cn } from '#utils/cn.js';

/**
 * Build class names for Tau input variants. `default` is the bordered field; `inline` is an edit-in-place field with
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
        default:
          'h-8 rounded-md border border-input bg-background px-3 py-1 shadow-xs dark:bg-input/30 aria-invalid:border-feature',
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

export { Input, inputVariants };
