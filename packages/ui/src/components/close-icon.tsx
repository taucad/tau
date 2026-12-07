// oxlint-disable-next-line no-restricted-imports -- The one owner of the close glyph.
import { createLucideIcon } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';

/**
 * The one × every Close, chip remove and search clear draws (Mobile UI Policy, OP30). Its two strokes are one path,
 * so a translucent `currentColor` has no darker knot where they cross; Lucide's `X` draws them as two. The path is
 * the UI sprite's `x` symbol (`apps/libs/ui-kit/src/icons/raw/x.svg`), drawn inline because a published component
 * cannot rely on the app's sprite; a ui-kit test keeps the two equal. Do not import `X` from `lucide-react`.
 *
 * It is a Lucide icon (`lucide lucide-x`, 24 px grid, 2 px stroke), so it goes wherever one does, and like one it is
 * `aria-hidden` unless given an accessible name: the button that carries it names the action.
 *
 * @public
 * @example <caption>Draw the glyph inside a Close button.</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { CloseIcon } from '@taucad/ui/components/close-icon';
 *
 * export const example = createElement(CloseIcon, { className: 'size-4' });
 * ```
 */
export const CloseIcon: LucideIcon = createLucideIcon('x', [['path', { d: 'M18 6 6 18M6 6l12 12', key: 'close' }]]);
