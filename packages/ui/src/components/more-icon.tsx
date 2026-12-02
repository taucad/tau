// oxlint-disable-next-line no-restricted-imports -- The one owner of the More glyph.
import { Ellipsis } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';

/**
 * The one "more actions" glyph every overflow menu trigger draws. Change the glyph here and every
 * More button in Tau follows; do not import an ellipsis icon from `lucide-react` directly.
 *
 * It is a Lucide icon, so it goes wherever one does, and like one it is `aria-hidden` unless given
 * an accessible name: the button that carries it names the action.
 *
 * @public
 * @example <caption>Draw the glyph inside an icon button.</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { MoreIcon } from '@taucad/ui/components/more-icon';
 *
 * export const example = createElement(MoreIcon, { className: 'size-4' });
 * ```
 */
export const MoreIcon: LucideIcon = Ellipsis;
