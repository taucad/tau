/**
 * The phone chat title and the Tasks sheet it opens (OP36, OP53, OP55; R2-3: phone only).
 *
 * The chat title is a chrome capsule: the task progress glyph, the chat's name and "n/m" at the end (Claude screens
 * 29–30), one line with no chevron (OP34, OP35). Tapping it opens a standard drawer, Close at the start and a title
 * that repeats the capsule with "Tasks" for the chat's name (progress glyph, "Tasks", "n/m"), whose one group card is
 * the task checklist, at the primitive's 50% opening snap. It reads the chat's latest task list, the one the desktop
 * transcript draws as its task card; a phone's transcript draws no card, so the list has one place there.
 */
import { useState } from 'react';
// oxlint-disable-next-line no-restricted-imports -- `Ellipsis` is a task status glyph inside its own ring, not a More button.
import { Check, CircleCheck, Ellipsis } from 'lucide-react';
import { CloseIcon } from '@taucad/ui/components/close-icon';
import type { TodoItem } from '@taucad/chat';
import {
  Drawer,
  DrawerAction,
  DrawerBar,
  DrawerClose,
  DrawerContent,
  DrawerDescription,
  DrawerGroup,
  DrawerTitle,
  DrawerTrigger,
  drawerBarTitleClass,
} from '@taucad/ui/components/drawer';
import { cn } from '@taucad/ui/utils/cn';
import { TaskInProgressIcon, todoStatusLabels, useIsAgentWorking } from '#components/chat/chat-task-status.js';
import { useChatSelector } from '#hooks/use-chat.js';
import { TitleCapsule } from '#routes/w.$workspace.$project/title-capsule.js';

/**
 * The capsule's leading glyph: a ring that fills as tasks finish, a check once all are done.
 *
 * @param props - The finished and total task counts.
 * @returns The glyph, hidden from assistive technology (the capsule's name says the count).
 */
function TaskProgressGlyph({ done, total }: { readonly done: number; readonly total: number }): React.JSX.Element {
  if (done >= total) {
    return <CircleCheck aria-hidden data-slot='task-glyph' className='size-4 shrink-0' />;
  }
  const circumference = 2 * Math.PI * 9;
  return (
    <svg
      aria-hidden
      data-slot='task-glyph'
      viewBox='0 0 24 24'
      fill='none'
      strokeWidth={2}
      className='size-4 shrink-0 -rotate-90'
    >
      <circle cx={12} cy={12} r={9} stroke='currentColor' strokeOpacity={0.25} />
      <circle
        cx={12}
        cy={12}
        r={9}
        stroke='currentColor'
        strokeLinecap='round'
        strokeDasharray={`${String((circumference * done) / total)} ${String(circumference)}`}
      />
    </svg>
  );
}

/** One task of the checklist: its step marker on a connected line, then its title. */
function TaskStep({ item, isLast }: { readonly item: TodoItem; readonly isLast: boolean }): React.JSX.Element {
  /* Out of a run, an item in progress is still: dark dots on a lighter, muted ring, never the filled, ringed spinner. */
  const isWorking = useIsAgentWorking();
  const isActive = item.status === 'in_progress' && isWorking;
  const isPaused = item.status === 'in_progress' && !isWorking;
  return (
    <li data-task-status={item.status} className='relative flex min-h-11 items-start gap-3 px-4 py-2.5'>
      {isLast ? null : <span aria-hidden className='absolute top-9 bottom-0 left-7 w-px -translate-x-1/2 bg-border' />}
      <span
        aria-hidden
        className={cn(
          'relative flex size-6 shrink-0 items-center justify-center rounded-full',
          item.status === 'done' && 'bg-success/15 text-success',
          isActive && 'bg-accent text-foreground ring-1 ring-foreground/50',
          isPaused && 'text-foreground ring-1 ring-muted-foreground/40',
          item.status === 'pending' && 'border border-border text-muted-foreground',
        )}
      >
        {item.status === 'done' ? <Check className='size-3.5' /> : null}
        {isActive ? <TaskInProgressIcon className='size-3.5' /> : null}
        {isPaused ? <Ellipsis data-slot='task-in-progress-idle' className='size-3.5' /> : null}
      </span>
      <span
        className={cn(
          'min-w-0 flex-1 pt-0.5 text-sm wrap-break-word',
          item.status === 'done' ? 'text-muted-foreground line-through' : 'text-foreground',
          item.status === 'in_progress' && 'font-medium',
        )}
      >
        <span className='sr-only'>{todoStatusLabels[item.status]}: </span>
        {item.title}
        {item.note === undefined ? null : (
          <span className='block text-xs font-normal text-muted-foreground no-underline'>{item.note}</span>
        )}
      </span>
    </li>
  );
}

/**
 * The phone chat title capsule and its Tasks sheet. With no task list the title opens nothing, so it is plain text
 * rather than a control (Rule 6: only a title that is a control is a capsule).
 *
 * @param props - The chat's name and whether it is still being generated.
 * @returns The capsule, and the sheet while the chat has tasks.
 */
export function ChatTasksTitle({
  name,
  isGeneratingName,
}: {
  readonly name: string;
  readonly isGeneratingName: boolean;
}): React.JSX.Element {
  const items = useChatSelector((state) => state.latestTaskList?.items);
  const [isOpen, setIsOpen] = useState(false);

  if (items === undefined || items.length === 0) {
    return (
      <span
        data-slot='chat-title'
        aria-busy={isGeneratingName || undefined}
        className={cn('block truncate text-base font-semibold text-foreground', isGeneratingName && 'animate-pulse')}
      >
        {name}
      </span>
    );
  }

  const done = items.filter((item) => item.status === 'done').length;
  const count = `${String(done)}/${String(items.length)}`;
  return (
    <Drawer open={isOpen} onOpenChange={setIsOpen}>
      <DrawerTrigger asChild>
        <TitleCapsule
          data-slot='chat-title-button'
          aria-label={`${name}, ${String(done)} of ${String(items.length)} tasks done`}
          title={name}
          isTitleBusy={isGeneratingName}
          leading={<TaskProgressGlyph done={done} total={items.length} />}
          status={count}
        />
      </DrawerTrigger>
      <DrawerContent data-slot='chat-tasks-sheet'>
        <DrawerBar
          start={
            <DrawerClose asChild>
              <DrawerAction type='button' aria-label='Close'>
                <CloseIcon aria-hidden className='size-4' />
              </DrawerAction>
            </DrawerClose>
          }
          end={<span aria-hidden />}
        >
          {/* The capsule's own row with "Tasks" for the chat's name: its glyph and count are the only progress shown. */}
          <DrawerTitle
            data-slot='chat-tasks-title'
            className={cn(drawerBarTitleClass, 'flex items-center justify-center gap-1.5')}
          >
            <TaskProgressGlyph done={done} total={items.length} />
            <span className='text-base leading-5 font-semibold'>Tasks</span>
            <span
              aria-hidden
              data-slot='chat-tasks-count'
              className='text-sm leading-5 font-normal text-muted-foreground tabular-nums'
            >
              {count}
            </span>
          </DrawerTitle>
        </DrawerBar>
        <DrawerDescription className='sr-only'>
          The agent’s task list for this chat, {done} of {items.length} done.
        </DrawerDescription>
        <div className='min-h-0 overflow-y-auto pt-2 pb-4'>
          <DrawerGroup>
            <ol aria-label='Tasks' data-slot='task-checklist' className='flex flex-col py-2'>
              {items.map((item, index) => (
                <TaskStep key={item.id} item={item} isLast={index === items.length - 1} />
              ))}
            </ol>
          </DrawerGroup>
        </div>
      </DrawerContent>
    </Drawer>
  );
}
