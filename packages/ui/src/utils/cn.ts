import { clsx } from 'clsx';
import type { ClassValue } from 'clsx';
import { extendTailwindMerge } from 'tailwind-merge';

/* A spacing step of `touch-gap-*`: a number on the spacing scale, such as `2` or `1.5`. */
const isSpacingStep = (value: string): boolean => /^\d+(?:\.\d+)?$/.test(value);

/*
 * Theme spacing beyond Tailwind's numeric scale, so `size-touch-row` replaces `h-8` rather than sitting beside it.
 * `touch-gap-*` is a bar's gap (it also sets its children's reach) and `shape-round` is a full radius, so each
 * replaces the class it stands in for (`gap-*`, `rounded-*`) instead of losing to it in sort order.
 */
const twMerge = extendTailwindMerge({
  extend: {
    /* `rounded-field` is the field scale's one corner (`--radius-field`), so a site's `rounded-*` replaces it. */
    theme: { spacing: ['touch-row'], radius: ['field'] },
    classGroups: {
      gap: [{ 'touch-gap': [isSpacingStep] }],
      'gap-y': [{ 'touch-gap-y': [isSpacingStep] }],
      rounded: ['shape-round'],
    },
  },
});

/**
 * Merge conditional class names and resolve conflicting Tailwind utilities.
 *
 * @public
 * @param inputs - Class values accepted by `clsx`.
 * @returns The merged class string.
 *
 * @example <caption>Merge a component class</caption>
 * ```typescript
 * import { cn } from '@taucad/ui/utils/cn';
 *
 * export const className = cn('px-2', true && 'px-3');
 * ```
 */
export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}
