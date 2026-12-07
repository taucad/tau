import { chatComposerTrayHeaderClassName } from '@taucad/chat-ui/components/chat-input-styles';
import { useCallback, useMemo, useState } from 'react';
// oxlint-disable-next-line no-restricted-imports -- `Ellipsis` is a task status glyph inside its own ring, not a More button.
import { ChevronRight, Circle, CircleCheck, CircleEllipsis, Ellipsis, ListChecks } from 'lucide-react';
import { Loader } from '@taucad/ui/components/loader';
import { parseTodoList, todoListPath } from '@taucad/chat';
import type { TodoItem, TodoItemStatus } from '@taucad/chat';
import { Button } from '@taucad/ui/components/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@taucad/ui/components/collapsible';
import { cn } from '@taucad/ui/utils/cn';
import { useIsMobile } from '@taucad/ui/hooks/use-mobile';
import { useChatContext } from '#hooks/use-chat.js';
import { useOptionalChatComposer } from '#hooks/active-chat-provider.js';
import { useFileContent } from '@taucad/files-ui/hooks/use-file-content';

const collapsedStorageKey = (chatId: string): string => `tau:chat-todo-collapsed:${chatId}`;

const readCollapsed = (chatId: string): boolean => {
  try {
    return globalThis.localStorage.getItem(collapsedStorageKey(chatId)) !== 'false';
  } catch {
    return true;
  }
};

const writeCollapsed = (chatId: string, collapsed: boolean): void => {
  try {
    globalThis.localStorage.setItem(collapsedStorageKey(chatId), String(collapsed));
  } catch {
    // Remembering the fold is best effort; a blocked store must not break the list.
  }
};

/** The slot of the height a remembered task list reserves before its reads answer (U10). */
export const composerTrayReserveSlot = 'composer-tray-reserve';

/**
 * The in-progress task glyph: the shared spinner at half its usual speed, so a task list reads as busy without
 * pulling the eye.
 *
 * @param props - Optional classes and the hidden flag.
 * @returns The spinner.
 */
export function TaskInProgressLoader({
  className,
  ...props
}: {
  readonly className?: string;
  readonly 'aria-hidden'?: 'true';
}): React.JSX.Element {
  return <Loader {...props} className={cn('[--spin-glyph-duration:2s]', className)} />;
}

/**
 * The glyph of a task in progress: the half-speed spinner only while the chat's agent is working, else a still circle
 * with an ellipsis. A run that is stopped, paused on the person, failed or out of usage leaves its tasks in progress,
 * and a spinner there would claim work that is not happening.
 *
 * @param props - Optional classes, the hidden flag, and `isBare` for a marker that draws its own ring.
 * @returns The spinner while the agent works, else the still glyph.
 */
export function TaskInProgressIcon({
  className,
  isBare = false,
  ...props
}: {
  readonly className?: string;
  readonly isBare?: boolean;
  readonly 'aria-hidden'?: 'true';
}): React.JSX.Element {
  const isWorking = useOptionalChatComposer()?.agentActivity === 'working';
  if (isWorking) {
    return <TaskInProgressLoader {...props} className={className} />;
  }
  const Idle = isBare ? Ellipsis : CircleEllipsis;
  return <Idle {...props} data-slot='task-in-progress-idle' className={className} />;
}

/** Status glyphs of the list above the composer. */
const todoStatusIcons: Record<
  TodoItemStatus,
  React.ComponentType<{ readonly className?: string; readonly 'aria-hidden'?: 'true' }>
> = {
  pending: Circle,
  // eslint-disable-next-line @typescript-eslint/naming-convention -- keys are the status wire values
  in_progress: TaskInProgressIcon,
  done: CircleCheck,
};

/** Screen-reader prefix for a status glyph. */
export const todoStatusLabels: Record<TodoItemStatus, string> = {
  pending: 'pending',
  // eslint-disable-next-line @typescript-eslint/naming-convention -- keys are the status wire values
  in_progress: 'in progress',
  done: 'done',
};

const decoder = new TextDecoder();

function TodoRow({ item }: { readonly item: TodoItem }): React.JSX.Element {
  const Icon = todoStatusIcons[item.status];
  return (
    <li
      className={cn(
        'flex items-start gap-2 py-0.5 text-xs',
        item.status === 'in_progress' ? 'text-foreground' : 'text-muted-foreground',
      )}
    >
      <Icon aria-hidden='true' className={cn('mt-0.5 size-3 shrink-0', item.status === 'done' && 'text-success')} />
      <span className='min-w-0 flex-1 wrap-break-word'>
        <span className='sr-only'>{todoStatusLabels[item.status]}: </span>
        <span className={cn(item.status === 'done' && 'line-through')}>{item.title}</span>
        {item.note === undefined ? undefined : <span className='block text-muted-foreground'>{item.note}</span>}
      </span>
    </li>
  );
}

/**
 * The agent's task list for this chat, read live from `.tau/chats/<chatId>/todo.yaml` (D8).
 *
 * One glanceable line while the agent works — "3 of 5 done · Slice the pyramid"
 * — that discloses the whole list on request. The file is the only state: the
 * `update_todos` tool writes it, the project filesystem publishes the change,
 * and nothing renders until a list exists. Only the fold is remembered, per
 * chat and per device.
 */
export function ChatTodoList({
  reserveHeight = false,
  isTranscriptLoading = false,
}: {
  /** The chat showed this tray when last open (U10): hold its folded height until the reads that show it answer. */
  readonly reserveHeight?: boolean;
  readonly isTranscriptLoading?: boolean;
} = {}): React.JSX.Element | undefined {
  const { activeChatId } = useChatContext();
  const isMobile = useIsMobile();
  const content = useFileContent(todoListPath(activeChatId));
  const items = useMemo(() => {
    if (content.kind !== 'text') {
      return undefined;
    }
    const parsed = parseTodoList(decoder.decode(content.content));
    return parsed.success && parsed.list.items.length > 0 ? parsed.list.items : undefined;
  }, [content]);
  const [isOpen, setIsOpen] = useState(() => !readCollapsed(activeChatId));
  const handleOpenChange = useCallback(
    (open: boolean) => {
      setIsOpen(open);
      writeCollapsed(activeChatId, !open);
    },
    [activeChatId],
  );

  /* OP36: below `md` the tasks leave the composer tray for the chat title (WP7); from `md` up they stay (R2-3). */
  if (isMobile) {
    return undefined;
  }

  if (items === undefined) {
    // Reserved, it draws nothing: the folded header's height, held while the transcript or the file is still loading.
    return reserveHeight && (isTranscriptLoading || content.kind === 'loading') ? (
      <div aria-hidden='true' data-slot={composerTrayReserveSlot} className='min-h-8' />
    ) : undefined;
  }

  const done = items.filter((item) => item.status === 'done').length;
  const current = items.find((item) => item.status === 'in_progress');
  const summary = `${String(done)} of ${String(items.length)} done${current ? ` · ${current.title}` : ''}`;

  return (
    <Collapsible open={isOpen} className='group/tray-section' onOpenChange={handleOpenChange}>
      <CollapsibleTrigger asChild>
        <Button variant='ghost' size='xs' className={cn(chatComposerTrayHeaderClassName, 'text-muted-foreground')}>
          <ListChecks aria-hidden='true' className='size-3.5 shrink-0' />
          <span className='sr-only'>Tasks: </span>
          <span className='flex min-w-0 flex-1 gap-1 text-xs' title={summary}>
            <span className='shrink-0'>
              {done} of {items.length} done
            </span>
            {current ? <span className='truncate'> · {current.title}</span> : null}
          </span>
          <ChevronRight
            aria-hidden='true'
            className={cn(
              'size-3.5 shrink-0 transition-transform duration-200 motion-reduce:transition-none',
              isOpen && 'rotate-90',
            )}
          />
        </Button>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <ul
          aria-label='Tasks'
          // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- a scrollable list must be keyboard reachable (WCAG 2.1.1)
          tabIndex={0}
          className='flex max-h-[min(12rem,25cqh)] scroll-shadows-y flex-col gap-1 overflow-y-auto overscroll-contain border-t px-2 pt-2 pb-3 focus-visible:focus-outline'
        >
          {items.map((item) => (
            <TodoRow key={item.id} item={item} />
          ))}
        </ul>
      </CollapsibleContent>
    </Collapsible>
  );
}
