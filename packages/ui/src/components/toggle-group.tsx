import * as React from 'react';
import { ToggleGroup as ToggleGroupPrimitive } from 'radix-ui';
import type { VariantProps } from 'class-variance-authority';
import { cn } from '#utils/cn.js';
import { toggleVariants } from '#components/toggle.js';
import { useControlSize, useControlSurface } from '#components/control-surface.js';
import type { ControlSize, Surface } from '#components/control-surface.js';
import { segmentedItemClass, segmentedPressedClass, segmentedTrackClass } from '#components/segmented.variants.js';

const ToggleGroupContext = React.createContext<
  VariantProps<typeof toggleVariants> & {
    spacing?: number;
    /** Whether the group draws as a phone segmented capsule (a surface or a control size is named). */
    isSegmented?: boolean;
  }
>({
  size: 'default',
  variant: 'default',
  spacing: 0,
  isSegmented: false,
});

/**
 * Render the APG toolbar-style group of single- or multiple-selection toggle
 * buttons. Arrow keys move focus; Space or Enter changes an item's pressed state.
 *
 * @public
 * @param properties - Radix toggle-group properties and shared Tau variants.
 * @returns The toggle group.
 *
 * @example <caption>Create a single-selection toggle group</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { ToggleGroup } from '@taucad/ui/components/toggle-group';
 *
 * export const example = createElement(ToggleGroup, { type: 'single', 'aria-label': 'View mode' });
 * ```
 */
function ToggleGroup({
  className,
  variant,
  size,
  spacing = 0,
  surface,
  controlSize,
  children,
  ...props
}: React.ComponentProps<typeof ToggleGroupPrimitive.Root> &
  VariantProps<typeof toggleVariants> & {
    readonly spacing?: number;
    /**
     * The surface the group sits on (Mobile UI Policy, Rule 4). With a surface or a control size the group is a
     * capsule track at phone width, each item a capsule inside it and the pressed one filled; from `md` up nothing
     * changes.
     */
    readonly surface?: Surface;
    /** The track's drawn height at phone width: `chrome` (44px) or `control` (36px, the default with a surface). */
    readonly controlSize?: ControlSize;
  }): React.JSX.Element {
  const contextSurface = useControlSurface();
  const contextControlSize = useControlSize();
  const resolvedSurface = surface ?? contextSurface;
  const resolvedControlSize = controlSize ?? (resolvedSurface === 'none' ? undefined : contextControlSize);
  const isSegmented =
    (resolvedSurface !== undefined && resolvedSurface !== 'none') || resolvedControlSize !== undefined;
  const contextValue = React.useMemo(
    () => ({ variant, size, spacing, isSegmented }),
    [variant, size, spacing, isSegmented],
  );
  return (
    <ToggleGroupPrimitive.Root
      data-slot='toggle-group'
      data-variant={variant}
      data-size={size}
      data-spacing={spacing}
      style={{ '--gap': spacing } as React.CSSProperties}
      className={cn(
        'group/toggle-group flex w-fit items-center gap-[--spacing(var(--gap))] rounded-md data-[spacing=default]:data-[variant=outline]:shadow-xs',
        isSegmented && segmentedTrackClass(resolvedSurface, resolvedControlSize),
        className,
      )}
      {...props}
    >
      <ToggleGroupContext.Provider value={contextValue}>{children}</ToggleGroupContext.Provider>
    </ToggleGroupPrimitive.Root>
  );
}

/**
 * Render one pressed-state item inside a toggle group.
 *
 * @public
 * @param properties - Radix item properties and optional Tau variant overrides.
 * @returns The toggle-group item.
 *
 * @example <caption>Add a toggle-group item</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { ToggleGroupItem } from '@taucad/ui/components/toggle-group';
 *
 * export const example = createElement(ToggleGroupItem, { value: 'solid', 'aria-label': 'Solid view' });
 * ```
 */
function ToggleGroupItem({
  className,
  children,
  variant,
  size,
  ...props
}: React.ComponentProps<typeof ToggleGroupPrimitive.Item> & VariantProps<typeof toggleVariants>): React.JSX.Element {
  const context = React.useContext(ToggleGroupContext);

  return (
    <ToggleGroupPrimitive.Item
      data-slot='toggle-group-item'
      data-variant={context.variant ?? variant}
      data-size={context.size ?? size}
      data-spacing={context.spacing}
      className={cn(
        toggleVariants({
          variant: context.variant ?? variant,
          size: context.size ?? size,
        }),
        'w-auto min-w-0 shrink-0 px-3 focus:z-10 focus-visible:z-10',
        'data-[spacing=0]:rounded-none data-[spacing=0]:shadow-none data-[spacing=0]:first:rounded-l-md data-[spacing=0]:last:rounded-r-md data-[spacing=0]:data-[variant=outline]:border-l-0 data-[spacing=0]:data-[variant=outline]:first:border-l',
        context.isSegmented && [segmentedItemClass, segmentedPressedClass],
        className,
      )}
      {...props}
    >
      {children}
    </ToggleGroupPrimitive.Item>
  );
}

export { ToggleGroup, ToggleGroupItem };
