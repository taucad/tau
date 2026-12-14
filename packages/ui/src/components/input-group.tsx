import * as React from 'react';
import { cva } from 'class-variance-authority';
import type { VariantProps } from 'class-variance-authority';

import { cn } from '#utils/cn.js';
import { Button } from '#components/button.js';
import { useControlSize } from '#components/control-surface.js';
import type { ControlSize } from '#components/control-surface.js';
import { Input, fieldHostAttributes, fieldHostClass, focusHostField } from '#components/input.js';
import { fieldHeightClass, fieldLookClass } from '#components/field-size.variants.js';
import type { FieldSize } from '#components/field-size.variants.js';
import { Textarea } from '#components/textarea.js';

/*
 * OP6: a leading icon sits as far from the field's start as from its top and bottom, `(height − icon) / 2` measured
 * to the field's outer edge (so less the 1px border): 9px of padding for the 16px glyph in a 36px field. At phone
 * width only: from `md` up the addon keeps today's 12px (no intended desktop change names it). Tailwind reads these
 * classes from the source, so each is written out whole.
 */
/** The leading icon's inset at phone width (OP6), from the group's phone height; from `md` up it is unchanged. */
const inputGroupLeadingInsetClass: Record<ControlSize, string> = {
  chrome: 'max-md:[&>[data-align=inline-start]:has(>svg)]:pl-[calc((var(--chrome-size)-1rem)/2-1px)]',
  control: 'max-md:[&>[data-align=inline-start]:has(>svg)]:pl-[calc((var(--control-size)-1rem)/2-1px)]',
};

/**
 * Groups an input with inline or block addons and actions.
 *
 * @public
 * @example <caption>Render an input group.</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { InputGroup } from '@taucad/ui/components/input-group';
 *
 * createElement(InputGroup);
 * ```
 */
function InputGroup({
  className,
  controlSize,
  fieldSize,
  onClick,
  ...props
}: React.ComponentProps<'div'> & {
  /** Its phone-width slot: `chrome` or `control`; both draw the one 36px field. Defaults to its container's, else `control`. */
  readonly controlSize?: ControlSize;
  /** Its drawn height from `md` up, on the field scale: `default` (32px) or `dense` (28px under a fine pointer). */
  readonly fieldSize?: FieldSize;
}): React.JSX.Element {
  const contextControlSize = useControlSize();
  const resolvedControlSize = controlSize ?? contextControlSize ?? 'control';
  return (
    <div
      data-slot='input-group'
      data-control-size={resolvedControlSize}
      {...fieldHostAttributes}
      role='group'
      className={cn(
        /* The field's tap host (Rule 1): a tap on the group or its reach focuses its control. */
        fieldHostClass,
        'group/input-group relative flex w-full items-center transition-[color,box-shadow] outline-none',
        /* Rules 2–3: the field scale's height and look, one corner at every width; a group that hosts a search is
           the capsule, as `SearchInput` is. A textarea or a block addon lets the group grow. */
        fieldLookClass,
        fieldHeightClass({ fieldSize, controlSize: resolvedControlSize }),
        'h-(--field-height) min-w-0 has-[>textarea]:h-auto',
        'has-[>input[type=search]]:shape-round',

        /* Variants based on alignment. The input reads the addon beside it from either side, never through a
           `:has()` on the group (no non-subject `:has()`: app styling performance, I7). */
        '[&>input:has(~[data-align=inline-start])]:pl-2 [&>[data-align=inline-start]~input]:pl-2',
        '[&>input:has(~[data-align=inline-end])]:pr-2 [&>[data-align=inline-end]~input]:pr-2',
        'has-[>[data-align=block-start]]:h-auto has-[>[data-align=block-start]]:flex-col [&>input:has(~[data-align=block-start])]:pb-3 [&>[data-align=block-start]~input]:pb-3',
        'has-[>[data-align=block-end]]:h-auto has-[>[data-align=block-end]]:flex-col [&>input:has(~[data-align=block-end])]:pt-3 [&>[data-align=block-end]~input]:pt-3',

        // Focus state.
        'has-[[data-slot=input-group-control]:focus-visible]:focus-outline',

        // Error state.
        'has-[[data-slot][aria-invalid=true]]:border-feature',

        inputGroupLeadingInsetClass[resolvedControlSize],
        className,
      )}
      onClick={(event) => {
        onClick?.(event);
        focusHostField(event);
      }}
      {...props}
    />
  );
}

const inputGroupAddonVariants = cva(
  "flex h-auto cursor-text items-center justify-center gap-2 py-1.5 text-sm font-medium text-muted-foreground select-none group-data-[disabled=true]/input-group:opacity-50 [&>kbd]:rounded-[calc(var(--radius-md)-6px)] [&>svg:not([class*='size-'])]:size-4",
  {
    variants: {
      align: {
        'inline-start': 'order-first pl-3 has-[>button]:ml-[-0.45rem] has-[>kbd]:ml-[-0.35rem]',
        'inline-end': 'order-last pr-3 has-[>button]:mr-[-0.45rem] has-[>kbd]:mr-[-0.35rem]',
        'block-start':
          'order-first w-full justify-start px-3 pt-3 has-[~input]:pt-2.5 [input~&]:pt-2.5 [.border-b]:pb-3',
        'block-end': 'order-last w-full justify-start px-3 pb-3 has-[~input]:pb-2.5 [input~&]:pb-2.5 [.border-t]:pt-3',
      },
    },
    defaultVariants: {
      align: 'inline-start',
    },
  },
);

/**
 * Positions supporting content at an edge of an input group.
 *
 * @public
 * @example <caption>Prefix an input with a unit.</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { InputGroupAddon } from '@taucad/ui/components/input-group';
 *
 * createElement(InputGroupAddon, { align: 'inline-start' }, 'mm');
 * ```
 */
function InputGroupAddon({
  className,
  align = 'inline-start',
  ...props
}: React.ComponentProps<'div'> & VariantProps<typeof inputGroupAddonVariants>): React.JSX.Element {
  return (
    <div
      role='group'
      data-slot='input-group-addon'
      data-align={align}
      className={cn(inputGroupAddonVariants({ align }), className)}
      onClick={(event) => {
        if ((event.target as HTMLElement).closest('button')) {
          return;
        }
        event.currentTarget.parentElement?.querySelector('input')?.focus();
      }}
      {...props}
    />
  );
}

const inputGroupButtonVariants = cva('flex items-center gap-2 text-sm shadow-none', {
  variants: {
    size: {
      xs: "h-6 gap-1 rounded-[calc(var(--radius-md)-6px)] px-2 has-[>svg]:px-2 [&>svg:not([class*='size-'])]:size-3.5",
      sm: 'h-8 gap-1.5 rounded-md px-2.5 has-[>svg]:px-2.5',
      'icon-xs': 'size-6 rounded-[calc(var(--radius-md)-6px)] p-0 has-[>svg]:p-0',
      'icon-sm': 'size-8 p-0 has-[>svg]:p-0',
    },
  },
  defaultVariants: {
    size: 'xs',
  },
});

/**
 * Renders a compact action inside an input group.
 *
 * @public
 * @example <caption>Add a clear action to an input group.</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { InputGroupButton } from '@taucad/ui/components/input-group';
 *
 * createElement(InputGroupButton, { size: 'xs' }, 'Clear');
 * ```
 */
function InputGroupButton({
  className,
  type = 'button',
  variant = 'ghost',
  size = 'xs',
  ...props
}: Omit<React.ComponentProps<typeof Button>, 'size'> &
  VariantProps<typeof inputGroupButtonVariants>): React.JSX.Element {
  return (
    <Button
      type={type}
      data-size={size}
      variant={variant}
      className={cn(inputGroupButtonVariants({ size }), className)}
      {...props}
    />
  );
}

/**
 * Styles non-interactive supporting text inside an input group.
 *
 * @public
 * @example <caption>Render an input suffix.</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { InputGroupText } from '@taucad/ui/components/input-group';
 *
 * createElement(InputGroupText, null, 'mm');
 * ```
 */
function InputGroupText({ className, ...props }: React.ComponentProps<'span'>): React.JSX.Element {
  return (
    <span
      data-slot='input-group-text'
      className={cn(
        "flex items-center gap-2 text-sm text-muted-foreground [&_svg]:pointer-events-none [&_svg:not([class*='size-'])]:size-4",
        className,
      )}
      {...props}
    />
  );
}

/**
 * Renders the single-line control within an input group.
 *
 * @public
 * @example <caption>Render a grouped text input.</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { InputGroupInput } from '@taucad/ui/components/input-group';
 *
 * createElement(InputGroupInput, { placeholder: 'Length' });
 * ```
 */
function InputGroupInput({ className, ...props }: React.ComponentProps<'input'>): React.JSX.Element {
  return (
    <Input
      data-slot='input-group-control'
      className={cn(
        // The group draws the field's edge and corner, so the control inside has none at any width.
        'h-full flex-1 rounded-none border-0 bg-transparent shadow-none focus-visible:outline-none dark:bg-transparent',
        className,
      )}
      {...props}
    />
  );
}

/**
 * Renders the multiline control within an input group.
 *
 * @public
 * @example <caption>Render a grouped text area.</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { InputGroupTextarea } from '@taucad/ui/components/input-group';
 *
 * createElement(InputGroupTextarea, { placeholder: 'Notes' });
 * ```
 */
function InputGroupTextarea({ className, ...props }: React.ComponentProps<'textarea'>): React.JSX.Element {
  return (
    <Textarea
      data-slot='input-group-control'
      className={cn(
        'flex-1 resize-none rounded-none border-0 bg-transparent py-3 shadow-none focus-visible:outline-none dark:bg-transparent',
        className,
      )}
      {...props}
    />
  );
}

export { InputGroup, InputGroupAddon, InputGroupButton, InputGroupText, InputGroupInput, InputGroupTextarea };
