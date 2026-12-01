import { useCallback, useSyncExternalStore } from 'react';
import type { ActorRefFrom } from 'xstate';
import type { draftMachine } from '@taucad/chat-ui/hooks/draft.machine';

type DraftActorRef = ActorRefFrom<typeof draftMachine>;

/** How many comment pictures each draft is waiting for, by its draft actor. */
const counts = new Map<DraftActorRef, number>();
const listeners = new Set<() => void>();

const notify = (): void => {
  for (const listener of listeners) {
    listener();
  }
};

/**
 * Marks one comment picture as being taken for a draft, until the returned call ends it. Send waits while any is in
 * flight, so a picture that lands a moment after Send is never dropped from its message.
 *
 * @param draft - The draft actor the picture is for.
 * @returns Ends the mark; calling it again does nothing.
 */
export const beginPinPicture = (draft: DraftActorRef): (() => void) => {
  counts.set(draft, (counts.get(draft) ?? 0) + 1);
  notify();
  let isEnded = false;
  return () => {
    if (isEnded) {
      return;
    }
    isEnded = true;
    const next = (counts.get(draft) ?? 1) - 1;
    if (next > 0) {
      counts.set(draft, next);
    } else {
      counts.delete(draft);
    }
    notify();
  };
};

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/**
 * Whether a comment picture is being taken for this draft.
 *
 * @param draft - The draft actor, if the composer has one.
 * @returns `true` while one is in flight.
 */
export const usePinPictureInFlight = (draft: DraftActorRef | undefined): boolean => {
  const getSnapshot = useCallback((): boolean => draft !== undefined && counts.has(draft), [draft]);
  return useSyncExternalStore(subscribe, getSnapshot, () => false);
};
