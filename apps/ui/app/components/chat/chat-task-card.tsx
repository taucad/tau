import { useId, useState } from 'react';
import { CircleCheck, CircleDashed } from 'lucide-react';
import type { TodoItem, TodoItemStatus } from '@taucad/chat';
import { Button } from '@taucad/ui/components/button';
import { cn } from '@taucad/ui/utils/cn';
import { TaskInProgressIcon, todoStatusLabels } from '#components/chat/chat-task-status.js';

/**
 * The card's glyph and text styling per status: only the in-progress spinner moves, at half the usual speed, and only
 * while the agent works.
 */
const statusStyles: Record<
  TodoItemStatus,
  {
    readonly Icon: React.ComponentType<{ readonly className?: string; readonly 'aria-hidden'?: 'true' }>;
    readonly icon: string;
    readonly text: string;
  }
> = {
  // A filled disc with the tick cut out of it, like a checked box.
  // Pointing at a done row reads it plainly: no strike, the normal text colour.
  done: {
    Icon: CircleCheck,
    icon: 'fill-muted-foreground/60 text-muted',
    text: 'text-muted-foreground/70 line-through group-hover/task:text-foreground group-hover/task:no-underline',
  },
  // eslint-disable-next-line @typescript-eslint/naming-convention -- keys are the status wire values
  in_progress: { Icon: TaskInProgressIcon, icon: 'text-foreground', text: 'text-foreground' },
  pending: { Icon: CircleDashed, icon: 'text-muted-foreground', text: 'text-foreground' },
};

/** The fewest items a closed card shows, when the list is longer than this. */
export const collapsedItemLimit = 5;

/**
 * The items a closed card shows: every item in progress, bordered by the done item before the first of them and the
 * item after the last of them, then widened to {@link collapsedItemLimit}, forward first and back once the list ends.
 * With nothing in progress the first unfinished item stands in for them, and once every item is done the last ones
 * show. So the window holds the active items plus two at least, and never hides one in progress.
 *
 * @param items - The whole list.
 * @returns The window, in order.
 */
const collapsedWindow = (items: readonly TodoItem[]): readonly TodoItem[] => {
  const count = items.length;
  let first = items.findIndex((item) => item.status === 'in_progress');
  let last = items.findLastIndex((item) => item.status === 'in_progress');
  if (first === -1) {
    first = items.findIndex((item) => item.status !== 'done');
    last = first;
  }
  if (first === -1) {
    return items.slice(Math.max(count - collapsedItemLimit, 0));
  }
  const size = Math.min(Math.max(last - first + 3, collapsedItemLimit), count);
  let from = Math.max(first - 1, 0);
  const to = Math.min(Math.max(last + 2, from + size), count);
  from = Math.max(Math.min(from, to - size), 0);
  return items.slice(from, to);
};

/**
 * The chat's latest task list, from any agent, standing on its own in the transcript.
 *
 * Only the chat's latest list draws this card. Each item shows a dashed ring for pending, a half-speed spinner for in
 * progress while the agent works (a still ellipsis ring once it is not), and a muted filled tick with muted, struck-through text for done, which reads plainly while pointed at.
 * Only done items are muted. A list longer than {@link collapsedItemLimit} closes to {@link collapsedWindow}: every item
 * in progress with its neighbours, at least that many, with "Show n more" below to open the rest and "Show less" to
 * close it.
 *
 * @param props - The list as written.
 * @param props.items - The items in order.
 * @returns The card.
 */
export function ChatTaskCard({ items }: { readonly items: readonly TodoItem[] }): React.JSX.Element {
  const [isExpanded, setIsExpanded] = useState(false);
  const listId = useId();
  const done = items.filter((item) => item.status === 'done').length;
  const closed = items.length > collapsedItemLimit ? collapsedWindow(items) : items;
  const hidden = items.length - closed.length;
  const shown = isExpanded ? items : closed;
  return (
    <section
      aria-label={`Tasks, ${String(done)} of ${String(items.length)} done`}
      data-testid='chat-task-card'
      className='my-2.5 rounded-xl bg-muted/60 px-3 py-2'
    >
      <ul id={listId} className='flex flex-col'>
        {shown.map((item) => {
          const { Icon, icon, text } = statusStyles[item.status];
          return (
            <li key={item.id} data-status={item.status} className='group/task flex items-start gap-2.5 py-1.5 text-sm'>
              <Icon aria-hidden='true' className={cn('mt-0.5 size-4 shrink-0', icon)} />
              <span className='min-w-0 flex-1 wrap-break-word'>
                <span className='sr-only'>{todoStatusLabels[item.status]}: </span>
                <span className={text}>{item.title}</span>
              </span>
            </li>
          );
        })}
      </ul>
      {hidden > 0 ? (
        <div className='pl-6.5'>
          <Button
            variant='nested'
            aria-controls={listId}
            aria-expanded={isExpanded}
            // eslint-disable-next-line tau-lint/no-button-size-override -- the disclosure reads as the task list's own 14 px text on a 28 px row, its label in line with the tasks.
            className='my-0.5 -ml-2 h-7 px-2 text-sm font-normal'
            onClick={() => {
              setIsExpanded((value) => !value);
            }}
          >
            {isExpanded ? 'Show less' : `Show ${String(hidden)} more`}
          </Button>
        </div>
      ) : undefined}
    </section>
  );
}
