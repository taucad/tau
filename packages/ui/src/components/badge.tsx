import * as React from 'react';
import { Slot as SlotPrimitive } from 'radix-ui';
import { cva } from 'class-variance-authority';
import type { VariantProps } from 'class-variance-authority';
import { cn } from '#utils/cn.js';
import { useDensity } from '#components/density-context.js';

/*
 * One size for every label badge (Mobile UI Policy, Rule 4; one owner): `--text-badge` 11/16 at weight 500 in either
 * type tier, a capsule 18px high with 8px inline padding. A site never resizes it.
 */
const labelBadge =
  'h-4.5 shape-round px-2 py-0 text-(length:--text-badge) leading-(--text-badge--line-height) font-(--text-badge--font-weight)';

/**
 * Build class names for semantic badge variants.
 *
 * @public
 *
 * @example <caption>Style a secondary badge</caption>
 * ```typescript
 * import { badgeVariants } from '@taucad/ui/components/badge';
 *
 * export const className = badgeVariants({ variant: 'secondary' });
 * ```
 */
const badgeVariants = cva(
  'inline-flex items-center justify-center rounded-md border px-2 py-0.5 text-xs font-medium w-fit whitespace-nowrap shrink-0 [&>svg]:size-3 gap-1 [&>svg]:pointer-events-none focus-visible:focus-outline aria-invalid:border-feature overflow-hidden',
  {
    variants: {
      variant: {
        default: 'border-transparent primary-action',
        secondary: 'border-transparent bg-secondary text-secondary-foreground [a&]:hover:bg-secondary/90',
        destructive:
          'border-transparent bg-destructive-surface text-destructive-foreground [a&]:hover:bg-destructive-hover',
        outline: 'text-foreground [a&]:hover:bg-accent [a&]:hover:text-accent-foreground',
        /* The label and count badge ("Recommended", "Suggested", "Beta", "Pro", counts): muted text on the muted fill. */
        muted: [labelBadge, 'border-transparent bg-muted text-muted-foreground'],
        /* Pricing emphasis ("Most popular", "Best for"): today's dark fill at the one badge size. */
        emphasis: [labelBadge, 'border-transparent primary-action'],
        /* A state that needs attention: an amber tint and an amber leading icon; the text stays the foreground, which
           reads at 4.5:1 on the tint where amber text would not. */
        warning: [labelBadge, 'border-transparent bg-warning/20 text-foreground [&>svg]:text-warning'],
      },
      /* The capsule's height follows the type tier: 22px in a sheet at phone width, 18px on desktop and in a pane. */
      density: {
        sheet: '',
        pane: '',
      },
    },
    compoundVariants: [{ variant: ['muted', 'emphasis', 'warning'], density: 'sheet', className: 'max-md:h-5.5' }],
    defaultVariants: {
      variant: 'default',
    },
  },
);

/**
 * Render a compact status label. No APG pattern applies because badges are
 * non-interactive; slotted interactive children retain their native semantics.
 *
 * @public
 * @param properties - Span properties and the visual badge variant.
 * @returns The badge or slotted child.
 *
 * @example <caption>Label a beta feature</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { Badge } from '@taucad/ui/components/badge';
 *
 * export const example = createElement(Badge, { variant: 'secondary' }, 'Beta');
 * ```
 *
 * @example <caption>Qualify an option right after its name</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { Badge } from '@taucad/ui/components/badge';
 *
 * export const example = createElement('span', null, 'Medium ', createElement(Badge, { variant: 'muted' }, 'Recommended'));
 * ```
 */
function Badge({
  className,
  variant,
  density,
  asChild = false,
  ...properties
}: React.ComponentProps<'span'> &
  VariantProps<typeof badgeVariants> & { readonly asChild?: boolean }): React.JSX.Element {
  const Comp = asChild ? SlotPrimitive.Slot : 'span';
  const contextDensity = useDensity();

  return (
    <Comp
      data-slot='badge'
      className={cn(badgeVariants({ variant, density: density ?? contextDensity }), className)}
      {...properties}
    />
  );
}

export { Badge, badgeVariants };
