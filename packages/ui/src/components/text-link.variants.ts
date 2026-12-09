import { cva } from 'class-variance-authority';
import type { VariantProps } from 'class-variance-authority';

/* Each text link tone's classes, shared by `textLinkVariants` and `textLinkToneVariants`. */
const toneClasses = {
  inherit: '',
  foreground: 'text-foreground',
  muted: 'text-muted-foreground hover:text-foreground trigger-open:text-foreground',
  brighten: 'hover:text-foreground trigger-open:text-foreground',
  primary: 'text-primary',
} as const;

/**
 * The look of a text link on any element: its tone, a 2 px underline offset in the text's own colour, and the
 * underline on hover and keyboard focus (a standalone link) or always (a link inside a sentence, which must not rely
 * on colour alone).
 * A `Button` takes the same look from `variant='link'` with `size='text'` or `size='inline'` and its `tone`; an
 * element that is not a `Button` (a file link that truncates inside a sentence, an anchor in a row) takes this.
 *
 * Tones:
 * - `inherit`: the surrounding text's colour, unchanged on hover.
 * - `foreground`: the foreground colour, as a link set in muted copy (an empty state's "workspace tree").
 * - `muted`: muted at rest and the foreground on hover or while its surface is open.
 * - `brighten`: the surrounding text's colour at rest and the foreground on hover or while its surface is open.
 * - `primary`: the primary colour, for a link in rendered content (chat markdown, an artifact path).
 *
 * @public
 *
 * @example <caption>A file link that truncates inside muted prose</caption>
 * ```typescript
 * import { textLinkVariants } from '@taucad/ui/components/text-link.variants';
 *
 * export const className = textLinkVariants({ tone: 'brighten' });
 * ```
 */
export const textLinkVariants = cva('cursor-action decoration-current underline-offset-2', {
  variants: {
    tone: toneClasses,
    underline: {
      hover: 'hover:underline focus-visible:underline trigger-open:underline',
      always: 'underline',
    },
  },
  defaultVariants: { tone: 'inherit', underline: 'hover' },
});

/**
 * The tone and underline a component that draws a text link takes as props (a file link, an external link).
 *
 * @public
 */
export type TextLinkVariantProps = VariantProps<typeof textLinkVariants>;

/**
 * A text link's tone alone, for `Button`'s `tone` variant, which brings its own underline and layout.
 *
 * @public
 */
export const textLinkToneVariants = cva('', {
  variants: { tone: toneClasses },
  defaultVariants: { tone: 'inherit' },
});
