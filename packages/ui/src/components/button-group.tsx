import { cva } from 'class-variance-authority';
import type { VariantProps } from 'class-variance-authority';
import { Slot } from 'radix-ui';
import { cn } from '#utils/cn.js';
import { Separator } from '#components/separator.js';
import { ControlSurface } from '#components/control-surface.js';

/**
 * Build orientation-aware classes for attached controls.
 *
 * @public
 *
 * @example <caption>Style a vertical button group</caption>
 * ```typescript
 * import { buttonGroupVariants } from '@taucad/ui/components/button-group';
 *
 * export const className = buttonGroupVariants({ orientation: 'vertical' });
 * ```
 */
const buttonGroupVariants = cva(
  "has-[>[data-slot=button-group]]:gap-2 flex w-fit items-stretch *:focus-visible:z-10 *:focus-visible:relative [&>[data-slot=select-trigger]:not([class*='w-'])]:w-fit [&>input]:flex-1",
  {
    variants: {
      orientation: {
        horizontal: '',
        vertical: 'flex-col',
      },
      /*
       * `joined`: segments that touch, sharing their borders. `capsule` (Mobile UI Policy, Rule 6): related header
       * actions in one bordered capsule, 8px apart, each a transparent circle whose outer edge lies on the capsule's
       * border, so two 44px actions make a 96px capsule.
       */
      appearance: {
        joined: '',
        capsule:
          'shrink-0 items-center touch-gap-2 shape-round border border-border bg-background shadow-xs dark:border-border dark:bg-background *:shape-round *:border-0 *:bg-transparent *:shadow-none *:-my-px *:first:-ml-px *:last:-mr-px dark:*:bg-transparent',
      },
    },
    /*
     * Joined: the inner corners go square and the outer corners keep each end's own radius, the one its size draws, so
     * a group of 24 px buttons keeps their 24 px radius on both ends. A segment is inner while another slotted control
     * follows it, which a trailing hidden element (a native select) does not change.
     */
    compoundVariants: [
      {
        appearance: 'joined',
        orientation: 'horizontal',
        className:
          '[&>*:not(:first-child)]:rounded-l-none [&>*:not(:first-child)]:border-l-0 [&>*:has(~[data-slot])]:rounded-r-none',
      },
      {
        appearance: 'joined',
        orientation: 'vertical',
        className:
          '[&>*:not(:first-child)]:rounded-t-none [&>*:not(:first-child)]:border-t-0 [&>*:has(~[data-slot])]:rounded-b-none',
      },
    ],
    defaultVariants: {
      orientation: 'horizontal',
      appearance: 'joined',
    },
  },
);

/**
 * Group related controls under native `group` semantics. Each child keeps its
 * own keyboard contract; Tab moves among focusable controls.
 *
 * @public
 * @param properties - Group properties, orientation and appearance.
 * @returns The grouped-control container.
 *
 * @example <caption>Group related buttons</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { ButtonGroup } from '@taucad/ui/components/button-group';
 *
 * export const example = createElement(ButtonGroup, { 'aria-label': 'View options' });
 * ```
 *
 * @example <caption>Group two header actions in one capsule</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { ButtonGroup } from '@taucad/ui/components/button-group';
 *
 * export const example = createElement(ButtonGroup, { appearance: 'capsule', 'aria-label': 'Parameter actions' });
 * ```
 */
function ButtonGroup({
  className,
  orientation,
  appearance,
  children,
  ...props
}: React.ComponentProps<'div'> & VariantProps<typeof buttonGroupVariants>): React.JSX.Element {
  return (
    <div
      role='group'
      data-slot='button-group'
      data-orientation={orientation}
      data-appearance={appearance ?? undefined}
      className={cn(buttonGroupVariants({ orientation, appearance }), className)}
      {...props}
    >
      {appearance === 'capsule' ? (
        /* The capsule is chrome: its slots draw at the chrome size at phone width, transparent on its fill. */
        <ControlSurface surface={undefined} controlSize='chrome'>
          {children}
        </ControlSurface>
      ) : (
        children
      )}
    </div>
  );
}

/**
 * Render non-interactive text aligned with controls in a button group.
 *
 * @public
 * @param properties - Div properties and optional slot composition.
 * @returns The grouped text slot.
 *
 * @example <caption>Add a unit label</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { ButtonGroupText } from '@taucad/ui/components/button-group';
 *
 * export const example = createElement(ButtonGroupText, null, 'mm');
 * ```
 */
function ButtonGroupText({
  className,
  asChild = false,
  ...props
}: React.ComponentProps<'div'> & {
  readonly asChild?: boolean;
}): React.JSX.Element {
  const Comp = asChild ? Slot.Root : 'div';

  return (
    <Comp
      data-slot='button-group-text'
      className={cn(
        "flex items-center gap-2 rounded-lg border bg-muted px-2.5 text-sm font-medium [&_svg]:pointer-events-none [&_svg:not([class*='size-'])]:size-4",
        className,
      )}
      {...props}
    />
  );
}

/**
 * Visually separate controls inside a button group.
 *
 * @public
 * @param properties - Separator properties.
 * @returns The decorative separator.
 *
 * @example <caption>Separate grouped buttons</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { ButtonGroupSeparator } from '@taucad/ui/components/button-group';
 *
 * export const example = createElement(ButtonGroupSeparator);
 * ```
 */
function ButtonGroupSeparator({
  className,
  orientation = 'vertical',
  ...props
}: React.ComponentProps<typeof Separator>): React.JSX.Element {
  return (
    <Separator
      data-slot='button-group-separator'
      orientation={orientation}
      className={cn(
        'relative self-stretch bg-input data-horizontal:mx-px data-horizontal:w-auto data-vertical:my-px data-vertical:h-auto',
        className,
      )}
      {...props}
    />
  );
}

export { ButtonGroup, ButtonGroupSeparator, ButtonGroupText, buttonGroupVariants };
