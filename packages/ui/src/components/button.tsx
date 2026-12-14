import * as React from 'react';
import { Slot as SlotPrimitive } from 'radix-ui';
import { cva } from 'class-variance-authority';
import type { VariantProps } from 'class-variance-authority';
import { cn } from '#utils/cn.js';
import { nestedActionClass } from '#components/nested-action.variants.js';
import { textLinkToneVariants } from '#components/text-link.variants.js';
import { useControlGrow, useControlSize, useControlSurface } from '#components/control-surface.js';
import type { ControlGrow, ControlSize } from '#components/control-surface.js';
import {
  coarseRadiusClass,
  glyphClass,
  grownNestedGlyphClass,
  phoneRadiusClass,
  radiusClass,
  sizeSpec,
  tabletCoarseRadiusClass,
  touchHeightClass,
  touchRadiusClass,
  touchRoundClass,
} from '#components/button-size.variants.js';
import type { ButtonGlyph, ButtonSize, SizeSpec } from '#components/button-size.variants.js';

/** The phone height a control resolves to: its control size, or a chip's 24px for content. Internal to the variants. */
type PhoneSize = ControlSize | 'chip';

type SolidVariant = 'default' | 'inverse' | 'destructive';
type SurfaceLookVariant = 'outline' | 'secondary' | 'neutral' | 'ghost' | 'nested' | 'muted';

const allSizes = Object.keys(sizeSpec) as ButtonSize[];
const iconSizes = allSizes.filter((size) => sizeSpec[size].kind === 'icon');
const labelSizes = allSizes.filter((size) => sizeSpec[size].kind === 'label');
const boxSizes = [...iconSizes, ...labelSizes];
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
 * class does not outrank a `dark:` or `hover:` class by itself. The chrome fill is `--chrome-fill`, the page's
 * background resolved at the root, so a drawer that remaps `--background` to its ground still gets white controls. In
 * a sheet header (`data-sheet-header`: `DrawerBar` and a pane's drawer header) it casts the sheet's soft shadow (OP60).
 */
const chromeLook =
  'max-md:border max-md:border-border max-md:bg-(--chrome-fill) max-md:text-foreground max-md:shadow-xs max-md:[[data-sheet-header]_&]:shadow-(--sheet-control-shadow) max-md:hover:bg-accent max-md:hover:text-accent-foreground max-md:trigger-open:bg-accent max-md:trigger-open:text-accent-foreground max-md:dark:border-border max-md:dark:bg-(--chrome-fill) max-md:dark:hover:bg-accent max-md:dark:trigger-open:bg-accent';
const toolbarLook =
  'max-md:border-transparent max-md:bg-transparent max-md:shadow-none max-md:hover:bg-accent max-md:trigger-open:bg-accent max-md:aria-pressed:bg-accent max-md:data-[state=on]:bg-accent max-md:dark:bg-transparent max-md:dark:hover:bg-accent max-md:dark:trigger-open:bg-accent max-md:dark:aria-pressed:bg-accent';
/*
 * Rule 4 and Rule 10, pointer look: the stand-in fill marks the control's edge where there is no hover, under a
 * coarse pointer at every width; a fine pointer keeps the variant and fills on hover. Sticky hover is guarded, and
 * where the fill measures under 3:1 (`edge-needed`) a `--control-edge` border carries the edge. Open, the control
 * takes the pressed `accent` fill (Rule 8).
 */
const standInFill =
  'pointer-coarse:border-transparent pointer-coarse:bg-muted pointer-coarse:text-foreground pointer-coarse:shadow-none pointer-coarse:hover:bg-muted pointer-coarse:active:bg-accent pointer-coarse:trigger-open:bg-accent pointer-coarse:dark:bg-muted pointer-coarse:dark:hover:bg-muted pointer-coarse:dark:trigger-open:bg-accent pointer-coarse:edge-needed:border pointer-coarse:edge-needed:border-(--control-edge)';

/*
 * Rule 8: a trigger whose surface is open keeps its hover fill (each variant's `trigger-open:` twin) and draws the
 * open ring. Hover alone draws no ring. `primary-action` and `destructive-action` hold their hover finish while open
 * in `tokens.css`, and set the ring to their own foreground, as `inverse` does here.
 */
const openRing = 'trigger-open:inset-ring-[1.5px] trigger-open:inset-ring-(--trigger-open-ring)';

/*
 * The class variants behind `buttonVariants`. `surface` and `controlSize` change nothing from `md` up under a fine
 * pointer: the drawn height, the round shape and the chrome, floating and toolbar looks apply under `max-md:`, and the
 * card and content stand-in fill under a coarse pointer. `phoneSize` is resolved from them and is not public.
 */
const buttonClassVariants = cva(
  [
    'touch-target inline-flex items-center justify-center gap-2 whitespace-nowrap text-sm font-medium transition-[box-shadow,transform] disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none shrink-0 [&_svg]:shrink-0 outline-none focus-visible:focus-outline aria-invalid:border-destructive max-md:active:scale-105 select-none active:opacity-80',
    openRing,
  ],
  {
    variants: {
      variant: {
        default: 'primary-action shadow-xs',
        destructive:
          'destructive-action bg-destructive-surface text-destructive-foreground hover:bg-destructive-hover trigger-open:bg-destructive-hover',
        outline:
          'border bg-background shadow-xs hover:bg-accent hover:text-accent-foreground trigger-open:bg-accent trigger-open:text-accent-foreground dark:bg-input/30 dark:border-input dark:hover:bg-input/60 dark:trigger-open:bg-input/60',
        // A variant of the outline, used when overlaying onto a canvas
        overlay:
          'border bg-sidebar shadow-xs hover:bg-accent hover:text-accent-foreground trigger-open:bg-accent trigger-open:text-accent-foreground',
        // ponytail: `bg-secondary/80` fades toward the page background, which is where Tau's
        // secondary already sits, so it read as no hover at all. `accent` is the shared
        // hovered-surface token and steps away from the background in every theme.
        secondary: 'bg-secondary border text-secondary-foreground shadow-xs hover:bg-accent trigger-open:bg-accent',
        neutral: 'bg-accent/70 text-foreground shadow-xs hover:bg-accent trigger-open:bg-accent',
        ghost:
          'hover:bg-accent/50 hover:text-accent-foreground trigger-open:bg-accent/50 trigger-open:text-accent-foreground dark:hover:bg-accent/80 dark:trigger-open:bg-accent/80',
        // A text link. Its size says where it sits: `text` on its own, underlined on hover; `inline` inside a sentence,
        // always underlined. Its colour is its `tone`.
        link: 'underline-offset-2 hover:underline trigger-open:underline',
        // A small action inside a surface that is already hovered or selected (a row, a header, a chip): muted until
        // the pointer or keyboard focus reaches it, then the nested-action hover fill.
        nested: [
          'text-muted-foreground focus-visible:bg-nested-action-hover focus-visible:text-foreground',
          nestedActionClass,
        ],
        // Filled under either pointer, with no border or shadow: a control that is always filled.
        muted: 'bg-muted text-foreground hover:bg-accent trigger-open:bg-accent',
        // The solid of composer Send and Stop. Its focus outline and open ring take the background colour.
        inverse:
          'bg-foreground text-background shadow-xs hover:bg-foreground/85 trigger-open:bg-foreground/85 [--focus-outline-color:var(--background)] [--trigger-open-ring:var(--background)]',
      },
      // The box of each size (`button-size.variants.ts`); its radius and glyph are added by `buttonVariants`.
      size: Object.fromEntries(allSizes.map((size) => [size, sizeSpec[size].box])) as Record<ButtonSize, string>,
      // A text link's colour (`textLinkToneVariants`): the surrounding text's by default.
      tone: {
        inherit: textLinkToneVariants({ tone: 'inherit' }),
        foreground: textLinkToneVariants({ tone: 'foreground' }),
        muted: textLinkToneVariants({ tone: 'muted' }),
        brighten: textLinkToneVariants({ tone: 'brighten' }),
        primary: textLinkToneVariants({ tone: 'primary' }),
      },
      // A circle on an icon size, a capsule otherwise, at every width. `buttonVariants` draws it in place of the size's
      // radius.
      shape: {
        round: '',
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
      {
        variant: 'link',
        size: 'inline',
        className: 'underline underline-offset-2',
      },
      // Rule 2: the drawn height at phone width; an icon control is as wide as it is high.
      {
        variant: sizedVariants,
        size: labelSizes,
        phoneSize: 'chrome',
        className: 'max-md:h-(--chrome-size)',
      },
      {
        variant: sizedVariants,
        size: iconSizes,
        phoneSize: 'chrome',
        className: 'max-md:size-(--chrome-size)',
      },
      {
        variant: sizedVariants,
        size: labelSizes,
        phoneSize: 'control',
        className: 'max-md:h-(--control-size)',
      },
      {
        variant: sizedVariants,
        size: iconSizes,
        phoneSize: 'control',
        className: 'max-md:size-(--control-size)',
      },
      {
        variant: sizedVariants,
        size: labelSizes,
        phoneSize: 'chip',
        className: 'max-md:h-6',
      },
      {
        variant: sizedVariants,
        size: iconSizes,
        phoneSize: 'chip',
        className: 'max-md:size-6',
      },

      // Rule 3: every surface draws a circle or capsule at phone width, never a width-prefixed `rounded-full`.
      {
        variant: sizedVariants,
        size: boxSizes,
        surface: ['chrome', 'floating', 'card', 'toolbar', 'content'],
        className: 'max-md:shape-round',
      },
      // Rule 3: a text action draws its 24 px touch floor as a capsule at phone width, so its corner is round.
      { size: ['text', 'inline'], className: 'max-md:shape-round' },
      // Rule 7: the primary capsule, 16 px at its glyph end and 20 px at its label end.
      {
        variant: 'default',
        size: labelSizes,
        surface: 'chrome',
        className: 'max-md:px-5 max-md:has-[>svg]:pr-5 max-md:has-[>svg]:pl-4',
      },

      // Rule 4: the look each surface gives a control that is not solid.
      {
        variant: surfaceLookVariants,
        surface: ['chrome', 'floating'],
        className: chromeLook,
      },
      {
        variant: surfaceLookVariants,
        surface: 'toolbar',
        className: toolbarLook,
      },
      {
        variant: surfaceLookVariants,
        surface: ['card', 'content'],
        className: standInFill,
      },
    ],
    defaultVariants: {
      variant: 'default',
      size: 'default',
    },
  },
);

type ButtonVariantProps = Omit<VariantProps<typeof buttonClassVariants>, 'phoneSize'> & {
  readonly controlSize?: ControlSize | undefined;
  /** The glyph size, where it differs from the size's default: `xs` 12px, `sm` 14px, `md` 16px, `lg` 20px. */
  readonly glyph?: ButtonGlyph | undefined;
  /** Where `controlSize` and the surface's round shape apply: at phone width (`phone`), or also under a coarse pointer from `md` up (`touch`). */
  readonly grow?: ControlGrow | undefined;
};

type GeometryInput = Readonly<{
  size: ButtonSize;
  variant: ButtonVariantProps['variant'];
  shape: ButtonVariantProps['shape'];
  surface: ButtonVariantProps['surface'];
  phoneSize: PhoneSize | undefined;
  glyph: ButtonGlyph | undefined;
  grow: ControlGrow | undefined;
}>;

/*
 * The radius, glyph and touch growth of a size (`button-size.variants.ts`). Exactly one radius owner per context: the size's
 * radius or `shape-round` at every width; at phone width the surface's round shape (a compound) or the grown height's
 * radius; under a coarse pointer from `md` up, the same again where `grow='touch'`. A round shape and a `rounded-*`
 * class never share a context, because `tailwind-merge` cannot tell that they conflict across variants.
 */
function geometryClasses({ size, variant, shape, surface, phoneSize, glyph, grow }: GeometryInput): string[] {
  const spec = sizeSpec[size];
  /* The phone compounds (Rules 2 and 3) size a label or icon control that is not a link. */
  const sized = variant !== 'link' && spec.kind !== 'text';
  const grownSize = sized ? phoneSize : undefined;
  const roundOnPhone = sized && surface !== undefined && surface !== null && surface !== 'none';
  const touch = grow === 'touch' && grownSize !== undefined;

  return [
    ...radiusClasses({ spec, isRound: shape === 'round', grownSize, roundOnPhone, touch }),
    ...(touch && spec.kind !== 'text' ? [touchHeightClass[spec.kind][grownSize]] : []),
    ...glyphClasses({ spec, isNested: variant === 'nested', glyph, grownSize }),
  ];
}

/* The radius owner of each context (see `geometryClasses`). */
function radiusClasses({
  spec,
  isRound,
  grownSize,
  roundOnPhone,
  touch,
}: Readonly<{
  spec: SizeSpec;
  isRound: boolean;
  grownSize: PhoneSize | undefined;
  roundOnPhone: boolean;
  touch: boolean;
}>): string[] {
  if (isRound) {
    return ['shape-round'];
  }
  const classes = [radiusClass[spec.radius]];
  if (spec.coarseRadius !== undefined && !touch) {
    /* `pointer-coarse:` alone would overlap the phone width's owner, so a grown control keeps it to `md` up. */
    classes.push(
      grownSize === undefined ? coarseRadiusClass[spec.coarseRadius] : tabletCoarseRadiusClass[spec.coarseRadius],
    );
  }
  if (grownSize !== undefined && grownSize !== 'chip' && !roundOnPhone) {
    classes.push(phoneRadiusClass[grownSize]);
  }
  if (touch && grownSize !== undefined) {
    classes.push(roundOnPhone || grownSize === 'chip' ? touchRoundClass : touchRadiusClass[grownSize]);
  }
  return classes;
}

/* The glyph: the size's default (a nested action's own at some sizes) or `glyph`, 4 px larger on a nested action at the
   36 px phone size. */
function glyphClasses({
  spec,
  isNested,
  glyph,
  grownSize,
}: Readonly<{
  spec: SizeSpec;
  isNested: boolean;
  glyph: ButtonGlyph | undefined;
  grownSize: PhoneSize | undefined;
}>): string[] {
  const resolved = glyph ?? (isNested ? (spec.nestedGlyph ?? spec.glyph) : spec.glyph);
  return isNested && grownSize === 'control'
    ? [glyphClass[resolved], grownNestedGlyphClass[resolved]]
    : [glyphClass[resolved]];
}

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
 * @param properties - The variant, size, glyph, shape, surface, control size and growth, and extra layout classes.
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
 * export const className = buttonVariants({ variant: 'ghost', size: 'icon-dense', surface: 'chrome', controlSize: 'chrome' });
 * ```
 */
function buttonVariants(properties?: ButtonVariantProps & { readonly className?: string }): string {
  const { controlSize, className, glyph, grow, ...rest } = properties ?? {};
  const size = rest.size ?? 'default';
  const variant = rest.variant ?? 'default';
  const phoneSize = resolvePhoneSize(rest.surface, controlSize);
  return cn(
    buttonClassVariants({ ...rest, size, variant, phoneSize }),
    geometryClasses({
      size,
      variant,
      shape: rest.shape,
      surface: rest.surface,
      phoneSize,
      glyph,
      grow,
    }),
    className,
  );
}

/**
 * Render a native button or slot. Enter and Space activate native buttons;
 * consumers must preserve equivalent semantics when using `asChild`.
 *
 * Every button that holds a text label or a single icon is a `Button`. `variant='nested'` is a small action inside an
 * already hovered or selected surface; `size='icon-2xs'` is a 16 px tree toggle. A text link is `variant='link'` with
 * `size='inline'` inside a sentence (always underlined) or `size='text'` on its own (underlined on hover), and its
 * colour is its `tone`; never pad, size or colour a link through `className`. A button that is itself a surface with its own content
 * (a row, tile, tab or title bar) is a `ButtonBase`.
 *
 * `size` is the only geometry input: one row of the size table fixes the height, padding, text size, default glyph and
 * radius, so a 24 px button is a 24 px rounded square without classes. Label sizes `xs` 24, `dense` 28, `sm` and
 * `default` 32, `lg` 40; icon sizes `icon-2xs` 16, `icon-xs` 24, `icon-dense` 28, `icon` 32, `icon-lg` 40. `glyph` is the
 * optical exception for the icon inside; `shape='round'` draws a circle or capsule in place of the radius; `grow='touch'`
 * applies `controlSize` and the surface's round shape under a coarse pointer from `md` up as well. Each is also read
 * from the nearest `ControlSurface`, except `glyph` and `shape`. `className` is for layout and state, never geometry.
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
 *
 * @example <caption>Offer a quiet text action under an empty state</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { Button } from '@taucad/ui/components/button';
 *
 * export const example = createElement(Button, { variant: 'link', size: 'text', tone: 'foreground' }, 'Browse files');
 * ```
 */
function Button({
  className,
  variant,
  size,
  tone,
  shape,
  surface,
  controlSize,
  glyph,
  grow,
  asChild = false,
  ...properties
}: React.ComponentProps<'button'> &
  ButtonVariantProps & {
    readonly asChild?: boolean;
  }): React.JSX.Element {
  const Comp = asChild ? SlotPrimitive.Slot : 'button';
  const contextSurface = useControlSurface();
  const contextControlSize = useControlSize();
  const contextGrow = useControlGrow();
  const resolvedSurface = surface ?? contextSurface;
  const resolvedControlSize = controlSize ?? (resolvedSurface === 'none' ? undefined : contextControlSize);
  const resolvedGrow = grow ?? (resolvedSurface === 'none' ? undefined : contextGrow);

  return (
    <Comp
      data-slot='button'
      data-size={size ?? 'default'}
      data-variant={variant ?? 'default'}
      className={buttonVariants({
        variant,
        size,
        tone,
        shape,
        surface: resolvedSurface,
        controlSize: resolvedControlSize,
        glyph,
        grow: resolvedGrow,
        className,
      })}
      {...properties}
    />
  );
}

export { Button, buttonVariants };
