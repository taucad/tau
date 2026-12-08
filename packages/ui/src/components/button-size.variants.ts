/*
 * The Button size table (internal). One row per size fixes the box (height, padding, gap, text size), the default
 * glyph and the radius; nothing else sets a Button's geometry. Every class is written out in full so Tailwind sees it.
 */
import type { ControlSize } from '#components/control-surface.js';

/** A label size: a text button of a fixed height. */
type LabelSize = 'xs' | 'dense' | 'sm' | 'default' | 'lg';
/** An icon size: a square button. */
type IconSize = 'icon-2xs' | 'icon-xs' | 'icon-dense' | 'icon' | 'icon-lg';
/** A text action with no height or padding of its own. */
type TextSize = 'inline' | 'text';
/** Sizes kept for one beta while call sites move: `icon-sm` is `icon-dense`; `touch` and `icon-touch` become `controlSize='chrome'`. */
type DeprecatedSize = 'icon-sm' | 'touch' | 'icon-touch';

/**
 * A Button size. `icon-sm`, `touch` and `icon-touch` are deprecated: use `icon-dense`, and `controlSize='chrome'`.
 *
 * @public
 */
type ButtonSize = LabelSize | IconSize | TextSize | DeprecatedSize;

/**
 * A glyph size: `xs` 12px, `sm` 14px, `md` 16px, `lg` 20px. The size sets the default; `glyph` is the optical exception.
 *
 * @public
 */
type ButtonGlyph = 'xs' | 'sm' | 'md' | 'lg';

/** A step of the radius ladder in `tokens.css`. */
type Radius = '2xs' | 'xs' | 'sm' | 'md' | 'lg';

/** One row of the size table. */
type SizeSpec = Readonly<{
  /** Label, icon or text: which phone compounds apply (Rule 2) and how `grow='touch'` sizes it. */
  kind: 'label' | 'icon' | 'text';
  box: string;
  radius: Radius;
  glyph: ButtonGlyph;
  /** The glyph a `variant='nested'` action draws at this size, where it differs. */
  nestedGlyph?: ButtonGlyph;
  /** The radius under a coarse pointer, where the size grows there on its own (`icon-2xs`). */
  coarseRadius?: Radius;
}>;

const sizeSpec: Readonly<Record<ButtonSize, SizeSpec>> = {
  xs: {
    kind: 'label',
    box: 'h-6 gap-1.5 px-2 has-[>svg]:px-2 text-xs',
    radius: 'xs',
    glyph: 'md',
  }, // 24
  dense: {
    kind: 'label',
    box: 'h-7 gap-1.5 px-2 text-xs',
    radius: 'sm',
    glyph: 'md',
  }, // 28
  sm: {
    kind: 'label',
    box: 'h-8 gap-1.5 px-3 has-[>svg]:px-2.5 text-xs',
    radius: 'md',
    glyph: 'md',
  }, // 32
  default: {
    kind: 'label',
    box: 'h-8 px-4 py-2 has-[>svg]:px-3',
    radius: 'md',
    glyph: 'md',
  }, // 32
  lg: {
    kind: 'label',
    box: 'h-10 px-8 has-[>svg]:px-4',
    radius: 'lg',
    glyph: 'md',
  }, // 40
  // A 16 px tree toggle that grows to the 24 px touch floor under a coarse pointer.
  'icon-2xs': {
    kind: 'icon',
    box: 'size-4 pointer-coarse:size-6',
    radius: '2xs',
    glyph: 'xs',
    coarseRadius: 'xs',
  },
  'icon-xs': {
    kind: 'icon',
    box: 'size-6',
    radius: 'xs',
    glyph: 'xs',
    nestedGlyph: 'sm',
  },
  'icon-dense': { kind: 'icon', box: 'size-7', radius: 'sm', glyph: 'md' },
  icon: { kind: 'icon', box: 'size-8', radius: 'md', glyph: 'md' },
  'icon-lg': { kind: 'icon', box: 'size-10', radius: 'lg', glyph: 'md' },
  // A text action inside a sentence: no height or padding, the surrounding text's size, weight and line height, free
  // to wrap, and the 24 px touch floor under a coarse pointer.
  inline: {
    kind: 'text',
    box: 'h-auto gap-1 p-0 has-[>svg]:px-0 text-left text-[length:inherit] font-[weight:inherit] leading-[inherit] whitespace-normal pointer-coarse:min-h-6',
    radius: 'sm',
    glyph: 'md',
  },
  // A text action on its own line or beside a heading: no height or padding, the base's 14 px medium type, and the
  // 24 px touch floor under a coarse pointer.
  text: {
    kind: 'text',
    box: 'h-auto gap-1 p-0 has-[>svg]:px-0 pointer-coarse:min-h-6',
    radius: 'sm',
    glyph: 'md',
  },
  // Deprecated alias of `icon-dense`.
  'icon-sm': { kind: 'icon', box: 'size-7', radius: 'sm', glyph: 'md' },
  // Deprecated: `controlSize='chrome'`. Keeps today's radius until its six sites move.
  'icon-touch': {
    kind: 'icon',
    box: 'size-11 min-h-11 min-w-11',
    radius: 'md',
    glyph: 'md',
  },
  // Deprecated: `controlSize='chrome'`. Keeps today's radius until its six sites move.
  touch: {
    kind: 'label',
    box: 'h-11 min-h-11 min-w-11 px-2',
    radius: 'md',
    glyph: 'md',
  },
};

/**
 * A size's canonical name, for `data-size`: a deprecated alias reports the size it stands for.
 *
 * @param size - The size a call site passed.
 * @returns The size's name in the table.
 */
const canonicalSize = (size: ButtonSize): ButtonSize => (size === 'icon-sm' ? 'icon-dense' : size);

const radiusClass: Readonly<Record<Radius, string>> = {
  '2xs': 'rounded-2xs',
  xs: 'rounded-xs',
  sm: 'rounded-sm',
  md: 'rounded-md',
  lg: 'rounded-lg',
};
/* Under a coarse pointer only, where no phone height owns the phone width. */
const coarseRadiusClass: Readonly<Record<Radius, string>> = {
  '2xs': 'pointer-coarse:rounded-2xs',
  xs: 'pointer-coarse:rounded-xs',
  sm: 'pointer-coarse:rounded-sm',
  md: 'pointer-coarse:rounded-md',
  lg: 'pointer-coarse:rounded-lg',
};
/* Under a coarse pointer from `md` up, where the phone height owns the phone width. */
const tabletCoarseRadiusClass: Readonly<Record<Radius, string>> = {
  '2xs': 'md:pointer-coarse:rounded-2xs',
  xs: 'md:pointer-coarse:rounded-xs',
  sm: 'md:pointer-coarse:rounded-sm',
  md: 'md:pointer-coarse:rounded-md',
  lg: 'md:pointer-coarse:rounded-lg',
};

/* The child-class escape (`:not([class*='size-'])`) stays until no call site sizes its icon. */
const glyphClass: Readonly<Record<ButtonGlyph, string>> = {
  xs: "[&_svg:not([class*='size-'])]:size-3",
  sm: "[&_svg:not([class*='size-'])]:size-3.5",
  md: "[&_svg:not([class*='size-'])]:size-4",
  lg: "[&_svg:not([class*='size-'])]:size-5",
};

/* A nested action's glyph at phone width, where its box grows to 36 px: 4 px larger, capped at 18 px. */
const grownNestedGlyphClass: Readonly<Record<ButtonGlyph, string>> = {
  xs: "max-md:[&_svg:not([class*='size-'])]:size-4",
  sm: "max-md:[&_svg:not([class*='size-'])]:size-4.5",
  md: "max-md:[&_svg:not([class*='size-'])]:size-4.5",
  lg: "max-md:[&_svg:not([class*='size-'])]:size-5",
};

/* The radius at a grown height when no round shape owns it: 36 px is `md`, 44 px is `lg`. */
const phoneRadiusClass: Readonly<Record<ControlSize, string>> = {
  control: 'max-md:rounded-md',
  chrome: 'max-md:rounded-lg',
};

/* `grow='touch'`: the phone height and shape under a coarse pointer from `md` up. */
const touchHeightClass: Readonly<Record<'label' | 'icon', Readonly<Record<ControlSize | 'chip', string>>>> = {
  label: {
    chrome: 'md:pointer-coarse:h-(--chrome-size)',
    control: 'md:pointer-coarse:h-(--control-size)',
    chip: 'md:pointer-coarse:h-6',
  },
  icon: {
    chrome: 'md:pointer-coarse:size-(--chrome-size)',
    control: 'md:pointer-coarse:size-(--control-size)',
    chip: 'md:pointer-coarse:size-6',
  },
};
const touchRadiusClass: Readonly<Record<ControlSize, string>> = {
  control: 'md:pointer-coarse:rounded-md',
  chrome: 'md:pointer-coarse:rounded-lg',
};
const touchRoundClass = 'md:pointer-coarse:shape-round';

export {
  canonicalSize,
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
};
export type { ButtonGlyph, ButtonSize, IconSize, LabelSize, Radius, SizeSpec };
