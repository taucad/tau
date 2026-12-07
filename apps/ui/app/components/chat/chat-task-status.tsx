import type { TodoItemStatus } from '@taucad/chat';
import { Loader } from '@taucad/ui/components/loader';
import { cn } from '@taucad/ui/utils/cn';
import { useOptionalChatComposer } from '#hooks/active-chat-provider.js';

/** Screen-reader prefix for a status glyph. */
export const todoStatusLabels: Record<TodoItemStatus, string> = {
  pending: 'pending',
  // eslint-disable-next-line @typescript-eslint/naming-convention -- keys are the status wire values
  in_progress: 'in progress',
  done: 'done',
};

/**
 * Whether the chat's agent is working now: a queued or running run, or a send leaving for its turn. A run that is
 * stopped, paused on the person, failed or out of usage is not.
 *
 * @returns `true` while the composer's agent activity is `working`.
 */
export const useIsAgentWorking = (): boolean => useOptionalChatComposer()?.agentActivity === 'working';

/**
 * The glyph of a task in progress: the shared spinner at half its usual speed only while the chat's agent is working,
 * else a still ellipsis, its dots in the item's text colour on a lighter, muted ring. A run that is stopped, paused on
 * the person, failed or out of usage leaves its tasks in progress, and a spinner there would claim work that is not
 * happening.
 *
 * @param props - Optional classes and the hidden flag.
 * @returns The spinner while the agent works, else the still glyph.
 */
export function TaskInProgressIcon({
  className,
  ...props
}: {
  readonly className?: string;
  readonly 'aria-hidden'?: 'true';
}): React.JSX.Element {
  return useIsAgentWorking() ? (
    <Loader {...props} className={cn('[--spin-glyph-duration:2s]', className)} />
  ) : (
    <svg
      aria-hidden
      width='24'
      height='24'
      viewBox='0 0 24 24'
      fill='currentColor'
      {...props}
      data-slot='task-in-progress-idle'
      className={className}
    >
      {/* The ring sits back in the muted tone; the dots carry the item's text colour. */}
      <circle cx='12' cy='12' r='9.25' fill='none' strokeWidth='1.5' className='stroke-muted-foreground/50' />
      <circle cx='7.75' cy='12' r='1.5' />
      <circle cx='12' cy='12' r='1.5' />
      <circle cx='16.25' cy='12' r='1.5' />
    </svg>
  );
}
