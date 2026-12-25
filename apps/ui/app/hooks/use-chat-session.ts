/**
 * Chat Session Hooks (useChatSession / useChatSessionSnapshot)
 *
 * React surface for the vanilla `ChatSessionStore`. `useChatSession(chatId,
 * projectId)` acquires the chat in a layout effect and keeps the last committed
 * acquisition through a same-project handoff. A render React throws away
 * (StrictMode, Suspense) holds no view reference (PV-S4). The store owns session
 * lifetime; React components hold view references.
 *
 * `useChatSessionSnapshot` is a thin wrapper around `useSyncExternalStore`
 * that re-renders only when the per-chatId callback fires (messages /
 * status / error change on the underlying AI SDK `Chat`). Selector results
 * are computed during render so consumers can derive any shape from the
 * live session without manual memoisation gymnastics.
 */

import type { ChatId } from '@taucad/project-core/chat-id';
import { useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { ChatKey, ChatSession, ChatSessionStore } from '#services/chat-session-store.js';
import { useChatSessionStore } from '#hooks/chat-session-store-provider.js';
import type { WorkingCopyId } from '@taucad/project-core/project-id';

/**
 * Hold a view of one chat for the lifetime of the calling component.
 *
 * @param chatId - The chat to hold; `undefined` holds none, so a caller can stay mounted before its chat is known.
 * @param projectId - The chat's own project; focus never names it (PV-S4, L3 D9).
 * @returns The committed session (previous chat during a same-project handoff), or `undefined` before acquisition.
 */
export function useChatSession(chatId: ChatId | undefined, projectId: WorkingCopyId): ChatSession | undefined {
  const store = useChatSessionStore();

  const [acquired, setAcquired] = useState<{
    readonly store: ChatSessionStore;
    readonly projectId: WorkingCopyId;
    readonly session: ChatSession;
  }>();

  const presented = useRef(acquired);
  /* A publish this hook has made and React has not rendered yet: the presented session may be stale until it does. */
  const publishing = useRef(false);
  useLayoutEffect(() => {
    presented.current = acquired;
    publishing.current = false;
    if (acquired === undefined) {
      return;
    }
    // The displayed view outlives a pending candidate, including rapid A → B → C switches.
    acquired.store.acquire(acquired.session.chatId, acquired.projectId);
    return () => {
      /* By the session's key: another working copy may hold the same chat id (audit row 22). */
      acquired.store.release(acquired.session.key);
    };
  }, [acquired]);

  useLayoutEffect(() => {
    if (chatId === undefined) {
      return;
    }
    const session = store.acquire(chatId, projectId);
    const controller = new AbortController();
    const publish = (): void => {
      if (!controller.signal.aborted) {
        publishing.current = true;
        setAcquired({ store, projectId, session });
      }
    };
    const previous = presented.current;
    /* A hand-off keeps the previous chat's live session on screen while the destination prepares. The same chat
     * acquired again, or a presented session the store no longer holds (disposed while a boundary above hid this
     * view), has nothing worth keeping: publish the live session at once. */
    const isHandOff =
      previous?.store === store &&
      previous.projectId === projectId &&
      previous.session.chatId !== chatId &&
      store.get(previous.session.key) === previous.session;
    if (isHandOff) {
      const prepare = async (): Promise<void> => {
        await store.preparePresentation(session.key, controller.signal);
        publish();
      };
      // async-iife: bootstrap -- the layout effect cannot await; cleanup aborts the pending handoff.
      void prepare();
    } else {
      // Cold/project-boundary mounting, or re-acquiring the same chat, also bootstraps descendants needed by the host.
      publish();
    }
    return () => {
      controller.abort();
      store.release(session.key);
    };
  }, [store, chatId, projectId]);

  /* Development check: once this hook's own publish has rendered, the session it serves is the one the store holds.
   * The commit that shows a hidden view again may still carry the session its hide disposed, with the live one
   * published above; no later commit may. */
  useLayoutEffect(() => {
    if (!import.meta.env.DEV || acquired === undefined || publishing.current) {
      return;
    }
    if (acquired.store.get(acquired.session.key) !== acquired.session) {
      throw new Error(`useChatSession served chat ${acquired.session.chatId}'s disposed session.`);
    }
  }, [acquired]);

  return acquired?.store === store && acquired.projectId === projectId ? acquired.session : undefined;
}

/**
 * Shallow-equal comparison used to short-circuit selector results so that
 * `useSyncExternalStore` honours its "stable snapshot" contract even when
 * the selector synthesises a fresh container object on every call.
 *
 * Without this, a selector like `(session) => ({ messages: session.messages })`
 * would return a new object per `getSnapshot` invocation, React would treat
 * that as a change, and we'd loop forever in development.
 */
function shallowEqual<T>(a: T, b: T): boolean {
  if (Object.is(a, b)) {
    return true;
  }
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') {
    return false;
  }
  const aRecord = a as Record<string, unknown>;
  const bRecord = b as Record<string, unknown>;
  const aKeys = Object.keys(aRecord);
  const bKeys = Object.keys(bRecord);
  if (aKeys.length !== bKeys.length) {
    return false;
  }
  for (const key of aKeys) {
    if (!Object.is(aRecord[key], bRecord[key])) {
      return false;
    }
  }
  return true;
}

/**
 * Subscribe to a per-chatId snapshot derived from the live `ChatSession`.
 * Re-renders when the underlying AI SDK `Chat` fires a messages / status /
 * error callback for that chatId; never wakes for unrelated chats.
 *
 * The selector receives the latest `ChatSession` (or `undefined` if the
 * chatId is not currently mounted) and returns whatever shape the consumer
 * needs. It is invoked during render, so derived state is always fresh.
 *
 * Selector results are cached and shallow-compared so consumers may
 * synthesise fresh objects in their selector — `useSyncExternalStore`
 * still sees a stable reference when no field actually changed and won't
 * thrash the render loop.
 *
 * Given a working copy's chat key it reads that copy's session, never another copy's chat of the same id; given a chat
 * id alone it reads the copy that last opened the chat.
 */
export function useChatSessionSnapshot<T>(
  chat: ChatId | ChatKey | undefined,
  selector: (session: ChatSession | undefined) => T,
): T {
  const store = useChatSessionStore();
  /* Heard by chat id, read by the copy's key when given one (project identity W8). */
  const chatId = typeof chat === 'string' ? chat : chat?.chatId;
  const cacheRef = useRef<{ readonly value: T } | undefined>(undefined);

  return useSyncExternalStore(
    (listener) =>
      chatId === undefined
        ? () => {
            // No chat: nothing to hear.
          }
        : store.subscribeChat(chatId, listener),
    () => {
      const next = selector(chat === undefined ? undefined : store.get(chat));
      const previous = cacheRef.current;
      if (previous && shallowEqual(previous.value, next)) {
        return previous.value;
      }
      cacheRef.current = { value: next };
      return next;
    },
    () => {
      const next = selector(undefined);
      const previous = cacheRef.current;
      if (previous && shallowEqual(previous.value, next)) {
        return previous.value;
      }
      cacheRef.current = { value: next };
      return next;
    },
  );
}
