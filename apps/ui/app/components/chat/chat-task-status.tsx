import { useId } from 'react';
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

/** Props every task status glyph takes. */
type TaskGlyphProps = { readonly className?: string; readonly 'aria-hidden'?: 'true' };

/*
 * Every status glyph draws to the same outer edge, a radius of 10 in its 24 unit box, as the spinner does, so pending,
 * in progress and done read as one size in a list. A ring is 1.5 units wide, centred on a radius of 9.25.
 */
const ringRadius = 9.25;
const ringWidth = 1.5;

/**
 * A pending task: a dashed ring in the current colour.
 *
 * @param props - Optional classes and the hidden flag.
 * @returns The glyph.
 */
export function TaskPendingIcon({ className, ...props }: TaskGlyphProps): React.JSX.Element {
  return (
    <svg aria-hidden width='24' height='24' viewBox='0 0 24 24' fill='none' {...props} className={className}>
      {/* Eight dashes, one centred on each quarter point. */}
      <circle
        cx='12'
        cy='12'
        r={ringRadius}
        stroke='currentColor'
        strokeWidth={ringWidth}
        pathLength={48}
        strokeDasharray='3.5 2.5'
        strokeDashoffset={1.75}
      />
    </svg>
  );
}

/**
 * A done task: a filled disc in the current colour with the tick cut out of it, like a checked box.
 *
 * @param props - Optional classes and the hidden flag.
 * @returns The glyph.
 */
export function TaskDoneIcon({ className, ...props }: TaskGlyphProps): React.JSX.Element {
  const maskId = useId();
  return (
    <svg aria-hidden width='24' height='24' viewBox='0 0 24 24' fill='currentColor' {...props} className={className}>
      <mask id={maskId}>
        <rect width='24' height='24' fill='white' />
        <path
          d='m8 12 2.75 2.75L16 9.5'
          fill='none'
          stroke='black'
          strokeWidth='2'
          strokeLinecap='round'
          strokeLinejoin='round'
        />
      </mask>
      <circle cx='12' cy='12' r='10' mask={`url(#${maskId})`} />
    </svg>
  );
}

/**
 * The glyph of a task in progress: the shared spinner at half its usual speed only while the chat's agent is working,
 * else a still ellipsis, its dots in the item's text colour on a lighter, muted ring. A run that is stopped, paused on
 * the person, failed or out of usage leaves its tasks in progress, and a spinner there would claim work that is not
 * happening.
 *
 * @param props - Optional classes and the hidden flag.
 * @returns The spinner while the agent works, else the still glyph.
 */
export function TaskInProgressIcon({ className, ...props }: TaskGlyphProps): React.JSX.Element {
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
      <circle
        cx='12'
        cy='12'
        r={ringRadius}
        fill='none'
        strokeWidth={ringWidth}
        className='stroke-muted-foreground/50'
      />
      <circle cx='7.75' cy='12' r='1.5' />
      <circle cx='12' cy='12' r='1.5' />
      <circle cx='16.25' cy='12' r='1.5' />
    </svg>
  );
}
