import type { RevisionId } from '#algorithms/index.js';
import type { ChatName } from '@taucad/project-core/stored-chat-id';
import type { ChatId, CheckoutId, LeasedRunName, LeasedShellExecutionName, TurnId } from '#revision-ids.types.js';
/**
 * The attempt a turn event addresses, and the record its lease leaves on disk.
 *
 * Plain data, beside `turn.machine`, so the package root can re-export them
 * while `xstate` stays an optional peer (W5 RM-S9, D10, D14).
 */

/**
 * One attempt of one run of one turn: the key every turn verb and answer carries (D14).
 *
 * A run id alone is ambiguous across attempts and a turn id alone across runs
 * (L7 F9), so the actor id, the lease record and a revision's provenance all
 * name the whole key. The chat and turn ids are kinds (`@taucad/project-core`). The run is a run name
 * (`LeasedRunName`): a run id, or the legacy run id an earlier build admitted a run under (`req_…`), because a key
 * also addresses a lease such a run left, which the agent host settles and acknowledges like any other.
 *
 * @public
 */
export type TurnAttemptKey = Readonly<{ chatId: ChatId; turnId: TurnId; runId: LeasedRunName; attempt: number }>;

/**
 * The attempt a lease record names (`TurnLease`): a {@link TurnAttemptKey} whose chat is read as the record names it, a
 * chat id or the legacy name an earlier build wrote. Where an attempt is found from a record rather than from a live
 * turn: the lease that holds a checkout, a hold reconciliation reports, an execution the host releases.
 *
 * @public
 */
export type LeasedAttemptKey = Readonly<Omit<TurnAttemptKey, 'chatId'> & { chatId: ChatName }>;

/** Whether a turn's revision is the dirty base its placement found, or its result (RM-R9). @public */
export type TurnCut = 'base' | 'result';

/** The attempt a cut is minted for, and which of its two revisions it is. @public */
export type TurnCutOf = Readonly<{
  key: TurnAttemptKey;
  turnCut: TurnCut;
  /**
   * The person's request, as the host admitted it: a result cut is titled by its first line, shortened (Q9). Absent on
   * a base cut, and where the host sent none.
   */
  request?: string;
}>;

/**
 * One attempt's lease record, as `.tau/runs/<runId>.json` holds it (S7, TS-R13).
 *
 * Written before the attempt's first mint (RM-R12), so the lease directory
 * indexes every minted attempt; a restarted root adopts it (RM-R14).
 *
 * @public
 */
export type TurnLease = Readonly<{
  /**
   * The run, as the record names it: a run id, or the legacy run id an earlier build wrote (a `req_` run left by a
   * crashed build from before run ids had their own prefix), which still holds its checkout.
   */
  runId: LeasedRunName;
  turnId: TurnId;
  /**
   * The chat, as the record names it: a chat id, or the legacy name an earlier build wrote (a run left by a crashed
   * build from before chat ids had a format), which still holds its checkout.
   */
  chatId: ChatName;
  checkoutId: CheckoutId;
  /** The run's attempt; `0` on a record written before W5 (W8 TS-Q5). */
  attempt: number;
  /** The checkout's head when the record was written, which bounds find-or-cut; absent on an unborn branch. */
  headRevisionId?: RevisionId;
  /** Milliseconds since the Unix epoch. */
  startedAt: number;
  /**
   * The root instance that holds the attempt (RM-R8 narrowed): another root adopts or retires the record only while
   * this root's liveness mark is free. Absent on a record written before W8, which any root may adopt (TS-Q5).
   */
  holder?: string;
  /** Shell executions whose confirmed cleanup must precede retirement. Absent on legacy records. */
  executionIds?: readonly LeasedShellExecutionName[];
}>;
