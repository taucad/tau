import type { PendingEvidenceStore } from '#delivery.js';
import { createEvidenceOutbox, submitEvidence } from '#delivery.js';
import type { ProjectedRun, ProjectionContext } from '#projection.js';
import type { DesignReader } from '#host-content.js';
import type { EffectivePurposesAnswer, EvidenceReporter, ReportingGrant, ReportingPurpose } from '#reporter.js';
import { createEvidenceReporter, purposeGrantOf } from '#reporter.js';
import type { ChatId } from '@taucad/agent-host/wire';

/*
 * One host's agent-observability composition (blueprint T10/T11): the browser
 * project host and the Node project host compose this the same way. When a
 * chat the host leads goes quiescent, its own committed rows are observed and
 * reported under the summary grant the server answers now, with their content
 * where the same answer allows content too (LW6). A rating the
 * account gives on this device is reported at once under the separate
 * feedback grant, from its own queue, and only by a host composed with one;
 * the page holds it until a host answers that it is settled (chat reconnect
 * charter D11).
 *
 * It runs only for a signed-in account and a project the API knows; nothing
 * is sent unless the server's current answer allows summaries, so a
 * deployment flag is never consent. Observation never affects a run: every
 * failure here is a gap the reporter's coverage shows.
 */

/** A chat's own turns, as the host observes them from its own rows. @public */
export type ObservedChat = Readonly<{
  runs: readonly ProjectedRun[];
  ownsEpoch: (leaderEpoch: string) => boolean;
}>;

/** What a host's composition is built from. @public */
export type HostEvidenceOptions = Readonly<{
  /** The API origin, without a trailing slash. */
  apiBaseUrl: string;
  /** The signed-in account, read per report; none grants nothing, and a different one rebinds. */
  principal: () => string | undefined;
  /** The project id the API knows; a local directory has none and composes nothing. */
  project: string;
  /** This host's uploader id. */
  uploader: string;
  /** This build's label; dropped unless the contract accepts it as an id. */
  hostBuild: string | undefined;
  /** Carries the account's credential: the session cookie in a browser, an `Authorization` header on Node. */
  fetch: typeof fetch;
  store: PendingEvidenceStore;
  /** The feedback plane's own queue; a host without one reports no ratings. */
  feedbackStore?: PendingEvidenceStore;
  /**
   * Observe one chat's own turns now. A host that observes them with content (`observeOwnTurns(read, chatId,
   * { content: true })`) has it sent only while the server's answer allows `content` for this account and project
   * (LW6); otherwise only summaries leave.
   */
  observe: (chatId: ChatId) => Promise<ObservedChat>;
  /** What kind of host this is, written on each run's outcome. */
  host?: ProjectionContext['host'];
  /** Reads a run's changed model files at its final revision, never the live workspace; without it a root has no design. */
  design?: DesignReader | undefined;
  now?: () => number;
  schedule?: (callback: () => void, milliseconds: number) => () => void;
}>;

/** One rating the account gave a run's reply on this device. @public */
export type RunRating = Readonly<{
  chatId: ChatId;
  runId: ProjectedRun['runId'];
  value: 'positive' | 'negative';
  at: number;
}>;

/**
 * A host's answer to a rating (D11): `held` once its feedback reporter settled it, queued in the feedback outbox or
 * found not reportable under the grant it read; `pending` while the grant could not be read or the rating could not
 * be queued, so the page delivers it again. @public
 */
export type RatingAnswer = 'held' | 'pending';

/** A composed host reporter, as the launcher calls it. @public */
export type HostEvidence = Readonly<{
  /** The launcher's quiescence hook: a chat going busy re-reads the grants, going quiescent reports its runs. */
  onChatQuiescent: (chatId: ChatId, quiescent: boolean) => void;
  /**
   * The UI showed a live run's model text at `at`, on this device's clock. The first time per run is kept, for the most
   * recent runs, and reported with the run once it has ended; a later time for the same run, as from another tab, or a
   * time in the future is dropped.
   */
  onPresented: (chatId: ChatId, runId: ProjectedRun['runId'], at: number) => void;
  /**
   * The account rated a run's reply at `at`, on this device's clock: the chat is observed and the rated run reported
   * under the feedback grant at once. The reporter settles a run once, so a rating delivered again is counted once.
   * Answers `held` once it is settled, including when this host cannot report it: no feedback queue, no grant, a time
   * from before the grant or in the future, or a run this host's rows do not hold or another device led.
   */
  rate: (rating: RunRating) => Promise<RatingAnswer>;
  reporter: EvidenceReporter;
  /** The feedback plane's reporter, when the host was composed with its queue. */
  feedback: EvidenceReporter | undefined;
  close: () => void;
}>;

const contractIdPattern = /^[\w:.-]{1,128}$/u;

/** How many runs' presentation times a host keeps; a reported run's facts are not sent again. */
const presentedLimit = 256;

/** How far ahead of the host's clock the UI's may be; anything later is not a time this device saw. */
const clockSlackMilliseconds = 5000;

/**
 * How long an answer serves later reads by the same account (chat performance plan WP-02).
 * Long enough to cover one turn's start and end; short enough that a withdrawal purges what is held soon after.
 * Milliseconds.
 */
const answerReuseMilliseconds = 10_000;

/**
 * How long one purposes read may take before it is given up and the grant counts as unreadable (W8b). A read the API
 * never answers would hold every report and rating queued behind it on its reporter. Well inside the page's wait for a
 * host's rating answer, which also covers a running drain. Milliseconds.
 */
const purposesReadTimeoutMilliseconds = 20_000;

/**
 * Whether an answer may serve later reads: not one that refuses because the project is not yet this account's, which a
 * new project's first answer does until the API registers it.
 *
 * @param answer - The server's answer.
 * @returns Whether it is reused.
 */
const reusableAnswer = (answer: EffectivePurposesAnswer): boolean =>
  Array.isArray(answer.purposes) &&
  !answer.purposes.some((state) => (state as { refusal?: unknown }).refusal === 'project-not-owned');

/** The server's answer for this account and project, dated on this host's clock; `undefined` when signed out. */
type PurposesRead = Readonly<{ answer: EffectivePurposesAnswer; principal: string; receivedAt: number }> | undefined;

/**
 * Read the server's purposes answer for this account and project now. A
 * signed-out credential grants nothing; any other failure, or no answer within
 * `purposesReadTimeoutMilliseconds`, rejects, which the reporter treats as
 * unknown: it reports nothing and keeps what is held.
 *
 * @param options - The API, account, project and transport.
 * @returns The answer, or `undefined`.
 */
const readPurposes = async (options: HostEvidenceOptions): Promise<PurposesRead> => {
  const principal = options.principal();
  if (principal === undefined) {
    return undefined;
  }
  /* Bounded: the request is cancelled, and a transport that ignores the cancel is not waited for either. */
  const cancel = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      cancel.abort();
      reject(new Error('The agent-observability purposes read timed out.'));
    }, purposesReadTimeoutMilliseconds);
  });
  const read = async (): Promise<PurposesRead> => {
    const response = await options.fetch(
      `${options.apiBaseUrl}/v1/telemetry-purposes?projectId=${encodeURIComponent(options.project)}`,
      { credentials: 'include', headers: { accept: 'application/json' }, signal: cancel.signal },
    );
    /* Read as the response arrives, which is after the server answered: it dates the grant on this host's clock. */
    const receivedAt = (options.now ?? Date.now)();
    if (response.status === 401 || response.status === 403) {
      return undefined;
    }
    if (!response.ok) {
      throw new Error(`The agent-observability purposes could not be read: ${response.status}`);
    }
    return { answer: (await response.json()) as EffectivePurposesAnswer, principal, receivedAt };
  };
  try {
    return await Promise.race([read(), timedOut]);
  } finally {
    clearTimeout(timer);
  }
};

/**
 * One purpose's grant from an answer. An account switched while the answer was
 * in flight is not the account it answered for.
 *
 * @param options - The account and project.
 * @param read - The answer read.
 * @param purpose - The purpose the reporter asking answers to.
 * @returns The grant, or `undefined`.
 */
const grantOf = (
  options: HostEvidenceOptions,
  read: PurposesRead,
  purpose: ReportingPurpose,
): ReportingGrant | undefined =>
  options.principal() === read?.principal && read !== undefined
    ? purposeGrantOf(
        read.answer,
        { principal: read.principal, project: options.project, receivedAt: read.receivedAt },
        purpose,
      )
    : undefined;

/**
 * Compose one host's evidence reporter. It reads the grant at once, so a run
 * that ends later in the host's life is reported, and again on every
 * quiescence.
 *
 * @param options - The API, account, project, transport, store and observation.
 * @returns The quiescence hook, the reporter and its close.
 * @public
 */
export const createHostEvidence = (options: HostEvidenceOptions): HostEvidence => {
  const now = options.now ?? Date.now;
  const transport = { fetch: options.fetch, baseUrl: options.apiBaseUrl };
  /* One answer serves both purposes and every moment close together (chat performance plan WP-02). The summary and
   * feedback reporters read the grant at the same moments (a run's start, each quiescence, a rating), and one turn
   * brings several such moments within a second or two: each asked again, about six requests per turn. A read joins
   * the request in flight, and its answer serves the same account for `answerReuseMilliseconds`.
   *
   * A refusal is reused too: most accounts have not decided, and their every moment asked again. A grant given meanwhile
   * binds at most that late and loses nothing, since the reporter dates a grant from the account's decision. The one
   * refusal never reused is a project the API does not yet know as this account's: a new project's host opens before
   * the API registers it, and its first run must bind as soon as it is. A withdrawal purges what this host holds within
   * the window; the server refuses evidence under a withheld purpose or a stale policy epoch meanwhile, so nothing
   * withdrawn is admitted. */
  let reading: Promise<PurposesRead> | undefined;
  let reusable: PurposesRead;
  /* The newest request started: only its answer is reused, so an older, slower one never replaces a fresher answer. */
  let latest = 0;
  /* One request now, whose answer serves the reads after it. */
  const readNow = async (): Promise<PurposesRead> => {
    const request = ++latest;
    try {
      const read = await readPurposes(options);
      if (request === latest) {
        reusable = read !== undefined && reusableAnswer(read.answer) ? read : undefined;
      }
      return read;
    } catch (error) {
      if (request === latest) {
        reusable = undefined;
      }
      throw error;
    }
  };
  /* The request later reads join until it answers or a newer one starts. */
  const share = async (request: Promise<PurposesRead>): Promise<PurposesRead> => {
    let shared: Promise<PurposesRead> | undefined = undefined;
    shared = (async () => {
      try {
        return await request;
      } finally {
        if (reading === shared) {
          reading = undefined;
        }
      }
    })();
    reading = shared;
    return shared;
  };
  const readShared = async (): Promise<PurposesRead> => {
    if (
      reusable !== undefined &&
      reusable.principal === options.principal() &&
      now() - reusable.receivedAt < answerReuseMilliseconds
    ) {
      return reusable;
    }
    return reading ?? share(readNow());
  };
  const reporterFor = (purpose: ReportingPurpose, store: PendingEvidenceStore): EvidenceReporter =>
    createEvidenceReporter({
      outbox: createEvidenceOutbox({
        store,
        submit: async (evidence, signal) => submitEvidence(transport, evidence, signal),
        now,
      }),
      /* A fresh read joins no request in flight: that one may have left before the decision it must see. Later reads
       * join the fresh one instead. */
      grant: async (read) =>
        grantOf(options, read?.fresh === true ? await share(readNow()) : await readShared(), purpose),
      uploader: options.uploader,
      hostBuild:
        options.hostBuild !== undefined && contractIdPattern.test(options.hostBuild) ? options.hostBuild : undefined,
      now,
      purpose,
      ...(options.schedule === undefined ? {} : { schedule: options.schedule }),
      ...(options.host === undefined ? {} : { host: options.host }),
      ...(options.design === undefined || purpose !== 'summary' ? {} : { design: options.design }),
    });
  const reporter = reporterFor('summary', options.store);
  const feedback = options.feedbackStore === undefined ? undefined : reporterFor('feedback', options.feedbackStore);
  const quietly = async (step: () => Promise<void>): Promise<void> => {
    try {
      await step();
    } catch {
      /* The next quiescence reads the rows and the grant again. */
    }
  };
  const presented = new Map<string, number>();
  const runKey = (chatId: ChatId, runId: string): string => `${chatId}\u0000${runId}`;
  /* Only bounds memory: a reported run's facts are not sent again. */
  const keep = (key: string, at: number): void => {
    presented.set(key, at);
    if (presented.size > presentedLimit) {
      presented.delete(presented.keys().next().value!);
    }
  };
  const report = async (chatId: ChatId): Promise<void> => {
    const { runs, ownsEpoch } = await options.observe(chatId);
    await reporter.report(
      runs.map((run) => {
        const at = presented.get(runKey(run.chatId, run.runId));
        return at === undefined ? run : { ...run, presentedAt: at };
      }),
      ownsEpoch,
    );
  };
  const acceptable = (at: number): boolean => Number.isFinite(at) && at >= 0 && at <= now() + clockSlackMilliseconds;
  void quietly(async () => reporter.refresh());
  if (feedback !== undefined) {
    void quietly(async () => feedback.refresh());
  }
  return {
    onChatQuiescent: (chatId, quiescent) => {
      if (quiescent) {
        void quietly(async () => report(chatId));
        return;
      }
      /* A run is starting: read the grant now, so a withdrawal since the last read purges before the run's facts are
       * held. Facts from before the account's allowing decision are never backfilled. */
      void quietly(async () => reporter.refresh());
      if (feedback !== undefined) {
        void quietly(async () => feedback.refresh());
      }
    },
    onPresented: (chatId, runId, at) => {
      const key = runKey(chatId, runId);
      if (acceptable(at) && !presented.has(key)) {
        keep(key, at);
      }
    },
    rate: async ({ chatId, runId, value, at }) => {
      if (feedback === undefined || !acceptable(at)) {
        return 'held';
      }
      try {
        const { runs, ownsEpoch } = await options.observe(chatId);
        const rated = runs.find((run) => run.chatId === chatId && run.runId === runId);
        /* Only a rated run: the feedback reporter settles a run it saw, and a run seen unrated would never be sent. */
        if (rated === undefined) {
          return 'held';
        }
        /* The grant as the server answers it now: a rating may follow the decision that allowed it by a moment, and a
         * refusal reused from before it would settle the rating unsent (D11). The answer waits for the outbox, not
         * the send. */
        const settled = await feedback.report([{ ...rated, rating: { value, at } }], ownsEpoch, {
          freshGrant: true,
          answerBeforeSend: true,
        });
        return settled.length > 0 ? 'held' : 'pending';
      } catch {
        /* Unread rows or an unqueued rating: the page delivers it again on the host's next connection. */
        return 'pending';
      }
    },
    reporter,
    feedback,
    close: () => {
      reporter.close();
      feedback?.close();
    },
  };
};
