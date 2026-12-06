import { cva } from 'class-variance-authority';
import type { VariantProps } from 'class-variance-authority';
import { cn } from '@taucad/ui/utils/cn';
import { ControlSurface } from '@taucad/ui/components/control-surface';
import type { Surface } from '@taucad/ui/components/control-surface';

const pageContentVariants = cva('container mx-auto px-4 pt-5 pb-8 md:pt-14', {
  variants: {
    layout: {
      document: '',
      fill: 'flex flex-col gap-4 pb-4 md:h-full md:min-h-0',
    },
  },
  defaultVariants: { layout: 'document' },
});

type PageContentProps = React.ComponentProps<'div'> & VariantProps<typeof pageContentVariants>;

/** Shared gutters and top inset for product pages using PageHeader. */
export function PageContent({ layout, className, ...properties }: PageContentProps): React.JSX.Element {
  return <div className={cn(pageContentVariants({ layout }), className)} {...properties} />;
}

type PageActionsProps = React.ComponentProps<'div'> & {
  /** The surface the row sits on: a page's chrome, or a card (Mobile UI Policy, Rule 4). */
  readonly surface?: Extract<Surface, 'chrome' | 'card' | 'floating'>;
};

/**
 * A row of a page's or a card's actions (T23): its controls take the surface's look and the 36px control size at phone
 * width, 8px apart, each reaching 44px across the gap and 4px above and below (Rules 1 and 2). From `md` up under a
 * fine pointer it is a row with an 8px gap, as before. Pass `flex-col` to stack it.
 *
 * @param props - The surface, and div properties.
 * @returns The action row.
 */
export function PageActions({ surface = 'chrome', className, ...properties }: PageActionsProps): React.JSX.Element {
  return (
    <ControlSurface surface={surface}>
      <div data-slot='page-actions' className={cn('flex touch-gap-2 touch-reach-y-1', className)} {...properties} />
    </ControlSurface>
  );
}
