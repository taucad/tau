import type * as React from 'react';
import { menuItemLayoutClass, menuSwitchRowDescriptionClass } from '#components/menu.variants.js';
import { cn } from '#utils/cn.js';

/**
 * Properties of {@link RowLabel}.
 *
 * @public
 */
export type RowLabelProperties = {
  /** A leading icon, drawn before the title. A description never sits under it. */
  readonly icon?: React.ReactNode;
  /** A muted second line, under the title and starting where the title starts. It wraps within that column. */
  readonly description?: React.ReactNode;
  /** The id of the title, for the `aria-labelledby` of a control the row labels. */
  readonly titleId?: string;
  /** The id of the description, for the `aria-describedby` of a control the row labels. */
  readonly descriptionId?: string;
  readonly className?: string;
  /** The title: text, optionally followed by a badge. */
  readonly children: React.ReactNode;
};

/*
 * The icon takes the first column, sized at least to a drawer row's icon slot (`--drawer-row-icon`), and the title and
 * the description share the second. So the description starts where the title does, never under the icon, and in a
 * phone drawer the text (and the divider above the row, which starts at inset + icon + gap) lines up with every other
 * row's. The gap is the drawer row's gap there and the menu's gap elsewhere.
 */
const rowLabelClass = 'grid min-w-0 items-center gap-x-[var(--drawer-row-gap,0.5rem)] text-left';
const withIconColumnsClass = 'grid-cols-[minmax(var(--drawer-row-icon,0px),auto)_minmax(0,1fr)]';
const withoutIconColumnsClass = 'grid-cols-[minmax(0,1fr)]';

const isDrawn = (node: React.ReactNode): boolean => node !== undefined && node !== null && node !== false;

/**
 * The label of a row (a menu item, a picker option, a drawer row, a switch row): an optional leading icon, the title
 * and, when there is one, a description under it. The title and the description form one column to the icon's right,
 * so the description's left edge is the title's, with or without an icon, in a desktop menu or a phone drawer. Every
 * row that shows an icon, a title and a description draws it, so that rule holds by construction.
 *
 * @param properties - The icon, title, description and the ids that name and describe the row's control.
 * @returns The row's label content.
 *
 * @public
 * @example <caption>A picker option with an icon and a description.</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { Link } from 'lucide-react';
 * import { RowLabel } from '@taucad/ui/components/row-label';
 *
 * createElement(RowLabel, { icon: createElement(Link), description: 'Anyone with the link can view' }, 'Public link');
 * ```
 */
export function RowLabel({
  icon,
  description,
  titleId,
  descriptionId,
  className,
  children,
}: RowLabelProperties): React.JSX.Element {
  const hasIcon = isDrawn(icon);
  const hasDescription = isDrawn(description);
  return (
    <span
      data-slot='row-label'
      className={cn(
        rowLabelClass,
        hasIcon ? withIconColumnsClass : withoutIconColumnsClass,
        hasIcon && '[&>:first-child]:justify-self-center',
        className,
      )}
    >
      {hasIcon ? icon : null}
      <span
        id={titleId}
        data-slot='row-label-title'
        className={cn('min-w-0', hasDescription ? 'flex items-center gap-1' : menuItemLayoutClass)}
      >
        {children}
      </span>
      {hasDescription ? (
        <span
          id={descriptionId}
          data-slot='row-label-description'
          className={cn(menuSwitchRowDescriptionClass, 'min-w-0', hasIcon && 'col-start-2')}
        >
          {description}
        </span>
      ) : null}
    </span>
  );
}
