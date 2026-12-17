import type { ChatId } from '@taucad/project-core/chat-id';
import type { ProjectId } from '@taucad/project-core/project-id';
import type {
  GitRemoteCredential,
  RevisionDiffEntry,
  RevisionDivergence,
  RevisionGraph,
  RevisionRow,
  RevisionStatusProjection,
  RevisionTag,
} from '@taucad/revisions';
import type { RevisionFileComparison } from '@taucad/revisions/algorithms';
import type {
  CheckoutCutsOutcome,
  CheckoutsReconnected,
  EditorConflictInput,
  EditorConflictOutcome,
} from '@taucad/revisions/revision-effects';
import type {
  RevisionToast,
  WorkerRevisionCommand,
  WorkerRevisionEvent,
  BranchCreated,
} from '#types/revision-worker-protocol.js';
import type { RevisionId } from '@taucad/project-core/revision-id';
import type { UserId } from '@taucad/types/user-id';

/**
 * What a page asks one branch's history for. The branch is the text the page holds (a projection's line name); the
 * worker or host it reaches parses it as a branch name and refuses one git would refuse (branded ids ID3).
 *
 * @public
 */
export type RevisionClientLogRequest = Readonly<{
  /** Defaults to the branch the live tree is on. */
  branch?: string | undefined;
  limit?: number | undefined;
  from?: string | undefined;
}>;

/**
 * What a page asks the history graph for: branch names as text, parsed where they arrive (branded ids ID3).
 *
 * @public
 */
export type RevisionClientGraphRequest = Readonly<{
  branches?: readonly string[] | undefined;
  limit?: number | undefined;
}>;

/**
 * The signed-in person, as much of them as a revision records.
 *
 * No account address: a revision's author travels with every push and export,
 * so it is `<id>@users.noreply.tau.new` unless a linked forge supplies its own
 * no-reply identity (D33).
 *
 * @public
 */
export type RevisionSessionUser = Readonly<{ id: UserId; name?: string }>;

/**
 * Where a project's GitHub credential comes from (audit R6).
 *
 * `github` mints it from the project's GitHub binding with the signed-in
 * person's grant; `withdrawn` tells the root why there is none, with the
 * sentence the Sync region shows.
 *
 * @public
 */
export type RevisionCredentialSource = Readonly<{ kind: 'github' }> | Readonly<{ kind: 'withdrawn'; reason: string }>;

/** One project's live connection to its revision root. @public */
export type RevisionClient = Readonly<{
  status: () => RevisionStatusProjection | undefined;
  /**
   * Tell this project's port how to reach a third-party remote (S34, W12).
   *
   * A port frame, not a tree command: the port makes the requests, and this is
   * the routing rule plus — once *Connect* has taken consent — the remote's own
   * credential. Memory only, on both sides (I8).
   */
  remoteCredential: (credential: GitRemoteCredential) => void;
  /**
   * Say who is signed in on this page (audit R6).
   *
   * An identity change is an event on the open client, never a reopen: the
   * port, the root and its tree stay up. Saying the person already held
   * (another session object, a refetch, a new display name) changes nothing,
   * so the one automatic re-mint a refused GitHub credential gets (D2) is
   * kept. Signing in mints the bound repository's credential and has a remote
   * refused while signed out try again; signing out withdraws it.
   *
   * Like the actor (`setActor`), the change applies to the next revision:
   * edits not yet recorded when it happens are recorded under the new
   * identity, as a desktop host already did. The root is no longer released,
   * so no close cut is taken under the outgoing identity first.
   *
   * The first call after an open or a close is the open's own: it always
   * sends the frame, which the route queues before {@link RevisionClient.open}
   * (D36). Resolves once that frame is sent.
   */
  setUser: (user: RevisionSessionUser | undefined) => Promise<void>;
  /**
   * Set where this project's GitHub credential comes from (audit R6).
   *
   * A withdrawal also stops the renewals of the credential it replaces.
   * Resolves `true` once a fresh credential was sent.
   */
  setCredential: (source: RevisionCredentialSource) => Promise<boolean>;
  /**
   * Tell the root the signed-in person changed (audit R6), so it reads the
   * remote afresh under the new session. Resolves once the root has taken it:
   * every projection received after then was made after the change (one
   * received before may be from either side).
   */
  sessionChanged: () => Promise<void>;
  /**
   * **Keep in sync** with the original, for a copy made outside Tau (project identity OQ1, W9): its cloud remote comes
   * back when it is this project's own, and the hold ends. Resolves once done.
   */
  keepInSync: () => Promise<void>;
  /**
   * The revisions half of **Make a separate project** (W9): the copy is held, naming the project it becomes. Answers
   * that project: `proposed`, or the one an earlier separation named, so a retried separation converges.
   */
  separateCopy: (proposed: ProjectId) => Promise<ProjectId>;
  /**
   * The person's **Reconnect** of the linked checkouts this copy keeps unlisted (OQ6, W9). Answers how many came back
   * and how many stay unavailable, so the page never reports a Reconnect that changed nothing.
   */
  reconnectCheckouts: () => Promise<CheckoutsReconnected>;
  /** Send a credential for one explicit push; the host discards it when the operation settles. */
  pushGithub: (credential: GitRemoteCredential) => Promise<void>;
  /**
   * Say whether this project is the page's focused one (RV-W5b F12): only the
   * focused project holds the `revision` long poll. A port frame, kept across
   * reconnects. Absent on a host-served client, whose polls have no socket cap.
   */
  focus?: (focused: boolean) => void;
  /**
   * Say that this project's open reached its first view (STO-25 E0: the later of composer usable and canvas), for the
   * open's telemetry. A port frame, queued until the client opens. Absent on a host-served client, whose open the
   * page does not time.
   *
   * @param durationMilliseconds - From the open's start (the click, or navigation start) to the first view.
   */
  firstViewShown?: (durationMilliseconds: number) => void;
  /**
   * Say that this project's open rendered its model (STO-25 E0), for the open's telemetry; as `firstViewShown`.
   *
   * @param durationMilliseconds - From the open's start to the model rendered.
   */
  modelRendered?: (durationMilliseconds: number) => void;
  subscribe: (listener: () => void) => () => void;
  /** Every settled revision signal this project's root published. */
  subscribeEvents: (listener: (event: WorkerRevisionEvent) => void) => () => void;
  /** Restore's toasts — the only thing in the tree that needs a person to see it. */
  subscribeToasts: (listener: (toast: RevisionToast) => void) => () => void;
  /** One branch's history, newest first, each row carrying its `Rev N` (I3). */
  log: (request?: RevisionClientLogRequest) => Promise<readonly RevisionRow[]>;
  /** Every branch's history in one walk, each row naming the line History draws it on (D2). */
  graph: (request?: RevisionClientGraphRequest) => Promise<RevisionGraph>;
  /** How far `head` and `base` have gone apart, counted by the port without listing either history. */
  divergence: (head: string, base: string) => Promise<RevisionDivergence>;
  /** Which paths one revision changed, against `from` or its own first parent. */
  diff: (
    revisionId: RevisionId,
    from?: RevisionId,
    options?: Readonly<{ against?: 'checkout' }>,
  ) => Promise<readonly RevisionDiffEntry[]>;
  /** Make a version of one revision, or with `number` rename that version at its own ref (S31, B6). */
  tag: (
    input: Readonly<{ name: string; revisionId: RevisionId; note?: string; number?: number }>,
  ) => Promise<RevisionTag | undefined>;
  /**
   * One file's text before and after a revision, for *Compare* (S38).
   *
   * `against: 'checkout'` is S38's second half: the same round trip, with the
   * working copy on the right instead of another revision — "how does what I
   * have now differ from this revision".
   */
  compare: (
    revisionId: RevisionId,
    path: string,
    options?: Readonly<{ from?: RevisionId; against?: 'checkout' }>,
  ) => Promise<RevisionFileComparison>;
  send: (command: WorkerRevisionCommand) => void;
  /**
   * Pull the remote now for another device's run on `chatId` that awaits pulls (XD3), and answer whether this device
   * can pull the chat at all (round 27): `false` where the placement's pull is refused `CHAT_NOT_SHARED`. A root that
   * answers nothing (an older host) is taken to pull, as the agent host takes a placement with no pull verb.
   */
  pullRemote: (chatId: ChatId) => Promise<boolean>;
  /**
   * Record what is on disk and wait for the answer (C16, contract §6).
   *
   * The correlated form of `send({ command: 'saveRevision' })`: it resolves
   * once the root has settled the cut and its scheduler has quiesced, bounded
   * by `syncQuiesceMilliseconds` on the far side. The `hidden` unload registrant
   * awaits it so `pagehide`'s keepalive POST carries *this* close revision
   * rather than the previous push's pack.
   *
   * It answers what the cut came to (A7e): `recorded`, `nothingToRecord`, or `refused` when some bytes stayed
   * unrecorded. A host that answers nothing (one that does not wait for its cut) is taken as `refused`.
   */
  saveRevision: (trigger?: 'save' | 'hidden' | 'close') => Promise<CheckoutCutsOutcome>;
  /**
   * Make these paths of the selected checkout physical files, their large objects fetched
   * first (D9). Rejects with code `PENDING` for one whose object could not be
   * fetched. Absent on a host whose checkouts never hold a placeholder.
   */
  materialize?: (paths: readonly string[]) => Promise<void>;
  /**
   * Make a branch and wait for the checkout it was made on (P4).
   *
   * The correlated form of `send({ command: 'createBranch' })`. Rejects with
   * the refusal's `code` attached, because the caller that places a chat on the
   * new branch has to refuse the turn rather than silently run it elsewhere.
   */
  createBranch: (name: string, from?: string) => Promise<BranchCreated>;
  /**
   * Record an editor's overlapping edit as a conflicted revision (charter D14).
   *
   * Resolves once it is in the graph, so the editor can let go of its text: the
   * *Needs your decision* card is then the one surface, and it survives a
   * reload. `unchanged` means the file is back on the bytes the edit was made
   * from, and the editor saves as usual.
   */
  recordEditorConflict: (input: EditorConflictInput) => Promise<EditorConflictOutcome>;
  /**
   * Connect, or do nothing when the connection is already open.
   *
   * Frames sent before this wait for it: connecting starts the root, and its
   * first fetch must see the credential the route mints before opening (D36).
   */
  open: () => void;
  /**
   * Give the root back.
   *
   * The worker stops the tree when the last port for a project closes, so this
   * is the page's half of that contract when the owning project scope ends or
   * its worker is replaced. Lifecycle close preparation uses the correlated
   * {@link RevisionClient.quiesce}; pagehide does not close because release
   * itself takes a fresh cut. The client survives its own close — the next
   * `open`, command or mount connects again — and forgets who it was told is
   * signed in, so the next {@link RevisionClient.setUser} is an open's again.
   */
  close: () => void;
  /**
   * Give the root back and wait for it to settle (W19, D31).
   *
   * The correlated form of {@link RevisionClient.close}: the worker's
   * `release()` takes the close cut and awaits W13's `awaitSyncSettled` before
   * it answers, so `project-session.closing` can flush before it stops the
   * project's children. Resolves anyway when the worker cannot answer — the
   * durable queue is the guarantee after the bound (D28).
   */
  quiesce: () => Promise<void>;
}>;
