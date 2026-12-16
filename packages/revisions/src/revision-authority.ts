/**
 * Revision vocabulary: what a revision *is*, who made it, and what a branch is
 * called.
 *
 * These are the value types the whole package speaks in — `Revision`, its
 * provenance and actors, the branded branch name. The in-memory
 * `RevisionAuthority` that used to live beside them is gone (P65): S10 landed,
 * and the graph every reader wants is the store's own, read through
 * `RevisionPort.log` in `revision-verbs.ts` and `revision-log-order.ts`. A
 * second projection of it in this process was a copy nothing constructed.
 */

import { idSchema, opaqueIdFormat } from '@taucad/ids';
import type { Id, IdSchema } from '@taucad/ids';
import type { ImmutableRevisionTree, RevisionId } from '#algorithms/index.js';
import type { TurnId } from '@taucad/project-core/chat-history-id';
import type { LeasedRunName } from '#revision-ids.types.js';

/** A branch-head name owned by one revision authority (TypeScript policy § 14). @public */
export type RevisionBranchName = Id<'RevisionBranchName'>;

/**
 * Whether git would refuse `refs/heads/<value>` as a ref: the `git check-ref-format` rules every branch head meets,
 * however it was made. A name `git branch` would not take but the ref format admits — one starting with `-`, `HEAD` —
 * is still a branch git, isomorphic-git and earlier builds create and read, so a reader admits it.
 *
 * @param value - The candidate name.
 * @returns `true` when git refuses it.
 */
const refusedBranchRef = (value: string): boolean =>
  value.endsWith('.') ||
  value.includes('..') ||
  value.includes('@{') ||
  // eslint-disable-next-line no-control-regex, no-useless-escape -- Git forbids this exact control/punctuation set.
  /[\u0000-\u0020~^:?*\[\\\u007F]/u.test(value) ||
  value.split('/').some((component) => component === '' || component.startsWith('.') || component.endsWith('.lock'));

/**
 * The most characters a stored branch name may have. Git sets no length on a ref name; a loose ref is a file under
 * `.git/refs/heads`, so the longest one a store holds is bounded by the platform's path limit, 4096 on Linux and less
 * elsewhere (a packed ref holds whatever a loose ref once held). The cap only keeps a corrupt value from being carried
 * around whole; it refuses no ref git could have written.
 */
const storedBranchNameMaxLength = 4096;

/**
 * The most characters a proposed branch name may have: one path component holds 255 bytes on every common
 * filesystem, so a longer single-component name is one git cannot write as a loose ref.
 */
const proposedBranchNameMaxLength = 256;

/**
 * A branch name: any name git admits for `refs/heads/<name>` (`git check-ref-format`), at most 4096 characters.
 *
 * Every reader — refs, HEAD, worktree listings, checkout records, conflict lines — parses with this, so nothing git or
 * an earlier build created is refused. A name a person proposes is held to {@link isProposableBranchName} as well.
 *
 * @public
 */
export const revisionBranchNameSchema: IdSchema<RevisionBranchName> = idSchema(
  opaqueIdFormat({ noun: 'branch name', maxLength: storedBranchNameMaxLength, alphabet: 'any' }).refine(
    (value) => !refusedBranchRef(value),
    'Revision branch name is invalid.',
  ),
);

/**
 * Whether a person may propose `name` for a new or renamed branch: the ref format, plus what `git branch` refuses — a
 * leading `-` (read as an option), `HEAD` and `@` (which name the current revision) — and at most 256 characters.
 * Existing branches are read with {@link revisionBranchNameSchema} alone.
 *
 * @param name - The proposed name.
 * @returns `true` when it may name a new branch.
 * @public
 */
export const isProposableBranchName = (name: RevisionBranchName): boolean => {
  const text: string = name;
  return !text.startsWith('-') && text !== 'HEAD' && text !== '@' && text.length <= proposedBranchNameMaxLength;
};

/**
 * What asked for a revision, as the checkpoint policy names it.
 *
 * The union `checkoutMachine` accepts as `CheckoutCutTrigger`, plus the Start
 * version's `create` and `import`, which only store creation mints; it is
 * declared here because it is provenance vocabulary — a fact recorded *about a
 * revision* — and `checkout.machine` imports nothing but XState, so it cannot
 * import it back. `checkout.machine.test-d.ts` asserts the two differ by
 * exactly those, which is what keeps the one union from becoming two.
 *
 * @public
 */
export type RevisionTrigger =
  | 'turn'
  | 'save'
  | 'idle'
  | 'hidden'
  | 'close'
  | 'merge'
  | 'restore'
  | 'switch'
  /* The Start version, V1: a project made in Tau, or one brought in (A6, `start-version.ts`). */
  | 'create'
  | 'import';

/**
 * A signed-in (or deliberately anonymous) person (S37, A26).
 *
 * `anonymous` is a property of the *recorded* identity, never of the setting
 * that produced it: the anonymity choice is applied when the revision is
 * written, and switching it later rewrites nothing.
 *
 * It has no address (I3): every record carries it, and a record travels with
 * every push and clone. The address a commit's git author line shows is derived
 * from `id`, or given separately for a project linked to a forge
 * (`RevisionCommitAuthor`), and is never part of this.
 *
 * @public
 */
export type RevisionUserActor = Readonly<{
  kind: 'user';
  /** Stable id. `anon:<per-workspace hash>` when the person chose anonymity. */
  id: string;
  name?: string;
  /** No address, written out or spread in from an object that has one (I3). */
  email?: never;
  anonymous?: boolean;
}>;

/**
 * The model that produced a revision, and the person it produced it for.
 *
 * The shape a named version's tag reads back (S31). A capture never records
 * it: it records a {@link RevisionAgentIdentity}, whose run and person are
 * required.
 *
 * @public
 */
export type RevisionAgentActor = Readonly<{
  kind: 'agent';
  /** The model id. */
  id: string;
  /** The run, as the tag names it: a run id, or the legacy run id an earlier build wrote. */
  runId?: LeasedRunName;
  onBehalfOf?: RevisionUserActor;
}>;

/** Who one revision or tag is by (S37). @public */
export type RevisionActor = RevisionUserActor | RevisionAgentActor;

/**
 * An agent as a capture records it (blueprint B1, I1): the run holding the cut,
 * and always the person it ran for, so the commit's author and Tau Cloud's push
 * check both name a person and never a model.
 *
 * @public
 */
export type RevisionAgentIdentity = Readonly<{
  kind: 'agent';
  /** The model id. */
  id: string;
  /**
   * The run holding the cut: a live turn's run id, or a lease's run as an earlier build named it. A capture always
   * records it; it is absent only from a record an earlier build wrote whose run is not a run name, which reads
   * without it (branded ids ID3, OQ-B6).
   */
  runId?: LeasedRunName;
  onBehalfOf: RevisionUserActor;
}>;

/**
 * Who one capture is by, resolved before the capture is built (blueprint B1, I1).
 *
 * There is no fallback: no project id, host id, login name or address stands in
 * for a person a host could not resolve. A host with no account records its
 * device pseudonym, a {@link RevisionUserActor} with `anonymous: true`.
 *
 * @public
 */
export type RevisionIdentity = RevisionUserActor | RevisionAgentIdentity;

/**
 * Which Tau leg recorded a revision (blueprint B1): the browser, the desktop
 * app, the `tau` command line, `tau serve`, or a Tau Cloud agent host.
 *
 * A diagnostic, never a display fact: who a row shows comes from Tau Cloud's
 * push record (I2).
 *
 * @public
 */
export type RevisionVia = 'browser' | 'desktop' | 'cli' | 'serve' | 'cloud';

/**
 * How a host names who its captures are by (blueprint B1).
 *
 * Required wherever a capture is built. `resolve` is asked per capture, because
 * signing in, signing out and turning anonymity on all change the answer inside
 * one session, and it answers an identity, never `undefined`.
 *
 * @public
 */
export type RevisionCaptureIdentity = Readonly<{
  /** The leg every capture of this host is recorded through. */
  via: RevisionVia;
  /**
   * The identity of one capture. An agent turn is resolved by `runId`, which is
   * how the model behind a turn reaches the revision at all.
   */
  resolve: (input: Readonly<{ runId: LeasedRunName | undefined; trigger: RevisionTrigger }>) => RevisionIdentity;
}>;

/**
 * Immutable authorship and run provenance for a revision, as version 2 of the
 * `Tau-Metadata` trailer records it (blueprint B1).
 *
 * @public
 */
export type RevisionProvenance = Readonly<{
  source: 'user' | 'agent' | 'merge' | 'restore' | 'import';
  /** Who it is by. Required, so an unattributed capture does not type-check (I1). */
  actor: RevisionIdentity;
  /** What asked for it (S30). */
  capture: RevisionTrigger;
  /** Which Tau leg recorded it. */
  via: RevisionVia;
  /**
   * The admitting run; absent for `save`, `idle` and `close` (RM-R9). A run id, or the legacy run id a revision an
   * earlier build recorded names.
   */
  runId?: LeasedRunName;
  /** That run's attempt (D10). */
  attempt?: number;
  /** Whether a turn revision is the dirty base its placement found, or its result (RM-R9). */
  turnCut?: 'base' | 'result';
  /** The checkout's other leases at the cut, sorted (AC9). */
  heldRunIds?: readonly LeasedRunName[];
  /**
   * Stable user-message id of the turn this revision recorded, when a turn did.
   *
   * The graph is the durable record (I3), so the link between a turn on screen
   * and the revision it minted is a fact *about the revision* rather than a
   * second store the client has to keep: a chat card is recovered from
   * `log(branch)` alone, on every host and after every reload. Absent for a
   * `save`, `idle`, `close`, `restore` or `merge` cut, which no turn owns.
   */
  turnId?: TurnId;
  /**
   * The revision a restore brought back (D1).
   *
   * Present only on the revision a restore minted; the cut that recorded the
   * checkout *before* the restore carries the same `restore` capture and no
   * `restoredFrom`, so this — never the capture — is what names a *Restored* row.
   */
  restoredFrom?: RevisionId;
  /** Milliseconds since the Unix epoch. */
  createdAt: number;
}>;

/**
 * What a stored commit says about itself, as a read returns it (blueprint B1).
 *
 * A revision Tau recorded carries its whole {@link RevisionProvenance}. A commit
 * Tau did not record (an import's upstream history, a commit made with plain
 * Git, or one whose trailer is not version 2) carries no identity, capture or
 * leg, and reads as `source: 'import'` at its author time. Nothing stands in for
 * the identity it lacks.
 *
 * @public
 */
export type RecordedProvenance = Omit<RevisionProvenance, 'actor' | 'capture' | 'via'> &
  Partial<Pick<RevisionProvenance, 'actor' | 'capture' | 'via'>>;

/** Generated summary plus an optional user-edited replacement. @public */
export type RevisionSummary = Readonly<{
  generated: string;
  edited?: string;
}>;

/** One immutable revision-graph node. @public */
export type Revision = Readonly<{
  id: RevisionId;
  parents: readonly RevisionId[];
  tree: ImmutableRevisionTree;
  provenance: RevisionProvenance;
  summary: RevisionSummary;
}>;

/**
 * Result of the native adapter's expected-old branch-head publication.
 *
 * The conflict shape is inline rather than a named export: `StaleBranchHeadConflict`
 * was that name, and it went with the retired in-memory authority (P65). The
 * shape itself is still what a refused publication has to say.
 *
 * @public
 */
export type BranchHeadUpdateResult =
  | Readonly<{
      status: 'updated';
      branch: RevisionBranchName;
      previousHead: RevisionId | undefined;
      /** `undefined` when the publication deleted the branch. */
      head: RevisionId | undefined;
    }>
  | Readonly<{
      status: 'conflicted';
      conflict: Readonly<{
        type: 'stale-head';
        branch: RevisionBranchName;
        expectedHead: RevisionId | undefined;
        actualHead: RevisionId | undefined;
        /** `undefined` when the refused publication was a branch deletion. */
        proposedHead: RevisionId | undefined;
      }>;
    }>;

/**
 * Parse an externally supplied branch name: `revisionBranchNameSchema.parse`, kept as the shorthand its callers use.
 *
 * @param value - The branch name.
 * @returns The branch name.
 * @throws {z.ZodError} When git would refuse `value` as a branch name.
 * @public
 */
export const revisionBranchName = (value: string): RevisionBranchName => revisionBranchNameSchema.parse(value);

/**
 * The branch a project's history starts on, and the trunk History draws first.
 *
 * @public
 */
export const trunkBranchName: RevisionBranchName = revisionBranchName('main');
