/** A version that moved to the next free number before its first backup (B6). @public */
export type VersionRenumbering = Readonly<{ name: string; from: number; to: number }>;

/** One ref's outcome, which is the unit a push reports in (A39, W11b §1). @public */
export type SyncRefOutcome = Readonly<{
  /** Fully-qualified local ref, e.g. `refs/heads/main` or `refs/tau/chats/c1`. */
  name: string;
  status: SyncRefStatus;
  /** What the remote holds for this ref now, when the push moved it. */
  head: string | undefined;
  /** Why it was refused, when it was. Never a credential. */
  reason?: string;
}>;

/**
 * One ref this device has not had acknowledged yet.
 *
 * A record, not a machine snapshot: it is written as JSON under
 * `.git/sync-pending` and is the whole of what "retried on the next
 * open" reads.
 *
 * @public
 */
export type SyncQueueEntry = Readonly<{
  ref: string;
  /** The retry this entry represents. Missing means a push from an older record. */
  operation?: 'push' | 'projection';
  /**
   * The remote this entry is owed to (policy Rule 9).
   *
   * Without it a queue recorded against one destination was drained against
   * whichever one happened to be configured next — the integration suite
   * asserted exactly that — so a disconnect had to *erase* the record to be
   * safe. With it the old destination's queue is simply *paused*: the entries
   * stay on disk and are not offered to anybody else. Missing means a record
   * written before the field existed, which is offered to the current remote
   * because that is what it was always offered to.
   */
  remote?: string;
  /**
   * The local head the remote has not taken, when this host knows it.
   *
   * A refused ref reports no head of its own (`RevisionPushRefResult`), so this
   * is the head the push *offered*; absent only when even that is unknown —
   * never the empty string, which is what it used to record for exactly the case
   * the field exists for (review 2 R8).
   */
  head?: string;
  /** What this host last saw the *remote* ref to be — the lease it retries under (P18). */
  expected: string | undefined;
  /** Why it is still here, in words already safe to render. */
  reason: string;
  /** Milliseconds since the Unix epoch. */
  recordedAt: number;
}>;

/** The durable queue as the record spells it (`.git/sync-pending`). @public */
export type SyncQueueRecord = Readonly<{ version: 1; entries: readonly SyncQueueEntry[] }>;

/** What the Sync row and the header chip render (S26, status-projection rows). @public */
export type SyncFacet = Readonly<{
  /**
   * The settled state, never a tick.
   *
   * `checking` covers the open pull's first window; `pending` and `pushing`
   * are both `Backing up… n`; `queued` and `failed` are both
   * `Not backed up · n`, which is the honest reading — the difference between
   * them is whether this host will retry on its own.
   */
  state: 'manual' | 'noRemote' | 'checking' | 'backedUp' | 'pending' | 'queued' | 'conflicted' | 'failed';
  /** Inbound work, independent of the short backup-status checking window. */
  pullPhase?: 'idle' | 'fetching' | 'applying' | 'records';
  /** This actor has acknowledged authored integration for its current remote. Never persisted. */
  hasAppliedRemote?: boolean;
  /** Discovery/projection of optional chats, independent of authored checkout readiness. */
  chats?: 'unknown' | 'loading' | 'ready' | 'disabled' | 'failed';
  /** The `n`: refs this device has not had acknowledged. */
  pendingCount: number;
  /** Whether this host believes it can reach anything at all. */
  online: boolean;
  /** Where an unresolved divergence landed, for W10's surface (A22). */
  conflictRef: string | undefined;
  /** The last failure, already safe to render. */
  error: string | undefined;
  /**
   * What class of failure that was, or `undefined` while nothing has failed.
   *
   * Set for every `failed` and `queued` state, beside `error` and from the same
   * rejection, so a surface never has to read the sentence to choose an action.
   */
  reason: SyncFailureReason | undefined;
  /**
   * The remote head this checkout has fetched and not applied, while it waits
   * for a turn's lease to retire (D12, RA4's *Arrived*). Absent otherwise.
   */
  arrived?: string;
}>;

/** How one correlated push ended, for the sibling that asked (`publish`). @public */
export type SyncPushOutcome = 'backedUp' | 'queued' | 'conflicted' | 'failed';

/** How one offered ref ended, in the port's own three outcomes. @public */
export type SyncRefStatus = 'updated' | 'upToDate' | 'rejected';

/**
 * Which class of refusal left this project un-backed-up (N2, N3).
 *
 * The facet's machine-readable half: `error` is the sentence a surface renders
 * and this is what decides the *one* action beside it — *Sign in*, *Upgrade*,
 * *Reconnect*, *Open Revisions*, *Sync now* or *Retry*. A surface that parsed
 * the sentence instead would break the first time a server reworded one.
 *
 * @public
 */
export type SyncFailureReason =
  | 'unauthorized'
  | 'notEntitled'
  | 'forbidden'
  | 'notFound'
  | 'quota'
  /* A Git remote that cannot carry large objects (P20): a plan cannot fix it,
     so it is not `quota`, and the sentence names the files to move. */
  | 'largeFiles'
  /* The repository was renamed or transferred (D11): the surface looks it up by
     its stable id and asks before re-pointing the remote. */
  | 'moved'
  /* The hosted repository is damaged (`GIT_REPOSITORY_INCOMPLETE`): only an
     operator restore repairs it, so no action a person has — *Sync now*
     included — can clear it. */
  | 'damaged'
  | 'rejected'
  | 'offline'
  /* Safe mode makes no Tau Cloud read (W9 R5): stated, never retried, cleared by a normal restart. */
  | 'safeMode'
  /* Git could not start for this push (`ENGINE_UNAVAILABLE`, I8): the host
     waits before asking it again. *Try again* makes one real attempt. */
  | 'engineWaiting'
  /* Git has not started on this device for five minutes (I8). Never set by
     the sync machine: a Node host's engine gate merges it into the facet it
     publishes, and clears it once a call reaches git again. *Try again* makes
     one real attempt. */
  | 'engineUnavailable'
  | 'unknown';
