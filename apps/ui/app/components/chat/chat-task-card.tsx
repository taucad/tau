import { useId, useState } from 'react';
import { CircleCheck, CircleDashed } from 'lucide-react';
import type { TodoItem, TodoItemStatus } from '@taucad/chat';
import { Button } from '@taucad/ui/components/button';
import { cn } from '@taucad/ui/utils/cn';
import { TaskInProgressLoader, todoStatusLabels } from '#components/chat/chat-todo-list.js';

/** The card's glyph and text styling per status: only the in-progress spinner moves, at half the usual speed. */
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
  in_progress: { Icon: TaskInProgressLoader, icon: 'text-foreground', text: 'text-foreground' },
  pending: { Icon: CircleDashed, icon: 'text-muted-foreground', text: 'text-foreground' },
};

/** The most items a closed card shows. */
export const collapsedItemLimit = 5;

/**
 * The items a closed card shows: {@link collapsedItemLimit} of them from the first unfinished item, moved back so the
 * window stays full, which shows the last ones once every item is done.
 *
 * @param items - The whole list.
 * @returns The window, in order.
 */
const collapsedWindow = (items: readonly TodoItem[]): readonly TodoItem[] => {
  const firstUnfinished = items.findIndex((item) => item.status !== 'done');
  const from = Math.min(firstUnfinished === -1 ? items.length : firstUnfinished, items.length - collapsedItemLimit);
  return items.slice(from, from + collapsedItemLimit);
};

/**
 * The chat's latest task list, from any agent, standing on its own in the transcript.
 *
 * Only the chat's latest list draws this card. Each item shows a dashed ring for pending, a half-speed spinner for in
 * progress, and a muted filled tick with muted, struck-through text for done, which reads plainly while pointed at.
 * Only done items are muted. A list longer than {@link collapsedItemLimit} shows that many, from its first unfinished
 * item (the last ones when every item is done), with "Show n more" below to open the rest and "Show less" to close it.
 *
 * @param props - The list as written.
 * @param props.items - The items in order.
 * @returns The card.
 */
export function ChatTaskCard({ items }: { readonly items: readonly TodoItem[] }): React.JSX.Element {
  const [isExpanded, setIsExpanded] = useState(false);
  const listId = useId();
  const done = items.filter((item) => item.status === 'done').length;
  const hidden = Math.max(items.length - collapsedItemLimit, 0);
  const shown = isExpanded || hidden === 0 ? items : collapsedWindow(items);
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
