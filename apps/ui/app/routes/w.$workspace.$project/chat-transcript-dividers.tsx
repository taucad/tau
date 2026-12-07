import { createContext, use, useEffect, useMemo, useState } from 'react';
import type { MyUIMessage } from '@taucad/chat';
import { messageRole } from '@taucad/chat/constants';
import { formatDayTime } from '@taucad/ui-core/utils/date.utils';
import { ChatTranscriptDivider } from '#components/chat/chat-transcript-divider.js';
import { useChatSelector } from '#hooks/use-chat.js';

/** A pause this long between two messages dates the later one with its own divider. Milliseconds. */
export const transcriptPauseThreshold = 60 * 60 * 1000;

/** The `localStorage` key holding when this device last showed a chat to its reader. */
// oxlint-disable-next-line tau-lint/branded-id-signature -- No chat or message id kind exists yet; the UI's ids are plain strings until its branded-id migration (ID9).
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
 * The first message that arrived after the reader last saw the chat, where the `New` divider goes: one that began or
 * finished between their last look and the moment they came back. A turn they watch finish is not new to them. None once
 * the reader has written since: their own request says they have caught up.
 *
 * @param messages - The transcript, in order.
 * @param seenAt - When the reader last had the chat in front of them, if this device knows.
 * @param watchedFrom - When the reader came back to the chat; what moves after it, they watched. Defaults to never.
 * @returns The message's id, or `undefined` when nothing is new.
 */
export const firstUnseenMessageId = (
  messages: readonly MyUIMessage[],
  seenAt: number | undefined,
  watchedFrom = Number.POSITIVE_INFINITY,
): string | undefined => {
  if (seenAt === undefined) {
    return undefined;
  }
  const isAfter = (message: MyUIMessage): boolean => (activityAt(message) ?? 0) > seenAt;
  if (messages.some((message) => message.role === messageRole.user && isAfter(message))) {
    return undefined;
  }
  const isUnwatched = (at: unknown): boolean => typeof at === 'number' && at > seenAt && at <= watchedFrom;
  return messages.find(
    (message) =>
      message.role !== messageRole.user &&
      (isUnwatched(message.metadata?.createdAt) || isUnwatched(message.metadata?.endedAt)),
  )?.id;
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
 * Where the `New` divider goes in the open chat. While the chat is shown and the page visible, this device records that
 * the reader is looking (as it comes into view, as messages move, and as it leaves view or closes). The divider marks
 * the first message that moved between the last such record and the reader's return, so a turn they watch finish is
 * not marked.
 *
 * @param chatId - The open chat.
 * @param isShown - Whether the chat is on screen; a hidden lane stays mounted but records nothing.
 * @returns The first unseen message's id, or `undefined`.
 */
// oxlint-disable-next-line tau-lint/branded-id-signature -- No chat or message id kind exists yet; the UI's ids are plain strings until its branded-id migration (ID9).
export function useFirstUnseenMessageId(chatId: string, isShown = true): string | undefined {
  /* `since` is when the current look began; never while nobody looks (a hidden lane or page, or a chat just taken). */
  const [seen, setSeen] = useState(() => ({
    chatId,
    at: readSeen(chatId),
    since: isShown && document.visibilityState === 'visible' ? Date.now() : Number.POSITIVE_INFINITY,
  }));
  // Another chat: its last look now; the effect below starts the watch as it takes the new chat.
  const current = seen.chatId === chatId ? seen : { chatId, at: readSeen(chatId), since: Number.POSITIVE_INFINITY };
  if (current !== seen) {
    setSeen(current);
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
    if (!isShown) {
      return undefined;
    }
    const isWatching = (): boolean => document.visibilityState === 'visible';
    /* The reader is back: the marker counts from their last look to now. Read before the write below. */
    const watch = (): void => {
      const at = readSeen(chatId);
      const now = Date.now();
      setSeen({ chatId, at, since: now });
      writeSeen(chatId, now);
    };
    /* A look already under way (the lane mounted in view) keeps its start, so mounting renders once. */
    const resume = (): void => {
      const at = readSeen(chatId);
      const now = Date.now();
      setSeen((previous) =>
        previous.chatId === chatId && previous.since !== Number.POSITIVE_INFINITY
          ? previous
          : { chatId, at, since: now },
      );
      writeSeen(chatId, now);
    };
    const mark = (): void => {
      if (isWatching()) {
        writeSeen(chatId, Date.now());
      }
    };
    const onVisibility = (): void => {
      if (isWatching()) {
        watch();
      } else {
        writeSeen(chatId, Date.now());
      }
    };
    if (isWatching()) {
      resume();
    }
    document.addEventListener('visibilitychange', onVisibility);
    globalThis.addEventListener('pagehide', mark);
    return () => {
      mark();
      setSeen((previous) => ({ ...previous, since: Number.POSITIVE_INFINITY }));
      document.removeEventListener('visibilitychange', onVisibility);
      globalThis.removeEventListener('pagehide', mark);
    };
  }, [chatId, isShown]);

  /* A message that moves while the reader watches is seen as it moves. */
  useEffect(() => {
    if (isShown && latestAt > 0 && document.visibilityState === 'visible') {
      writeSeen(chatId, Date.now());
    }
  }, [chatId, isShown, latestAt]);

  return useMemo(
    () => firstUnseenMessageId(messages, current.at, current.since),
    [messages, current.at, current.since],
  );
}

/** The open chat's first unseen message, handed from the transcript to its rows. */
export const FirstUnseenMessageContext = createContext<string | undefined>(undefined);

/**
 * The divider before one message: `New` when it is the first message the reader has not seen, else its time divider
 * when it opens the thread or follows a long pause. Where both apply, `New` alone stands: one divider, never two stacked.
 *
 * @param properties - The message.
 * @returns The divider, or nothing.
 */
// oxlint-disable-next-line tau-lint/branded-id-signature -- No chat or message id kind exists yet; the UI's ids are plain strings until its branded-id migration (ID9).
export function ChatMessageDividers({ messageId }: { readonly messageId: string }): React.ReactNode {
  const time = useChatSelector((state) => transcriptTimeDividers(state.messages).get(messageId));
  if (use(FirstUnseenMessageContext) === messageId) {
    return <ChatTranscriptDivider tone='new' label='New' className='mx-4' />;
  }
  return time === undefined ? null : <ChatTranscriptDivider tone='time' label={formatDayTime(time)} className='mx-4' />;
}
