import type { ReactNode } from 'react';
import { Slot as SlotPrimitive } from 'radix-ui';
import { cva } from 'class-variance-authority';
import type { VariantProps } from 'class-variance-authority';
import { buttonVariants } from '@taucad/ui/components/button';
import { useControlSize, useControlSurface } from '@taucad/ui/components/control-surface';
import type { ControlSize, Surface } from '@taucad/ui/components/control-surface';
import { Tooltip, TooltipContent, TooltipTrigger } from '@taucad/ui/components/tooltip';

type TooltipSide = 'left' | 'right' | 'top' | 'bottom';

const paneButtonVariants = cva(
  [
    // Every pane button is a touch host: its hit area grows only by the reach its bar gives it (Rule 1).
    'touch-target flex shrink-0 select-none items-center justify-center rounded-sm',
    'text-muted-foreground transition-colors',
    // Top-level header actions share the tab's resting fill; nested-action-hover is for actions inside a hovered surface.
    // While the menu or popover it opens is open, it keeps that fill and draws the open ring (Rule 8).
    'hover:bg-accent hover:text-foreground trigger-open:bg-accent trigger-open:text-foreground aria-pressed:bg-accent',
    'trigger-open:inset-ring-[1.5px] trigger-open:inset-ring-(--trigger-open-ring)',
    'outline-none focus-visible:focus-outline',
    'disabled:pointer-events-none disabled:opacity-50',
    "[&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  ],
  {
    variants: {
      size: {
        icon: 'size-7',
        label: 'h-7 gap-1.5 whitespace-nowrap px-2 text-xs',
      },
    },
    defaultVariants: { size: 'icon' },
  },
);

/** The `Button` size a pane button draws as: 28px, an icon or a label. */
const buttonSizeOf = { icon: 'icon-dense', label: 'dense' } as const;

/**
 * The classes a surface gives a pane button at phone width and under a coarse pointer (Rules 2–4, 10): exactly what
 * `buttonVariants` adds to a ghost button of the same size for that surface, so the looks have one owner. From `md` up
 * under a fine pointer they change nothing, and with no surface there are none.
 *
 * @param size - The pane button's size.
 * @param surface - The surface of the nearest `ControlSurface`.
 * @param controlSize - The control size of the nearest `ControlSurface`.
 * @returns The classes to append.
 */
const surfaceClasses = (
  size: keyof typeof buttonSizeOf,
  surface: Surface | undefined,
  controlSize: ControlSize | undefined,
): string => {
  if (surface === undefined || surface === 'none') {
    return '';
  }
  const plain = new Set(buttonVariants({ variant: 'ghost', size: buttonSizeOf[size] }).split(' '));
  return buttonVariants({ variant: 'ghost', size: buttonSizeOf[size], surface, controlSize })
    .split(' ')
    .filter((name) => !plain.has(name))
    .join(' ');
};

/**
 * Props for {@link PaneButton}.
 *
 * @public
 */
type PaneButtonProps = React.ComponentProps<'button'> &
  VariantProps<typeof paneButtonVariants> & {
    readonly asChild?: boolean;
    readonly tooltip?: ReactNode;
    readonly tooltipSide?: TooltipSide;
  };

/**
 * Shared button primitive for panel headers (Dockview tab-bar actions,
 * floating-panel header buttons, file actions, etc.).
 *
 * Renders a 28 px icon or labelled button with consistent hover colours,
 * pressed state, focus ring, and disabled state. Accepts `ref` as a regular prop
 * (React 19) and supports `asChild` via Radix `SlotPrimitive.Slot` for composition with
 * triggers (DropdownMenuTrigger, PopoverTrigger, etc.).
 *
 * An optional `tooltip` prop wraps the button in a Tooltip automatically. Inside a `ControlSurface` it takes that
 * surface's phone size, shape and look, as a `Button` does.
 * @public
 */
function PaneButton({
  asChild = false,
  tooltip,
  tooltipSide = 'top',
  size,
  className,
  ...properties
}: PaneButtonProps): React.JSX.Element {
  const Comp = asChild ? SlotPrimitive.Slot : 'button';
  const surface = useControlSurface();
  const controlSize = useControlSize();

  const button = (
    <Comp
      data-slot='pane-button'
      type={asChild ? undefined : 'button'}
      className={paneButtonVariants({
        size,
        /* Appended, not merged, so a call site's classes resolve against the base as they always have. */
        className: [surfaceClasses(size ?? 'icon', surface, controlSize), className].filter(Boolean).join(' '),
      })}
      {...properties}
    />
  );

  if (tooltip) {
    return (
      <Tooltip>
        <TooltipTrigger asChild>{button}</TooltipTrigger>
        <TooltipContent side={tooltipSide}>{tooltip}</TooltipContent>
      </Tooltip>
    );
  }

  return button;
}

export { PaneButton };
export type { PaneButtonProps };
