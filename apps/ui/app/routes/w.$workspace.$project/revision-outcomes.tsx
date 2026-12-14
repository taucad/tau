import { hostChatIdOf } from '#services/agent-chat-id.js';
import type { ChatId } from '@taucad/project-core/chat-id';
import { useEffect, useRef, useSyncExternalStore } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Topic } from '@taucad/events';
import { toast } from '@taucad/ui/components/sonner';
import { useProject } from '#hooks/use-project.js';
import { useProjectWorkspace } from '#routes/w.$workspace.$project/project-workspace-context.js';
import { useRevisionClient } from '#hooks/use-revision-status.js';
import { useOptionalChatSessionStore } from '#hooks/chat-session-store-provider.js';
import { turnSupersededCode, turnWithdrawnCode } from '@taucad/agent-host';
import { describeRevisionFailure } from '@taucad/ui-core/lib/revision-failure-copy';
import type { WorkerRevisionEvent } from '@taucad/revisions-ui/types/revision-worker-protocol';

/**
 * A turn that ended without recording a revision, as a surface reads it.
 *
 * It carries the refusal's `code` and not the machine's `reason`: the sentences
 * `turn.machine` authors are diagnostics — two of them name a checkout, which
 * is Rule 1's first banned word — so the notice holds the category and every
 * surface phrases it through `describeRevisionFailure` (P4, W4 §D).
 *
 * @public
 */
export type TurnOutcomeNotice = Readonly<{
  projectId: string;
  kind: 'conflicted' | 'failed';
  turnId: string;
  /* The chat as the revision engine names it (its record's id): a notice for a chat the kind refuses is still shown. */
  chatId: string;
  code: string | undefined;
}>;

const topic = new Topic<void>({ name: 'revision-turn-outcomes' });
const outcomes = new Map<string, TurnOutcomeNotice[]>();
const noOutcomes: readonly TurnOutcomeNotice[] = Object.freeze([]);

/** Forget the notice a surface has acted on. @public */
export const clearTurnOutcome = (projectId: string, turnId?: string): void => {
  outcomes.set(
    projectId,
    turnId === undefined ? [] : (outcomes.get(projectId) ?? []).filter((notice) => notice.turnId !== turnId),
  );
  topic.emit();
};

/**
 * The turns that ended without a revision for one project.
 *
 * A module store rather than component state: the toast and the pane's
 * attention line are two surfaces for one fact, and two subscriptions to the
 * port would mean two toasts for one failure.
 *
 * @returns The notice, until a surface clears it.
 * @public
 */
export const useTurnOutcomes = (projectId: string): readonly TurnOutcomeNotice[] =>
  useSyncExternalStore(
    (listener) => topic.subscribe(listener),
    () => outcomes.get(projectId) ?? noOutcomes,
    () => noOutcomes,
  );

/**
 * Whether a turn ended the ordinary way a person ends one: let go before it recorded anything (`TURN_RELEASED`)
 * because the person stopped it (`USER_STOPPED`), took the request back (`TURN_WITHDRAWN`) or handed it to their next
 * message with Send now (`TURN_SUPERSEDED`), with no change recorded
 * to the project. The person saw that outcome happen, so nothing more is said. A release this page cannot place, or
 * one after a recorded change, still says so.
 *
 * @param event - The revision event.
 * @param stoppedByPerson - Whether the chat's log shows the person stopped that run and it recorded no change; `false`
 *   when this page does not know.
 * @returns `true` when the release is silent.
 */
export const isOrdinaryRelease = (
  event: WorkerRevisionEvent,
  stoppedByPerson: (chatId: ChatId, runId: string) => boolean,
): boolean => {
  if (event.type !== 'turn.failed' || event.code !== 'TURN_RELEASED') {
    return false;
  }
  /* A chat the kind refuses has no log this page folds, so whether the person stopped it is not known here. */
  const chatId = hostChatIdOf(event.chatId);
  return chatId !== undefined && stoppedByPerson(chatId, event.runId);
};

const noticeOf = (projectId: string, event: WorkerRevisionEvent): TurnOutcomeNotice | undefined => {
  if (event.type === 'turn.finalized' || event.type === 'chats.projected' || event.type === 'checkout.changed') {
    return undefined;
  }
  return {
    projectId,
    kind: event.type === 'turn.conflicted' ? 'conflicted' : 'failed',
    turnId: event.turnId,
    chatId: event.chatId,
    code: event.type === 'turn.failed' ? event.code : undefined,
  };
};

/** How long a release waits for its run's ending row before it is judged without it. Milliseconds. */
const releaseSettle = 5000;

type RunLog = Readonly<{
  getProjection: (
    chatId: ChatId,
  ) => { ledger: { runs: Record<string, { lifecycle?: string } | undefined> } } | undefined;
  subscribeProjection: (chatId: ChatId, listener: () => void) => () => void;
}>;

/**
 * Settle once this page's log shows the run ended, or the bound has passed.
 *
 * @param wait - What to wait for.
 * @param wait.log - The chat logs this page folds.
 * @param wait.chatId - The chat.
 * @param wait.runId - The run.
 * @param wait.bound - The longest wait. Milliseconds.
 * @returns A promise that settles either way.
 */
const whenRunEnds = async ({
  log,
  chatId,
  runId,
  bound,
}: Readonly<{ log: RunLog; chatId: ChatId; runId: string; bound: number }>): Promise<void> =>
  new Promise((resolve) => {
    const ended = (): boolean => {
      const lifecycle = log.getProjection(chatId)?.ledger.runs[runId]?.lifecycle;
      return lifecycle === 'completed' || lifecycle === 'failed' || lifecycle === 'cancelled';
    };
    if (ended()) {
      resolve();
      return;
    }
    const finish = (): void => {
      clearTimeout(timer);
      unsubscribe();
      resolve();
    };
    const timer = setTimeout(finish, bound);
    const unsubscribe = log.subscribeProjection(chatId, () => {
      if (ended()) {
        finish();
      }
    });
  });

/**
 * The two outcomes that are not a settlement, given a surface (W5 review R5).
 *
 * `turn.conflicted` and `turn.failed` are published by every host in the same
 * schema as `turn.finalized` (S9, A4) and were read by nothing: a turn that
 * recorded no revision was silent on both hosts, which is exactly what "no
 * outcome is silent" forbids. This is the one place they are heard — a notice
 * a person sees now, and a line the Revisions pane keeps until it is read.
 *
 * Mounted once per project route, beside the restore dialog.
 *
 * @returns Nothing; it only listens.
 */
export function RevisionOutcomes(): undefined {
  const client = useRevisionClient();
  const { routeKey } = useProject();
  const queryClient = useQueryClient();
  const sessions = useOptionalChatSessionStore();
  const workspace = useProjectWorkspace({ enableNoContext: true });
  const openHistory = (): void => {
    workspace?.openPanel('revisions');
  };
  const openHistoryRef = useRef(openHistory);
  useEffect(() => {
    openHistoryRef.current = openHistory;
  });
  useEffect(() => {
    if (client === undefined) {
      return undefined;
    }
    let disposed = false;
    const report = (event: WorkerRevisionEvent): void => {
      const notice = noticeOf(routeKey, event);
      if (notice === undefined) {
        return;
      }
      const current = outcomes.get(routeKey) ?? [];
      outcomes.set(routeKey, [...current.filter((entry) => entry.turnId !== notice.turnId), notice]);
      topic.emit();
      if (notice.kind === 'conflicted') {
        toast.error('Needs your decision', {
          description: 'Both branches changed the same files.',
          action: {
            label: 'Resolve',
            onClick: () => {
              openHistoryRef.current();
            },
          },
        });
        return;
      }
      /* The diagnostic goes where someone can act on it, which is not a toast
       * (E5); the code becomes the words. */
      if (event.type === 'turn.failed') {
        console.error('[revisions]', 'turn', event.code, event.reason);
      }
      const copy = describeRevisionFailure('turn', notice.code);
      toast.error(copy.title, { description: copy.description });
    };
    const stoppedByPerson = (chatId: ChatId, runId: string): boolean => {
      const run = sessions?.getProjection(chatId)?.ledger.runs[runId];
      const code = run?.failure?.code;
      return (
        run?.lifecycle === 'cancelled' &&
        (code === 'USER_STOPPED' || code === turnWithdrawnCode || code === turnSupersededCode) &&
        Object.keys(run.changes ?? {}).length === 0
      );
    };
    const judgeRelease = async (event: Extract<WorkerRevisionEvent, { type: 'turn.failed' }>): Promise<void> => {
      const chatId = hostChatIdOf(event.chatId);
      if (sessions !== undefined && chatId !== undefined) {
        await whenRunEnds({ log: sessions, chatId, runId: event.runId, bound: releaseSettle });
      }
      if (!disposed && !isOrdinaryRelease(event, stoppedByPerson)) {
        report(event);
      }
    };
    const unsubscribe = client.subscribeEvents((event) => {
      if (event.type === 'chats.projected') {
        /*
         * Keyed by this copy's route key, never by the project id the event names: the client is this route's own,
         * and a minted copy's key is not its project id (two copies of one project share it).
         */
        void queryClient.invalidateQueries({ queryKey: ['chats', routeKey] });
        void queryClient.invalidateQueries({ queryKey: ['all-chats'] });
        for (const chatId of event.chatIds) {
          void queryClient.invalidateQueries({ queryKey: ['chat', chatId] });
        }
        return;
      }
      if (event.type === 'turn.failed' && event.code === 'TURN_RELEASED' && sessions !== undefined) {
        /* A turn let go at the stop bound is released before its run's ending row is written, and the two reach this
         * page on separate channels: decide once this page's log has the run's end, or the bound has passed. */
        void judgeRelease(event);
        return;
      }
      report(event);
    });
    return () => {
      disposed = true;
      unsubscribe();
    };
  }, [client, routeKey, queryClient, sessions]);

  return undefined;
}
