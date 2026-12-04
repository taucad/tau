import * as React from 'react';
import { Slot as SlotPrimitive } from 'radix-ui';
import { cva } from 'class-variance-authority';
import type { VariantProps } from 'class-variance-authority';
import { cn } from '#utils/cn.js';
import { nestedActionVariants } from '#components/nested-action.variants.js';

/**
 * The surface a control sits on (Mobile UI Policy, Rules 2–4); `none` opts one control out of its container's.
 *
 * @public
 */
type Surface = 'none' | 'chrome' | 'floating' | 'card' | 'toolbar' | 'content';

/**
 * The drawn height of a control at phone width (Rule 2): `chrome` (44px, a top-level header or capsule control) or
 * `control` (36px, everything inside a surface). From `md` up `size` alone sets the height.
 *
 * @public
 */
type ControlSize = 'chrome' | 'control';

/** The phone height a control resolves to: its control size, or a chip's 24px for content. Internal to the variants. */
type PhoneSize = ControlSize | 'chip';

type IconSize = 'icon' | 'icon-2xs' | 'icon-xs' | 'icon-sm' | 'icon-lg' | 'icon-touch';
type LabelSize = 'default' | 'xs' | 'sm' | 'lg' | 'touch' | 'dense';
type SolidVariant = 'default' | 'inverse' | 'destructive';
type SurfaceLookVariant = 'outline' | 'secondary' | 'neutral' | 'ghost' | 'nested' | 'muted';

const iconSizes: IconSize[] = ['icon', 'icon-2xs', 'icon-xs', 'icon-sm', 'icon-lg', 'icon-touch'];
const labelSizes: LabelSize[] = ['default', 'xs', 'sm', 'lg', 'touch', 'dense'];
const allSizes: Array<IconSize | LabelSize> = [...iconSizes, ...labelSizes];
/* A solid variant keeps its fill on every surface; a link and an overlay control keep their own look. */
const solidVariants: SolidVariant[] = ['default', 'inverse', 'destructive'];
const surfaceLookVariants: SurfaceLookVariant[] = ['outline', 'secondary', 'neutral', 'ghost', 'nested', 'muted'];
const sizedVariants: Array<SolidVariant | SurfaceLookVariant | 'overlay'> = [
  ...solidVariants,
  ...surfaceLookVariants,
  'overlay',
];

/*
 * Rule 4, viewport looks: an outlined circle or capsule on page, sidebar or drawer chrome and over page content; plain
 * in a framed toolbar. Every class is `max-md:`, and each restates the `dark:` twin it replaces, because a `max-md:`
 * class does not outrank a `dark:` or `hover:` class by itself.
 */
const chromeLook =
  'max-md:border max-md:border-border max-md:bg-background max-md:text-foreground max-md:shadow-xs max-md:hover:bg-accent max-md:hover:text-accent-foreground max-md:dark:border-border max-md:dark:bg-background max-md:dark:hover:bg-accent';
const toolbarLook =
  'max-md:border-transparent max-md:bg-transparent max-md:shadow-none max-md:hover:bg-accent max-md:aria-pressed:bg-accent max-md:data-[state=on]:bg-accent max-md:dark:bg-transparent max-md:dark:hover:bg-accent max-md:dark:aria-pressed:bg-accent';
/*
 * Rule 4 and Rule 10, pointer look: the stand-in fill marks the control's edge where there is no hover, under a
 * coarse pointer at every width; a fine pointer keeps the variant and fills on hover. Sticky hover is guarded, and
 * where the fill measures under 3:1 (`edge-needed`) a `--control-edge` border carries the edge.
 */
const standInFill =
  'pointer-coarse:border-transparent pointer-coarse:bg-muted pointer-coarse:text-foreground pointer-coarse:shadow-none pointer-coarse:hover:bg-muted pointer-coarse:active:bg-accent pointer-coarse:dark:bg-muted pointer-coarse:dark:hover:bg-muted pointer-coarse:edge-needed:border pointer-coarse:edge-needed:border-(--control-edge)';

/*
 * The class variants behind `buttonVariants`. `surface` and `controlSize` change nothing from `md` up under a fine
 * pointer: the drawn height, the round shape and the chrome, floating and toolbar looks apply under `max-md:`, and the
 * card and content stand-in fill under a coarse pointer. `phoneSize` is resolved from them and is not public.
 */
const buttonClassVariants = cva(
  "touch-target inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-md text-sm font-medium transition-[box-shadow,transform] disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg:not([class*='size-'])]:size-4 shrink-0 [&_svg]:shrink-0 outline-none focus-visible:focus-outline aria-invalid:border-destructive max-md:active:scale-105 select-none active:opacity-80",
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
        // Filled under either pointer, with no border or shadow: a control that is always filled.
        muted: 'bg-muted text-foreground hover:bg-accent',
        // The solid of composer Send and Stop. Its focus outline and open ring take the background colour.
        inverse:
          'bg-foreground text-background shadow-xs hover:bg-foreground/85 [--focus-outline-color:var(--background)] [--trigger-open-ring:var(--background)]',
      },
      size: {
        default: 'h-8 px-4 py-2 has-[>svg]:px-3',
        xs: 'h-6 rounded-md gap-1.5 px-2 has-[>svg]:px-2 text-xs',
        sm: 'h-8 rounded-md gap-1.5 px-3 has-[>svg]:px-2.5 text-xs',
        lg: 'h-10 rounded-md px-8 has-[>svg]:px-4',
        // A 28 px text button: the dense chrome height (sidebar rows, pane toolbars, the composer).
        dense: 'h-7 gap-1.5 px-2 text-xs',
        icon: 'size-8',
        // A 16 px tree toggle that grows to the 24 px touch floor under a coarse pointer.
        'icon-2xs': "size-4 rounded-sm pointer-coarse:size-6 [&_svg:not([class*='size-'])]:size-3",
        'icon-xs': "size-6 rounded-md [&_svg:not([class*='size-'])]:size-3",
        'icon-sm': 'size-7',
        'icon-lg': 'size-10',
        /** @deprecated Use `controlSize='chrome'`: the hit area comes from `touch-target`, not the drawn size. */
        'icon-touch': 'size-11 min-h-11 min-w-11',
        /** @deprecated Use `controlSize='chrome'`: the hit area comes from `touch-target`, not the drawn size. */
        touch: 'h-11 min-h-11 min-w-11 px-2',
        // A text action inside a sentence: no height or padding, the surrounding text's size, weight and line height,
        // free to wrap, and the 24 px touch floor under a coarse pointer.
        inline:
          'h-auto gap-1 rounded-sm p-0 has-[>svg]:px-0 text-left text-[length:inherit] font-[weight:inherit] leading-[inherit] whitespace-normal pointer-coarse:min-h-6',
      },
      // A circle on an icon size, a capsule otherwise, at every width.
      shape: {
        default: '',
        round: 'shape-round',
      },
      surface: {
        none: '',
        chrome: '',
        floating: '',
        card: '',
        toolbar: '',
        content: '',
      },
      phoneSize: {
        chrome: '',
        control: '',
        chip: '',
      },
    },
    compoundVariants: [
      // One underline for every inline link, because the sites it replaced disagreed: always on, 2 px under the text.
      { variant: 'link', size: 'inline', className: 'underline underline-offset-2' },
      // A nested action at the 24 px size keeps the 14 px glyph its hand-built sites drew.
      { variant: 'nested', size: 'icon-xs', className: "[&_svg:not([class*='size-'])]:size-3.5" },

      // Rule 2: the drawn height at phone width; an icon control is as wide as it is high.
      { variant: sizedVariants, size: labelSizes, phoneSize: 'chrome', className: 'max-md:h-(--chrome-size)' },
      { variant: sizedVariants, size: iconSizes, phoneSize: 'chrome', className: 'max-md:size-(--chrome-size)' },
      { variant: sizedVariants, size: labelSizes, phoneSize: 'control', className: 'max-md:h-(--control-size)' },
      { variant: sizedVariants, size: iconSizes, phoneSize: 'control', className: 'max-md:size-(--control-size)' },
      { variant: sizedVariants, size: labelSizes, phoneSize: 'chip', className: 'max-md:h-6' },
      { variant: sizedVariants, size: iconSizes, phoneSize: 'chip', className: 'max-md:size-6' },

      // Rule 3: every surface draws a circle or capsule at phone width, never a width-prefixed `rounded-full`.
      {
        variant: sizedVariants,
        size: allSizes,
        surface: ['chrome', 'floating', 'card', 'toolbar', 'content'],
        className: 'max-md:shape-round',
      },
      // Rule 7: the primary capsule, 16 px at its glyph end and 20 px at its label end.
      {
        variant: 'default',
        size: labelSizes,
        surface: 'chrome',
        className: 'max-md:px-5 max-md:has-[>svg]:pr-5 max-md:has-[>svg]:pl-4',
      },

      // Rule 4: the look each surface gives a control that is not solid.
      { variant: surfaceLookVariants, surface: ['chrome', 'floating'], className: chromeLook },
      { variant: surfaceLookVariants, surface: 'toolbar', className: toolbarLook },
      { variant: surfaceLookVariants, surface: ['card', 'content'], className: standInFill },
    ],
    defaultVariants: {
      variant: 'default',
      size: 'default',
    },
  },
);

type ButtonVariantProps = Omit<VariantProps<typeof buttonClassVariants>, 'phoneSize'> & {
  readonly controlSize?: ControlSize | undefined;
};

/* The phone height a surface and an explicit control size resolve to (Rule 2). */
function resolvePhoneSize(
  surface: ButtonVariantProps['surface'],
  controlSize: ControlSize | undefined,
): PhoneSize | undefined {
  if (controlSize) {
    return controlSize;
  }
  if (!surface || surface === 'none') {
    return undefined;
  }
  return surface === 'content' ? 'chip' : 'control';
}

/**
 * Build class names for Tau button variants and sizes, for a `Button` or a raw element that must look like one. A
 * `surface` without a `controlSize` draws `control` (36px) at phone width, and `content` a 24px chip.
 *
 * @public
 * @param properties - The variant, size, shape, surface and control size, and extra classes.
 * @returns The class string.
 *
 * @example <caption>Style a compact outline button</caption>
 * ```typescript
 * import { buttonVariants } from '@taucad/ui/components/button';
 *
 * export const className = buttonVariants({ variant: 'outline', size: 'sm' });
 * ```
 *
 * @example <caption>Style a raw button as a chrome circle on a phone header</caption>
 * ```typescript
 * import { buttonVariants } from '@taucad/ui/components/button';
 *
 * export const className = buttonVariants({ variant: 'ghost', size: 'icon-sm', surface: 'chrome', controlSize: 'chrome' });
 * ```
 */
function buttonVariants(properties?: ButtonVariantProps & { readonly className?: string }): string {
  const { controlSize, className, ...rest } = properties ?? {};
  const phoneSize = resolvePhoneSize(rest.surface, controlSize);
  return buttonClassVariants(className === undefined ? { ...rest, phoneSize } : { ...rest, phoneSize, className });
}

type ControlSurfaceValue = { readonly surface: Surface | undefined; readonly controlSize: ControlSize | undefined };
const ControlSurfaceContext = React.createContext<ControlSurfaceValue>({ surface: undefined, controlSize: undefined });

/**
 * Names the surface, and optionally the control size, once for every `Button`, field and segmented group inside a
 * container: a card, a pane body, a form or a header slot. A control's own prop wins, and `surface='none'` opts one
 * out. Overlay contents (`DialogContent`, `SheetContent`, `DrawerContent`, `PopoverContent`) start without one, so an
 * opener's surface never reaches what it opens.
 *
 * @public
 * @param properties - The surface, an optional control size, and the content.
 * @returns The content with the surface provided.
 *
 * @example <caption>Give a card's controls the card surface</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { Button, ControlSurface } from '@taucad/ui/components/button';
 *
 * export const example = createElement(ControlSurface, { surface: 'card' }, createElement(Button, null, 'Open'));
 * ```
 */
function ControlSurface({
  surface,
  controlSize,
  children,
}: {
  readonly surface: Surface | undefined;
  readonly controlSize?: ControlSize;
  readonly children?: React.ReactNode;
}): React.JSX.Element {
  const value = React.useMemo(() => ({ surface, controlSize }), [surface, controlSize]);
  return <ControlSurfaceContext.Provider value={value}>{children}</ControlSurfaceContext.Provider>;
}

/**
 * Reads the surface the nearest {@link ControlSurface} names, for a control system other than `Button`.
 *
 * @public
 * @returns The surface, or `undefined` outside one.
 *
 * @example <caption>Style a pane button from its container's surface</caption>
 * ```typescript
 * import { buttonVariants, useControlSurface } from '@taucad/ui/components/button';
 *
 * export function usePaneButtonClass(): string {
 *   return buttonVariants({ variant: 'ghost', size: 'icon-sm', surface: useControlSurface() });
 * }
 * ```
 */
function useControlSurface(): Surface | undefined {
  return React.useContext(ControlSurfaceContext).surface;
}

/**
 * Reads the control size the nearest {@link ControlSurface} names, such as a header slot's `chrome`.
 *
 * @public
 * @returns The control size, or `undefined` outside one.
 *
 * @example <caption>Size a field from its container</caption>
 * ```typescript
 * import { useControlSize } from '@taucad/ui/components/button';
 *
 * export function useFieldSize(): 'chrome' | 'control' | undefined {
 *   return useControlSize();
 * }
 * ```
 */
function useControlSize(): ControlSize | undefined {
  return React.useContext(ControlSurfaceContext).controlSize;
}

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
  shape,
  surface,
  controlSize,
  asChild = false,
  ...properties
}: React.ComponentProps<'button'> &
  ButtonVariantProps & {
    readonly asChild?: boolean;
  }): React.JSX.Element {
  const Comp = asChild ? SlotPrimitive.Slot : 'button';
  const context = React.useContext(ControlSurfaceContext);
  const resolvedSurface = surface ?? context.surface;
  const resolvedControlSize = controlSize ?? (resolvedSurface === 'none' ? undefined : context.controlSize);

  return (
    <Comp
      data-slot='button'
      className={cn(
        buttonVariants({ variant, size, shape, surface: resolvedSurface, controlSize: resolvedControlSize, className }),
      )}
      {...properties}
    />
  );
}

export { Button, buttonVariants, ControlSurface, useControlSize, useControlSurface };
export type { ControlSize, Surface };
