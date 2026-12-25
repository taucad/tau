/**
 * The chat lane's input half (STO-25 E2d; filesystem speed unified design revision 8, End state C's outbox rule),
 * behind the `admissionOrder` flag, in the admission fold's own chunk.
 *
 * - **Typing** stays on the route fact: the frame's served input takes it from first paint as unbound text, as today.
 * - **Send** is enabled at `entryOnce` (the fold's `inputSendable`). An Enter in the served input then writes the message
 *   to the durable per-device outbox instead of the element's own queued submit, which a closed tab lost: into the
 *   chat's queue when the route names a chat, otherwise into the per-project pending record (`pending-sends.ts`). An
 *   Enter before `entryOnce` waits on the element as today and goes to the outbox at `entryOnce`. A painted draft nobody
 *   edited is left to the composer, which replays it only when the chat's record holds that text (ruling
 *   2026-11-17T03:28Z).
 * - **The move.** When `focusedChat` binds (the editor's focused chat), the pending record moves into that chat's queue,
 *   once per device (`ChatSessionStore.movePendingSends`), and the chat's outbox is woken; its turn starts as today's turn placement
 *   starts it (E4c's `treeSettled` replaces that join). Nothing else starts the move, and no timer.
 * - **Queued, shown.** Until the chat binds, the lane's view lists the outbox's unsent messages, read from the record (so
 *   a reopened tab shows them) and followed across tabs through the record's watch.
 * - **The composer-binding deadline** (30 s) starts on `chatsOnce` and runs while the chat is not bound. It only yields
 *   the transcript lane's typed failure (`bindingStalled`, the fold's `laneFailed: 'stalled'`); a bind clears it.
 *
 * The outbox itself is reached only through the chat store (`earlyOutbox`, `queueEarlySend`, `watchEarlyOutbox`,
 * `movePendingSends`) and the served input only through the document, so this chunk shares no module with the page's
 * critical chunks that they did not already share (a shared module would split into a chunk of its own: one more
 * critical request).
 *
 * @module
 */
import type { ChatId } from '@taucad/project-core/chat-id';
import type { ChatMessageQueueRecord } from '@taucad/chat-ui/db/chat-message-queue-store';
import { Topic } from '@taucad/events';
import { createActor, setup } from 'xstate';
import { eventSchemas } from '@taucad/ui-core/lib/xstate.lib';
import type { ActorRefFrom } from 'xstate';
import type { HandOffElement } from '#components/hand-off/hand-off.js';
import { selectAdmissionOutputs } from '#machines/admission.logic.js';
import type { admissionLogic } from '#machines/admission.logic.js';
import type { editorMachine } from '#machines/editor.machine.js';
import type { ChatSessionStore } from '#services/chat-session-store.js';
import type { WorkingCopyId } from '@taucad/project-core/project-id';

/*
 * ponytail: `hand-off.ts`'s box attributes, copied: importing them at runtime splits the critical `hand-off` chunk (one
 * more critical request). `project-runtime.outbox.test.ts` pins them to the originals.
 */
const handOffBoxAttribute = 'data-hand-off-box';
const queuedSendAttribute = 'data-queued-send';
const earlyTextAttribute = 'data-early-text';
const queuedSendStatusSlot = 'queued-send-status';
const handOffSendAttribute = 'data-hand-off-send';
/* `hand-off.ts`'s `queuedSendEventName`: a tap on the box's Send queued a send (on a phone, the only way to). */
const queuedSendEventName = 'tauhandoffsend';

/** The composer-binding deadline (design: 30 s, started on `chatsOnce`). Milliseconds. @public */
export const composerBindingDeadline = 30_000;

/**
 * The composer-binding deadline as an actor (`after`, not a page timer): `arm` while `chatsOnce` holds and the chat is
 * not bound, `disarm` otherwise. Running out (`ran`) only yields its typed failure; it decides nothing.
 */
type BindingDeadlineEvent = Readonly<{ type: 'arm' }> | Readonly<{ type: 'disarm' }>;
const bindingDeadlineMachine = setup({ schemas: { events: eventSchemas<BindingDeadlineEvent>() } }).createMachine({
  id: 'composerBindingDeadline',
  initial: 'idle',
  states: {
    idle: { on: { arm: { target: 'armed' } } },
    armed: { on: { disarm: { target: 'idle' } }, after: { [composerBindingDeadline]: { target: 'ran' } } },
    ran: { on: { disarm: { target: 'idle' } } },
  },
});

/** What the outbox write's failure says, at the composer, with the text kept. @public */
export const outboxWriteFailedStatus =
  'Your message couldn’t be queued. It’s still in the box: select Send to try again.';

/** One unsent message, as the lane shows it before the chat binds. @public */
export type OutboxViewItem = Readonly<{ id: string; text: string }>;

/** What the lane shows: the outbox's unsent messages, a write that failed, and a move that failed. @public */
export type OutboxView = Readonly<{ items: readonly OutboxViewItem[]; writeFailed: boolean; moveFailed: boolean }>;

/** The lane as the page reads it. @public */
export type AdmissionOutbox = Readonly<{
  /**
   * Whether the page that shows this project is mounted, from a ref callback in it: the page's served composer input is
   * then this project's. Another project's page never attaches this lane.
   */
  attach: (isAttached: boolean) => void;
  getSnapshot: () => OutboxView;
  subscribe: (listener: () => void) => () => void;
  stop: () => void;
}>;

/** What the lane reads outside the runtime. @public */
export type OutboxPorts = Readonly<{
  /** The chat store, which owns the outbox's records. */
  chats: Pick<
    ChatSessionStore,
    | 'earlyOutbox'
    | 'queueEarlySend'
    | 'watchEarlyOutbox'
    | 'movePendingSends'
    | 'pendingSendTabs'
    | 'whenSendTabGone'
    | 'refreshMessageQueue'
  >;
  /** The page's served composer input, while it waits for its adopter; the document's hand-off box by default. */
  served?: () => HandOffElement | undefined;
}>;

/* The served composer input in the page's hand-off box; the adopter removes it. */
const servedInput = (): HandOffElement | undefined =>
  document.querySelector<HandOffElement>(`[${handOffBoxAttribute}] textarea`) ?? undefined;

/** The lane's input: the fold, the editor (the route's chat and the focused chat) and the project. @public */
export type OutboxInput = Readonly<{
  admission: ActorRefFrom<typeof admissionLogic>;
  editor: ActorRefFrom<typeof editorMachine>;
  projectId: WorkingCopyId;
}>;

const emptyView: OutboxView = { items: [], writeFailed: false, moveFailed: false };

const textOf = (record: ChatMessageQueueRecord): readonly OutboxViewItem[] =>
  record.items
    .filter((item) => item.command === undefined && item.steer === undefined)
    .map((item) => ({
      id: item.id,
      text: item.message.parts.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join('\n'),
    }));

/**
 * Start the input lane for one project's fold.
 *
 * @param ports - The chat store and the served input.
 * @param input - The fold, the editor and the project.
 * @returns The lane.
 * @public
 */
export const startOutboxLane = (ports: OutboxPorts, { admission, editor, projectId }: OutboxInput): AdmissionOutbox => {
  let stopped = false;
  let view = emptyView;
  const changes = new Topic<undefined>();
  const publish = (next: OutboxView): void => {
    const isSame =
      next.writeFailed === view.writeFailed &&
      next.moveFailed === view.moveFailed &&
      JSON.stringify(next.items) === JSON.stringify(view.items);
    if (stopped || isSame) {
      return;
    }
    view = next;
    changes.emit(undefined);
  };

  /* Where a Send made now goes: the route's chat's queue, or the project's pending record. */
  const routeChat = editor.getSnapshot().context.requestedChatId;
  const outbox = (): ReturnType<OutboxPorts['chats']['earlyOutbox']> => ports.chats.earlyOutbox(projectId, routeChat);

  const read = async (): Promise<void> => {
    try {
      publish({ ...view, items: textOf(await outbox().store.read()) });
    } catch {
      /* An unreadable record is the outbox's own error to show once the chat binds; nothing here invents one. */
    }
  };
  /* A reopened tab shows what an earlier one queued. */
  void read();
  const unwatch = ports.chats.watchEarlyOutbox(outbox().path, () => {
    void (routeChat === undefined ? retryMove() : read());
  });
  /* The pending record, watched even when the route names a chat: a change to it retries the move (`retryMove`). */
  const pendingPath = ports.chats.earlyOutbox(projectId, undefined).path;
  const unwatchPending =
    pendingPath === outbox().path
      ? undefined
      : ports.chats.watchEarlyOutbox(pendingPath, () => {
          void retryMove();
        });

  /* Send: the served input's Enter, once the fold enables Send. */
  let isAttached = false;
  let element: HandOffElement | undefined;
  let isWriting = false;
  /* The person's Send: its durable write is the outcome, and the box says a failure with the text kept. */
  const write = async (input: HandOffElement, text: string): Promise<void> => {
    const box = input.closest(`[${handOffBoxAttribute}]`);
    const status = box?.querySelector(`[data-slot=${queuedSendStatusSlot}]`);
    try {
      const record = await ports.chats.queueEarlySend(projectId, routeChat, text);
      if (input.value === text) {
        input.value = '';
        /* As the recorder's own mark for an emptied input, with no input event: that would end the queued mark. */
        box?.removeAttribute(earlyTextAttribute);
        box?.querySelector(`[${handOffSendAttribute}]`)?.setAttribute('aria-disabled', 'true');
      }
      if (status) {
        status.textContent = '';
      }
      publish({ ...view, items: textOf(record), writeFailed: false });
      if (routeChat !== undefined) {
        ports.chats.refreshMessageQueue(routeChat);
      }
      /* Written after this chat's move already ran: the move runs again for it (once, under the pending lock). */
      const { focusedChatId } = editor.getSnapshot().context;
      if (routeChat === undefined && focusedChatId !== undefined) {
        void moveInto(focusedChatId);
      }
    } catch {
      if (status) {
        status.textContent = outboxWriteFailedStatus;
      }
      publish({ ...view, writeFailed: true });
    } finally {
      isWriting = false;
    }
    /* An Enter pressed while this one was written. */
    trySend();
  };
  const trySend = (): void => {
    const input = element;
    const state = input?.tauHandOff;
    if (
      stopped ||
      isWriting ||
      input === undefined ||
      state?.submitQueued !== true ||
      /* A painted draft nobody edited stays the composer's to replay against the chat's record. */
      (state.prefill !== undefined && !state.edited) ||
      !selectAdmissionOutputs(admission.getSnapshot().context).inputSendable
    ) {
      return;
    }
    state.submitQueued = false;
    input.closest(`[${handOffBoxAttribute}]`)?.removeAttribute(queuedSendAttribute);
    /* A second Send during the write: the write it waited for emptied the input, so nothing is left to send. */
    if (input.value.trim() === '') {
      return;
    }
    isWriting = true;
    void write(input, input.value);
  };
  const onKeyDown = (event: KeyboardEvent): void => {
    /* After the served recorder's own listener, which queued the submit on this Enter. */
    if (event.key === 'Enter') {
      trySend();
    }
  };
  const follow = (): void => {
    const next = isAttached ? (ports.served ?? servedInput)() : undefined;
    if (next !== element) {
      element?.removeEventListener('keydown', onKeyDown);
      element?.removeEventListener(queuedSendEventName, trySend);
      if (element?.tauHandOff !== undefined) {
        delete element.tauHandOff.unbound;
      }
      element = next;
      element?.addEventListener('keydown', onKeyDown);
      element?.addEventListener(queuedSendEventName, trySend);
      if (element?.tauHandOff !== undefined) {
        /* Its text is unbound: the composer that adopts it keeps the chat's stored draft too. */
        element.tauHandOff.unbound = true;
      }
    }
    trySend();
  };

  /* The move, on `focusedChat` alone. */
  let movedFor: ChatId | undefined;
  /* The move's outcome is the records: a failed move stays pending, shown as failed, and runs again on the next change
   * to the pending record or the next bind. */
  const moveInto = async (chatId: ChatId): Promise<void> => {
    try {
      await ports.chats.movePendingSends(projectId, chatId);
      publish({ ...view, moveFailed: false });
    } catch {
      if (movedFor === chatId) {
        movedFor = undefined;
      }
      publish({ ...view, moveFailed: true });
    }
    await read();
    void waitForTabs();
  };
  /* While the chat is bound, the pending record holding sends it may take moves them. */
  const retryMove = async (): Promise<void> => {
    if (routeChat === undefined) {
      await read();
    }
    const chatId = editor.getSnapshot().context.focusedChatId;
    if (stopped || chatId === undefined) {
      return;
    }
    let isOwed = false;
    try {
      const { items } = await ports.chats.earlyOutbox(projectId, undefined).store.read();
      isOwed = items.some((item) => item.movingTo === chatId || item.movingTo === undefined);
    } catch {
      /* Unreadable: the move would fail the same way; the next change tries again. */
    }
    if (isOwed) {
      await moveInto(chatId);
    }
  };
  /* Another open tab's sends wait for that tab; when it closes (its tab lock is released), this tab's chat takes them.
   * One wait per tab: each is a lock request, and a granted one briefly makes the gone tab read as open. */
  const waitingTabs = new Set<string>();
  const waitForTab = async (tab: string): Promise<void> => {
    waitingTabs.add(tab);
    let isGone = false;
    try {
      await ports.chats.whenSendTabGone(tab);
      isGone = true;
    } catch {
      /* No lock to wait on: the next change to the record tries again. */
    } finally {
      waitingTabs.delete(tab);
    }
    if (isGone) {
      await retryMove();
    }
  };
  const waitForTabs = async (): Promise<void> => {
    if (stopped) {
      return;
    }
    let tabs: readonly string[] = [];
    try {
      tabs = await ports.chats.pendingSendTabs(projectId);
    } catch {
      /* Unreadable: the next change to the record tries again. */
    }
    for (const tab of tabs) {
      if (!waitingTabs.has(tab)) {
        void waitForTab(tab);
      }
    }
  };
  const move = (chatId: ChatId | undefined): void => {
    if (chatId === undefined || chatId === movedFor) {
      return;
    }
    movedFor = chatId;
    void moveInto(chatId);
  };
  const editorSubscription = editor.subscribe((snapshot) => {
    move(snapshot.context.focusedChatId);
  });
  move(editor.getSnapshot().context.focusedChatId);

  /* The composer-binding deadline: from `chatsOnce` while the chat is not bound; a bind clears its failure. */
  const deadline = createActor(bindingDeadlineMachine).start();
  const deadlineSubscription = deadline.subscribe((snapshot) => {
    if (snapshot.value === 'ran') {
      admission.send({ type: 'admission.facts', facts: { bindingStalled: true } });
    }
  });
  const followFold = (): void => {
    const { context } = admission.getSnapshot();
    const { chatBound } = selectAdmissionOutputs(context);
    if (chatBound && context.bindingStalled) {
      admission.send({ type: 'admission.facts', facts: { bindingStalled: false } });
    }
    deadline.send({ type: context.chatsOnce && !chatBound && !context.bindingStalled ? 'arm' : 'disarm' });
    follow();
  };
  const foldSubscription = admission.subscribe(followFold);
  followFold();

  return {
    attach: (next) => {
      isAttached = next;
      follow();
    },
    getSnapshot: () => view,
    subscribe: (listener) => changes.subscribe(listener),
    stop: () => {
      stopped = true;
      deadlineSubscription.unsubscribe();
      deadline.stop();
      element?.removeEventListener('keydown', onKeyDown);
      element?.removeEventListener(queuedSendEventName, trySend);
      editorSubscription.unsubscribe();
      foldSubscription.unsubscribe();
      unwatch?.();
      unwatchPending?.();
    },
  };
};
