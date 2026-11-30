import { useAdmissionOutboxView, useAdmissionQueuedWait } from '#hooks/use-admission.js';
import type { AdmissionQueuedWait } from '#hooks/use-admission.js';
import { cn } from '@taucad/ui/utils/cn';

/* The typed reason a queued message still waits (P37); never "empty", and never a promise of a time. */
const waitCopy: Readonly<Record<AdmissionQueuedWait, string>> = {
  none: 'Queued. It sends once this chat opens.',
  chats: 'Queued. It sends once this project’s chats load.',
  chat: 'Queued. It sends once this chat opens again.',
  stalled: 'Queued. Opening this chat is taking longer than usual.',
};

/* The move into the chat failed: the messages are kept in the record, and the next change to it tries again. */
const moveFailedCopy = 'Queued, but these couldn’t be added to this chat yet. They’re kept and will be tried again.';

/**
 * The messages the chat lane's input sent to the outbox before the chat bound (STO-25 E2d, `admissionOrder` flag), with
 * why they wait. Read from the durable record, so a reopened tab, and every tab of the project, shows them. Once the
 * chat binds, its own queue strip shows them. Without the flag it draws nothing.
 *
 * @param props - `isInline` when it sits in a centred status instead of at the foot of the lane's feed.
 * @returns The list, or nothing.
 */
export function QueuedSends({ isInline = false }: { readonly isInline?: boolean }): React.ReactNode {
  const view = useAdmissionOutboxView();
  const wait = useAdmissionQueuedWait();
  if (view === undefined || view.items.length === 0) {
    return undefined;
  }
  return (
    <section
      aria-label='Queued messages'
      data-testid='queued-sends'
      className={cn(
        'flex w-full flex-col items-end gap-1.5 p-2',
        !isInline && 'absolute inset-x-0 bottom-0 mx-auto max-w-xl',
      )}
    >
      <ul className='flex w-full flex-col items-end gap-1.5'>
        {view.items.map((item) => (
          <li
            key={item.id}
            className='max-w-[85%] rounded-2xl border bg-background px-3 py-2 text-left text-sm whitespace-pre-wrap text-muted-foreground'
          >
            {item.text}
          </li>
        ))}
      </ul>
      <p role='status' className='text-xs text-muted-foreground'>
        {view.moveFailed ? moveFailedCopy : waitCopy[wait]}
      </p>
    </section>
  );
}
