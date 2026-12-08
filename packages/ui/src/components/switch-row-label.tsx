import type * as React from 'react';
import { menuItemLayoutClass, menuSwitchRowDescriptionClass } from '#components/menu.variants.js';
import { cn } from '#utils/cn.js';

/**
 * The label half of a switch row: an optional icon, the title and, when there is one, a
 * description under it. `DropdownMenuSwitchItem` and `SwitchRow` both draw it, so their rows
 * cannot drift apart.
 *
 * @internal
 * @param properties - The icon, title, description and the ids that name and describe the switch.
 * @returns The row's label content.
 */
export function SwitchRowLabel({
  icon,
  description,
  titleId,
  descriptionId,
  children,
}: {
  readonly icon?: React.ReactNode;
  readonly description?: React.ReactNode;
  readonly titleId?: string;
  readonly descriptionId?: string;
  readonly children: React.ReactNode;
}): React.JSX.Element {
  return (
    <span
      data-slot='switch-row-label'
      /* In a drawer row the label takes the row's icon gap, so its text starts where every row's text (and divider) does. */
      className={cn(menuItemLayoutClass, 'min-w-0 [[data-drawer-row]>&]:gap-(--drawer-row-gap)')}
    >
      {icon}
      {description === undefined ? (
        <span id={titleId} className={menuItemLayoutClass}>
          {children}
        </span>
      ) : (
        <span className='flex min-w-0 flex-col'>
          <span id={titleId} className='flex items-center gap-1'>
            {children}
          </span>
          <span id={descriptionId} className={menuSwitchRowDescriptionClass}>
            {description}
          </span>
        </span>
      )}
    </span>
  );
}
