import * as React from 'react';
import { Slot as SlotPrimitive } from 'radix-ui';
import { cva } from 'class-variance-authority';
import type { VariantProps } from 'class-variance-authority';
import { cn } from '#utils/cn.js';
import { nestedActionVariants } from '#components/nested-action.variants.js';

/**
 * Build class names for Tau button variants and sizes.
 *
 * @public
 *
 * @example <caption>Style a compact outline button</caption>
 * ```typescript
 * import { buttonVariants } from '@taucad/ui/components/button';
 *
 * export const className = buttonVariants({ variant: 'outline', size: 'sm' });
 * ```
 */
const buttonVariants = cva(
  "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-md text-sm font-medium transition-[box-shadow,transform] disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg:not([class*='size-'])]:size-4 shrink-0 [&_svg]:shrink-0 outline-none focus-visible:focus-outline aria-invalid:border-destructive max-md:active:scale-105 select-none active:opacity-80",
  {
    variants: {
      variant: {
        default: 'primary-action shadow-xs',
        destructive: 'destructive-action bg-destructive-surface text-destructive-foreground hover:bg-destructive-hover',
        outline:
          'border bg-background shadow-xs hover:bg-accent hover:text-accent-foreground dark:bg-input/30 dark:border-input dark:hover:bg-input/60',
        // A variant of the outline, used when overlaying onto a canvas
        overlay: 'border bg-sidebar shadow-xs hover:bg-accent hover:text-accent-foreground',
        // ponytail: `bg-secondary/80` fades toward the page background, which is where Tau's
        // secondary already sits, so it read as no hover at all. `accent` is the shared
        // hovered-surface token and steps away from the background in every theme.
        secondary: 'bg-secondary border text-secondary-foreground shadow-xs hover:bg-accent',
        neutral: 'bg-accent/70 text-foreground shadow-xs hover:bg-accent',
        ghost: 'hover:bg-accent/50 hover:text-accent-foreground dark:hover:bg-accent/80',
        link: 'underline-offset-4 hover:underline',
        // A small action inside a surface that is already hovered or selected (a row, a header, a chip): muted until
        // the pointer or keyboard focus reaches it, then the nested-action hover fill.
        nested: [
          'text-muted-foreground focus-visible:bg-nested-action-hover focus-visible:text-foreground',
          nestedActionVariants(),
        ],
      },
      size: {
        default: 'h-8 px-4 py-2 has-[>svg]:px-3',
        xs: 'h-6 rounded-md gap-1.5 px-2 has-[>svg]:px-2 text-xs',
        sm: 'h-8 rounded-md gap-1.5 px-3 has-[>svg]:px-2.5 text-xs',
        lg: 'h-10 rounded-md px-8 has-[>svg]:px-4',
        icon: 'size-8',
        // A 16 px tree toggle that grows to the 24 px touch floor under a coarse pointer.
        'icon-2xs': "size-4 rounded-sm pointer-coarse:size-6 [&_svg:not([class*='size-'])]:size-3",
        'icon-xs': "size-6 rounded-md [&_svg:not([class*='size-'])]:size-3",
        'icon-sm': 'size-7',
        'icon-lg': 'size-10',
        'icon-touch': 'size-11 min-h-11 min-w-11',
        touch: 'h-11 min-h-11 min-w-11 px-2',
        // A text action inside a sentence: no height or padding, the surrounding text's size, weight and line height,
        // free to wrap, and the 24 px touch floor under a coarse pointer.
        inline:
          'h-auto gap-1 rounded-sm p-0 has-[>svg]:px-0 text-left text-[length:inherit] font-[weight:inherit] leading-[inherit] whitespace-normal pointer-coarse:min-h-6',
      },
    },
    compoundVariants: [
      // One underline for every inline link, because the sites it replaced disagreed: always on, 2 px under the text.
      { variant: 'link', size: 'inline', className: 'underline underline-offset-2' },
      // A nested action at the 24 px size keeps the 14 px glyph its hand-built sites drew.
      { variant: 'nested', size: 'icon-xs', className: "[&_svg:not([class*='size-'])]:size-3.5" },
    ],
    defaultVariants: {
      variant: 'default',
      size: 'default',
    },
  },
);

/**
 * Render a native button or slot. Enter and Space activate native buttons;
 * consumers must preserve equivalent semantics when using `asChild`.
 *
 * Every button that holds a text label or a single icon is a `Button`. `variant='nested'` is a small action inside an
 * already hovered or selected surface; `size='icon-2xs'` is a 16 px tree toggle; `size='inline'` is a text action
 * inside a sentence, with `variant='link'` always underlined. A button that is itself a surface with its own content
 * (a row, tile, tab or title bar) is a `ButtonBase`.
 *
 * @public
 * @param properties - Button properties and Tau variants.
 * @returns The button or slotted child.
 *
 * @example <caption>Create a primary action</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { Button } from '@taucad/ui/components/button';
 *
 * export const example = createElement(Button, null, 'Save model');
 * ```
 *
 * @example <caption>Offer a retry inside a status sentence</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { Button } from '@taucad/ui/components/button';
 *
 * export const example = createElement(Button, { variant: 'link', size: 'inline' }, 'Retry');
 * ```
 */
function Button({
  className,
  variant,
  size,
  asChild = false,
  ...properties
}: React.ComponentProps<'button'> &
  VariantProps<typeof buttonVariants> & {
    readonly asChild?: boolean;
  }): React.JSX.Element {
  const Comp = asChild ? SlotPrimitive.Slot : 'button';

  return <Comp data-slot='button' className={cn(buttonVariants({ variant, size, className }))} {...properties} />;
}

export { Button, buttonVariants };
