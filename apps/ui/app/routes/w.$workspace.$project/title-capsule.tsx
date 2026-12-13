/**
 * The chrome title capsule of a phone header (Mobile UI Policy, Rule 6; OP27, OP34, OP35): one 44px line holding an
 * optional leading glyph, the title, then a muted status at the end. The title truncates first; a chrome capsule that
 * opens a sheet draws no chevron.
 */
import type { ComponentProps, ReactNode } from 'react';
import { Button } from '@taucad/ui/components/button';
import { ControlSurface } from '@taucad/ui/components/control-surface';
import type { PaneHeaderTitleProperties } from '@taucad/workbench-panes/paneview/pane-header-slots';
import { cn } from '@taucad/ui/utils/cn';

type TitleCapsuleProperties = Omit<ComponentProps<typeof Button>, 'children' | 'variant' | 'size'> & {
  /** The title, which truncates first. */
  readonly title: string;
  /** A glyph before the title, such as the chat's task progress. */
  readonly leading?: ReactNode;
  /** A short status after the title, in muted text, such as a task count. */
  readonly status?: ReactNode;
  /** Whether the title is still being written, as a chat's generated name is. */
  readonly isTitleBusy?: boolean;
};

/**
 * A header's title as a chrome capsule that opens a sheet. Inside a `HeaderBar` it takes the chrome size and look
 * from the bar; it names no size of its own.
 *
 * @param properties - The title, its optional leading glyph and status, and button properties.
 * @returns The capsule.
 */
export function TitleCapsule({
  title,
  leading,
  status,
  isTitleBusy = false,
  className,
  ...properties
}: TitleCapsuleProperties): React.JSX.Element {
  return (
    <Button
      type='button'
      variant='outline'
      size='default'
      data-title-capsule=''
      className={cn('max-w-full min-w-0 gap-1.5', className)}
      {...properties}
    >
      {leading}
      <span
        data-slot='capsule-title'
        aria-busy={isTitleBusy || undefined}
        className={cn('min-w-0 truncate text-base leading-5 font-semibold', isTitleBusy && 'animate-pulse')}
      >
        {title}
      </span>
      {status === undefined ? null : (
        <span
          data-slot='capsule-status'
          className='flex shrink-0 items-center gap-1 text-sm leading-5 font-normal text-muted-foreground tabular-nums'
        >
          {status}
        </span>
      )}
    </Button>
  );
}

/**
 * A pane's title control in a phone drawer's header: the chrome title capsule (OP27), such as a pane's model pill.
 *
 * @param properties - The title, its optional leading glyph and the trigger's button properties.
 * @returns The capsule.
 */
export function renderPaneTitleCapsule({ title, ...button }: PaneHeaderTitleProperties): ReactNode {
  return (
    <ControlSurface surface='chrome' controlSize='chrome'>
      <TitleCapsule title={title} {...button} />
    </ControlSurface>
  );
}
