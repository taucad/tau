import * as React from 'react';
import { cn } from '#utils/cn.js';
import { ControlSurface } from '#components/control-surface.js';

/**
 * The properties of a {@link HeaderBar}: its start and end controls, its title, and div properties.
 *
 * @public
 */
type HeaderBarProperties = React.ComponentProps<'div'> & {
  /** The controls at the inline start, such as Back or the sidebar toggle. */
  readonly start?: React.ReactNode;
  /** The controls at the inline end, such as Close, a magnifier or ⋯. */
  readonly end?: React.ReactNode;
  /** The title: text, or a chrome capsule that opens a sheet. */
  readonly children?: React.ReactNode;
};

/**
 * One header slot: a bar of chrome controls 8px apart that owns their reach (`touch-gap-2`), providing the chrome
 * surface and size to what it holds.
 */
function HeaderBarSlot({
  slot,
  className,
  children,
}: {
  readonly slot: 'start' | 'title' | 'end';
  readonly className: string;
  readonly children: React.ReactNode;
}): React.JSX.Element {
  return (
    <div data-slot={`header-bar-${slot}`} className={className}>
      <ControlSurface surface='chrome' controlSize='chrome'>
        {children}
      </ControlSurface>
    </div>
  );
}

/**
 * A phone header laid out as start, centre and end (Mobile UI Policy, Rule 6). Equal side columns keep the title on
 * the bar's centre line while it fits; a long title takes the space between the side controls and truncates first.
 * Each slot is a bar of controls 8px apart and gives them the chrome surface and the chrome size (44px at phone
 * width), so a header site names no size; a control's own prop wins.
 *
 * @public
 * @param properties - The start and end controls, the title, and div properties.
 * @returns The header row.
 *
 * @example <caption>A drawer header with Back and Close</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { Button } from '@taucad/ui/components/button';
 * import { HeaderBar } from '@taucad/ui/components/header-bar';
 *
 * export const example = createElement(
 *   HeaderBar,
 *   {
 *     start: createElement(Button, { variant: 'outline', size: 'icon-dense', 'aria-label': 'Back' }),
 *     end: createElement(Button, { variant: 'outline', size: 'icon-dense', 'aria-label': 'Close' }),
 *   },
 *   'Select model',
 * );
 * ```
 */
function HeaderBar({ start, end, children, className, ...properties }: HeaderBarProperties): React.JSX.Element {
  return (
    <div
      data-slot='header-bar'
      className={cn(
        'grid shrink-0 grid-cols-[minmax(max-content,1fr)_minmax(0,auto)_minmax(max-content,1fr)] items-center gap-2 px-4',
        className,
      )}
      {...properties}
    >
      <HeaderBarSlot slot='start' className='flex min-w-0 items-center justify-start touch-gap-2'>
        {start}
      </HeaderBarSlot>
      <HeaderBarSlot
        slot='title'
        className='flex min-w-0 items-center justify-center text-center text-base font-medium'
      >
        {/* Ellipsis applies to a block's own text, not to a flex container's anonymous items. */}
        <span className='block min-w-0 truncate'>{children}</span>
      </HeaderBarSlot>
      <HeaderBarSlot slot='end' className='flex min-w-0 items-center justify-end touch-gap-2'>
        {end}
      </HeaderBarSlot>
    </div>
  );
}

export { HeaderBar };
export type { HeaderBarProperties };
