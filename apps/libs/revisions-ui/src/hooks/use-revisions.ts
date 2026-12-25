/**
 * Every revision surface's one reader: the host-attested graph (S10, A4, I3).
 *
 * `Rev N` is the first-parent ordinal on the selected branch, "Current" is the
 * selected checkout's head, and dirty is the checkout machine's own state —
 * all derived at read time from the graph and the projection, never stored and
 * never counted over chat membership. Deleting a chat therefore renumbers
 * nothing, because no number was ever a position in a transcript.
 *
 * History holds a page, not the whole line (B4): the first read is
 * {@link revisionPageSize} rows and *Show more* reads the next page. A turn's
 * card is looked up by the revision its settlement names — the `turn.finalized`
 * record in the chat's own durable log, replayed on open — so a turn recorded
 * five hundred revisions ago keeps its `Rev N` without the page holding it, and
 * a turn a *remote* host placed, whose graph this page cannot read, keeps the
 * settlement's own card. One schema, two transports.
 *
 * What only the app can reach is handed in as {@link RevisionHistoryServices}
 * and bound once by the app: the open project, its revision client and
 * projection, the chat session store whose settlements name each turn's
 * revision, who made an entry ({@link RevisionAuthorship}), and Tau Cloud's push
 * records ({@link RevisionPushRecords}). Each is read when it is used.
 */

import type { TurnId } from '@taucad/project-core/chat-history-id';
import type { ChatId } from '@taucad/project-core/chat-id';
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { keepPreviousData, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import type { QueryClient } from '@tanstack/react-query';
import type { ChatLedger } from '@taucad/agent-host';
import type {
  RevisionDiffEntry,
  RevisionLine,
  RevisionRow,
  RevisionStatusProjection,
  StartReading,
} from '@taucad/revisions';
import type { RevisionFileComparison } from '@taucad/revisions/algorithms';
import type { ProjectId, WorkingCopyId } from '@taucad/project-core/project-id';
import { entryTitleOf } from '#lib/revision-entry-title.js';
import type { RevisionClient } from '#types/revision-client.types.js';
import type { RevisionId } from '@taucad/project-core/revision-id';
import type { TreeId } from '@taucad/project-core/checkout-id';
import { revisionIdSchema } from '@taucad/project-core/revision-id';
import { treeIdSchema } from '@taucad/project-core/checkout-id';
import type { UserId } from '@taucad/types/user-id';

/** One revision, as every card and history row reads it. @public */
export type RevisionCard = {
  readonly revisionId: RevisionId;
  /**
   * First-parent ordinal on the selected branch.
   *
   * `undefined` for a revision this page's graph does not name on that line: a
   * revision merged in from another branch, or a turn a remote host recorded.
   */
  readonly n: number | undefined;
  /** Milliseconds since the Unix epoch. */
  readonly createdAt: number;
  readonly summary: string;
  /** Who made it, as {@link RevisionAuthorship} answers: the who line, empty when the row shows none. */
  readonly actor: string;
  /** The signed-in account made it, whether or not the row shows a who line (Q2). */
  readonly isYours?: true;
  /** Object id of the tree it carries; absent on a remote settlement's card. */
  readonly treeId?: TreeId;
  /** The turn this revision recorded, when a turn did. */
  readonly turnId: TurnId | undefined;
  readonly conflicted: boolean;
  readonly tags?: readonly string[];
  /** The versions naming it with their project-wide numbers, lowest first (B6); absent on an entry no version names. */
  readonly versions?: RevisionRow['versions'];
  /** What asked for it, as the trailer's `capture` names it; absent on a commit Tau did not record. */
  readonly capture: RevisionRow['capture'];
  /** The trailer Tau recorded, shown only behind Tau's debug setting (B5); absent on a commit Tau did not record. */
  readonly trailer?: string;
  /**
   * The revision a restore brought back (D1): present only on the row a restore
   * minted, which is how History names a *Restored* row (A9).
   */
  readonly restoredFrom?: RevisionId;
  /** A turn's base cut, the person's own edits saved before the agent started (A5): it reads and folds as an autosave. */
  readonly turnCut?: RevisionRow['turnCut'];
  /** The revision this one follows, its first parent by id; absent on a branch's first revision. */
  readonly parent?: RevisionId;
  /** A merge's other parents, the sides it brought in, by id; absent on an ordinary revision. */
  readonly otherParents?: readonly RevisionId[];
  /** An automatic entry that changed only Tau's own setup files (A4): one compact line in History. */
  readonly isSetup?: true;
  /** How this entry reads as the Start version, V1, when it is one (A6). */
  readonly start?: StartReading;
  /**
   * Paths the settling host attested, for a card whose revision is not in this
   * page's graph. Otherwise the diff is asked of the graph on demand.
   */
  readonly changedPaths?: readonly string[];
};

/** What every revision surface reads. @public */
export type RevisionsView = {
  /** The loaded part of the selected branch's history, newest first. */
  readonly revisions: readonly RevisionCard[];
  /** Older revisions exist below the loaded ones (B4). */
  readonly hasOlder: boolean;
  /** Read the next page of older revisions onto `revisions`. */
  readonly loadOlder: () => Promise<void>;
  /**
   * Cards by the turn they recorded, from the loaded page and this tab's
   * settlements. A chat turn reads {@link useTurnRevision}, which also finds
   * a turn older than the page.
   */
  readonly byTurnId: ReadonlyMap<string, RevisionCard>;
  /** The revision the selected checkout reflects — the one that reads "Current". */
  readonly headRevisionId: RevisionId | undefined;
  /** The line the checkout is on; `unknown` until the projection arrives (D3). */
  readonly line: RevisionLine;
  /** The checkout has been written to since its head (A19). */
  readonly isDirty: boolean;
  readonly isLoading: boolean;
  /** Read the history again now, cancelling a first read still in flight (a Retry at a slow wait). */
  readonly retry?: () => void;
  readonly branchFacts?: ReadonlyMap<
    string,
    Readonly<{ revisionNumber: number | undefined; ahead: number; behind: number }>
  >;
};

/**
 * Whether revisions older than the loaded ones exist. The port's order puts
 * parents after children, so the oldest loaded row names a parent only while
 * something older is unread.
 *
 * @param log - The loaded rows and how many were asked for.
 * @returns Whether Show more has a page to read.
 */
const hasOlderThan = (log: HeadLog | undefined): boolean => {
  const oldest = log?.rows.at(-1);
  return (
    log !== undefined &&
    log.rows.length >= log.wanted &&
    (oldest?.parent !== undefined || oldest?.otherParents !== undefined)
  );
};

/** History's first read, and each *Show more* after it (B4, E6). @public */
export const revisionPageSize = 50;

const unknownLine: RevisionLine = { kind: 'unknown' };

const noOlder = async (): Promise<void> => undefined;

const emptyView: RevisionsView = {
  revisions: [],
  hasOlder: false,
  loadOlder: noOlder,
  byTurnId: new Map(),
  headRevisionId: undefined,
  line: unknownLine,
  isDirty: false,
  isLoading: false,
  branchFacts: new Map(),
};

/* An unknown line is a history still on its way, never an empty one (I6, D3). */
const loadingView: RevisionsView = { ...emptyView, isLoading: true };

/** One branch's loaded rows, the head they were read at, and how many rows the reader asked for. */
type HeadLog = Readonly<{
  head: string | undefined;
  rows: readonly RevisionRow[];
  wanted: number;
  /** The store did not hold `head` yet: its log was read without it. */
  unheld?: true;
}>;

const headLog = (head: string | undefined, rows: readonly RevisionRow[], wanted: number): HeadLog =>
  head !== undefined && rows[0]?.revisionId !== head ? { head, rows, wanted, unheld: true } : { head, rows, wanted };

/**
 * Who made each entry, for one project as the signed-in account reads it.
 *
 * The app binds its who-resolver here; a new value is a relabelling, so it
 * changes identity only when the answer can (a sign-in, the debug setting, a
 * push or row that arrives).
 *
 * @public
 */
export type RevisionAuthorship = Readonly<{
  /** The account signed in on this device, or `undefined` signed out: push records are read only for an account. */
  accountId: UserId | undefined;
  /** The who line a row shows, empty when it shows none, and whether the entry is the signed-in account's own. */
  whoOf: (row: RevisionRow) => Readonly<{ line: string; isYou: boolean }>;
}>;

/** A commit and the parents it names, as a held row gives them. @public */
export type HeldRevision = Readonly<{ revisionId: RevisionId; parents: readonly RevisionId[] }>;

/**
 * Tau Cloud's push records, which name the account that backed each entry up (A3).
 *
 * @public
 */
export type RevisionPushRecords = Readonly<{
  /** Remember rows the page has read, so their entries can be joined to a push. Idempotent. */
  holdRevisionGraph: (routeKey: string, rows: readonly HeldRevision[]) => void;
  /** Read the records that follow the ones held, at one of the page's refresh points; the read names the cloud project. */
  refreshPushRecords: (
    input: Readonly<{ routeKey: string; cloudProjectId: ProjectId; accountId: UserId; token: string | undefined }>,
  ) => void;
}>;

/**
 * The chat session store, as far as a turn's settlement is read from it: each
 * observed chat's projection and the ledger that holds its `turn.finalized`
 * records.
 *
 * @public
 */
export type RevisionSettlementStore = Readonly<{
  observedChatIdsOf: (projectId: WorkingCopyId) => readonly ChatId[];
  subscribeMembership: (listener: () => void) => () => void;
  subscribeProjection: (chatId: ChatId, listener: () => void) => () => void;
  getProjection: (
    chatId: ChatId,
  ) => Readonly<{ ledger: ChatLedger; remote?: Readonly<{ digest: string }> }> | undefined;
}>;

/**
 * What the revision history hooks read that only the app can reach. The hooks
 * among them are called as hooks, in the same order on every render.
 *
 * @public
 */
export type RevisionHistoryServices = Readonly<{
  /** The open project's route key, which keys every store here. */
  useProjectId: () => WorkingCopyId;
  /** The Tau Cloud project the open copy holds, or `undefined` while it is not known: nothing is read from the cloud. */
  useCloudProjectId: () => ProjectId | undefined;
  /** This project's revision client, or `undefined` before the worker is connected. */
  useRevisionClient: () => RevisionClient | undefined;
  /** The current project's revision projection, or `undefined` before its root has answered. */
  useRevisionStatus: () => RevisionStatusProjection | undefined;
  /** The page's chat session store. */
  useSettlementStore: () => RevisionSettlementStore;
  /** Who made each entry, subscribed: a sign-in mid-session relabels every card. */
  useRevisionAuthorship: (projectId: WorkingCopyId) => RevisionAuthorship;
  pushRecords: RevisionPushRecords;
}>;

const cardOf = (row: RevisionRow, authorship: RevisionAuthorship): RevisionCard => {
  const { line, isYou } = authorship.whoOf(row);
  return {
    revisionId: row.revisionId,
    n: row.revisionNumber,
    createdAt: row.createdAt,
    summary: entryTitleOf(row.summary),
    actor: line,
    ...(isYou ? { isYours: true } : {}),
    treeId: row.treeId,
    turnId: row.turnId,
    conflicted: row.conflicted,
    tags: row.tags,
    ...(row.versions === undefined || row.versions.length === 0 ? {} : { versions: row.versions }),
    capture: row.capture,
    ...(row.trailer === undefined ? {} : { trailer: row.trailer }),
    ...(row.turnCut === undefined ? {} : { turnCut: row.turnCut }),
    ...(row.restoredFrom === undefined ? {} : { restoredFrom: row.restoredFrom }),
    ...(row.parent === undefined ? {} : { parent: row.parent }),
    ...(row.otherParents === undefined ? {} : { otherParents: row.otherParents }),
    ...(row.isSetup === true ? { isSetup: true } : {}),
    ...(row.start === undefined ? {} : { start: row.start }),
  };
};

/**
 * Attach one card to the turn it recorded, keeping the turn's own save.
 *
 * A turn can hold *two* rows, and only one of them is its save.
 * `turn.machine`'s `basing` mints the pre-turn tree under this turn's own id
 * (D17), so a turn that started dirty — which the first turn of a new project
 * always does, its scaffold still uncommitted — is named by both that base
 * mint and its own later cut. Plain last-write-wins over a newest-first log
 * handed every surface the base: `Rev 1 saved` for a turn still working,
 * pointing at the scaffold.
 *
 * The settlement names the row the host actually recorded for the turn, so it
 * decides. With no settlement in this tab, the turn's save is the newer row,
 * because its base can only precede it.
 *
 * @param byTurnId - The map being built.
 * @param settledIds - Revision ids the host attested, by turn.
 * @param card - The card to attach.
 */
const attachTurnCard = (
  byTurnId: Map<string, RevisionCard>,
  settledIds: ReadonlyMap<string, string>,
  card: RevisionCard,
): void => {
  if (card.turnId === undefined) {
    return;
  }
  const held = byTurnId.get(card.turnId);
  if (held === undefined) {
    byTurnId.set(card.turnId, card);
    return;
  }
  const settledId = settledIds.get(card.turnId);
  if (settledId === undefined ? card.createdAt > held.createdAt : card.revisionId === settledId) {
    byTurnId.set(card.turnId, card);
  }
};

/** Host-attested settlements selected directly from every observed chat's projection. */
type FinalizedRevision = Readonly<{ branch: string | undefined; card: RevisionCard }>;

/**
 * Rows for revisions a surface names by id, read one by one (B4).
 *
 * A revision is immutable and so is its first-parent ordinal, so each answer
 * is cached for the session. `Rev N` is the ordinal on the revision's own line,
 * which is its line's number whenever it lies on that line.
 *
 * @param client - The page's revision client.
 * @param projectId - The project the ids belong to.
 * @param ids - The revisions to read.
 * @returns Each row found, by id; a revision this graph does not hold is absent.
 */
const useRevisionRows = (
  client: RevisionClient | undefined,
  projectId: string,
  ids: readonly string[],
): ReadonlyMap<string, RevisionRow> => {
  /* An array, not a Map: `combine`'s structural sharing keeps it the same reference until a row arrives (rule 20's log cost). */
  const rows = useQueries({
    queries: ids.map((id) => ({
      queryKey: ['revision-row', projectId, id],
      enabled: client !== undefined,
      /* The one-row log itself: empty for a revision this graph does not hold. */
      queryFn: async (): Promise<readonly RevisionRow[]> => client?.log({ from: id, limit: 1 }) ?? [],
      staleTime: Number.POSITIVE_INFINITY,
    })),
    combine: (results) => results.flatMap((result) => result.data ?? []),
  });
  return useMemo(() => new Map(rows.map((row) => [row.revisionId, row] as const)), [rows]);
};

/** Every branch's history as History's lanes read it (D2). @public */
export type RevisionGraphView = Readonly<{
  /** Every branch read, `main` first, with its head. */
  branches: ReadonlyArray<Readonly<{ name: string; head: string }>>;
  /** Newest first across every branch, in the port's order; unnumbered. */
  revisions: readonly RevisionCard[];
  /** The line each entry is drawn on: a branch's name, or a nameless side's key. */
  lineOf: ReadonlyMap<string, string>;
  /** Older entries exist below the loaded ones. */
  hasOlder: boolean;
  /** Read the next page under the loaded rows. */
  loadOlder: () => Promise<void>;
}>;

/** Invalidate only the live query owned by this mounted comparison. */
function useCheckoutComparisonRefresh(
  client: RevisionClient | undefined,
  input: Readonly<{ checkoutId: string | undefined; queryKey: readonly unknown[]; enabled: boolean }>,
): void {
  const { checkoutId, queryKey, enabled } = input;
  const queryClient = useQueryClient();
  useEffect(() => {
    if (!enabled) {
      return;
    }
    return client?.subscribeEvents((event) => {
      if (event.type === 'checkout.changed' && event.checkoutId === checkoutId) {
        // Reset cancels even an initial pending read before requesting the new checkout.
        void queryClient.resetQueries({ queryKey, exact: true });
      }
    });
  }, [client, checkoutId, queryClient, queryKey, enabled]);
}

/**
 * Read one query again, now. A plain `refetch` joins a first read that is still pending, because a query with no data
 * is never cancelled for a refetch, so a Retry at a slow wait's mark would ask nothing new; cancelling the read in
 * flight first makes the Retry a new read.
 *
 * @param queryClient - The client that holds the query.
 * @param queryKey - The query's exact key.
 * @param refetch - The query's own refetch.
 */
async function retryRead(
  queryClient: QueryClient,
  queryKey: readonly unknown[],
  refetch: () => Promise<unknown>,
): Promise<void> {
  await queryClient.cancelQueries({ queryKey, exact: true });
  await refetch();
}

/** Live paths since a revision, loading state, and retryable read failure. @public */
export type RevisionChangesSince = Readonly<{
  changes: readonly RevisionDiffEntry[];
  isLoaded: boolean;
  error: string | undefined;
  retry: () => void;
}>;

/** Both sides of one file's comparison, empty until the first answer. @public */
export type RevisionFileComparisonView = Readonly<{
  original: string;
  modified: string;
  comparison: RevisionFileComparison | undefined;
  isLoading: boolean;
  isLoaded: boolean;
  error: string | undefined;
  retry: () => void;
}>;

/**
 * Every revision surface's hooks over one app's services.
 *
 * @public
 */
export type RevisionHistoryHooks = Readonly<{
  /** The selected branch's history and where the checkout sits on it. */
  useRevisions: () => RevisionsView;
  /** Every branch's history in one walk, for History's lanes (D2); `undefined` with one branch. */
  useRevisionGraph: () => RevisionGraphView | undefined;
  /** Cards for revisions a surface names by id, wherever they sit in the history (B4). */
  useRevisionCards: (ids: readonly string[]) => ReadonlyMap<string, RevisionCard>;
  /** The revisions among `ids` that belong to the selected line's history (B4). */
  useRevisionsOnLine: (ids: readonly string[]) => readonly RevisionCard[];
  /** The cards, plus each restore target among them they do not hold (B4). */
  useWithRestoreTargets: (cards: readonly RevisionCard[]) => readonly RevisionCard[];
  /** The revision one chat turn saved, found by the revision its settlement names. */
  useTurnRevision: (turnId: TurnId) => RevisionCard | undefined;
  /** Which paths one revision changed, against its own first parent. */
  useRevisionChanges: (card: RevisionCard | undefined) => readonly RevisionDiffEntry[];
  /** Paths that differ between a revision and the selected live checkout. */
  useRevisionChangesSince: (card: RevisionCard | undefined) => RevisionChangesSince;
  /** One file's text on both sides of a revision, for *Compare* (S38, A27). */
  useRevisionFileComparison: (
    revisionId: RevisionId | undefined,
    path: string | undefined,
    against?: 'checkout',
  ) => RevisionFileComparisonView;
}>;

/**
 * Build every revision surface's hooks over the app's services.
 *
 * @param services - What only the app can reach, each read when it is used.
 * @returns The hooks; the app binds them once, at module level.
 * @public
 */
export const createRevisionHistoryHooks = (services: RevisionHistoryServices): RevisionHistoryHooks => {
  /**
   * Hand the rows a surface read to the push join, so the who-resolver can
   * name the account that backed each one up (A3).
   *
   * @param projectId - The project the rows belong to.
   * @param rows - The rows read, as a list or by id; each one's parents are every parent it names.
   */
  const useHeldGraph = (
    projectId: string,
    rows: Readonly<{ values: () => Iterable<RevisionRow> }> | undefined,
  ): void => {
    useEffect(() => {
      if (rows === undefined) {
        return;
      }
      services.pushRecords.holdRevisionGraph(
        projectId,
        [...rows.values()].map((row) => ({
          revisionId: row.revisionId,
          parents: [...(row.parent === undefined ? [] : [row.parent]), ...(row.otherParents ?? [])],
        })),
      );
    }, [projectId, rows]);
  };

  /**
   * Read Tau Cloud's push records at the page's own refresh points (A3): when
   * a connected Tau Cloud project opens signed in, and each time its backup
   * settles on a new head. A local-only or GitHub-backed project, or a
   * signed-out page, reads nothing. Each read asks only for what follows the
   * records held (`after=`).
   *
   * @param input - The project, the signed-in account and the status that names the refresh points.
   */
  const usePushRecordRefresh = (
    input: Readonly<{
      projectId: string;
      cloudProjectId: ProjectId | undefined;
      accountId: UserId | undefined;
      status: RevisionStatusProjection | undefined;
    }>,
  ): void => {
    const { projectId, cloudProjectId, accountId, status } = input;
    const isTauCloud = status?.remote.kind === 'tau' && status.remote.phase === 'connected';
    const backedUpAt = status?.sync.state === 'backedUp' ? `backedUp:${status.headRevisionId ?? ''}` : undefined;
    useEffect(() => {
      /* A copy whose cloud project is not known yet reads nothing; it reads once the project resolves (D3). */
      if (isTauCloud && accountId !== undefined && cloudProjectId !== undefined) {
        services.pushRecords.refreshPushRecords({ routeKey: projectId, cloudProjectId, accountId, token: backedUpAt });
      }
    }, [accountId, backedUpAt, cloudProjectId, isTauCloud, projectId]);
  };

  const useHostFinalizedTurns = (projectId: WorkingCopyId): readonly FinalizedRevision[] => {
    const store = services.useSettlementStore();
    const subscribe = useCallback(
      (listener: () => void) => {
        let chatSubscriptions: Array<() => void> = [];
        const bind = (notify = true): void => {
          for (const unsubscribe of chatSubscriptions) {
            unsubscribe();
          }
          chatSubscriptions = store
            .observedChatIdsOf(projectId)
            .map((chatId) => store.subscribeProjection(chatId, listener));
          if (notify) {
            listener();
          }
        };
        const unsubscribeMembership = store.subscribeMembership(() => {
          bind();
        });
        bind(false);
        return () => {
          unsubscribeMembership();
          for (const unsubscribe of chatSubscriptions) {
            unsubscribe();
          }
        };
      },
      [projectId, store],
    );
    const snapshot = useCallback(
      () =>
        store
          .observedChatIdsOf(projectId)
          .map((chatId) => {
            const projection = store.getProjection(chatId);
            return `${chatId}:${projection?.ledger.position.cursor ?? 0}:${projection?.remote?.digest ?? ''}`;
          })
          .join('|'),
      [projectId, store],
    );
    const version = useSyncExternalStore(subscribe, snapshot, () => '');
    return useMemo(
      () =>
        version === ''
          ? []
          : store.observedChatIdsOf(projectId).flatMap((chatId): FinalizedRevision[] => {
              const projection = store.getProjection(chatId);
              if (projection === undefined) {
                return [];
              }
              return Object.values(projection.ledger.runs).flatMap((run) =>
                run.settlements.flatMap(({ event }): FinalizedRevision[] => {
                  /* A stored settlement whose revision id does not parse sets aside that row only (ID3). */
                  const revision =
                    event.type === 'turn.finalized' && event.revisionId !== undefined
                      ? revisionIdSchema.safeParse(event.revisionId).data
                      : undefined;
                  const tree =
                    event.type === 'turn.finalized' && event.treeId !== undefined
                      ? treeIdSchema.safeParse(event.treeId).data
                      : undefined;
                  return event.type === 'turn.finalized' && revision !== undefined
                    ? [
                        {
                          branch: event.branch,
                          card: {
                            revisionId: revision,
                            n: undefined,
                            createdAt: 0,
                            summary: '',
                            actor: '',
                            turnId: event.turnId,
                            conflicted: false,
                            tags: [],
                            capture: 'turn',
                            changedPaths: event.changedPaths,
                            ...(tree === undefined ? {} : { treeId: tree }),
                          },
                        },
                      ]
                    : [];
                }),
              );
            }),
      [projectId, store, version],
    );
  };

  /**
   * The selected branch's history and where the checkout sits on it.
   *
   * The log follows the projection's head, which is what a settled turn, a save,
   * a restore and a switch all move — so no surface has to be told that the graph
   * changed. The query is keyed by the branch alone and remembers the head it was
   * read at (D3), and no head — earlier or later — is ever answered from a log
   * read at another. A head that moved by one ordinary revision on top of the
   * one the log was read at is *appended* from a one-row read (E6); anything
   * else — a restore, a merge, a switch, two mints at once — re-reads as many
   * rows as were loaded, with the rows still on screen.
   *
   * The first read is one page (B4); every other branch costs one row and one
   * `divergence` count, never its whole history.
   *
   * @returns The view every revision surface reads.
   */
  function useRevisions(): RevisionsView {
    const projectId = services.useProjectId();
    const cloudProjectId = services.useCloudProjectId();
    const client = services.useRevisionClient();
    const status = services.useRevisionStatus();
    const line = status?.line ?? unknownLine;
    /* The only kind with a history to read: `unborn` has no revision yet. */
    const branch = line.kind === 'branch' ? line.name : undefined;
    const headRevisionId = status?.headRevisionId;
    /* Subscribed, not read once: a sign-in mid-session relabels every card. */
    const who = services.useRevisionAuthorship(projectId);
    usePushRecordRefresh({ projectId, cloudProjectId, accountId: who.accountId, status });
    const finalized = useHostFinalizedTurns(projectId);
    const queryClient = useQueryClient();
    const logKey = useMemo(() => ['revision-log', projectId, branch ?? ''] as const, [branch, projectId]);

    const {
      data: log,
      isPending,
      refetch,
    } = useQuery({
      queryKey: logKey,
      enabled: client !== undefined && branch !== undefined,
      queryFn: async (): Promise<HeadLog> => {
        /* A re-read keeps what the reader loaded with Show more, and never less than a page. */
        const wanted = queryClient.getQueryData<HeadLog>(logKey)?.wanted ?? revisionPageSize;
        return headLog(
          headRevisionId,
          (await client?.log(branch === undefined ? { limit: wanted } : { branch, limit: wanted })) ?? [],
          wanted,
        );
      },
      /* Exact for the head it was read at; the effect below re-reads it for any other. */
      staleTime: Number.POSITIVE_INFINITY,
    });
    const readAt = log?.head;
    useEffect(() => {
      if (readAt === headRevisionId || log === undefined) {
        return;
      }
      /* Every mounted reader sees the same move; `cancelRefetch: false` makes them one read. */
      const reread = (): void => {
        void refetch({ cancelRefetch: false });
      };
      const top = log.rows[0];
      if (client === undefined || branch === undefined || headRevisionId === undefined || top?.revisionId !== readAt) {
        reread();
        return;
      }
      /*
       * E6: the newest row alone, a bounded read the worker numbers from the
       * parent it remembers. A revision whose only parent is the log's head is
       * exactly that head's log with one row on top, in the port's order; a merge
       * brings its other side in further down, so it is re-read instead.
       */
      const appendMinted = async (): Promise<void> => {
        try {
          const [minted] = await queryClient.query({
            queryKey: ['revision-log-head', projectId, branch, headRevisionId],
            queryFn: async () => client.log({ branch, limit: 1 }),
            staleTime: Number.POSITIVE_INFINITY,
            gcTime: 0,
          });
          if (minted?.revisionId !== headRevisionId || minted.parent !== readAt || minted.otherParents !== undefined) {
            reread();
            return;
          }
          /* Only onto the log it was asked against: another reader may have appended it already. Still one
             page (B4): the oldest row moves behind Show more rather than a long session growing the log a row a save. */
          queryClient.setQueryData<HeadLog>(logKey, (current) =>
            current !== undefined && current.head === readAt
              ? {
                  head: headRevisionId,
                  rows: [minted, ...current.rows].slice(0, current.wanted),
                  wanted: current.wanted,
                }
              : current,
          );
        } catch {
          /* A failed one-row read is a history not yet known: read it again. */
          reread();
        }
      };
      void appendMinted();
    }, [branch, client, headRevisionId, log, logKey, projectId, queryClient, readAt, refetch]);
    /*
     * A head the store does not hold yet (a host's revision whose objects are
     * still on their way) moves nothing when it lands, so the effect above never
     * fires again for it. Read again whenever the root reports anything new —
     * the fetch that brings the revision is one such report — until it is held.
     */
    const unheld = log?.unheld === true;
    useEffect(() => {
      if (unheld && status !== undefined) {
        void refetch({ cancelRefetch: false });
      }
    }, [refetch, status, unheld]);
    /*
     * ponytail: Show more re-reads the loaded rows with the next page under them,
     * so page k walks k pages of commits, once per click — `limit` already crosses
     * every hop. A cursor on the wire if deep paging ever shows up hot.
     */
    const loadOlder = useCallback(async (): Promise<void> => {
      const current = queryClient.getQueryData<HeadLog>(logKey);
      if (client === undefined || branch === undefined || current === undefined) {
        return;
      }
      const wanted = current.rows.length + revisionPageSize;
      const rows = await client.log({ branch, limit: wanted });
      /* Only onto the log it was read against: a head that moved meanwhile re-reads on its own. */
      queryClient.setQueryData<HeadLog>(logKey, (latest) =>
        latest?.head === current.head ? headLog(current.head, rows, wanted) : latest,
      );
    }, [branch, client, logKey, queryClient]);
    const rows = log?.rows;
    /* Every other branch: its head's row for `Rev N`, and one count against the selected head. */
    const others = useMemo(
      () =>
        (status?.branches ?? []).flatMap((entry) =>
          entry.head === undefined || entry.name === branch ? [] : [{ name: entry.name, head: entry.head }],
        ),
      [branch, status?.branches],
    );
    const otherHeads = useRevisionRows(
      client,
      projectId,
      useMemo(() => others.map((entry) => entry.head), [others]),
    );
    useHeldGraph(projectId, rows);
    useHeldGraph(projectId, otherHeads);
    /*
     * `combine` is not an optimisation here, it is the difference between this
     * hook having a memo and not (rule 20's log cost, C51).
     *
     * Without it, `QueriesObserver.getOptimisticResult` hands back a **fresh
     * array** on every render, so the `useMemo` below never hits and every
     * consumer — the always-on header chip, the palette, the pane, and one per
     * chat turn — rebuilt `revisions`, `byTurnId` and `branchFacts` per render.
     * With it, query-core caches the combined value through `replaceEqualDeep`,
     * so nothing moves until the graph does.
     */
    const divergences = useQueries({
      queries: others.map((entry) => ({
        /* Two immutable ids: the count between them never changes. */
        queryKey: ['revision-divergence', projectId, entry.head, headRevisionId ?? ''],
        enabled: client !== undefined && headRevisionId !== undefined,
        queryFn: async () => client?.divergence(entry.head, headRevisionId ?? '') ?? { ahead: 0, behind: 0 },
        staleTime: Number.POSITIVE_INFINITY,
      })),
      /* Positional, because `branchFacts` pairs each count with its own branch. */
      combine: (results) => results.map((result) => result.data),
    });

    return useMemo(() => {
      if (client === undefined || branch === undefined) {
        /* I6/D3: until the projection names the line, or while the line's worker
         * has not connected, History is loading. Only an `unborn` line is a
         * history with nothing in it yet. */
        if (line.kind === 'unknown') {
          return line === unknownLine ? loadingView : { ...loadingView, line };
        }
        return { ...emptyView, line, isDirty: status?.dirty ?? false, isLoading: line.kind === 'branch' };
      }
      const revisions = (rows ?? []).map((row) => cardOf(row, who));
      const byTurnId = new Map<string, RevisionCard>();
      const settledIdByTurn = new Map(
        finalized.flatMap(({ card }) => (card.turnId === undefined ? [] : [[card.turnId, card.revisionId] as const])),
      );
      /* The settlements first, then the graph that names them: a turn a remote
       * host recorded has no row here, and a turn this graph holds is the better
       * card because it carries its own number. */
      for (const { card } of finalized) {
        attachTurnCard(byTurnId, settledIdByTurn, card);
      }
      for (const card of revisions) {
        attachTurnCard(byTurnId, settledIdByTurn, card);
      }
      const branchFacts = new Map<string, { revisionNumber: number | undefined; ahead: number; behind: number }>();
      for (const entry of status?.branches ?? []) {
        /* Unknown until its walk answers, and read as no counts: History never waits on a branch it is not on (B4). */
        const count = divergences[others.findIndex((other) => other.name === entry.name)];
        branchFacts.set(
          entry.name,
          entry.name === branch
            ? { revisionNumber: rows?.[0]?.revisionNumber, ahead: 0, behind: 0 }
            : {
                revisionNumber: entry.head === undefined ? undefined : otherHeads.get(entry.head)?.revisionNumber,
                ahead: count?.ahead ?? 0,
                behind: count?.behind ?? 0,
              },
        );
      }
      return {
        revisions,
        hasOlder: hasOlderThan(log),
        loadOlder,
        byTurnId,
        headRevisionId,
        line,
        isDirty: status?.dirty ?? false,
        isLoading: isPending,
        retry: () => {
          void retryRead(queryClient, logKey, refetch);
        },
        branchFacts,
      };
    }, [
      branch,
      client,
      divergences,
      finalized,
      headRevisionId,
      isPending,
      line,
      loadOlder,
      log,
      logKey,
      otherHeads,
      others,
      queryClient,
      refetch,
      rows,
      status,
      who,
    ]);
  }

  /**
   * Every branch's history in one walk, for History's lanes (D2).
   *
   * Read only while the project has more than one branch: a one-branch project's
   * History is the selected branch's log and reads nothing more. Keyed by every
   * branch's head, so any save, switch, merge or new branch reads it again.
   *
   * @returns The graph, or `undefined` with one branch or before it is read.
   */
  function useRevisionGraph(): RevisionGraphView | undefined {
    const projectId = services.useProjectId();
    const client = services.useRevisionClient();
    const status = services.useRevisionStatus();
    const who = services.useRevisionAuthorship(projectId);
    const [wanted, setWanted] = useState(revisionPageSize);
    const heads = (status?.branches ?? []).flatMap((entry) =>
      entry.head === undefined ? [] : [`${entry.name}:${entry.head}`],
    );
    const isEnabled = client !== undefined && heads.length > 1;
    const { data: graph } = useQuery({
      queryKey: ['revision-graph', projectId, heads.join('|'), wanted],
      enabled: isEnabled,
      /* One past the page: whether that one exists is whether there is more, whatever roots the branches have. */
      queryFn: async () => client!.graph({ limit: wanted + 1 }),
      staleTime: Number.POSITIVE_INFINITY,
      placeholderData: keepPreviousData,
    });
    const rows = isEnabled ? graph?.rows.slice(0, wanted) : undefined;
    useHeldGraph(projectId, rows);
    const loadOlder = useCallback(async (): Promise<void> => {
      setWanted((current) => current + revisionPageSize);
    }, []);
    return useMemo(() => {
      if (graph === undefined || rows === undefined) {
        return undefined;
      }
      return {
        branches: graph.branches,
        revisions: rows.map((row) => cardOf(row, who)),
        lineOf: new Map(rows.map((row) => [row.revisionId, row.line] as const)),
        hasOlder: graph.rows.length > wanted,
        loadOlder,
      };
    }, [graph, loadOlder, rows, wanted, who]);
  }

  /**
   * Cards for revisions a surface names by id, wherever they sit in the history:
   * the pinned rows History keeps visible below its loaded page, and the
   * revision a restore row brought back (B4).
   *
   * @param ids - The revisions to read; leave out the ids the caller already holds.
   * @returns Each card found, by id.
   */
  function useRevisionCards(ids: readonly string[]): ReadonlyMap<string, RevisionCard> {
    const projectId = services.useProjectId();
    const client = services.useRevisionClient();
    const who = services.useRevisionAuthorship(projectId);
    const rows = useRevisionRows(client, projectId, ids);
    useHeldGraph(projectId, rows);
    return useMemo(() => new Map([...rows].map(([id, row]) => [id, cardOf(row, who)] as const)), [rows, who]);
  }

  /**
   * The revisions among `ids` that belong to the selected line's history, read
   * one by one: History's pinned rows below its loaded page (B4). A revision
   * belongs when the head holds it — the port counts nothing in it the head
   * lacks — so a *View revision* from a chat on another branch pins nothing here.
   *
   * ponytail: the count is asked again at each new head, while a row stays
   * pinned; one walk to the pinned row per save in the browser leg, a cursor on
   * the port if a deep pin ever shows up hot.
   *
   * @param ids - Revisions to keep in view that the loaded page does not hold.
   * @returns Their cards, in the order asked, for those on this line.
   */
  function useRevisionsOnLine(ids: readonly string[]): readonly RevisionCard[] {
    const projectId = services.useProjectId();
    const client = services.useRevisionClient();
    const head = services.useRevisionStatus()?.headRevisionId;
    const cards = useRevisionCards(ids);
    const isOnLine = useQueries({
      queries: ids.map((id) => ({
        queryKey: ['revision-divergence', projectId, id, head ?? ''],
        enabled: client !== undefined && head !== undefined,
        queryFn: async () => client?.divergence(id, head ?? '') ?? { ahead: 1, behind: 0 },
        staleTime: Number.POSITIVE_INFINITY,
      })),
      combine: (results) => results.map((result) => result.data?.ahead === 0),
    });
    return useMemo(
      () =>
        ids.flatMap((id, index) => {
          const card = cards.get(id);
          return card !== undefined && isOnLine[index] === true ? [card] : [];
        }),
      [cards, ids, isOnLine],
    );
  }

  /**
   * The cards, plus each revision a restore among them brought back that they do
   * not hold, so `revisionTitle` names a restore by its target however far back
   * that target is (B4).
   *
   * @param cards - The loaded cards a surface titles.
   * @returns The cards, then the looked-up restore targets.
   */
  function useWithRestoreTargets(cards: readonly RevisionCard[]): readonly RevisionCard[] {
    const missing = useMemo(() => {
      const held = new Set<string>(cards.map((card) => card.revisionId));
      return [...new Set(cards.flatMap((card) => (card.restoredFrom === undefined ? [] : [card.restoredFrom])))].filter(
        (id) => !held.has(id),
      );
    }, [cards]);
    const targets = useRevisionCards(missing);
    return useMemo(() => [...cards, ...targets.values()], [cards, targets]);
  }

  /**
   * The revision one chat turn saved, found by the revision its settlement names.
   *
   * The loaded page answers a recent turn; an older one is read on its own by the
   * id the `turn.finalized` record attested, so a turn recorded five hundred
   * revisions ago keeps its `Rev N` after a reload (B4). A turn a remote host
   * recorded, which this graph does not hold, keeps the settlement's own card.
   *
   * @param turnId - The user message that anchors the turn.
   * @returns The turn's card, or `undefined` while nothing names one.
   */
  function useTurnRevision(turnId: TurnId): RevisionCard | undefined {
    const { byTurnId, revisions } = useRevisions();
    const held = byTurnId.get(turnId);
    const isLoaded = held === undefined || revisions.some((card) => card.revisionId === held.revisionId);
    const lookedUp = useRevisionCards(isLoaded ? [] : [held.revisionId]).get(held?.revisionId ?? '');
    return lookedUp ?? held;
  }

  /**
   * Which paths one revision changed, against its own first parent.
   *
   * A revision is immutable, so the answer never goes stale; a card whose
   * settlement already named its paths (a turn a remote host recorded) is served
   * from those instead of asking a graph that does not hold it.
   *
   * @param card - The card whose files a surface is rendering.
   * @returns The changed paths, empty until the first answer.
   */
  function useRevisionChanges(card: RevisionCard | undefined): readonly RevisionDiffEntry[] {
    const client = services.useRevisionClient();
    const attested = card?.changedPaths;
    const { data } = useQuery({
      queryKey: ['revision-diff', card?.revisionId ?? ''],
      enabled: client !== undefined && card !== undefined && attested === undefined,
      queryFn: async () => (card === undefined ? [] : (client?.diff(card.revisionId) ?? [])),
      staleTime: Number.POSITIVE_INFINITY,
    });
    return useMemo(
      () => attested?.map((path) => ({ path, kind: 'modified' }) as const) ?? data ?? [],
      [attested, data],
    );
  }

  /**
   * Paths that differ between a revision and the selected live checkout.
   *
   * @param card - The saved revision to compare with the current files.
   * @returns Live paths, loading state, and retryable read failure.
   */
  function useRevisionChangesSince(card: RevisionCard | undefined): RevisionChangesSince {
    const projectId = services.useProjectId();
    const client = services.useRevisionClient();
    const status = services.useRevisionStatus();
    const queryClient = useQueryClient();
    const revision = card?.revisionId;
    const checkoutId = status?.checkoutId;
    const head = status?.headRevisionId;
    const queryKey = useMemo(
      () => ['revision-diff-since', projectId, checkoutId ?? '', revision ?? '', head ?? ''],
      [projectId, checkoutId, revision, head],
    );
    const { data, error, refetch } = useQuery({
      queryKey,
      enabled: client !== undefined && revision !== undefined && checkoutId !== undefined,
      queryFn: async () => {
        if (client === undefined || revision === undefined) {
          throw new Error('This comparison is unavailable.');
        }
        return client.diff(revision, undefined, { against: 'checkout' });
      },
      staleTime: 0,
    });
    useCheckoutComparisonRefresh(client, { checkoutId, queryKey, enabled: card !== undefined });
    return {
      changes: data ?? [],
      isLoaded: data !== undefined,
      error: error instanceof Error ? error.message : undefined,
      retry: () => {
        void retryRead(queryClient, queryKey, refetch);
      },
    };
  }

  /**
   * One file's text on both sides of a revision, for *Compare* (S38, A27).
   *
   * Two comparisons, one round trip each: against the revision's own first parent
   * ("what did this revision change") and, with `against: 'checkout'`, against
   * the files as they are now ("what have I changed since it"). The worker owns
   * the port and the checkout, so it resolves both sides there rather than making
   * the page ask three questions to answer one.
   *
   * A revision is immutable, but the checkout is not, and nothing on the
   * projection says how many times it has been written — a per-write counter on
   * the wire would move the projection on every keystroke, which is the opposite
   * of "settled values out" (A38, ruling P28). The working side is read
   * on every open and reset on checkout change events, including a write during
   * the first pending read (W7 review R7).
   *
   * @param revisionId - The revision to compare.
   * @param path - The file inside it.
   * @param against - `'checkout'` to compare with the working copy.
   * @returns Both sides, empty until the first answer.
   */
  function useRevisionFileComparison(
    revisionId: RevisionId | undefined,
    path: string | undefined,
    against?: 'checkout',
  ): RevisionFileComparisonView {
    const projectId = services.useProjectId();
    const client = services.useRevisionClient();
    const status = services.useRevisionStatus();
    const queryClient = useQueryClient();
    const checkoutId = against === 'checkout' ? status?.checkoutId : undefined;
    const head = against === 'checkout' ? status?.headRevisionId : undefined;
    const queryKey = useMemo(
      () => [
        'revision-compare',
        projectId,
        revisionId ?? '',
        path ?? '',
        against ?? 'parent',
        checkoutId ?? '',
        head ?? '',
      ],
      [projectId, revisionId, path, against, checkoutId, head],
    );
    const { data, isPending, error, refetch } = useQuery({
      queryKey,
      enabled: client !== undefined && revisionId !== undefined && path !== undefined,
      queryFn: async () => {
        if (client === undefined || revisionId === undefined || path === undefined) {
          throw new Error('This comparison is unavailable.');
        }
        return client.compare(revisionId, path, against === undefined ? undefined : { against });
      },
      /* A revision against its own parent is immutable and cached for the
       * session; the working side is re-read every time it is opened. */
      staleTime: against === 'checkout' ? 0 : Number.POSITIVE_INFINITY,
    });
    useCheckoutComparisonRefresh(client, { checkoutId, queryKey, enabled: against === 'checkout' });
    return {
      original: data?.original ?? '',
      modified: data?.modified ?? '',
      comparison: data,
      isLoading: isPending,
      isLoaded: data !== undefined,
      error: error instanceof Error ? error.message : undefined,
      retry: () => {
        void retryRead(queryClient, queryKey, refetch);
      },
    };
  }
  return {
    useRevisions,
    useRevisionGraph,
    useRevisionCards,
    useRevisionsOnLine,
    useWithRestoreTargets,
    useTurnRevision,
    useRevisionChanges,
    useRevisionChangesSince,
    useRevisionFileComparison,
  };
};
