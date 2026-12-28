import { util as zodUtility } from 'zod';
import { createActor, createAsyncLogic } from 'xstate';
import { getShortestPaths } from 'xstate/graph';
import { describe, expect, it, vi } from 'vitest';

import { fromSafeAsync } from '@taucad/ui-core/lib/xstate.lib';
import type { MyUIMessage } from '@taucad/chat';
import * as machineModule from './chat-session.machine.js';
import { guardActors } from '@taucad/xstate-testing/inspect';
import { unansweredEvents } from '@taucad/xstate-testing/paths';
import { StepClock } from '@taucad/xstate-testing/clock';
import type { AutoResumePlan } from '#utils/run-auto-resume-plan.js';
import { startCommand } from '#machines/chat-projection.fixture.js';
import {
  chatSessionIgnoredEvents,
  chatSessionMachine,
  selectAutoResumePlan,
  selectChatBranch,
  selectChatGesture,
  selectChatTurn,
} from './chat-session.machine.js';
import type {
  ChatLogAtGesture,
  ChatRequest,
  ChatSessionMachineEvent,
  ChatTurn,
  ChatTurnGesture,
} from './chat-session.machine.js';
import { testChatId, testCommandId, testMessageId, testRunId, testTurnId } from '#services/agent-ids.fixture.js';
import { modelAttemptIdSchema } from '@taucad/project-core/model-attempt-id';
import { exampleId } from '@taucad/ids/testing';
import type { StoredRunId } from '@taucad/agent-host/wire';
import { routeKeyFixture } from '#machines/route-key.fixture.js';
import { storedRunIdSchema } from '@taucad/agent-host/wire';
import { messageIdSchema } from '@taucad/project-core/chat-history-id';

const run2 = exampleId(storedRunIdSchema, 'run-2');

const proj1 = routeKeyFixture('proj_1');

const isMachine = (value: unknown): boolean =>
  typeof value === 'object' && value !== null && 'getInitialSnapshot' in value && 'transition' in value;

const start = () => {
  const actor = createActor(chatSessionMachine, { input: { chatId: testChatId('chat-1'), projectId: proj1 } });
  actor.start();
  return actor;
};

/** `state.value` of one region, as a dotted path. */
const regionPath = (value: unknown): string => {
  if (typeof value === 'string') {
    return value;
  }
  const [key, nested] = Object.entries(value as Record<string, unknown>)[0]!;
  return `${key}.${regionPath(nested)}`;
};

const runState = (actor: ReturnType<typeof start>): string =>
  regionPath((actor.getSnapshot().value as { run: unknown }).run);

const revisionState = (actor: ReturnType<typeof start>, facet: 'line' | 'tree' | 'sync'): string =>
  regionPath((actor.getSnapshot().value as { revision: Record<string, unknown> }).revision[facet]);

const request = (gesture: ChatTurnGesture, log: ChatLogAtGesture = 'quiet'): ChatSessionMachineEvent => ({
  type: 'requestTurn',
  gesture,
  log,
});

describe('chatSessionMachine', () => {
  it('starts headlessly and exports exactly one machine value', () => {
    const actor = start();

    expect(runState(actor)).toBe('idle');
    expect(Object.values(machineModule).filter((value) => isMachine(value))).toEqual([chatSessionMachine]);

    actor.stop();
  });

  /*
   * V23 asks for `xstate/graph` coverage of `chat-session.run`. The run region is the turn's alone (turn reduction
   * TD1): no run copy, so every state is reached by the gesture, the admission's answer and the store's releases.
   * `serializeState` collapses the other regions so the graph is the run region's.
   */
  it('covers every run state with generated paths (V23)', () => {
    const turn: ChatTurn = {
      runId: testRunId('run-1'),
      attempt: 0,
      leaseTurnId: undefined,
      request: { kind: 'regenerate' },
    };
    const paths = getShortestPaths(chatSessionMachine, {
      input: { chatId: testChatId('chat-1'), projectId: proj1 },
      serializeState: (state) => JSON.stringify((state.value as { run: unknown }).run),
      events: [
        request({ kind: 'regenerate' }, 'quiet'),
        request({ kind: 'regenerate' }, 'live'),
        request({ kind: 'regenerate' }, 'unknown'),
        { type: 'turnAdmitted', turn },
        { type: 'turnReleased', cause: 'ended', runId: testRunId('run-1'), attempt: 1 },
        { type: 'turnReleased', cause: 'refused', commandId: undefined },
        { type: 'logQuiet' },
        { type: 'logLive' },
        { type: 'logRefused' },
        { type: 'withdrawTurn' },
      ] satisfies ChatSessionMachineEvent[],
    });
    const reached = new Set(
      paths.flatMap((path) => [
        regionPath((path.state.value as { run: unknown }).run),
        ...path.steps.map((step) => regionPath((step.state.value as { run: unknown }).run)),
      ]),
    );

    expect([...reached].sort()).toEqual(
      ['admitting', 'dispatched', 'holding.log.asked', 'holding.log.unread', 'holding.turn', 'idle', 'refused'].sort(),
    );
  });

  it('holds no read state: unread is the store’s, derived from the log (PV-S8)', () => {
    const actor = start();

    expect(Object.keys(actor.getSnapshot().value as Record<string, unknown>).sort()).toEqual([
      'autoResume',
      'remotePull',
      'revision',
      'run',
    ]);
    actor.stop();
  });

  it('tracks the revision facet the sidebar shows', () => {
    const actor = start();
    expect(revisionState(actor, 'line')).toBe('onMain');
    expect(revisionState(actor, 'tree')).toBe('clean');
    expect(revisionState(actor, 'sync')).toBe('synced');

    actor.send({ type: 'turnFinalized', branch: 'agent/idea-2' });
    actor.send({ type: 'dirtyChanged', dirty: true });
    actor.send({ type: 'syncState', state: 'pending' });

    expect(revisionState(actor, 'line')).toBe('onBranch');
    expect(selectChatBranch(actor.getSnapshot())).toBe('agent/idea-2');
    expect(revisionState(actor, 'tree')).toBe('dirty');
    expect(revisionState(actor, 'sync')).toBe('pending');

    actor.send({ type: 'syncState', state: 'conflicted' });
    expect(revisionState(actor, 'sync')).toBe('conflicted');

    actor.send({ type: 'turnFinalized', branch: 'main' });
    actor.send({ type: 'dirtyChanged', dirty: false });
    actor.send({ type: 'syncState', state: 'synced' });
    expect(revisionState(actor, 'line')).toBe('onMain');
    expect(revisionState(actor, 'tree')).toBe('clean');
    expect(revisionState(actor, 'sync')).toBe('synced');
    actor.stop();
  });

  it('emits statusChanged for every visible move, and never for a token-free no-op', () => {
    const actor = start();
    const seen: string[] = [];
    actor.on('statusChanged', (event) => seen.push(event.chatId));

    actor.send(request({ kind: 'regenerate' }, 'unknown'));
    actor.send({ type: 'logLive' });
    const moved = seen.length;
    /* `asked` takes no second `logLive`: nothing moved, so nothing is announced. */
    actor.send({ type: 'logLive' });

    expect(moved).toBeGreaterThanOrEqual(2);
    expect(seen).toHaveLength(moved);
    expect(new Set(seen)).toEqual(new Set(['chat-1']));
    actor.stop();
  });

  it('keeps a serializable snapshot with no function-valued context', () => {
    const actor = start();
    actor.send(request({ kind: 'regenerate' }, 'unknown'));

    const persisted = actor.getPersistedSnapshot();
    const context: Record<string, unknown> =
      'context' in persisted && zodUtility.isObject(persisted.context) ? persisted.context : {};
    expect(Object.keys(context)).not.toEqual([]);
    for (const [key, value] of Object.entries(context)) {
      expect(typeof value, key).not.toBe('function');
    }
    expect(() => JSON.stringify({ ...context, parentRef: undefined })).not.toThrow();
    actor.stop();
  });

  it('starts and stops without a page-owned host binding', () => {
    const actor = start();
    actor.send(request({ kind: 'regenerate' }, 'unknown'));

    expect(Object.keys(actor.getSnapshot().children)).toEqual([]);

    actor.stop();
    expect(actor.getSnapshot().status).toBe('stopped');
  });
});

/*
 * The chat's turn, owned here (C3, policy §16), and released by the store (turn reduction TD1, TD2).
 *
 * `admitting` admits; the daemon owns settlement, and the store's one release function ends this page's turn.
 */
describe('chatSessionMachine run ownership', () => {
  const turnOf = (runId: StoredRunId, leaseTurnId: string, attempt = 0): ChatTurn => ({
    runId,
    attempt,
    leaseTurnId: testTurnId(leaseTurnId),
    request: { kind: 'regenerate' },
  });

  /** A scripted admission; the host log, not this page, owns settlement. */
  const turnActors = (
    script: {
      readonly admit?: (input: { readonly chatId: string; readonly gesture: ChatTurnGesture }) => Promise<ChatTurn>;
    } = {},
  ) => {
    const admissions: Array<{ readonly chatId: string; readonly gesture: ChatTurnGesture }> = [];
    /* No `signal.aborted` branch here: a fixture that models abandonment is a
     * fixture asserting itself (I8). The real `chatTurnAdmission` releases the
     * lease it took, and `chat-host-binding.test.ts` drives that path. */
    const admit = fromSafeAsync<{ type: 'turnAdmitted'; turn: ChatTurn }, { chatId: string; gesture: ChatTurnGesture }>(
      async ({ input }) => {
        admissions.push(input);
        const turn = await (script.admit?.(input) ?? Promise.resolve(turnOf(testRunId('run-1'), 'user-1')));
        return { type: 'turnAdmitted', turn };
      },
    );
    return { admissions, actors: { admitTurn: admit } };
  };

  const startOwning = (actors: ReturnType<typeof turnActors>['actors']) => {
    const guard = guardActors({ ignore: { 'chat-session': chatSessionIgnoredEvents } });
    const actor = createActor(chatSessionMachine.provide({ actors }), {
      input: { chatId: testChatId('chat-1'), projectId: proj1 },
      inspect: guard.inspect,
    });
    actor.start();
    return actor;
  };

  const regenerate: ChatTurnGesture = { kind: 'regenerate' };
  const edit: ChatTurnGesture = { kind: 'edit', messageId: testMessageId('user-1'), text: 'Edited.' };

  const dispatchedActor = async (script = turnActors()) => {
    const actor = startOwning(script.actors);
    actor.send(request(regenerate));
    await vi.waitFor(() => {
      expect(runState(actor)).toBe('dispatched');
    });
    return actor;
  };

  /* TD1: a gesture from `idle` is admitted over a quiet log, held and its run asked to stop over a live one, and held
   * unread, asking nothing, before the session's first read. */
  it.each([
    { log: 'quiet', state: 'admitting', stops: 0, admissions: 1 },
    { log: 'live', state: 'holding.log.asked', stops: 1, admissions: 0 },
    { log: 'unknown', state: 'holding.log.unread', stops: 0, admissions: 0 },
  ] as const)('takes a gesture made over a $log log to $state', async ({ log, state, stops, admissions }) => {
    const script = turnActors({ admit: async () => Promise.withResolvers<ChatTurn>().promise });
    const actor = startOwning(script.actors);
    const interrupts: unknown[] = [];
    actor.on('stopTurnRequest', (event) => interrupts.push(event));

    actor.send(request(regenerate, log));

    expect(runState(actor)).toBe(state);
    expect(actor.getSnapshot().hasTag('open')).toBe(true);
    expect(interrupts).toHaveLength(stops);
    await Promise.resolve();
    expect(script.admissions).toHaveLength(admissions);
    expect(selectChatGesture(actor.getSnapshot())).toBe(regenerate);
    actor.stop();
  });

  it('admits a gesture held unread once the log reads quiet (L4), and asks a live run to stop once (L5)', async () => {
    const script = turnActors();
    const actor = startOwning(script.actors);
    const interrupts: unknown[] = [];
    actor.on('stopTurnRequest', (event) => interrupts.push(event));

    actor.send(request(regenerate, 'unknown'));
    actor.send({ type: 'logLive' });
    expect(runState(actor)).toBe('holding.log.asked');
    actor.send({ type: 'logLive' });
    expect(interrupts).toHaveLength(1);

    actor.send({ type: 'logQuiet' });
    await vi.waitFor(() => {
      expect(runState(actor)).toBe('dispatched');
    });
    expect(script.admissions.map(({ gesture }) => gesture)).toEqual([regenerate]);
    actor.stop();
  });

  it('ends a dispatched turn only at an end of its own run above its attempt (TD2 L1)', async () => {
    const actor = await dispatchedActor();

    actor.send({ type: 'turnReleased', cause: 'ended', runId: testRunId('run-old'), attempt: 1 });
    expect(runState(actor)).toBe('dispatched');
    actor.send({ type: 'turnReleased', cause: 'ended', runId: testRunId('run-1'), attempt: 0 });
    expect(runState(actor)).toBe('dispatched');

    actor.send({ type: 'turnReleased', cause: 'ended', runId: testRunId('run-1'), attempt: 1 });
    expect(runState(actor)).toBe('idle');
    expect(selectChatTurn(actor.getSnapshot())).toBeUndefined();
    expect(actor.getSnapshot().hasTag('open')).toBe(false);
    actor.stop();
  });

  it('matches an outcome to the turn by its command id, and goes to refused only for a refusal (TD3)', async () => {
    const command = startCommand({
      commandId: testCommandId('cmd-1'),
      chatId: testChatId('chat-1'),
      runId: testRunId('run-1'),
      messageId: testMessageId('user-1'),
    });
    const commanded = (): ChatTurn => ({
      ...turnOf(testRunId('run-1'), 'user-1'),
      request: { kind: 'regenerate', command },
    });
    for (const [cause, state] of [
      ['refused', 'refused'],
      ['nothing', 'idle'],
      ['gone', 'idle'],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- each cause is its own actor, in turn.
      const actor = await dispatchedActor(turnActors({ admit: async () => commanded() }));
      actor.send({ type: 'turnReleased', cause, commandId: testCommandId('cmd-other') });
      expect(runState(actor)).toBe('dispatched');
      actor.send({ type: 'turnReleased', cause, commandId: testCommandId('cmd-1') });
      expect(runState(actor)).toBe(state);
      actor.stop();
    }
  });

  it('holds a gesture made over its own turn, and admits it after the turn’s release over a quiet log', async () => {
    const script = turnActors();
    const actor = await dispatchedActor(script);
    const interrupts: unknown[] = [];
    actor.on('stopTurnRequest', (event) => interrupts.push(event));

    actor.send(request(edit, 'live'));
    expect(runState(actor)).toBe('holding.turn');
    expect(interrupts).toHaveLength(1);
    expect(script.admissions).toHaveLength(1);
    expect(selectChatTurn(actor.getSnapshot())).toEqual(turnOf(testRunId('run-1'), 'user-1'));
    expect(selectChatGesture(actor.getSnapshot())).toEqual(edit);

    actor.send({ type: 'turnReleased', cause: 'ended', runId: testRunId('run-1'), attempt: 1 });
    /* The turn's own stop was aimed at it, not at what the log holds next: the gesture waits unread (TD1). */
    expect(runState(actor)).toBe('holding.log.unread');
    actor.send({ type: 'logQuiet' });
    await vi.waitFor(() => {
      expect(script.admissions).toHaveLength(2);
    });
    expect(script.admissions[1]?.gesture).toEqual(edit);
    actor.stop();
  });

  it('should hold only the replacing gesture’s turn when a second gesture replaces an admission', async () => {
    const first = Promise.withResolvers<ChatTurn>();
    const script = turnActors({
      admit: async ({ gesture }) => (gesture.kind === 'regenerate' ? first.promise : turnOf(run2, 'user-2')),
    });
    const actor = startOwning(script.actors);
    const dispatched: Array<{ readonly request: unknown }> = [];
    actor.on('startTurnRequest', (event) => dispatched.push(event));

    actor.send(request(regenerate));
    actor.send(request({ kind: 'edit', messageId: testMessageId('user-2'), text: 'Second.' }));
    await vi.waitFor(() => {
      expect(runState(actor)).toBe('dispatched');
    });

    /* The replaced admission answers late. Its turn is not this chat's: the
     * actor that took its lease releases it, and nothing here adopts it. */
    first.resolve(turnOf(testRunId('run-1'), 'user-1'));
    await vi.waitFor(() => {
      expect(dispatched).toHaveLength(1);
    });
    expect(selectChatTurn(actor.getSnapshot())).toEqual(turnOf(run2, 'user-2'));
    expect(runState(actor)).toBe('dispatched');

    actor.stop();
  });

  it('should abandon an admission when its queued send is withdrawn, holding nothing', async () => {
    const admission = Promise.withResolvers<ChatTurn>();
    const script = turnActors({ admit: async () => admission.promise });
    const actor = startOwning(script.actors);
    const dispatched: unknown[] = [];
    actor.on('startTurnRequest', (event) => dispatched.push(event));
    const message: MyUIMessage = { id: 'msg-q', role: 'user', parts: [{ type: 'text', text: 'hi' }] };

    actor.send(request({ kind: 'send', message, queueId: messageIdSchema.parse('msg-q') }));
    expect(runState(actor)).toBe('admitting');
    /* Another send's Stop leaves this admission alone. */
    actor.send({ type: 'withdrawTurn', queueId: messageIdSchema.parse('other') });
    expect(runState(actor)).toBe('admitting');

    actor.send({ type: 'withdrawTurn', queueId: messageIdSchema.parse('msg-q') });
    expect(runState(actor)).toBe('idle');
    expect(selectChatTurn(actor.getSnapshot())).toBeUndefined();
    expect(selectChatGesture(actor.getSnapshot())).toBeUndefined();

    /* The abandoned admission answers late; nothing is dispatched. */
    admission.resolve(turnOf(testRunId('run-1'), 'msg-q'));
    await Promise.resolve();
    await Promise.resolve();
    expect(dispatched).toEqual([]);
    expect(runState(actor)).toBe('idle');

    actor.stop();
  });

  /* TD1, W6b: the id-less withdrawal is the sidebar Stop's. It withdraws whatever is being admitted, and only that. */
  it('withdraws an edit, a regenerate and a continue from admitting on an id-less withdrawTurn, and ignores it over a dispatched or held turn', async () => {
    const admission = Promise.withResolvers<ChatTurn>();
    for (const gesture of [edit, regenerate, { kind: 'continue' } satisfies ChatTurnGesture]) {
      const admitted = vi.fn(async () => admission.promise);
      const actor = startOwning(turnActors({ admit: admitted }).actors);
      actor.send(request(gesture));
      expect(runState(actor)).toBe('admitting');
      actor.send({ type: 'withdrawTurn' });
      expect(runState(actor)).toBe('idle');
      expect(selectChatGesture(actor.getSnapshot())).toBeUndefined();
      actor.stop();
    }

    const dispatched = await dispatchedActor();
    dispatched.send({ type: 'withdrawTurn' });
    expect(runState(dispatched)).toBe('dispatched');
    dispatched.send(request(edit, 'live'));
    dispatched.send({ type: 'withdrawTurn' });
    expect(runState(dispatched)).toBe('holding.turn');
    dispatched.stop();
  });

  it('withdraws a dispatched queued send by its queue id, and a held gesture then waits unread', async () => {
    const message: MyUIMessage = { id: 'msg-q', role: 'user', parts: [] };
    const queued: ChatTurn = {
      ...turnOf(exampleId(storedRunIdSchema, 'run-q'), 'msg-q'),
      request: { kind: 'send', message, queueId: messageIdSchema.parse('msg-q') },
    };
    const actor = await dispatchedActor(turnActors({ admit: async () => queued }));

    actor.send({ type: 'withdrawTurn', queueId: messageIdSchema.parse('other') });
    expect(runState(actor)).toBe('dispatched');
    actor.send(request(edit, 'live'));
    actor.send({ type: 'withdrawTurn', queueId: messageIdSchema.parse('msg-q') });
    expect(runState(actor)).toBe('holding.log.unread');
    expect(selectChatGesture(actor.getSnapshot())).toEqual(edit);
    actor.stop();
  });

  it('refuses a dispatched or held turn, and a held gesture, when the read is refused for good (TD2 L3)', async () => {
    const dispatched = await dispatchedActor();
    dispatched.send({ type: 'logRefused' });
    expect(runState(dispatched)).toBe('refused');
    dispatched.stop();

    const holding = await dispatchedActor();
    holding.send(request(edit, 'live'));
    holding.send({ type: 'logRefused' });
    expect(runState(holding)).toBe('refused');
    holding.stop();

    const held = start();
    held.send(request(regenerate, 'unknown'));
    held.send({ type: 'logRefused' });
    expect(runState(held)).toBe('refused');
    expect(selectChatGesture(held.getSnapshot())).toBeUndefined();
    held.stop();
  });

  it('should refuse to dispatch a turn no host can admit, carrying no reason (TF5)', async () => {
    const script = turnActors({
      admit: async () => {
        throw new Error('Browser agent host is not configured for this chat.');
      },
    });
    const actor = startOwning(script.actors);
    const dispatched: unknown[] = [];
    actor.on('startTurnRequest', (event) => dispatched.push(event));

    actor.send(request(regenerate));

    await vi.waitFor(() => {
      expect(runState(actor)).toBe('refused');
    });
    expect(actor.getSnapshot().context).not.toHaveProperty('failureReason');
    expect(dispatched).toEqual([]);

    /* A later gesture is taken from `refused` as from `idle`. */
    actor.send(request(regenerate, 'unknown'));
    expect(runState(actor)).toBe('holding.log.unread');
    actor.stop();
  });

  it('should dispatch exactly what the admission composed', async () => {
    const message: MyUIMessage = { id: 'user-9', role: 'user', parts: [] };
    const composed: ChatRequest = { kind: 'send', message };
    const script = turnActors({
      admit: async (): Promise<ChatTurn> => ({
        runId: testRunId('run-9'),
        attempt: 0,
        leaseTurnId: testTurnId('user-9'),
        request: composed,
      }),
    });
    const actor = startOwning(script.actors);
    const dispatched: Array<{ readonly chatId: string; readonly request: unknown }> = [];
    actor.on('startTurnRequest', (event) => dispatched.push(event));

    actor.send(request({ kind: 'send', message }));

    await vi.waitFor(() => {
      expect(dispatched).toHaveLength(1);
    });
    expect(dispatched[0]).toMatchObject({ chatId: testChatId('chat-1'), request: composed });
    expect(selectChatTurn(actor.getSnapshot())).toEqual({
      runId: testRunId('run-9'),
      attempt: 0,
      leaseTurnId: 'user-9',
      request: composed,
    });

    actor.stop();
  });

  /* A continue's turn waits above the attempt its admission read (charter D8): its reopening's end releases it, not
   * the end it resumed. */
  it('releases a continue only at an end above the attempt it resumed', async () => {
    const resumed: ChatTurn = { ...turnOf(testRunId('run-1'), 'user-1', 1), request: { kind: 'continue' } };
    const actor = await dispatchedActor(turnActors({ admit: async () => resumed }));

    actor.send({ type: 'turnReleased', cause: 'ended', runId: testRunId('run-1'), attempt: 1 });
    expect(runState(actor)).toBe('dispatched');
    actor.send({ type: 'turnReleased', cause: 'ended', runId: testRunId('run-1'), attempt: 2 });
    expect(runState(actor)).toBe('idle');
    actor.stop();
  });
});

const countdownPlan = (attempt: number, delayMilliseconds = 3000): AutoResumePlan => ({
  key: `rateLimit:run-1:${String(attempt)}`,
  kind: 'rateLimit',
  runId: testRunId('run-1'),
  attempt,
  delayMilliseconds,
  resumeAt: delayMilliseconds,
});

const pendingPlan: AutoResumePlan = {
  key: 'modelPending:run-1:1',
  kind: 'modelPending',
  runId: testRunId('run-1'),
  attempt: 1,
  attemptId: exampleId(modelAttemptIdSchema, 'req_1:1:5'),
  boundMilliseconds: 20_000,
  pollMilliseconds: 5000,
};

describe('chatSessionMachine — the machine contract (PV-S5, MC-R17)', () => {
  const turn: ChatTurn = {
    runId: testRunId('r'),
    attempt: 0,
    leaseTurnId: testTurnId('t'),
    request: { kind: 'continue' },
  };
  const events = [
    ...(['quiet', 'live', 'unknown'] as const).map(
      (log) => ({ type: 'requestTurn', gesture: { kind: 'continue' }, log }) as const,
    ),
    { type: 'turnAdmitted', turn },
    { type: 'withdrawTurn', queueId: messageIdSchema.parse('q') },
    { type: 'withdrawTurn' },
    { type: 'turnReleased', cause: 'ended', runId: testRunId('r'), attempt: 1 },
    { type: 'turnReleased', cause: 'refused', commandId: undefined },
    { type: 'turnReleased', cause: 'nothing', commandId: undefined },
    { type: 'logQuiet' },
    { type: 'logLive' },
    { type: 'logRefused' },
    { type: 'turnFinalized', branch: 'main' },
    { type: 'dirtyChanged', dirty: true },
    { type: 'syncState', state: 'pending' },
  ] satisfies ChatSessionMachineEvent[];
  /* The waits are regions orthogonal to the run, so they are sampled apart from it, with the one run event they read. */
  const waitEvents = [
    { type: 'autoResumeOffered', plan: countdownPlan(1) },
    { type: 'autoResumeOffered', plan: countdownPlan(2) },
    { type: 'autoResumeOffered', plan: pendingPlan },
    { type: 'autoResumeWithdrawn' },
    { type: 'requestTurn', gesture: { kind: 'continue' }, log: 'quiet' },
    { type: 'runElsewhereAwaitsPull', heartbeatMilliseconds: 60_000 },
    { type: 'runElsewherePullSettled' },
  ] satisfies ChatSessionMachineEvent[];

  it('answers every sampled event, or declares it ignored, in every reachable state', () => {
    expect(
      unansweredEvents(chatSessionMachine, {
        input: { chatId: testChatId('chat-1'), projectId: proj1 },
        events,
        limit: 100_000,
        ignore: chatSessionIgnoredEvents,
        serializeState: (snapshot) =>
          JSON.stringify([
            snapshot.value,
            /* Per-state context (TD1): only the states that hold a turn or a gesture carry one. */
            'turn' in snapshot.context,
            'gesture' in snapshot.context,
          ]),
      }),
    ).toEqual([]);
  });

  it('answers every sampled wait event, or declares it ignored, in every reachable state (audit R5)', () => {
    /* States reached with a plan in `autoResume.idle`: the plan is written undefined on leaving a wait (W6e, D21). */
    const stalePlans: string[] = [];
    expect(
      unansweredEvents(chatSessionMachine, {
        input: { chatId: testChatId('chat-1'), projectId: proj1 },
        events: waitEvents,
        limit: 100_000,
        ignore: chatSessionIgnoredEvents,
        serializeState: (snapshot) => {
          /* The raw key, as a persisted snapshot holds it, whatever the per-state types say. */
          // oxlint-disable-next-line typescript/consistent-type-assertions -- the raw key, read in every state.
          const plan = (snapshot.context as { readonly autoResume?: AutoResumePlan }).autoResume;
          if (plan !== undefined && snapshot.matches({ autoResume: 'idle' })) {
            stalePlans.push(JSON.stringify(snapshot.value));
          }
          return JSON.stringify([
            snapshot.value,
            'gesture' in snapshot.context,
            plan?.key,
            snapshot.context.autoResumeSpent,
          ]);
        },
      }),
    ).toEqual([]);
    expect(stalePlans).toEqual([]);
  });

  it('leaves no dead letter, unanswered delivery or fault over a turn’s life', async () => {
    const guard = guardActors({ ignore: { 'chat-session': chatSessionIgnoredEvents } });
    const actor = createActor(
      chatSessionMachine.provide({
        actors: {
          admitTurn: fromSafeAsync<{ type: 'turnAdmitted'; turn: ChatTurn }, unknown>(async () => ({
            type: 'turnAdmitted',
            turn: { ...turn, runId: testRunId('run-1') },
          })),
        },
      }),
      { input: { chatId: testChatId('chat-1'), projectId: proj1 }, inspect: guard.inspect },
    ).start();
    actor.send({ type: 'requestTurn', gesture: { kind: 'continue' }, log: 'unknown' });
    actor.send({ type: 'logQuiet' });
    await vi.waitFor(() => {
      expect(actor.getSnapshot().matches({ run: 'dispatched' })).toBe(true);
    });
    actor.send({ type: 'turnReleased', cause: 'ended', runId: testRunId('run-1'), attempt: 1 });
    expect(actor.getSnapshot().matches({ run: 'idle' })).toBe(true);
    actor.stop();
  });
});

describe('chatSessionMachine — the chat waits on its own clock (audit R5)', () => {
  const autoResumeState = (actor: { getSnapshot: () => { value: unknown } }): string =>
    regionPath((actor.getSnapshot().value as { autoResume: unknown }).autoResume);

  const startOnClock = (answers: ReadonlyArray<'settled' | 'waiting'> = []) => {
    const clock = new StepClock();
    const lookups: string[] = [];
    const guard = guardActors({ ignore: { 'chat-session': chatSessionIgnoredEvents } });
    const logic = chatSessionMachine.provide({
      actors: {
        lookUpModelAttempt: createAsyncLogic<'settled' | 'waiting', { readonly attemptId: string }>({
          run: async ({ input }) => {
            lookups.push(input.attemptId);
            return answers[lookups.length - 1] ?? 'waiting';
          },
        }),
      },
    });
    const actor = createActor(logic, {
      input: { chatId: testChatId('chat-1'), projectId: proj1 },
      clock,
      inspect: guard.inspect,
    }).start();
    const due: AutoResumePlan[] = [];
    const pulls: string[] = [];
    actor.on('autoResumeDue', ({ plan }) => {
      due.push(plan);
    });
    actor.on('remotePullDue', ({ chatId }) => {
      pulls.push(chatId);
    });
    return { actor, clock, due, pulls, lookups, guard };
  };

  it('should resume a countdown once when its wait ends, however often the store offers it', () => {
    const { actor, clock, due } = startOnClock();

    actor.send({ type: 'autoResumeOffered', plan: countdownPlan(1) });
    expect(autoResumeState(actor)).toBe('counting');
    clock.advance(2000);
    // The store re-offers on every change it hears; the wait in hand is not restarted.
    actor.send({ type: 'autoResumeOffered', plan: countdownPlan(1, 9000) });
    clock.advance(999);
    expect(due).toEqual([]);

    clock.advance(1);

    expect(due).toEqual([countdownPlan(1)]);
    // The plan stays in hand while the store resumes it, so its card stays up and it is never waited out again.
    expect(autoResumeState(actor)).toBe('resuming');
    expect(selectAutoResumePlan(actor.getSnapshot())).toEqual(countdownPlan(1));
    actor.send({ type: 'autoResumeOffered', plan: countdownPlan(1) });
    clock.advance(10_000);
    expect(due).toHaveLength(1);
    // The failure it answered leaves.
    actor.send({ type: 'autoResumeWithdrawn' });
    expect(autoResumeState(actor)).toBe('idle');
    expect(selectAutoResumePlan(actor.getSnapshot())).toBeUndefined();
    actor.stop();
  });

  it('should keep waiting whatever the views do, and wait anew for the next failed attempt', () => {
    const { actor, clock, due } = startOnClock();

    actor.send({ type: 'autoResumeOffered', plan: countdownPlan(1) });
    clock.advance(3000);
    actor.send({ type: 'autoResumeOffered', plan: countdownPlan(2, 400) });
    clock.advance(400);

    expect(due.map((plan) => plan.attempt)).toEqual([1, 2]);
    actor.stop();
  });

  it('should let a gesture supersede the wait, so the run never resumes twice', () => {
    const { actor, clock, due } = startOnClock();

    actor.send({ type: 'autoResumeOffered', plan: countdownPlan(1) });
    actor.send({ type: 'requestTurn', gesture: { kind: 'continue' }, log: 'quiet' });
    expect(autoResumeState(actor)).toBe('idle');
    expect(runState(actor)).toBe('admitting');

    actor.send({ type: 'autoResumeOffered', plan: countdownPlan(1) });
    clock.advance(10_000);

    expect(due).toEqual([]);
    actor.stop();
  });

  it('should stop waiting when the failure is withdrawn, and wait again if it returns', () => {
    const { actor, clock, due } = startOnClock();

    actor.send({ type: 'autoResumeOffered', plan: countdownPlan(1) });
    actor.send({ type: 'autoResumeWithdrawn' });
    clock.advance(10_000);
    expect(due).toEqual([]);

    actor.send({ type: 'autoResumeOffered', plan: countdownPlan(1) });
    clock.advance(3000);
    expect(due).toHaveLength(1);
    actor.stop();
  });

  it('should ask the attempt route until the gateway settles it, then resume once', async () => {
    const { actor, clock, due, lookups } = startOnClock(['waiting', 'settled']);

    actor.send({ type: 'autoResumeOffered', plan: pendingPlan });
    await clock.advanceAsync(0);
    expect(lookups).toEqual(['req_1:1:5']);
    expect(autoResumeState(actor)).toBe('awaitingAttempt.pausing');
    expect(due).toEqual([]);

    await clock.advanceAsync(5000);

    expect(lookups).toHaveLength(2);
    expect(due).toEqual([pendingPlan]);
    expect(autoResumeState(actor)).toBe('resuming');
    await clock.advanceAsync(60_000);
    expect(lookups).toHaveLength(2);
    actor.stop();
  });

  it('should record a lookup that throws as a fault and stop waiting for good', async () => {
    const clock = new StepClock();
    let asked = 0;
    const actor = createActor(
      chatSessionMachine.provide({
        actors: {
          lookUpModelAttempt: createAsyncLogic<'settled' | 'waiting', { readonly attemptId: string }>({
            run: async () => {
              asked += 1;
              throw new Error('route broke');
            },
          }),
        },
      }),
      { input: { chatId: testChatId('chat-1'), projectId: proj1 }, clock },
    ).start();
    const due: AutoResumePlan[] = [];
    actor.on('autoResumeDue', ({ plan }) => {
      due.push(plan);
    });

    actor.send({ type: 'autoResumeOffered', plan: pendingPlan });
    await clock.advanceAsync(0);

    expect(autoResumeState(actor)).toBe('idle');
    expect(actor.getSnapshot().context.fault).toContain('route broke');
    actor.send({ type: 'autoResumeOffered', plan: pendingPlan });
    await clock.advanceAsync(60_000);
    expect(asked).toBe(1);
    expect(due).toEqual([]);
    actor.stop();
  });

  it('should stop asking at the run’s bound and resume nothing', async () => {
    const { actor, clock, due, lookups } = startOnClock();

    actor.send({ type: 'autoResumeOffered', plan: pendingPlan });
    await clock.advanceAsync(19_999);
    expect(autoResumeState(actor)).not.toBe('idle');

    await clock.advanceAsync(1);

    expect(autoResumeState(actor)).toBe('idle');
    const asked = lookups.length;
    await clock.advanceAsync(60_000);
    expect(lookups).toHaveLength(asked);
    expect(due).toEqual([]);
    actor.stop();
  });

  it('should ask for a pull at once and then once a heartbeat while a run elsewhere awaits one', () => {
    const { actor, clock, pulls } = startOnClock();

    actor.send({ type: 'runElsewhereAwaitsPull', heartbeatMilliseconds: 60_000 });
    expect(pulls).toEqual(['chat-1']);
    actor.send({ type: 'runElsewhereAwaitsPull', heartbeatMilliseconds: 60_000 });
    clock.advance(59_999);
    expect(pulls).toHaveLength(1);
    clock.advance(1);
    expect(pulls).toHaveLength(2);
    clock.advance(60_000);
    expect(pulls).toHaveLength(3);

    actor.send({ type: 'runElsewherePullSettled' });
    clock.advance(600_000);

    expect(pulls).toHaveLength(3);
    actor.stop();
  });

  /*
   * D21 on turn reduction W6e: per-state context is types only in xstate alpha.59, so a key written on entry outlives
   * its state unless the exit clears it. These rows read the raw snapshot and its persisted form, as a persisted
   * snapshot or a devtool would: no plan outside a wait, no branch off `onBranch`, as built. The heartbeat is not
   * cleared, as built; it is read only inside `remotePull.awaiting`.
   */
  type RawContext = Partial<Record<'autoResume' | 'autoResumeSpent' | 'branch', unknown>>;
  const rawContexts = (actor: { getSnapshot: () => { context: unknown }; getPersistedSnapshot: () => unknown }) => [
    // oxlint-disable-next-line typescript/consistent-type-assertions -- the raw keys, whatever the per-state types say.
    actor.getSnapshot().context as RawContext,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- as above, after serialization.
    (actor.getPersistedSnapshot() as { context: RawContext }).context,
  ];

  it('clears the plan when the failure is withdrawn', () => {
    const { actor } = startOnClock();
    actor.send({ type: 'autoResumeOffered', plan: countdownPlan(1) });
    actor.send({ type: 'autoResumeWithdrawn' });
    expect(autoResumeState(actor)).toBe('idle');
    for (const context of rawContexts(actor)) {
      expect(context.autoResume).toBeUndefined();
    }
    actor.stop();
  });

  it('clears the plan when the resumed wait is withdrawn', () => {
    const { actor, clock } = startOnClock();
    actor.send({ type: 'autoResumeOffered', plan: countdownPlan(1) });
    clock.advance(3000);
    expect(autoResumeState(actor)).toBe('resuming');
    actor.send({ type: 'autoResumeWithdrawn' });
    for (const context of rawContexts(actor)) {
      expect(context.autoResume).toBeUndefined();
    }
    actor.stop();
  });

  it('clears the plan when a gesture spends it', () => {
    const { actor } = startOnClock();
    actor.send({ type: 'autoResumeOffered', plan: countdownPlan(1) });
    actor.send({ type: 'requestTurn', gesture: { kind: 'continue' }, log: 'quiet' });
    expect(autoResumeState(actor)).toBe('idle');
    for (const context of rawContexts(actor)) {
      expect(context.autoResume).toBeUndefined();
      expect(context.autoResumeSpent).toBe(countdownPlan(1).key);
    }
    actor.stop();
  });

  it('clears the plan when the run’s bound spends it', async () => {
    const { actor, clock } = startOnClock();
    actor.send({ type: 'autoResumeOffered', plan: pendingPlan });
    await clock.advanceAsync(20_000);
    expect(autoResumeState(actor)).toBe('idle');
    for (const context of rawContexts(actor)) {
      expect(context.autoResume).toBeUndefined();
      expect(context.autoResumeSpent).toBe(pendingPlan.key);
    }
    actor.stop();
  });

  it('clears the plan when the attempt lookup throws', async () => {
    const clock = new StepClock();
    const actor = createActor(
      chatSessionMachine.provide({
        actors: {
          lookUpModelAttempt: createAsyncLogic<'settled' | 'waiting', { readonly attemptId: string }>({
            run: async () => {
              throw new Error('route broke');
            },
          }),
        },
      }),
      { input: { chatId: testChatId('chat-1'), projectId: proj1 }, clock },
    ).start();
    actor.send({ type: 'autoResumeOffered', plan: pendingPlan });
    await clock.advanceAsync(0);
    expect(autoResumeState(actor)).toBe('idle');
    for (const context of rawContexts(actor)) {
      expect(context.autoResume).toBeUndefined();
      expect(context.autoResumeSpent).toBe(pendingPlan.key);
    }
    actor.stop();
  });

  it('keeps no branch once the chat’s turn lands back on main', () => {
    const { actor } = startOnClock();
    actor.send({ type: 'turnFinalized', branch: 'agent/idea-2' });
    actor.send({ type: 'turnFinalized', branch: 'main' });
    expect(actor.getSnapshot().matches({ revision: { line: 'onMain' } })).toBe(true);
    for (const context of rawContexts(actor)) {
      /* As built the root key read `main`; per-state it is gone. Either way the left branch is not kept. */
      expect(context.branch).toBeOneOf([undefined, 'main']);
    }
    actor.stop();
  });
});
