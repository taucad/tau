import { cva } from 'class-variance-authority';
import type { VariantProps } from 'class-variance-authority';
import { popoverSurfaceVariants } from '#components/popover.variants.js';

/** Shared geometry for the trigger and the row that replaces it when opening. */
export const selectControlVariants = cva(
  "grid grid-cols-[minmax(0,1fr)_1rem] items-center gap-1.5 rounded-md border py-1 pr-2 pl-2.5 text-sm whitespace-nowrap outline-none select-none [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg]:translate-y-0 [&_svg:not([class*='size-'])]:size-4 [&_svg:not([class*='text-'])]:text-muted-foreground",
  {
    variants: {
      /* `default` is the field scale (`--field-height`, which `SelectTrigger` sets: 32px from `md` up, 36 on a phone);
         `md` and `sm` are fixed for menus and toolbars. */
      size: { default: '', md: 'h-8', sm: 'h-7' },
      part: {
        trigger:
          'w-fit rounded-field border-input transition-colors focus-visible:focus-outline disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-feature data-[placeholder]:text-muted-foreground *:data-[slot=select-value]:line-clamp-1 *:data-[slot=select-value]:flex *:data-[slot=select-value]:min-w-0 *:data-[slot=select-value]:items-center *:data-[slot=select-value]:gap-2 dark:bg-input/30 dark:hover:bg-input/50 dark:trigger-open:bg-input/50 trigger-open:inset-ring-[1.5px] trigger-open:inset-ring-(--trigger-open-ring)',
        item: 'w-full min-w-0 border-transparent *:[span]:last:col-start-1 *:[span]:last:row-start-1 *:[span]:last:flex *:[span]:last:min-w-0 *:[span]:last:items-center *:[span]:last:gap-2 *:[span]:last:truncate',
      },
    },
    compoundVariants: [
      { size: 'default', part: 'trigger', className: 'h-(--field-height)' },
      /* A form's select is a field (Rule 4's field-shaped trigger): the field fill and shadow on every surface. A
         toolbar's `sm` select stays transparent on its bar. */
      { size: ['default', 'md'], part: 'trigger', className: 'bg-(--field-fill) shadow-xs' },
      { size: 'sm', part: 'trigger', className: 'bg-transparent' },
      /* The row that replaces the trigger when the list opens matches its height: the field scale's. */
      {
        size: 'default',
        part: 'item',
        className: 'h-(--field-height) [--field-height:--spacing(8)] max-md:[--field-height:var(--control-size)]',
      },
    ],
    defaultVariants: { size: 'default', part: 'trigger' },
  },
);

/** A declared size shared across the trigger and portaled options. */
export type SelectSize = NonNullable<VariantProps<typeof selectControlVariants>['size']>;

/**
 * Radix owns placement; the list is at least as wide as its trigger and grows to its
 * widest option so labels are never clipped, up to the space the viewport allows.
 */
export const selectContentVariants = cva(
  [
    popoverSurfaceVariants({ appearance: 'picker' }),
    'relative z-50 min-w-0 overflow-x-hidden overflow-y-auto [--select-gutter:var(--spacing)]',
  ],
  {
    variants: {
      position: {
        // Radix's minimum wrapper width includes one gutter; content adds the other.
        // Radix keeps a 10px margin from each viewport edge when clamping placement.
        'item-aligned':
          'w-max min-w-[calc(100%+var(--select-gutter))] max-w-[calc(100vw-20px)] [align-self:self-start] animate-none',
        popper:
          'max-h-(--radix-select-content-available-height) w-max max-w-(--radix-select-content-available-width) min-w-[calc(var(--radix-select-trigger-width)+var(--select-gutter)*2)] origin-(--radix-select-content-transform-origin) duration-100 data-[side=bottom]:translate-y-1 data-[side=top]:-translate-y-1 data-[side=left]:-translate-x-1 data-[side=right]:translate-x-1 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95',
      },
    },
    defaultVariants: { position: 'item-aligned' },
  },
);
