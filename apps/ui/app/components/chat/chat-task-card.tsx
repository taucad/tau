import { CircleCheck, CircleDashed, CircleEllipsis } from 'lucide-react';
import type { TodoItem, TodoItemStatus } from '@taucad/chat';
import { cn } from '@taucad/ui/utils/cn';
import { todoStatusLabels } from '#components/chat/chat-todo-list.js';

/** The card's glyph and text styling per status: static, so the card never draws motion. */
const statusStyles: Record<
  TodoItemStatus,
  { readonly Icon: typeof CircleCheck; readonly icon: string; readonly text: string }
> = {
  // A filled disc with the tick cut out of it, like a checked box.
  done: { Icon: CircleCheck, icon: 'fill-muted-foreground text-muted', text: 'text-muted-foreground line-through' },
  // eslint-disable-next-line @typescript-eslint/naming-convention -- keys are the status wire values
  in_progress: { Icon: CircleEllipsis, icon: 'text-foreground', text: 'text-foreground' },
  pending: { Icon: CircleDashed, icon: 'text-muted-foreground', text: 'text-foreground' },
};

/**
 * The chat's task list as its latest `update_todos` call wrote it, standing on its own in the transcript.
 *
 * Only the chat's latest update draws this card; an earlier one stays a folded row in its turn's activity. Every item
 * shows: a dashed ring for pending, an ellipsis for in progress, and a filled tick with struck-through text for done.
 *
 * @param props - The list as written.
 * @param props.items - The items in order.
 * @returns The card.
 */
export function ChatTaskCard({ items }: { readonly items: readonly TodoItem[] }): React.JSX.Element {
  const done = items.filter((item) => item.status === 'done').length;
  return (
    <section
      aria-label={`Tasks, ${String(done)} of ${String(items.length)} done`}
      data-testid='chat-task-card'
      className='rounded-xl bg-muted/60 px-3 py-2'
    >
      <ul className='flex flex-col'>
        {items.map((item) => {
          const { Icon, icon, text } = statusStyles[item.status];
          return (
            <li key={item.id} data-status={item.status} className='flex items-start gap-2.5 py-1.5 text-sm'>
              <Icon aria-hidden='true' className={cn('mt-0.5 size-4 shrink-0', icon)} />
              <span className='min-w-0 flex-1 wrap-break-word'>
                <span className='sr-only'>{todoStatusLabels[item.status]}: </span>
                <span className={text}>{item.title}</span>
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
