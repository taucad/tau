import { createContext, use, useEffect, useMemo, useState } from 'react';
import type { MyUIMessage } from '@taucad/chat';
import { messageRole } from '@taucad/chat/constants';
import { formatDayTime } from '@taucad/ui-core/utils/date.utils';
import { ChatTranscriptDivider } from '#components/chat/chat-transcript-divider.js';
import { useChatSelector } from '#hooks/use-chat.js';

/** A pause this long between two messages dates the later one with its own divider. Milliseconds. */
export const transcriptPauseThreshold = 60 * 60 * 1000;

/** How often an open, visible chat records that its reader is still looking. Milliseconds. */
const seenHeartbeat = 15_000;

/** The `localStorage` key holding when this device last showed a chat to its reader. */
export const chatSeenStorageKey = (chatId: string): string => `tau:chat-seen:${chatId}`;

/** When a message's work last moved: a finished turn's end, else its start. */
const activityAt = (message: MyUIMessage): number | undefined => {
  const { createdAt, endedAt } = message.metadata ?? {};
  return typeof endedAt === 'number' ? Math.max(endedAt, createdAt ?? endedAt) : createdAt;
};

const dividerCache = new WeakMap<readonly MyUIMessage[], ReadonlyMap<string, number>>();

/**
 * The messages that open with a time divider, and the moment each names: the thread's first dated message, and every
 * message written at least {@link transcriptPauseThreshold} after the one before it last moved.
 *
 * @param messages - The transcript, in order; cached per array, so a selector reading it stays cheap while a turn streams.
 * @returns Message id to its `createdAt`.
 */
export const transcriptTimeDividers = (messages: readonly MyUIMessage[]): ReadonlyMap<string, number> => {
  const cached = dividerCache.get(messages);
  if (cached !== undefined) {
    return cached;
  }
  const dividers = new Map<string, number>();
  let previous: number | undefined;
  for (const message of messages) {
    const createdAt = message.metadata?.createdAt;
    if (createdAt !== undefined && (previous === undefined || createdAt - previous >= transcriptPauseThreshold)) {
      dividers.set(message.id, createdAt);
    }
    previous = activityAt(message) ?? previous;
  }
  dividerCache.set(messages, dividers);
  return dividers;
};

/**
 * The first message that arrived after the reader last saw the chat, where the `New` divider goes. None once the
 * reader has written since: their own request says they have caught up.
 *
 * @param messages - The transcript, in order.
 * @param seenAt - When the reader last had the chat in front of them, if this device knows.
 * @returns The message's id, or `undefined` when nothing is new.
 */
export const firstUnseenMessageId = (
  messages: readonly MyUIMessage[],
  seenAt: number | undefined,
): string | undefined => {
  if (seenAt === undefined) {
    return undefined;
  }
  const isAfter = (message: MyUIMessage): boolean => (activityAt(message) ?? 0) > seenAt;
  if (messages.some((message) => message.role === messageRole.user && isAfter(message))) {
    return undefined;
  }
  return messages.find((message) => message.role !== messageRole.user && isAfter(message))?.id;
};

const readSeen = (chatId: string): number | undefined => {
  try {
    const value = Number(globalThis.localStorage.getItem(chatSeenStorageKey(chatId)));
    return Number.isFinite(value) && value > 0 ? value : undefined;
  } catch {
    return undefined;
  }
};

const writeSeen = (chatId: string, at: number): void => {
  try {
    globalThis.localStorage.setItem(chatSeenStorageKey(chatId), String(at));
  } catch {
    // Storage refused (private mode, quota): the divider is a courtesy, so the chat carries on without it.
  }
};

/**
 * Where the `New` divider goes in the open chat. While the chat is open and the page visible, this device records
 * that the reader is looking (on mount, as messages move, on a heartbeat, and as the page hides). The divider marks the
 * first message that moved after the last such record: when the chat opens, and each time the page comes back into view.
 *
 * @param chatId - The open chat.
 * @returns The first unseen message's id, or `undefined`.
 */
export function useFirstUnseenMessageId(chatId: string): string | undefined {
  const [seen, setSeen] = useState(() => ({ chatId, at: readSeen(chatId) }));
  const seenAt = seen.chatId === chatId ? seen.at : readSeen(chatId);
  if (seen.chatId !== chatId) {
    setSeen({ chatId, at: seenAt });
  }
  const messages = useChatSelector((state) => state.messages);
  const latestAt = useMemo(() => {
    let latest = 0;
    for (const message of messages) {
      latest = Math.max(latest, activityAt(message) ?? 0);
    }
    return latest;
  }, [messages]);

  useEffect(() => {
    const mark = (): void => {
      if (document.visibilityState === 'visible') {
        writeSeen(chatId, Date.now());
      }
    };
    const onVisibility = (): void => {
      if (document.visibilityState === 'visible') {
        setSeen({ chatId, at: readSeen(chatId) });
        mark();
      } else {
        writeSeen(chatId, Date.now());
      }
    };
    mark();
    const heartbeat = setInterval(mark, seenHeartbeat);
    document.addEventListener('visibilitychange', onVisibility);
    globalThis.addEventListener('pagehide', mark);
    return () => {
      mark();
      clearInterval(heartbeat);
      document.removeEventListener('visibilitychange', onVisibility);
      globalThis.removeEventListener('pagehide', mark);
    };
  }, [chatId]);

  /* A message that moves while the reader watches is seen as it moves. */
  useEffect(() => {
    if (latestAt > 0 && document.visibilityState === 'visible') {
      writeSeen(chatId, Date.now());
    }
  }, [chatId, latestAt]);

  return useMemo(() => firstUnseenMessageId(messages, seenAt), [messages, seenAt]);
}

/** The open chat's first unseen message, handed from the transcript to its rows. */
export const FirstUnseenMessageContext = createContext<string | undefined>(undefined);

/**
 * The dividers before one message: its time divider, when it opens the thread or follows a long pause, then the
 * `New` divider, when it is the first message the reader has not seen.
 *
 * @param properties - The message.
 * @returns The dividers, or nothing.
 */
export function ChatMessageDividers({ messageId }: { readonly messageId: string }): React.ReactNode {
  const time = useChatSelector((state) => transcriptTimeDividers(state.messages).get(messageId));
  const isFirstUnseen = use(FirstUnseenMessageContext) === messageId;
  return (
    <>
      {time === undefined ? null : <ChatTranscriptDivider tone='time' label={formatDayTime(time)} className='mx-4' />}
      {isFirstUnseen ? <ChatTranscriptDivider tone='new' label='New' className='mx-4' /> : null}
    </>
  );
}
