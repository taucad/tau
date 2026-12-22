/**
 * `@taucad/revisions/turn-placement` — one project's turn-placement port over its revision root (W8 TS-S3, D9).
 *
 * The host's run actor (M1) is the only caller. Each verb addresses one attempt by `TurnAttemptKey`, carries a request
 * id every answer echoes (D14), and is answered `applied`, `replayed` or `refused`: a refusal is data, and a dead
 * session is the transport's error, never an answer (library-API policy §20).
 *
 * - **The root holds the attempts.** Turn actors keep the lease and the settlement that awaits `acknowledge` (D1,
 *   RM-R10), so `settlements` replays from them on subscribe. This adapter's own state is the table of tool ports.
 * - **Tools are revocable** (TS-R15, D13). `admit` hands out the attempt's tools over a view of its checkout;
 *   `abandon`, `complete` and {@link TurnPlacementAdapter.fence} revoke that view after every write it accepted has
 *   landed, and refuse every later call with `TOOL_PORT_REVOKED`.
 * - **One session.** An adapter is one placement session. A binding that opens a newer session fences the older one:
 *   its later requests are refused `SESSION_FENCED` and its tools revoked, while the root keeps its turn actors
 *   (TS-R6).
 *
 * `@taucad/revisions` cannot import `@taucad/agent-host`, so the port's shapes are written here structurally and stay
 * module-private; `packages/host` proves the two agree by assigning this adapter to agent-host's `TurnPlacementPort`
 * (TS-S0 Q2).
 */

import { waitFor } from 'xstate';

import { readChatRecord } from '#chat-ref.js';
import { liveCheckoutId } from '#checkout-id.js';
import type { Checkout } from '#revision-port.js';
import { describeTurnRelease } from '#revision-effects.js';
import type {
  ProjectRevisions,
  RevisionFileSystem,
  TurnConflictedEvent,
  TurnFailedEvent,
  TurnFinalizedEvent,
} from '#revision-effects.js';
import { selectTurnAnnouncement } from '#turn.machine.js';
import type { TurnAnnouncement, TurnFailureCode } from '#turn.machine.js';
import type { LeasedAttemptKey, TurnAttemptKey } from '#turn.types.js';
import type { RevisionId } from '#algorithms/index.js';
import { checkoutIdSchema } from '@taucad/project-core/checkout-id';
import type { ChatId, CheckoutId, LeasedRunName, PlacementRequestId, TurnId } from '#revision-ids.types.js';

type Attempted<Row> = Row & Readonly<{ attempt: number }>;
type SettlementRow =
  | Attempted<TurnFinalizedEvent>
  | Attempted<TurnConflictedEvent>
  | Attempted<TurnFailedEvent & Readonly<{ code: string; revisionId?: RevisionId }>>;

type Request = Readonly<{ requestId: PlacementRequestId; key: TurnAttemptKey }>;
type Refused<Code extends string> = Readonly<{
  requestId: PlacementRequestId;
  status: 'refused';
  code: Code;
  message: string;
  details?: Readonly<Record<string, unknown>>;
}>;
type Answer<Result extends Readonly<Record<string, unknown>>, Code extends string> =
  | (Readonly<{ requestId: PlacementRequestId; status: 'applied' | 'replayed' }> & Result)
  | Refused<Code>;
type Nothing = Readonly<Record<never, never>>;
type Placement<Tools> = Readonly<{
  checkoutId: CheckoutId;
  branch?: string;
  baseRevisionId?: RevisionId;
  mode: 'direct' | 'candidate';
  root: string;
  tools: Tools;
}>;
type Held = Readonly<{ key: LeasedAttemptKey; checkoutId: CheckoutId }>;
type Fact =
  | Readonly<{ kind: 'changed'; key: TurnAttemptKey; checkoutId: CheckoutId }>
  | Readonly<{ kind: 'settled'; key: TurnAttemptKey; row: SettlementRow }>
  | (Readonly<{ kind: 'leaseHeld' }> & Held);
type Fenced = 'SESSION_FENCED';
type AdmitCode =
  | 'CHECKOUT_UNKNOWN'
  | 'BRANCH_UNAVAILABLE'
  | 'CHECKOUT_CONFLICT'
  | 'BASE_CUT_FAILED'
  | 'TURN_ALREADY_LEASED'
  | 'REVISIONS_UNAVAILABLE'
  | Fenced;

/**
 * One placement session over a project's revision root: the verbs of agent-host's `TurnPlacementPort`, plus the
 * session fence its binding calls when a newer session opens.
 *
 * @public
 */
export type TurnPlacementAdapter<Tools> = Readonly<{
  admit: (
    /** `checkoutId` is the agent host's, parsed here: a value that is not a checkout id is refused as unknown. */
    input: Request & Readonly<{ checkoutId?: string | undefined; request?: string | undefined }>,
  ) => Promise<Answer<Readonly<{ placement: Placement<Tools> }>, AdmitCode>>;
  complete: (
    input: Request & Readonly<{ cut: boolean }>,
  ) => Promise<Answer<Nothing, 'TURN_UNKNOWN' | 'CUT_FAILED' | 'LEASE_HELD_ELSEWHERE' | Fenced>>;
  abandon: (input: Request) => Promise<Answer<Nothing, 'TURN_UNKNOWN' | Fenced>>;
  reconcile: (
    input: Readonly<{ requestId: PlacementRequestId; chatId?: ChatId | undefined }>,
  ) => Promise<Answer<Readonly<{ held: readonly Held[] }>, 'REVISIONS_UNAVAILABLE' | Fenced>>;
  settlements: (input: Readonly<{ signal: AbortSignal }>) => AsyncIterable<Fact>;
  acknowledge: (input: Request) => Promise<Answer<Nothing, 'LEASE_HELD_ELSEWHERE' | 'REVISIONS_BUSY' | Fenced>>;
  /** Record a chat's ref now, after its host wrote a live run's heartbeat (XD3). */
  publish: (
    input: Readonly<{ requestId: PlacementRequestId; chatId: ChatId }>,
  ) => Promise<Answer<Nothing, Fenced | 'CHAT_NOT_SHARED'>>;
  /**
   * Pull the project's remote now (XD3): another device's run on a chat has been quiet here a while, and only pulls can
   * show whether it stayed quiet there for the staleness bound. Answered once asked, not once pulled. Refused
   * `CHAT_NOT_SHARED` where this device cannot pull the chat (round 27): no remote, chat sync off, or no record identity.
   */
  pull: (
    input: Readonly<{ requestId: PlacementRequestId; chatId?: ChatId | undefined }>,
  ) => Promise<Answer<Nothing, Fenced | 'CHAT_NOT_SHARED'>>;
  /**
   * End this session (TS-R6): its later requests are refused `SESSION_FENCED`, its tools are revoked once their
   * accepted writes land, and its `settlements` listens end. The root keeps every turn actor.
   */
  fence: () => Promise<void>;
}>;

/**
 * Options for {@link createTurnPlacementPort}.
 *
 * @public
 */
export type TurnPlacementPortOptions<Tools> = Readonly<{
  /** The project's revisions from `createProjectRevisionsActor`: its root, and the store reads beside it. */
  revisions: Pick<ProjectRevisions, 'actor' | 'turns'> & Partial<Pick<ProjectRevisions, 'pullsChats'>>;
  /**
   * Turn the attempt's view of its checkout into what this binding hands its host: a tool registry on Node, a
   * transferable bridge port in the file-manager worker. The adapter owns the view and revokes it.
   */
  openTools: (
    input: Readonly<{ key: TurnAttemptKey; filesystem: RevisionFileSystem; checkout: Checkout; root: string }>,
  ) => Tools;
  /**
   * Where a checkout's files are in this host's namespace, which the grant names as its `root` (an external agent's
   * cwd). Default: the checkout's own `root`; a disk host maps the live checkout's route to its workspace directory.
   */
  root?: ((checkout: Checkout) => string) | undefined;
  /**
   * Wait until this host's change feed has reported every write so far (E1), so a cut re-reads only the paths it was
   * told of: before an admission (the dirty base holds the person's last writes, not the agent's) and before a
   * completion cut (the agent's last writes). A host whose feed is not complete omits it.
   */
  settle?: (() => Promise<void>) | undefined;
  /**
   * How long an admission waits for the checkout of a branch this device has only as a ref to open (XD4), in
   * milliseconds; past it the admission is refused `REVISIONS_UNAVAILABLE` (`wait`). Default
   * {@link checkoutOpenMilliseconds}.
   */
  checkoutOpenBound?: number | undefined;
  /**
   * Report each admission's timing once it is answered (W8 diagnostics), counting the activity sources given. A
   * report that throws is dropped; it never changes the answer.
   */
  admissionTiming?:
    | Readonly<{
        activity?: Readonly<Partial<Record<TurnAdmissionActivitySource, TurnAdmissionActivityMeter>>>;
        report: (timing: TurnAdmissionTiming) => void;
      }>
    | undefined;
}>;

/**
 * What an admission's timing counts besides its own phases: the Git processes and the filesystem bridge calls that
 * finished while it ran. Each source is a meter its host already times (`gitCommandActivity` from
 * `@taucad/revisions/node`, `fileSystemBridgeActivity` from `@taucad/fs-bridge`).
 *
 * @public
 */
export type TurnAdmissionActivitySource = 'git' | 'bridge';

/**
 * What finished of one activity source while an admission ran. Durations are in milliseconds.
 *
 * @public
 */
export type TurnAdmissionActivity = Readonly<{
  count: number;
  totalMilliseconds: number;
  longestMilliseconds: number;
}>;

/**
 * A meter an admission opens a window on: `gitCommandActivity`, `fileSystemBridgeActivity`, or a host's own. One
 * with `during` is also told that the admission is the span its work runs in, which `gitCommandActivity` names on
 * each slow Git process.
 *
 * @public
 */
export type TurnAdmissionActivityMeter = Readonly<{
  open: () => Readonly<{ close: () => TurnAdmissionActivity }>;
  during?: <Result>(phase: 'admission', run: () => Promise<Result>) => Promise<Result>;
}>;

/**
 * One admission's timing, reported when the placement answers it (W8 diagnostics). Ids and milliseconds only: no
 * path, content or message. A phase the admission did not reach is absent.
 *
 * @public
 */
export type TurnAdmissionTiming = Readonly<{
  requestId: PlacementRequestId;
  chatId: ChatId;
  turnId: TurnId;
  runId: LeasedRunName;
  attempt: number;
  /** How the admission was answered; `failed` when it threw. */
  status: 'applied' | 'replayed' | 'refused' | 'failed';
  /** The refusal's code, when refused. */
  code?: string;
  /** The placed checkout's id, when placed. */
  checkoutId?: CheckoutId;
  totalMilliseconds: number;
  phases: Readonly<
    Partial<Record<'heldElsewhere' | 'recordedCheckout' | 'placeIntent' | 'settle' | 'admitTurn' | 'grant', number>>
  >;
  activity: Readonly<Partial<Record<TurnAdmissionActivitySource, TurnAdmissionActivity>>>;
  /** The longest single Git process or bridge call while it ran, when any finished. */
  longest?: Readonly<{ source: TurnAdmissionActivitySource; milliseconds: number }>;
}>;

/**
 * How long an admission waits for a branch's checkout to open before it refuses retryably: thirty seconds (XD4). An add
 * the root never answers would otherwise hold the chat's admission for ever.
 *
 * @public
 */
export const checkoutOpenMilliseconds = 30_000;

type AdmitInput = Parameters<TurnPlacementAdapter<unknown>['admit']>[0];
type AdmitAnswer<Tools> = Awaited<ReturnType<TurnPlacementAdapter<Tools>['admit']>>;
type AdmissionPhases = { -readonly [Phase in keyof TurnAdmissionTiming['phases']]: number };

/* Run one admission phase, recording its milliseconds. */
const timed = async <Result>(
  phases: AdmissionPhases,
  phase: keyof AdmissionPhases,
  run: () => Promise<Result>,
): Promise<Result> => {
  const start = performance.now();
  try {
    return await run();
  } finally {
    phases[phase] = performance.now() - start;
  }
};

/* Answer one admission while counting its phases and the activity it waited on, then report them (W8 diagnostics). */
const timedAdmission = async <Tools>(
  timing: NonNullable<TurnPlacementPortOptions<Tools>['admissionTiming']>,
  input: AdmitInput,
  admitAttempt: (input: AdmitInput, phases: AdmissionPhases) => Promise<AdmitAnswer<Tools>>,
): Promise<AdmitAnswer<Tools>> => {
  const windows = Object.entries(timing.activity ?? {}).map(
    ([source, meter]) => [source as TurnAdmissionActivitySource, meter.open()] as const,
  );
  const phases: AdmissionPhases = {};
  const start = performance.now();
  let answer: AdmitAnswer<Tools> | undefined;
  const attempt = async (): Promise<AdmitAnswer<Tools>> => admitAttempt(input, phases);
  const scoped = Object.values(timing.activity ?? {}).find((meter) => meter.during !== undefined);
  try {
    answer = await (scoped?.during === undefined ? attempt() : scoped.during('admission', attempt));
    return answer;
  } finally {
    const totalMilliseconds = performance.now() - start;
    const activity: Partial<Record<TurnAdmissionActivitySource, TurnAdmissionActivity>> = {};
    let longest: { source: TurnAdmissionActivitySource; milliseconds: number } | undefined;
    for (const [source, window] of windows) {
      const totals = window.close();
      activity[source] = totals;
      if (totals.count > 0 && totals.longestMilliseconds > (longest?.milliseconds ?? -1)) {
        longest = { source, milliseconds: totals.longestMilliseconds };
      }
    }
    try {
      timing.report({
        requestId: input.requestId,
        ...input.key,
        status: answer?.status ?? 'failed',
        ...(answer?.status === 'refused' ? { code: answer.code } : { checkoutId: answer?.placement.checkoutId }),
        totalMilliseconds,
        phases,
        activity,
        ...(longest && { longest }),
      });
    } catch {
      /* A diagnostic sink that fails never changes an admission's answer. */
    }
  }
};

/** A root answer the adapter waits on, per attempt. */
type Heard =
  | Readonly<{ type: 'placed'; checkoutId: CheckoutId | undefined; branch?: string; baseRevisionId?: RevisionId }>
  | Readonly<{ type: 'refused'; code: string | undefined; reason: string }>
  | Readonly<{ type: 'published' }>
  | Readonly<{ type: 'cutRefused'; code: TurnFailureCode | undefined; reason: string; cutFailures: number }>
  | Readonly<{ type: 'retired' }>
  | Readonly<{ type: 'acknowledgeRefused'; code: string | undefined; reason: string }>
  /* The session was fenced or its root stopped: nothing will answer the wait (P9). */
  | Readonly<{ type: 'fenced' }>;

type FencedHeard = Extract<Heard, { type: 'fenced' }>;

/** A checkout view whose calls are refused once revoked; `revoke` waits for the calls it accepted to settle. */
type Revocable = Readonly<{
  view: RevisionFileSystem;
  revoked: () => boolean;
  changed: () => boolean;
  revoke: () => Promise<void>;
  /** Refuse later calls now, without waiting: the attempt is retired, so nothing waits on its writes. */
  close: () => void;
}>;

type ToolEntry<Tools> = Readonly<{ placement: Omit<Placement<Tools>, 'tools'>; tools: Tools; revocable: Revocable }>;

const attemptIdOf = (key: Pick<LeasedAttemptKey, 'runId' | 'attempt'>): string => `${key.runId}/${String(key.attempt)}`;

const toolPortRevoked = (): Error =>
  Object.assign(new Error('This turn has ended, so its files can no longer be changed. Nothing was written.'), {
    name: 'ToolPortRevokedError',
    code: 'TOOL_PORT_REVOKED',
  });

/** Filesystem members that answer synchronously; every other member returns a promise. */
const synchronousMembers: ReadonlySet<PropertyKey> = new Set<keyof RevisionFileSystem>(['readFileStream', 'dispose']);

const revocable = (
  filesystem: RevisionFileSystem,
  versioned: (path: string) => boolean,
  changed: () => void,
): Revocable => {
  let revoked = false;
  let confirmed = false;
  const accepted = new Set<Promise<unknown>>();
  const view = new Proxy(filesystem, {
    get: (target, property, receiver): unknown => {
      const value: unknown = Reflect.get(target, property, receiver);
      if (typeof value !== 'function') {
        return value;
      }
      if (synchronousMembers.has(property)) {
        // A stream or a disposal is answered at once; wrapping it in a promise breaks every bounded reader.
        return (...args: unknown[]): unknown => {
          if (revoked) {
            throw toolPortRevoked();
          }
          // oxlint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- a filesystem member, called as itself.
          return (value as (...parameters: unknown[]) => unknown).apply(target, args);
        };
      }
      return async (...args: unknown[]): Promise<unknown> => {
        if (revoked) {
          throw toolPortRevoked();
        }
        const call = async (): Promise<unknown> => {
          // oxlint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- a filesystem member, called as itself.
          const invoke = async (): Promise<unknown> =>
            (value as (...parameters: unknown[]) => unknown).apply(target, args);
          const [input] = args;
          if (confirmed) {
            return invoke();
          }
          if ((property === 'writeFile' || property === 'unlink') && typeof input === 'string' && versioned(input)) {
            const data = args[1];
            if (property === 'unlink' || typeof data === 'string' || data instanceof Uint8Array) {
              /* Plain writes and deletes have no receipt. Use the authority's checked comparison; contention or an unsupported
               * comparison preserves the original mutation semantics but establishes no turn-change proof. */
              const ownedData =
                typeof data === 'string' ? data : data instanceof Uint8Array ? new Uint8Array(data) : undefined;
              const expected = await filesystem.readFile(input).catch(() => undefined);
              if (expected !== undefined || (property === 'writeFile' && !(await filesystem.exists(input)))) {
                try {
                  const preconditions = [{ path: input, expected: expected ?? null }];
                  const result =
                    property === 'unlink'
                      ? await filesystem.deleteFileChecked({ path: input, preconditions })
                      : await filesystem.writeFileChecked({ path: input, data: ownedData!, preconditions });
                  if (result.status !== 'conflict') {
                    if (result.status === 'applied') {
                      confirmed = true;
                      changed();
                    }
                    return undefined;
                  }
                } catch (error) {
                  if (
                    typeof error === 'object' &&
                    error !== null &&
                    'applicationState' in error &&
                    error.applicationState !== 'known-not-applied'
                  ) {
                    throw error;
                  }
                  if (
                    !(error instanceof TypeError) &&
                    !(
                      typeof error === 'object' &&
                      error !== null &&
                      'code' in error &&
                      error.code === 'CHECKED_WRITE_UNSUPPORTED'
                    )
                  ) {
                    throw error;
                  }
                }
              }
            }
            return invoke();
          }
          const isVersionedMutation =
            (property === 'writeFileChecked' || property === 'deleteFileChecked') &&
            typeof input === 'object' &&
            input !== null &&
            'path' in input &&
            typeof input.path === 'string' &&
            versioned(input.path);
          const result = await invoke();
          if (
            isVersionedMutation &&
            typeof result === 'object' &&
            result !== null &&
            'status' in result &&
            result.status === 'applied'
          ) {
            confirmed = true;
            changed();
          }
          return result;
        };
        const result = call();
        accepted.add(result);
        try {
          return await result;
        } finally {
          accepted.delete(result);
        }
      };
    },
  });
  return {
    view,
    revoked: () => revoked,
    changed: () => confirmed,
    revoke: async () => {
      revoked = true;
      await Promise.allSettled(accepted);
    },
    close: () => {
      revoked = true;
    },
  };
};

const admitMessage = (code: AdmitCode, checkoutId: CheckoutId | undefined, reason: string): string => {
  switch (code) {
    case 'CHECKOUT_UNKNOWN': {
      return `Checkout ${checkoutId ?? ''} no longer exists in this project, so the agent did not start. Choose another checkout for this chat.`;
    }
    case 'BRANCH_UNAVAILABLE': {
      return 'This chat works on a branch this device doesn’t have yet, so the agent didn’t start. Send again once this device has the latest changes, or choose another branch for this chat.';
    }
    case 'CHECKOUT_CONFLICT': {
      return `Checkout ${checkoutId ?? ''} cannot take this turn: ${reason} Resolve the checkout, then send again.`;
    }
    case 'BASE_CUT_FAILED': {
      return `The files already in checkout ${checkoutId ?? ''} could not be saved before the agent started, so it did not start: ${reason}`;
    }
    case 'TURN_ALREADY_LEASED': {
      return 'This run still holds another attempt; this attempt can be placed once that one settles.';
    }
    case 'REVISIONS_UNAVAILABLE': {
      return `The project's revision store could not place this turn, so it was not started: ${reason}`;
    }
    case 'SESSION_FENCED': {
      return 'This placement session was replaced by a newer one; send requests to the newer session.';
    }
  }
};

const refused = <Code extends string>(
  answer: Readonly<{
    requestId: PlacementRequestId;
    code: Code;
    message: string;
    details?: Readonly<Record<string, unknown>>;
  }>,
): Refused<Code> => ({ ...answer, status: 'refused' });

const fencedAnswer = (requestId: PlacementRequestId): Refused<Fenced> =>
  refused({ requestId, code: 'SESSION_FENCED', message: admitMessage('SESSION_FENCED', undefined, '') });

/**
 * Create one placement session over a project's revision root (D9, TS-S3).
 *
 * Node calls it in process beside `createProjectRevisionsActor`; the browser's file-manager worker serves it on the
 * placement session the page brokers. `Tools` is inferred from `openTools`.
 *
 * @param options - The project's revisions and how to hand out an attempt's tools.
 * @returns The session: the six port verbs and its fence.
 * @public
 *
 * @example <caption>A Node host places turns in process</caption>
 * ```typescript
 * import { NodeFsProvider } from '@taucad/filesystem/backend/node';
 * import { createProjectRevisionsActor } from '@taucad/revisions/revision-effects';
 * import { createNativeGitRevisionPort } from '@taucad/revisions/node';
 * import { createTurnPlacementPort } from '@taucad/revisions/turn-placement';
 *
 * const revisions = createProjectRevisionsActor({
 *   port: createNativeGitRevisionPort({ repositoryPath: '/srv/project' }),
 *   projectId: 'project-1',
 *   filesystem: () => new NodeFsProvider('/srv/project'),
 * });
 * revisions.actor.start();
 * const placement = createTurnPlacementPort({ revisions, openTools: ({ filesystem }) => filesystem });
 * const key = { chatId: 'chat-1', turnId: 'turn-1', runId: 'run-1', attempt: 1 };
 * const answer = await placement.admit({ requestId: 'plr_0123456789abcdefghijk', key });
 * ```
 */
// oxlint-disable-next-line eslint/max-lines-per-function -- one session's closure over its root, tool table and listeners.
export const createTurnPlacementPort = <Tools>(
  options: TurnPlacementPortOptions<Tools>,
): TurnPlacementAdapter<Tools> => {
  const { actor, turns } = options.revisions;
  const tools = new Map<string, ToolEntry<Tools>>();
  const waiters = new Map<string, Set<(heard: Heard) => boolean>>();
  const subscribers = new Set<() => void>();
  const queues = new Set<Fact[]>();
  let fenced = false;
  const isFenced = (): boolean => fenced;
  /* Rows are built in the order their facts arrive, and a verb's answer follows its row onto `settlements` (TS-R4). */
  let publishing: Promise<void> = Promise.resolve();

  const hear = (key: TurnAttemptKey, heard: Heard): void => {
    for (const waiter of waiters.get(attemptIdOf(key)) ?? []) {
      if (waiter(heard)) {
        waiters.get(attemptIdOf(key))?.delete(waiter);
      }
    }
  };

  /* Register before the root is told, so an answer the root gives synchronously is not missed. */
  const listen = <Result>(
    key: TurnAttemptKey,
    pick: (heard: Heard) => Result | undefined,
  ): Readonly<{
    answer: Promise<Result | FencedHeard>;
    cancel: () => void;
  }> => {
    const { promise, resolve } = Promise.withResolvers<Result | FencedHeard>();
    const id = attemptIdOf(key);
    const waiter = (heard: Heard): boolean => {
      if (heard.type === 'fenced') {
        resolve(heard);
        return true;
      }
      const result = pick(heard);
      if (result === undefined) {
        return false;
      }
      resolve(result);
      return true;
    };
    const set = waiters.get(id) ?? new Set();
    set.add(waiter);
    waiters.set(id, set);
    return {
      answer: promise,
      cancel: () => {
        set.delete(waiter);
      },
    };
  };

  /* TS-R6, P9: a fence or the root's stop answers every outstanding wait `fenced`, so no in-process verb hangs. */
  const stop = (): void => {
    fenced = true;
    for (const set of waiters.values()) {
      for (const waiter of set) {
        waiter({ type: 'fenced' });
      }
    }
    waiters.clear();
  };

  const push = (fact: Fact): void => {
    for (const queue of queues) {
      queue.push(fact);
    }
    for (const wake of subscribers) {
      wake();
    }
  };

  const rowOf = async (announcement: TurnAnnouncement): Promise<SettlementRow> => {
    if (announcement.type === 'turnReleased') {
      const failure = describeTurnRelease(announcement) ?? {
        type: 'turn.failed',
        turnId: announcement.turnId,
        runId: announcement.runId,
        chatId: announcement.chatId,
        checkoutId: announcement.checkoutId,
        reason: announcement.reason ?? 'The turn ended before it recorded a revision.',
      };
      return {
        ...failure,
        /* Every `turn.failed` carries a code (TS-S9); a release without one is the attempt let go. */
        code: failure.code ?? 'TURN_RELEASED',
        attempt: announcement.attempt,
        /* A base the attempt minted before it was released (D10). */
        ...(announcement.revisionId === undefined ? {} : { revisionId: announcement.revisionId }),
      };
    }
    if (announcement.type === 'turnConflicted') {
      return {
        type: 'turn.conflicted',
        turnId: announcement.turnId,
        runId: announcement.runId,
        chatId: announcement.chatId,
        checkoutId: announcement.checkoutId,
        attempt: announcement.attempt,
      };
    }
    const { type: _type, ...settlement } = announcement;
    try {
      return { ...(await turns.describe(settlement)), attempt: announcement.attempt };
    } catch {
      /* The graph facts are a view of the revision, which stays the record (D10); the row still names it. */
      return {
        type: 'turn.finalized',
        turnId: settlement.turnId,
        runId: settlement.runId,
        chatId: settlement.chatId,
        projectId: actor.getSnapshot().context.projectId,
        checkoutId: settlement.checkoutId,
        ...(settlement.revisionId === undefined ? {} : { revisionId: settlement.revisionId }),
        ...(settlement.branch === undefined ? {} : { branch: settlement.branch }),
        changedPaths: [],
        trigger: 'turn',
        runIds: settlement.runIds.toSorted(),
        attempt: announcement.attempt,
      };
    }
  };

  const keyOfAnnouncement = (announcement: TurnAnnouncement): TurnAttemptKey => ({
    chatId: announcement.chatId,
    turnId: announcement.turnId,
    runId: announcement.runId,
    attempt: announcement.attempt,
  });

  const publish = (announcement: TurnAnnouncement): void => {
    const key = keyOfAnnouncement(announcement);
    const previous = publishing;
    // async-iife: bootstrap -- the root's emit is synchronous; rows join one ordered chain that `fence` awaits.
    publishing = (async (): Promise<void> => {
      await previous;
      push({ kind: 'settled', key, row: await rowOf(announcement) });
      hear(key, { type: 'published' });
    })();
  };

  /*
   * RM-R8 narrowed: a record another live root holds is refused `LEASE_HELD_ELSEWHERE`, and this session waits once per
   * run for that root's mark. Its release is a `leaseHeld` fact, so the host queues the reconcile that can now settle
   * it (TS-R16); a fenced session stops waiting.
   */
  const watching = new Set<string>();
  const watch = new AbortController();
  const watchHolder = (key: TurnAttemptKey): void => {
    if (watching.has(key.runId)) {
      return;
    }
    watching.add(key.runId);
    const wait = async (): Promise<void> => {
      try {
        await turns.holderReleased(key.runId, watch.signal);
        const leases = await turns.leases();
        const record = leases.find((lease) => lease.runId === key.runId);
        if (record !== undefined && !watch.signal.aborted) {
          push({ kind: 'leaseHeld', key, checkoutId: record.checkoutId });
        }
      } catch {
        /* Aborted by the fence, or the store went away with the session. */
      } finally {
        watching.delete(key.runId);
      }
    };
    void wait();
  };
  const heldElsewhere = (requestId: PlacementRequestId, key: TurnAttemptKey): Refused<'LEASE_HELD_ELSEWHERE'> => {
    watchHolder(key);
    return refused({
      requestId,
      code: 'LEASE_HELD_ELSEWHERE',
      message: `Attempt ${String(key.attempt)} of run ${key.runId} is held by another open revisions root; it settles there, or here once that root closes.`,
    });
  };
  /* An attempt with no actor here is taken over only through the record's section (RM-R8 narrowed, RM-R14). */
  const heldByAnotherRoot = async (key: TurnAttemptKey): Promise<boolean> =>
    actor.getSnapshot().context.turnRefs[attemptIdOf(key)] === undefined && (await turns.claim(key.runId)) === 'held';

  const drop = (key: TurnAttemptKey): void => {
    tools.get(attemptIdOf(key))?.revocable.close();
    tools.delete(attemptIdOf(key));
  };

  const subscriptions = [
    actor.on('turnPlaced', (event) => {
      hear(event.key, {
        type: 'placed',
        checkoutId: event.checkoutId,
        ...(event.branch === undefined ? {} : { branch: event.branch }),
        ...(event.baseRevisionId === undefined ? {} : { baseRevisionId: event.baseRevisionId }),
      });
    }),
    actor.on('turnRefused', (event) => {
      drop(event.key);
      hear(event.key, { type: 'refused', code: event.code, reason: event.reason });
    }),
    actor.on('turnFinalized', (event) => {
      publish(event);
    }),
    actor.on('turnConflicted', (event) => {
      publish(event);
    }),
    actor.on('turnReleased', (event) => {
      publish({ ...event, reason: event.reason, code: event.code });
    }),
    actor.on('turnCutRefused', (event) => {
      hear(event.key, { type: 'cutRefused', code: event.code, reason: event.reason, cutFailures: event.cutFailures });
    }),
    actor.on('turnRetired', (event) => {
      drop(event.key);
      hear(event.key, { type: 'retired' });
    }),
    actor.on('acknowledgeRefused', (event) => {
      hear(event.key, { type: 'acknowledgeRefused', code: event.code, reason: event.reason });
    }),
    actor.on('leaseHeld', (event) => {
      push({ kind: 'leaseHeld', key: event.key, checkoutId: event.checkoutId });
    }),
    actor.subscribe({ complete: stop, error: stop }),
  ];

  /* An acknowledged attempt's row is durable in its chat's log: sync records the chats (the host's former relay did). */
  const recordsChanged = (): void => {
    actor.send({ type: 'sync', event: { type: 'recordsChanged' } });
  };

  /* The registry lists the lease records before a verb reads them; it answers even with no checkout (RM-R11). */
  const registryAnswered = async (): Promise<void> => {
    await waitFor(actor, (snapshot) => snapshot.context.registrySettled);
  };

  /* TS-R12: the chat record's checkout, when the person named none; unreadable is none, and the root takes the live one. */
  const recordedCheckout = async (chatId: ChatId): Promise<CheckoutId | undefined> => {
    try {
      await registryAnswered();
      const live = actor.getSnapshot().context.liveCheckoutId;
      if (live === undefined) {
        return undefined;
      }
      const opened = await turns.open(live);
      if (opened === undefined) {
        return undefined;
      }
      const text = await readChatRecord(opened.filesystem, chatId);
      const record: unknown = text === undefined ? undefined : JSON.parse(text);
      const recorded =
        typeof record === 'object' && record !== null && 'checkoutId' in record ? record.checkoutId : undefined;
      /* A recorded value that is not a checkout id is set aside, as if the chat had recorded none (ID3). */
      return checkoutIdSchema.safeParse(recorded).data;
    } catch {
      return undefined;
    }
  };

  const announcementFor = (key: TurnAttemptKey): TurnAnnouncement | undefined => {
    const ref = actor.getSnapshot().context.turnRefs[attemptIdOf(key)];
    return ref === undefined ? undefined : selectTurnAnnouncement(ref.getSnapshot());
  };

  const admitCodeOf = (code: string | undefined, checkoutId: CheckoutId | undefined): AdmitCode => {
    if (code === 'TURN_ALREADY_LEASED' || code === 'BASE_CUT_FAILED') {
      return code;
    }
    if (code === 'CHECKOUT_CONFLICT' || code === 'LEASE_UNAVAILABLE') {
      /*
       * Today's `CHECKOUT_CONFLICT` also means "the id names no checkout"; that half has its own code (TS-S0 Q4).
       * `placeIntent` answers every id this device cannot place before the root; one that vanished since is gone.
       */
      const known = actor.getSnapshot().context.checkouts.some((checkout) => checkout.id === checkoutId);
      return checkoutId !== undefined && !known ? 'CHECKOUT_UNKNOWN' : 'CHECKOUT_CONFLICT';
    }
    return 'REVISIONS_UNAVAILABLE';
  };

  /*
   * XD4: open a linked checkout of `branch` through the registry, its one writer (P3), and answer with its id. Another
   * admission that opened it first is the same answer. Nothing is branched: an unborn branch has no head to open.
   */
  const materialize = async (
    key: TurnAttemptKey,
    branch: string,
  ): Promise<Readonly<{ checkoutId: CheckoutId }> | Readonly<{ refused: string }>> => {
    const holding = (): CheckoutId | undefined =>
      actor.getSnapshot().context.checkouts.find((checkout) => checkout.branch === branch)?.id;
    /* Named by the attempt, so no other session's add over this root shares it (RM-R11). */
    const requestId = `turn-placement:checkout:${attemptIdOf(key)}`;
    const failed = Promise.withResolvers<Readonly<{ reason: string; code: string | undefined }>>();
    const subscription = actor.on('checkoutFailed', (event) => {
      if (event.requestId === requestId) {
        failed.resolve({ reason: event.reason, code: event.code });
      }
    });
    const done = new AbortController();
    const bound = options.checkoutOpenBound ?? checkoutOpenMilliseconds;
    const expired = Promise.withResolvers<undefined>();
    const timer = setTimeout(() => {
      expired.resolve(undefined);
    }, bound); // Bound: checkoutOpenMilliseconds.
    /* A bound never keeps a host's process open at shutdown (Node's timers). */
    (timer as { unref?: () => void }).unref?.();
    try {
      actor.send({ type: 'addCheckout', requestId, branch, from: '' });
      /* The registry answers every add by its id (RM-R11); a stopped root ends the wait too. */
      const opened = async (): Promise<string | undefined> => {
        try {
          await waitFor(actor, () => holding() !== undefined, { signal: done.signal });
          return undefined;
        } catch {
          return 'The project closed before the branch was opened.';
        }
      };
      type Outcome =
        | Readonly<{ kind: 'opened'; reason: string | undefined }>
        | Readonly<{ kind: 'failed'; reason: string; code: string | undefined }>
        | Readonly<{ kind: 'expired'; reason?: undefined }>;
      const waiting = opened();
      const first = await Promise.race<Outcome>([
        waiting.then((reason): Outcome => ({ kind: 'opened', reason })),
        failed.promise.then((failure): Outcome => ({ kind: 'failed', ...failure })),
        expired.promise.then((): Outcome => ({ kind: 'expired' })),
      ]);
      /* Another admission's add of the same branch won (`CHECKOUT_CONFLICT`): its checkout reaches this root's view
       * just after the refusal, so this one waits for it, within the same bound. */
      const settled =
        first.kind === 'failed' && first.code === 'CHECKOUT_CONFLICT' && holding() === undefined
          ? await Promise.race([waiting.then(() => first), expired.promise.then(() => first)])
          : first;
      const checkoutId = holding();
      if (checkoutId !== undefined) {
        return { checkoutId };
      }
      return {
        refused:
          settled.kind === 'expired'
            ? `Branch ${branch} was not opened within ${String(bound)} ms.`
            : (settled.reason ?? `Branch ${branch} could not be opened.`),
      };
    } finally {
      clearTimeout(timer);
      done.abort();
      subscription.unsubscribe();
    }
  };

  /*
   * XD4: whether a branch this device lacks may still arrive: only a project that syncs with a remote can bring one.
   * Without that evidence a missing branch is gone for good, and waiting on it would hold the chat forever. Round 28:
   * the evidence is a remotes read that settled on none (`none`), never a read still running or one that failed, whose
   * `kind` is `'none'` too: a read failure is never taken for no remote. A failed read retries (`retrying`), so it
   * settles on one or the other. Tau #1098: nor is a `failed` with no remote recorded, a connect that failed and undid
   * its own write: the project still syncs with no remote, and waiting on one would hold the chat until it is reopened.
   */
  const branchMayArrive = (): boolean => {
    const remote = actor.getSnapshot().children.remote?.getSnapshot();
    if (remote === undefined || remote.value === 'none') {
      return false;
    }
    return !(remote.value === 'failed' && remote.context.remote === undefined);
  };

  /*
   * Tau #1098: whether another device reads this project's chats, one answer for `publish` and `pull`, and so for the
   * heartbeat the host writes only while a publish applies. A remote may bring a branch, and the root pulls this
   * project's chats (a root without the answer does). An answer that fails rejects the verb, which its host reads as
   * no evidence either way.
   */
  const sharesChats = async (): Promise<boolean> =>
    branchMayArrive() && (await options.revisions.pullsChats?.()) !== false;

  /*
   * XD4: where the placement intent is on this device. A checkout id derives from its branch, so the branch is the
   * portable fact and the checkout device state: an id this device has no checkout for runs on the checkout that holds
   * its branch, or on one opened for it. Never on a checkout this device removed, or one of a branch it saw removed:
   * that intent is refused for good (`CHECKOUT_UNKNOWN`), never opened again. An id no local branch derives, or one
   * that derives an unborn branch no checkout holds, waits (`BRANCH_UNAVAILABLE`) only while a remote may still bring
   * the branch; otherwise it is `CHECKOUT_UNKNOWN`. A device that cannot read its branches or its removal record
   * refuses retryably (`REVISIONS_UNAVAILABLE`): a read failure is never taken for a removal.
   */
  const placeIntent = async (
    key: TurnAttemptKey,
    intent: CheckoutId | undefined,
  ): Promise<Readonly<{ checkoutId: CheckoutId | undefined }> | Readonly<{ refused: string; code: AdmitCode }>> => {
    if (intent === undefined) {
      return { checkoutId: undefined };
    }
    try {
      await registryAnswered();
    } catch {
      return { refused: 'The checkout registry did not answer.', code: 'REVISIONS_UNAVAILABLE' };
    }
    const { checkouts } = actor.getSnapshot().context;
    if (checkouts.some((checkout) => checkout.id === intent)) {
      return { checkoutId: intent };
    }
    /* A device that cannot read its branches, or its record of removed checkouts, cannot tell yet: it refuses for now.
     * Only a recorded removal refuses for good. */
    let derived: Awaited<ReturnType<typeof turns.branchOf>>;
    try {
      derived = await turns.branchOf(intent);
    } catch {
      return { refused: 'The branches could not be read.', code: 'REVISIONS_UNAVAILABLE' };
    }
    const missing: Readonly<{ refused: string; code: AdmitCode }> = {
      refused: '',
      code: branchMayArrive() ? 'BRANCH_UNAVAILABLE' : 'CHECKOUT_UNKNOWN',
    };
    if (derived === 'removed') {
      return { refused: '', code: 'CHECKOUT_UNKNOWN' };
    }
    if (derived === undefined) {
      return missing;
    }
    const holder = checkouts.find((checkout) => checkout.branch === derived.branch);
    if (holder !== undefined) {
      return { checkoutId: holder.id };
    }
    if (derived.unborn) {
      return missing;
    }
    const opened = await materialize(key, derived.branch);
    return 'refused' in opened ? { ...opened, code: 'REVISIONS_UNAVAILABLE' } : opened;
  };

  /*
   * Release an attempt the root placed but this session cannot hand tools for, so the refusal holds nothing (TS-R1).
   * Resolves with the base the attempt minted before it was released, which the refusal names (W8.r1 L2).
   */
  const unplace = async (key: TurnAttemptKey): Promise<string | undefined> => {
    const settled = listen(key, (heard) => (heard.type === 'published' ? heard : undefined));
    actor.send({ type: 'turnAbandoned', key });
    const published = await settled.answer;
    if (published.type === 'fenced') {
      return undefined;
    }
    const released = announcementFor(key);
    const retired = listen(key, (heard) =>
      heard.type === 'retired' || heard.type === 'acknowledgeRefused' ? heard : undefined,
    );
    actor.send({ type: 'acknowledge', key });
    await retired.answer;
    return released?.type === 'turnReleased' ? released.revisionId : undefined;
  };
  /*
   * Hand out the placed attempt's tools. A replay hands out new tools over the same revocable view (TS-S0 Q6): a
   * transferred port cannot be sent twice. When the checkout cannot be opened the attempt is released first, so that
   * refusal holds nothing (TS-R1), and the answer is the base it minted, if any.
   */
  const grant = async (
    key: TurnAttemptKey,
    event: Extract<Heard, { type: 'placed' }>,
  ): Promise<Placement<Tools> | Readonly<{ unplaced: string | undefined }>> => {
    const known = tools.get(attemptIdOf(key));
    const placedOn = event.checkoutId ?? known?.placement.checkoutId;
    const opened = placedOn === undefined ? undefined : await turns.open(placedOn).catch(() => undefined);
    if (opened === undefined) {
      return { unplaced: await unplace(key) };
    }
    const revocableView =
      known?.revocable ??
      revocable(opened.filesystem, opened.versioned, () => {
        push({ kind: 'changed', key, checkoutId: opened.checkout.id });
      });
    const placement: Omit<Placement<Tools>, 'tools'> = known?.placement ?? {
      checkoutId: opened.checkout.id,
      ...(event.branch === undefined ? {} : { branch: event.branch }),
      ...(event.baseRevisionId === undefined ? {} : { baseRevisionId: event.baseRevisionId }),
      /* From the checkout's kind, never from the client (HD-9). */
      mode: opened.checkout.kind === 'live' ? 'direct' : 'candidate',
      root: options.root?.(opened.checkout) ?? opened.checkout.root,
    };
    const granted = options.openTools({
      key,
      filesystem: revocableView.view,
      checkout: opened.checkout,
      root: placement.root,
    });
    tools.set(attemptIdOf(key), { placement, tools: granted, revocable: revocableView });
    return { ...placement, tools: granted };
  };

  const admitAttempt = async (
    { requestId, key, checkoutId, request }: AdmitInput,
    phases: AdmissionPhases,
  ): Promise<AdmitAnswer<Tools>> => {
    if (fenced) {
      return fencedAnswer(requestId);
    }
    const id = attemptIdOf(key);
    const before = actor.getSnapshot().context;
    /* TS-R2: an attempt the root already holds is answered by that attempt; no second base is minted. */
    const replay = tools.has(id) || before.turnFacts[id] !== undefined;
    if (!replay && (await timed(phases, 'heldElsewhere', async () => heldByAnotherRoot(key)))) {
      watchHolder(key);
      return refused({
        requestId,
        code: 'TURN_ALREADY_LEASED',
        message: admitMessage('TURN_ALREADY_LEASED', undefined, ''),
      });
    }
    /* The person's choice arrives from the agent host as text: one that is not a checkout id names no checkout here. */
    const chosen = checkoutId === undefined ? undefined : checkoutIdSchema.safeParse(checkoutId);
    if (chosen?.success === false) {
      return refused({
        requestId,
        code: 'CHECKOUT_UNKNOWN',
        message: admitMessage('CHECKOUT_UNKNOWN', undefined, ''),
      });
    }
    /* TS-R12: the person's choice, else the chat record's checkout; the root falls back to the live one. A replay
     * (TS-R2) does no placement work: the root answers it from the attempt it already holds. */
    const intended = replay
      ? undefined
      : (chosen?.data ?? (await timed(phases, 'recordedCheckout', async () => recordedCheckout(key.chatId))));
    const placed = replay
      ? { checkoutId: undefined }
      : await timed(phases, 'placeIntent', async () => placeIntent(key, intended));
    if (isFenced()) {
      return fencedAnswer(requestId);
    }
    if ('refused' in placed) {
      return refused({
        requestId,
        code: placed.code,
        message: admitMessage(placed.code, intended, placed.refused),
      });
    }
    const intent = placed.checkoutId;
    if (!replay) {
      await timed(phases, 'settle', async () => options.settle?.());
    }
    const heard = listen(key, (event) => (event.type === 'placed' || event.type === 'refused' ? event : undefined));
    actor.send({
      type: 'admitTurn',
      key,
      ...(intent === undefined ? {} : { checkoutId: intent }),
      ...(request === undefined ? {} : { request }),
    });
    const event = await timed(phases, 'admitTurn', async () => heard.answer);
    if (event.type === 'fenced') {
      return fencedAnswer(requestId);
    }
    if (event.type === 'refused') {
      const code = admitCodeOf(event.code, intent);
      return refused({
        requestId,
        code,
        message: admitMessage(code, intent ?? liveCheckoutId, event.reason),
        ...(event.code === undefined ? {} : { details: { cause: event.code } }),
      });
    }
    const placement = await timed(phases, 'grant', async () => grant(key, event));
    if (isFenced()) {
      return fencedAnswer(requestId);
    }
    if ('unplaced' in placement) {
      return refused({
        requestId,
        code: 'CHECKOUT_UNKNOWN',
        message: admitMessage('CHECKOUT_UNKNOWN', liveCheckoutId, ''),
        /* The attempt's row names the base it minted before it was released (D10). */
        ...(placement.unplaced === undefined ? {} : { details: { revisionId: placement.unplaced } }),
      });
    }
    /* XD3: the admission row is durable before M1 places the attempt, so sync records it in the chat's ref now and
     * another device refuses a second run before this one streams; the host's heartbeats keep it current (`publish`). */
    recordsChanged();
    return { requestId, status: replay ? 'replayed' : 'applied', placement };
  };

  return {
    admit: async (input) => {
      const timing = options.admissionTiming;
      return timing === undefined ? admitAttempt(input, {}) : timedAdmission(timing, input, admitAttempt);
    },

    complete: async ({ requestId, key, cut }) => {
      if (fenced) {
        return fencedAnswer(requestId);
      }
      /* The tools go first, after the writes they accepted: a cut then sees every byte the attempt wrote (TS-R15). */
      await tools.get(attemptIdOf(key))?.revocable.revoke();
      await options.settle?.();
      await registryAnswered();
      if (announcementFor(key) !== undefined) {
        return { requestId, status: 'replayed' };
      }
      if (await heldByAnotherRoot(key)) {
        return heldElsewhere(requestId, key);
      }
      /* I7: a command that may still be writing holds the turn open; nothing settles until its stop is confirmed. */
      const closed = await turns.executions.close(key);
      if (closed !== 'closed') {
        return refused({
          requestId,
          code: 'CUT_FAILED',
          message:
            closed === 'held'
              ? 'A command this turn started has not been confirmed stopped, so the turn cannot be saved yet.'
              : "The turn's run record could not be read, so the turn cannot be saved yet.",
          details: { cause: closed === 'held' ? 'EXECUTION_HELD' : 'REVISIONS_UNAVAILABLE' },
        });
      }
      const heard = listen(key, (event) =>
        event.type === 'published' || event.type === 'cutRefused' ? event : undefined,
      );
      actor.send({ type: cut ? 'turnCompleted' : 'turnAbandoned', key });
      const ref = actor.getSnapshot().context.turnRefs[attemptIdOf(key)];
      if (ref === undefined || ref.getSnapshot().matches('refusing')) {
        heard.cancel();
        return refused({
          requestId,
          code: 'TURN_UNKNOWN',
          message: `No lease holds attempt ${String(key.attempt)} of run ${key.runId}, so nothing was saved for it.`,
        });
      }
      const event = await heard.answer;
      if (event.type === 'fenced') {
        return fencedAnswer(requestId);
      }
      if (event.type === 'cutRefused') {
        return refused({
          requestId,
          code: 'CUT_FAILED',
          message: `Saving this turn's checkout failed: ${event.reason}`,
          details: { cutFailures: event.cutFailures, ...(event.code === undefined ? {} : { cause: event.code }) },
        });
      }
      return { requestId, status: 'applied' };
    },

    abandon: async ({ requestId, key }) => {
      if (fenced) {
        return fencedAnswer(requestId);
      }
      const entry = tools.get(attemptIdOf(key));
      if (entry === undefined) {
        return actor.getSnapshot().context.turnFacts[attemptIdOf(key)] === undefined
          ? refused({
              requestId,
              code: 'TURN_UNKNOWN',
              message: `Attempt ${String(key.attempt)} of run ${key.runId} holds no tools.`,
            })
          : { requestId, status: 'replayed' };
      }
      if (entry.revocable.revoked()) {
        return { requestId, status: 'replayed' };
      }
      await entry.revocable.revoke();
      return { requestId, status: 'applied' };
    },

    reconcile: async ({ requestId, chatId }) => {
      if (fenced) {
        return fencedAnswer(requestId);
      }
      try {
        await registryAnswered();
        const records = await turns.leases();
        const held = new Map<string, Held>();
        for (const record of records) {
          /* A legacy record names no chat or turn: it is left and reported by the caller's migration (TS-Q5). */
          if (typeof record.chatId !== 'string' || typeof record.turnId !== 'string') {
            continue;
          }
          const key = { chatId: record.chatId, turnId: record.turnId, runId: record.runId, attempt: record.attempt };
          held.set(attemptIdOf(key), { key, checkoutId: record.checkoutId });
        }
        /* The root's own live attempts, including one placing before its record lands (RV2). */
        for (const fact of Object.values(actor.getSnapshot().context.turnFacts)) {
          if (fact.checkoutId !== undefined && !held.has(attemptIdOf(fact.key))) {
            held.set(attemptIdOf(fact.key), { key: fact.key, checkoutId: fact.checkoutId });
          }
        }
        return {
          requestId,
          status: 'applied',
          held: [...held.values()].filter((entry) => chatId === undefined || entry.key.chatId === chatId),
        };
      } catch (error) {
        return refused({
          requestId,
          code: 'REVISIONS_UNAVAILABLE',
          message: `The project's revision store could not list its turn leases: ${error instanceof Error ? error.message : String(error)}`,
        });
      }
    },

    settlements: ({ signal }) => ({
      [Symbol.asyncIterator]: async function* settlementFacts(): AsyncGenerator<Fact> {
        const queue: Fact[] = [];
        let wake: (() => void) | undefined;
        const onWake = (): void => {
          wake?.();
        };
        queues.add(queue);
        subscribers.add(onWake);
        signal.addEventListener('abort', onWake);
        try {
          /* TS-R4: every settlement not yet acknowledged, whichever session's attempt published it. */
          const replayed: Fact[] = [];
          for (const [id, entry] of tools) {
            const fact = actor.getSnapshot().context.turnFacts[id];
            if (entry.revocable.changed() && fact !== undefined) {
              replayed.push({ kind: 'changed', key: fact.key, checkoutId: entry.placement.checkoutId });
            }
          }
          for (const ref of Object.values(actor.getSnapshot().context.turnRefs)) {
            const announcement = selectTurnAnnouncement(ref.getSnapshot());
            if (announcement !== undefined) {
              // oxlint-disable-next-line no-await-in-loop -- rows are described one at a time, in actor order.
              replayed.push({ kind: 'settled', key: keyOfAnnouncement(announcement), row: await rowOf(announcement) });
            }
          }
          queue.unshift(...replayed);
          while (!signal.aborted) {
            if (isFenced()) {
              return;
            }
            const fact = queue.shift();
            if (fact === undefined) {
              const next = Promise.withResolvers<void>();
              wake = next.resolve;
              // oxlint-disable-next-line no-await-in-loop -- a listen waits for its next fact.
              await next.promise;
              wake = undefined;
              continue;
            }
            yield fact;
          }
        } finally {
          queues.delete(queue);
          subscribers.delete(onWake);
          signal.removeEventListener('abort', onWake);
        }
      },
    }),

    acknowledge: async ({ requestId, key }) => {
      if (fenced) {
        return fencedAnswer(requestId);
      }
      await registryAnswered();
      const { context } = actor.getSnapshot();
      const id = attemptIdOf(key);
      if (context.turnRefs[id] === undefined) {
        /* No actor: the record naming this attempt is deleted in its section before the answer; none is a replay (TS-R5). */
        const retired = await turns.retire(key);
        if (retired === 'held') {
          return heldElsewhere(requestId, key);
        }
        actor.send({ type: 'acknowledge', key });
        if (retired === 'retired') {
          recordsChanged();
        }
        return { requestId, status: retired === 'retired' ? 'applied' : 'replayed' };
      }
      const heard = listen(key, (event) =>
        event.type === 'retired' || event.type === 'acknowledgeRefused' ? event : undefined,
      );
      actor.send({ type: 'acknowledge', key });
      const event = await heard.answer;
      if (event.type === 'fenced') {
        return fencedAnswer(requestId);
      }
      if (event.type === 'acknowledgeRefused') {
        return refused({
          requestId,
          code: 'REVISIONS_BUSY',
          message: `Attempt ${String(key.attempt)} has not settled yet; acknowledge it after its settlement arrives. ${event.reason}`,
          ...(event.code === undefined ? {} : { details: { cause: event.code } }),
        });
      }
      recordsChanged();
      return { requestId, status: 'applied' };
    },

    /* XD3: the host wrote a live run's heartbeat; record the chat's ref so another device sees it. A record whose chat
     * bytes did not change writes no commit, and the sync debounce coalesces it with any other push. */
    publish: async ({ requestId }) => {
      if (fenced) {
        return fencedAnswer(requestId);
      }
      /* No other device to tell (no remote, or chat sync off): the host then writes no heartbeat, which older builds
       * read as opaque. */
      if (!(await sharesChats())) {
        return refused({
          requestId,
          code: 'CHAT_NOT_SHARED',
          message: 'No other device reads this project’s chats.',
        });
      }
      recordsChanged();
      return { requestId, status: 'applied' };
    },

    /* Round 27: a device that cannot pull the chat says so, so its host stops waiting for pulls that cannot come. */
    pull: async ({ requestId }) => {
      if (fenced) {
        return fencedAnswer(requestId);
      }
      if (!(await sharesChats())) {
        return refused({
          requestId,
          code: 'CHAT_NOT_SHARED',
          message: 'This device does not pull this project’s chats.',
        });
      }
      actor.send({ type: 'sync', event: { type: 'remoteMoved', generation: 0, refs: [] } });
      return { requestId, status: 'applied' };
    },

    fence: async () => {
      stop();
      watch.abort();
      for (const subscription of subscriptions) {
        subscription.unsubscribe();
      }
      for (const wake of subscribers) {
        wake();
      }
      await Promise.allSettled(Array.from(tools.values(), async (entry) => entry.revocable.revoke()));
      await publishing;
    },
  };
};
