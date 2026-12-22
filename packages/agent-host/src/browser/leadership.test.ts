/**
 * The browser leadership binding (W6 RH-S7) over Node's Web Locks and `BroadcastChannel`: two launchers in one
 * process stand for two tabs of one origin, over one in-memory provider filesystem; and the binding alone over a
 * scripted launcher (W6.r1 findings 2, 6 and 12).
 */

import { afterEach, describe, expect, it, vi } from 'vitest';

import { StepClock } from '@taucad/xstate-testing/clock';

import {
  applied,
  bindTab,
  bindingDelays,
  cancelCommand,
  closedAnswer,
  closePorts,
  playLeader,
  scriptedHost,
  startCommand,
  uniqueProject,
  wait,
} from '#browser/test/leadership.binding.fixture.js';
import { chatLeadershipNames } from '#launchers/leadership/names.js';
import type { ReadInput } from '#wire/frames.schema.js';
import { agentWireVersion } from '#wire/frames.schema.js';
import {
  cancel,
  closeLaunchers,
  heldLocks,
  launch,
  memoryFileSystem,
  projectId,
  start,
  until,
} from '#browser/leadership.fixture.js';
import { testChatId, testCommandId, testMessageId, testRunId } from '#test/wire-ids.fixture.js';
import type { ChatId } from '@taucad/project-core/chat-id';
import { exampleId } from '@taucad/ids/testing';
import { projectIdSchema } from '@taucad/project-core/project-id';

afterEach(closeLaunchers);

/** `promise`'s value if it settles within `milliseconds`, else `'pending'`. */
const within = async <Value>(promise: Promise<Value>, milliseconds: number): Promise<Value | 'pending'> =>
  Promise.race([
    promise,
    new Promise<'pending'>((resolve) => {
      setTimeout(resolve, milliseconds, 'pending');
    }),
  ]);

describe('browser leadership', () => {
  it('classifies only a live local or same-build holder as stoppable without taking a lock', async () => {
    const fileSystem = memoryFileSystem();
    const leader = launch(fileSystem, 'tab-leader');
    const follower = launch(fileSystem, 'tab-follower');
    const foreign = launch(fileSystem, 'tab-foreign', { build: 'older-build' });
    const chatId = testChatId('chat-close-plan');
    expect(follower.stoppability(chatId)).toBe('background-window');
    expect(await start(leader, chatId, testRunId('run-close-plan'))).toMatchObject({ status: 'applied' });
    expect(leader.stoppability(chatId)).toBe('stoppable');
    await follower.read({ chatId, cursor: 0, limit: 16, maxBytes: 1_048_576, signal: AbortSignal.timeout(50) });
    await foreign.read({ chatId, cursor: 0, limit: 16, maxBytes: 1_048_576, signal: AbortSignal.timeout(50) });
    await until(() => follower.stoppability(chatId) === 'stoppable');
    await until(() => foreign.stoppability(chatId) === 'other-build');
    expect(await heldLocks()).toContain(chatLeadershipNames(exampleId(projectIdSchema, projectId), chatId).lock);
  });

  /* W0.17 (O3, RH-R6): both names come from one key, so a tab that lost the lock race hears the holder. */
  it('should answer a follower on another checkout within one heartbeat', async () => {
    const fileSystem = memoryFileSystem();
    const tabA = launch(fileSystem, 'tab-a');
    const tabB = launch(fileSystem, 'tab-b');
    expect(await start(tabA, testChatId('chat-1'), testRunId('run-1'))).toMatchObject({ status: 'applied' });

    const answer = await cancel(tabB, testChatId('chat-1'), testRunId('run-1'));

    /* The holder ran it, under its term: a tab that never heard the holder answers PEER_UNRESPONSIVE at the bound. */
    expect(answer).toMatchObject({ status: 'applied', generation: 1 });
  });

  /* W6.r1 round 3: an observer's read parked on a chat no tab leads re-routes once another tab starts leading it. */
  it('should wake a parked observer read when another tab starts leading the chat', async () => {
    const fileSystem = memoryFileSystem();
    const tabA = launch(fileSystem, 'tab-a');
    const tabB = launch(fileSystem, 'tab-b');
    let answered = false;
    const reading = (async () => {
      const answer = await tabB.read({ chatId: testChatId('chat-o'), cursor: 0, limit: 16, maxBytes: 1_048_576 });
      answered = true;
      return answer;
    })();
    await wait(50);

    expect(await start(tabA, testChatId('chat-o'), testRunId('run-1'))).toMatchObject({ status: 'applied' });

    await until(() => answered, 100);
    await expect(reading).resolves.toMatchObject({ status: 'batch', chatId: testChatId('chat-o') });
  });

  /* RH-R1: a read takes no lock and creates nothing. */
  it('should take no lock and create nothing when reading a missing chat', async () => {
    const fileSystem = memoryFileSystem();
    const viewer = launch(fileSystem, 'tab-a');
    const read = await viewer.read({
      chatId: testChatId('chat-3'),
      cursor: 0,
      limit: 16,
      maxBytes: 1_048_576,
      signal: AbortSignal.timeout(50),
    });
    expect(read).toMatchObject({ status: 'batch', endCursor: 0 });
    expect(fileSystem.files.size).toBe(0);
    expect(await heldLocks()).not.toContain(
      chatLeadershipNames(exampleId(projectIdSchema, projectId), testChatId('chat-3')).lock,
    );
  });

  /* RH-A9 (I32): a tab on another build never runs this build's command. */
  it('should refuse a command from another build with LEADER_VERSION_MISMATCH', async () => {
    const fileSystem = memoryFileSystem();
    const current = launch(fileSystem, 'tab-a');
    const older = launch(fileSystem, 'tab-b', { build: 'build-0' });
    expect(await start(current, testChatId('chat-5'), testRunId('run-1'))).toMatchObject({ status: 'applied' });
    expect(await cancel(older, testChatId('chat-5'), testRunId('run-1'))).toMatchObject({
      status: 'refused',
      code: 'LEADER_VERSION_MISMATCH',
    });
  });
});

/* W6.r1 findings 2, 6 and 12: the binding over a scripted launcher, Node's Web Locks and `BroadcastChannel`. */
describe('browser leadership binding', () => {
  afterEach(closePorts);

  /* HA0 row 8b (H22, HA4): a claim refused after the grant settles within its bound. A closing incarnation's refusal is
   * claimed again until a claim opens the writer, which then abandons the orphan; one never answered lets the lock go
   * at the still-closing bound. */
  it('should claim again after a WRITER_LOCKED claim and keep the lock once one opens', async () => {
    const project = uniqueProject();
    const { lock } = chatLeadershipNames(exampleId(projectIdSchema, project), testChatId('chat-1'));
    const answers: Array<string | undefined> = ['WRITER_LOCKED', 'WRITER_LOCKED', undefined];
    const { host, calls } = scriptedHost({
      claim: async () => {
        calls.push('claim');
        return answers.shift();
      },
    });
    const port = bindTab(host, { project });
    port.reconcile(testChatId('chat-1'), { wait: false });
    await until(() => calls.filter((call) => call === 'claim').length === 3);
    await wait(bindingDelays.claimRefusalRetry + 100);
    expect(calls.filter((call) => call === 'claim')).toHaveLength(3);
    expect(calls).not.toContain('relinquish');
    expect(await heldLocks()).toContain(lock);
  });

  it('should release the lock when the claim is still refused at the bound', async () => {
    const project = uniqueProject();
    const { lock } = chatLeadershipNames(exampleId(projectIdSchema, project), testChatId('chat-1'));
    const { host, calls } = scriptedHost({
      claim: async () => {
        calls.push('claim');
        return 'WRITER_LOCKED';
      },
    });
    const port = bindTab(host, { project });
    port.reconcile(testChatId('chat-1'), { wait: false });
    await until(() => calls.includes('relinquish'));
    expect(calls.filter((call) => call === 'claim').length).toBeGreaterThan(1);
    await until(async () => {
      const held = await heldLocks();
      return !held.includes(lock);
    });
    expect(port.role(testChatId('chat-1')).role).not.toBe('leader');
  });

  /* Finding 12: the next grantee never finds the OPFS handle still open. */
  it('should release the lock only after the writer is relinquished', async () => {
    const project = uniqueProject();
    const { lock } = chatLeadershipNames(exampleId(projectIdSchema, project), testChatId('chat-1'));
    let open = (): void => undefined;
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    const { host, calls } = scriptedHost({
      relinquish: async () => {
        calls.push('relinquish');
        await gate;
      },
    });
    const port = bindTab(host, { project });
    try {
      port.reconcile(testChatId('chat-1'), { wait: false });
      await until(() => port.role(testChatId('chat-1')).role === 'leader' && calls.includes('claim'));

      port.quiescent(testChatId('chat-1'), true);
      await until(() => calls.includes('relinquish'));
      await wait(50);
      expect(await heldLocks()).toContain(lock);
    } finally {
      open();
    }
    await until(async () => {
      const held = await heldLocks();
      return !held.includes(lock);
    });
  });

  /* W6.r1 round 3: a follower that hears `released` finds the writer closed and the lock free. */
  it('should post its released heartbeat only after it relinquished the writer and let the lock go', async () => {
    const project = uniqueProject();
    const names = chatLeadershipNames(exampleId(projectIdSchema, project), testChatId('chat-1'));
    let open = (): void => undefined;
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    const { host, calls } = scriptedHost({
      relinquish: async () => {
        calls.push('relinquish');
        await gate;
      },
    });
    const heard: string[] = [];
    const locksWhenHeard: Array<Promise<readonly string[]>> = [];
    const channel = new BroadcastChannel(names.channel);
    channel.addEventListener('message', (message: MessageEvent<{ kind: string; body: { state?: string } }>) => {
      if (message.data.kind === 'hb' && message.data.body.state === 'released') {
        heard.push(calls.at(-1) ?? '');
        locksWhenHeard.push(heldLocks());
      }
    });
    const port = bindTab(host, { project });
    try {
      port.reconcile(testChatId('chat-1'), { wait: false });
      await until(() => port.role(testChatId('chat-1')).role === 'leader' && calls.includes('claim'));

      port.quiescent(testChatId('chat-1'), true);
      await until(() => calls.includes('relinquish'));
      await wait(50);
      expect(heard).toEqual([]);
      open();
      await until(() => heard.length > 0);
      /* The writer was relinquished and its view dropped before the heartbeat went. */
      expect(heard).toEqual(['dropView']);
      expect(await locksWhenHeard[0]).not.toContain(names.lock);
    } finally {
      open();
      channel.close();
    }
  });

  /* RH-A10 (EQ4, D10): M1's `paused` is quiescent, so a paused run holds no Web Lock. */
  it('should hold no Web Lock while its run is paused', async () => {
    const project = uniqueProject();
    const { lock } = chatLeadershipNames(exampleId(projectIdSchema, project), testChatId('chat-1'));
    const { host, calls } = scriptedHost();
    const port = bindTab(host, { project });
    port.reconcile(testChatId('chat-1'), { wait: false });
    await until(() => port.role(testChatId('chat-1')).role === 'leader' && calls.includes('claim'));
    expect(await heldLocks()).toContain(lock);

    /* The run executes, then rests in `paused` awaiting a person's decision: M1 reports quiescent. */
    port.quiescent(testChatId('chat-1'), false);
    port.quiescent(testChatId('chat-1'), true);

    await until(async () => {
      const held = await heldLocks();
      return !held.includes(lock);
    });
    expect(port.role(testChatId('chat-1')).role).toBe('none');
  });

  /* Finding 6 (D-092, I15): a faulted chat is rebuilt on its next command, never left answering nothing. */
  it('should replace a faulted chat on its next command', async () => {
    let faults = 1;
    const { host, calls } = scriptedHost({
      wakeReads: () => {
        if (faults > 0) {
          faults -= 1;
          throw new Error('A wake failed.');
        }
      },
    });
    const port = bindTab(host, { project: uniqueProject() });
    port.reconcile(testChatId('chat-1'), { wait: false });
    await until(() => calls.includes('claim'));

    const answer = await Promise.race([
      port.execute(testChatId('chat-1'), cancelCommand(testCommandId('cmd-1'), testChatId('chat-1')), async () =>
        applied(testCommandId('cmd-1'), 0),
      ),
      wait(2000).then((): 'unanswered' => 'unanswered'),
    ]);

    expect(answer).toMatchObject({ status: 'applied', commandId: testCommandId('cmd-1') });
    expect(calls.filter((call) => call === 'execute')).toHaveLength(1);
  });

  /* RH-A17 (D-092), M2's leg: chat a's leadership faults (its `onError`) and lets its lock go; chat b keeps leading and
   * serving, and chat a's next command is answered by a fresh leadership. */
  it("should keep chat b leading when chat a's leadership faults", async () => {
    const project = uniqueProject();
    let faults = 1;
    const { host, calls } = scriptedHost({
      wakeReads: (chatId) => {
        if (chatId === testChatId('chat-a') && faults > 0) {
          faults -= 1;
          throw new Error('A wake failed.');
        }
      },
    });
    const port = bindTab(host, { project });
    port.reconcile(testChatId('chat-b'), { wait: false });
    await until(() => port.role(testChatId('chat-b')).role === 'leader');
    const locks = {
      a: chatLeadershipNames(exampleId(projectIdSchema, project), testChatId('chat-a')).lock,
      b: chatLeadershipNames(exampleId(projectIdSchema, project), testChatId('chat-b')).lock,
    };

    port.reconcile(testChatId('chat-a'), { wait: false });
    await until(() => faults === 0);
    await until(async () => {
      const held = await heldLocks();
      return !held.includes(locks.a);
    });

    expect(port.role(testChatId('chat-b')).role).toBe('leader');
    expect(await heldLocks()).toContain(locks.b);
    const executed = calls.filter((call) => call === 'execute').length;
    await expect(
      port.execute(testChatId('chat-b'), cancelCommand(testCommandId('cmd-b'), testChatId('chat-b')), async () =>
        applied(testCommandId('cmd-b'), 0),
      ),
    ).resolves.toMatchObject({ status: 'applied', commandId: testCommandId('cmd-b') });
    await expect(
      port.execute(testChatId('chat-a'), cancelCommand(testCommandId('cmd-a'), testChatId('chat-a')), async () =>
        applied(testCommandId('cmd-a'), 0),
      ),
    ).resolves.toMatchObject({ status: 'applied', commandId: testCommandId('cmd-a') });
    expect(calls.filter((call) => call === 'execute')).toHaveLength(executed + 2);
  });

  /* D7: a chat's leadership that faults while a live subscriber waits for the holder's `lt` closes (its `onError`), and
   * that snapshot reaches the relay as no holder, so it registers the subscriber at once, as a release does. */
  it("should register a subscriber waiting for an lt at once when the chat's leadership faults", async () => {
    const project = uniqueProject();
    let fault = false;
    let faulted = false;
    const { host } = scriptedHost({
      wakeReads: () => {
        if (fault) {
          faulted = true;
          throw new Error('A wake failed.');
        }
      },
    });
    const port = bindTab(host, { project });
    const leader = await playLeader(project, testChatId('chat-r'), 1);
    const gate = port.relayLive!(testChatId('chat-r'), { replay: () => undefined }, []);
    const event = {
      type: 'text-start',
      messageId: testMessageId('msg-1'),
      contentIndex: 0,
      chatId: testChatId('chat-r'),
      runId: testRunId('run-1'),
      sourceGeneration: 'generation-a',
    } as const;
    leader.heartbeat();
    await until(() => port.role(testChatId('chat-r')).role === 'follower');
    const waiting = gate.admit(event);

    /* The release is heard, and the wake it orders throws: the leadership faults before it hears that no one holds. */
    fault = true;
    leader.release();
    await until(() => faulted);

    expect(waiting).toBe(false);
    expect(gate.admit(event)).toBe(true);
    gate.close();
  });

  /* W6.r1 round 4 (T3): a leader draining its project refuses a forwarded start `HOST_CLOSED`; the sender keeps it
   * for the successor, which admits it, instead of failing the send. */
  it('should re-forward a start a draining leader refused to its successor, which admits it', async () => {
    const project = uniqueProject();
    const draining = await playLeader(project, testChatId('chat-1'), 1);
    const port = bindTab(scriptedHost().host, { project });
    const answered = port.execute(
      testChatId('chat-1'),
      startCommand(testCommandId('cmd-1'), testChatId('chat-1')),
      async () => applied(testCommandId('cmd-1'), 0),
    );
    draining.heartbeat();
    await until(() => draining.commands.length > 0);

    draining.answer(draining.commands[0]!.corr, closedAnswer(testCommandId('cmd-1')));
    const early = await Promise.race([answered, wait(100).then((): 'waiting' => 'waiting')]);
    expect(early).toBe('waiting');
    draining.close();
    const successor = await playLeader(project, testChatId('chat-1'), 2);
    successor.heartbeat();
    await until(() => successor.commands.length > 0);
    /* The successor took it: a successor slower than the drain bound is still the one that answers. */
    const beat = setInterval(() => {
      successor.heartbeat();
    }, 100);
    await wait(bindingDelays.closedHostBound + 200);
    clearInterval(beat);
    successor.answer(successor.commands[0]!.corr, applied(testCommandId('cmd-1'), 2));

    expect(await answered).toMatchObject({ status: 'applied', generation: 2 });
    successor.close();
  });

  /* W6.r1 round 4 (T3): when the draining leader lets the chat go, the start it refused runs here. */
  it('should run a start a draining leader refused here once that leader releases the chat', async () => {
    const project = uniqueProject();
    const draining = await playLeader(project, testChatId('chat-1'), 1);
    const { host, calls } = scriptedHost();
    const port = bindTab(host, { project });
    const answered = port.execute(
      testChatId('chat-1'),
      startCommand(testCommandId('cmd-1'), testChatId('chat-1')),
      async (epoch) => applied(testCommandId('cmd-1'), typeof epoch === 'number' ? epoch : 0),
    );
    draining.heartbeat();
    await until(() => draining.commands.length > 0);
    draining.answer(draining.commands[0]!.corr, closedAnswer(testCommandId('cmd-1')));
    await wait(50);

    draining.release();

    expect(await answered).toMatchObject({ status: 'applied', commandId: testCommandId('cmd-1') });
    expect(calls).toContain('claim');
    expect(draining.commands).toHaveLength(1);
    draining.close();
  });

  /* W6.r1 round 4 (C11): with no release and no successor in time, the draining leader's refusal is the answer. */
  it("should answer a draining leader's refusal once its bound passes with no successor", async () => {
    const project = uniqueProject();
    const draining = await playLeader(project, testChatId('chat-1'), 1);
    const port = bindTab(scriptedHost().host, { project });
    const answered = port.execute(
      testChatId('chat-1'),
      startCommand(testCommandId('cmd-1'), testChatId('chat-1')),
      async () => applied(testCommandId('cmd-1'), 0),
    );
    const beat = setInterval(() => {
      draining.heartbeat();
    }, 100);
    try {
      await until(() => draining.commands.length > 0);

      draining.answer(draining.commands[0]!.corr, closedAnswer(testCommandId('cmd-1')));

      expect(await answered).toMatchObject({ status: 'refused', code: 'HOST_CLOSED' });
      expect(draining.commands).toHaveLength(1);
    } finally {
      clearInterval(beat);
      draining.close();
    }
  });

  /* W6.r1 round 5 (W2): the wait is once: a successor that refuses HOST_CLOSED too is the answer, at once. */
  it("should answer a successor's HOST_CLOSED at once, without waiting again", async () => {
    const project = uniqueProject();
    const draining = await playLeader(project, testChatId('chat-1'), 1);
    const port = bindTab(scriptedHost().host, { project });
    const answered = port.execute(
      testChatId('chat-1'),
      startCommand(testCommandId('cmd-1'), testChatId('chat-1')),
      async () => applied(testCommandId('cmd-1'), 0),
    );
    draining.heartbeat();
    await until(() => draining.commands.length > 0);
    draining.answer(draining.commands[0]!.corr, closedAnswer(testCommandId('cmd-1')));
    await wait(50);
    draining.close();
    const successor = await playLeader(project, testChatId('chat-1'), 2);
    successor.heartbeat();
    await until(() => successor.commands.length > 0);

    successor.answer(successor.commands[0]!.corr, closedAnswer(testCommandId('cmd-1')));

    expect(await within(answered, bindingDelays.closedHostBound / 2)).toMatchObject({
      status: 'refused',
      code: 'HOST_CLOSED',
    });
    successor.close();
  });

  /* W6.r1 round 5 (W3): asking for the lock is not leading: a reconcile while a write waits on a draining holder that
   * keeps the chat leaves its bound armed, so the write is still answered. */
  it('should still answer a write waiting on a draining holder after a reconcile asks for the lock', async () => {
    const project = uniqueProject();
    const draining = await playLeader(project, testChatId('chat-1'), 1);
    const port = bindTab(scriptedHost().host, { project });
    const answered = port.execute(
      testChatId('chat-1'),
      startCommand(testCommandId('cmd-1'), testChatId('chat-1')),
      async () => applied(testCommandId('cmd-1'), 0),
    );
    const beat = setInterval(() => {
      draining.heartbeat();
    }, 100);
    try {
      await until(() => draining.commands.length > 0);
      draining.answer(draining.commands[0]!.corr, closedAnswer(testCommandId('cmd-1')));
      await wait(50);

      port.reconcile(testChatId('chat-1'), { wait: true });

      expect(await within(answered, bindingDelays.closedHostBound * 2)).toMatchObject({
        status: 'refused',
        code: 'HOST_CLOSED',
      });
    } finally {
      clearInterval(beat);
      draining.close();
    }
  });

  /* W6.r1 round 5 (W4): once the bound answered a write, it is gone: a later successor is sent nothing. */
  it('should send a later successor nothing once the bound answered the write', async () => {
    const project = uniqueProject();
    const draining = await playLeader(project, testChatId('chat-1'), 1);
    const { host, calls } = scriptedHost();
    const port = bindTab(host, { project });
    const answered = port.execute(
      testChatId('chat-1'),
      startCommand(testCommandId('cmd-1'), testChatId('chat-1')),
      async () => applied(testCommandId('cmd-1'), 0),
    );
    const beat = setInterval(() => {
      draining.heartbeat();
    }, 100);
    await until(() => draining.commands.length > 0);
    draining.answer(draining.commands[0]!.corr, closedAnswer(testCommandId('cmd-1')));
    expect(await answered).toMatchObject({ status: 'refused', code: 'HOST_CLOSED' });
    clearInterval(beat);
    draining.close();

    const successor = await playLeader(project, testChatId('chat-1'), 2);
    const successorBeat = setInterval(() => {
      successor.heartbeat();
    }, 100);
    await wait(600);
    clearInterval(successorBeat);

    expect(successor.commands).toHaveLength(0);
    expect(calls).not.toContain('execute');
    successor.close();
  });

  /* W6.r1 round 5 (MW2): a follower whose holder was succeeded without a release re-routes its parked reads once the
   * successor is heard, instead of leaving them parked on the holder that went silent. */
  it('should wake parked reads when a successor is heard after the holder went silent', async () => {
    const project = uniqueProject();
    const holder = await playLeader(project, testChatId('chat-1'), 1);
    let wakes = 0;
    const { host } = scriptedHost({
      wakeReads: () => {
        wakes += 1;
      },
    });
    const port = bindTab(host, { project });
    const answered = port.execute(
      testChatId('chat-1'),
      cancelCommand(testCommandId('cmd-1'), testChatId('chat-1')),
      async () => applied(testCommandId('cmd-1'), 0),
    );
    holder.heartbeat();
    await until(() => holder.commands.length > 0);
    holder.answer(holder.commands[0]!.corr, applied(testCommandId('cmd-1'), 1));
    await answered;
    const before = wakes;
    holder.heartbeat();

    holder.close();
    const successor = await playLeader(project, testChatId('chat-1'), 2);
    successor.heartbeat();

    /* Well inside the heartbeat bound, so only hearing the successor can have woken them. */
    await until(() => wakes > before, 15);
    successor.close();
  });

  /* Finding 2 (RH-A3 on the Node tier, on a step clock): a thawed follower's late bound is re-armed, so it never
   * steals from a leader that heartbeats while it was frozen. */
  it('should not steal when this tab thaws with a pending command while the leader heartbeats', async () => {
    const project = uniqueProject();
    const leader = await playLeader(project, testChatId('chat-1'));
    const clock = new StepClock();
    const { host, calls } = scriptedHost();
    const port = bindTab(host, { project, clock });
    const answered = port.execute(
      testChatId('chat-1'),
      cancelCommand(testCommandId('cmd-1'), testChatId('chat-1')),
      async () => applied(testCommandId('cmd-1'), 0),
    );
    leader.heartbeat();
    await until(() => leader.commands.length > 0);

    /* Tab B froze and thaws: its timers fire late, before tab A's queued heartbeat is delivered. */
    clock.set(clock.now() + 10_000);
    await wait(20);
    leader.heartbeat();
    leader.answer(leader.commands[0]!.corr, applied(testCommandId('cmd-1'), 1));

    expect(await answered).toMatchObject({ status: 'applied', generation: 1 });
    expect(leader.stolen()).toBe(false);
    expect(calls).not.toContain('openView');
    leader.close();
  });
});

/* R21: a read its reader let go of is not a failure, so it is logged at debug and ends with the reader's own abort;
 * a read that really failed is still an error. */
describe('browser leadership read logging', () => {
  afterEach(async () => {
    await closePorts();
    vi.restoreAllMocks();
  });

  const readInput = (chatId: ChatId, signal?: AbortSignal): ReadInput => ({
    chatId,
    cursor: 0,
    limit: 16,
    maxBytes: 1_048_576,
    ...(signal === undefined ? {} : { signal }),
  });

  /** A launcher read that parks until its reader lets go, then throws as the launcher's does. */
  const parkedRead = async (input: ReadInput): Promise<never> =>
    new Promise<never>((_resolve, reject) => {
      const abort = (): void => {
        reject(new DOMException('The read was aborted.', 'AbortError'));
      };
      if (input.signal?.aborted === true) {
        abort();
        return;
      }
      input.signal?.addEventListener('abort', abort, { once: true });
    });

  const consoleSpies = () => ({
    debug: vi.spyOn(console, 'debug').mockImplementation(() => undefined),
    error: vi.spyOn(console, 'error').mockImplementation(() => undefined),
  });

  it('should log a local read its reader aborted at debug and reject it with the abort', async () => {
    const spies = consoleSpies();
    let reading = false;
    const { host } = scriptedHost({
      read: async (input) => {
        reading = true;
        return parkedRead(input);
      },
    });
    const port = bindTab(host, { project: uniqueProject() });
    const reader = new AbortController();
    const answered = port.read(readInput(testChatId('chat-1'), reader.signal), async () => {
      throw new Error('The scripted read serves no local answer.');
    });
    await until(() => reading);

    reader.abort();

    await expect(answered).rejects.toMatchObject({ name: 'AbortError' });
    expect(spies.error).not.toHaveBeenCalled();
    expect(spies.debug).toHaveBeenCalledWith('[agent-host leadership] a read was aborted', 'chat-1');
  });

  it('should still log a local read that failed as an error and refuse it', async () => {
    const spies = consoleSpies();
    const failure = new Error('The log is unreadable.');
    const { host } = scriptedHost({
      read: async () => {
        throw failure;
      },
    });
    const port = bindTab(host, { project: uniqueProject() });

    const answer = await port.read(readInput(testChatId('chat-1'), new AbortController().signal), async () => {
      throw new Error('The scripted read serves no local answer.');
    });

    expect(answer).toEqual({ status: 'refused', chatId: testChatId('chat-1'), reason: 'owner-fenced' });
    expect(spies.error).toHaveBeenCalledWith('[agent-host leadership] a read failed', 'chat-1', failure);
    expect(spies.debug).not.toHaveBeenCalled();
  });

  it('should log a forwarded read at debug when this tab stops leading while serving it', async () => {
    const spies = consoleSpies();
    const project = uniqueProject();
    const names = chatLeadershipNames(exampleId(projectIdSchema, project), testChatId('chat-1'));
    let serving = false;
    const { host, calls } = scriptedHost({
      read: async (input) => {
        serving = true;
        return parkedRead(input);
      },
    });
    const port = bindTab(host, { project });
    port.reconcile(testChatId('chat-1'), { wait: false });
    await until(() => port.role(testChatId('chat-1')).role === 'leader' && calls.includes('claim'));
    const follower = new BroadcastChannel(names.channel);
    try {
      follower.postMessage({
        wire: agentWireVersion,
        build: 'build-1',
        kind: 'es',
        chatId: testChatId('chat-1'),
        sender: 'tab-a',
        epoch: port.role(testChatId('chat-1')).epoch,
        body: { corr: 'read-1', request: { chatId: testChatId('chat-1'), cursor: 0, limit: 16, maxBytes: 1_048_576 } },
      });
      await until(() => serving);

      port.quiescent(testChatId('chat-1'), true);

      await until(() => spies.debug.mock.calls.length > 0);
      expect(spies.debug).toHaveBeenCalledWith('[agent-host leadership] a forwarded read was aborted', 'chat-1');
      expect(spies.error).not.toHaveBeenCalled();
    } finally {
      follower.close();
    }
  });

  /* D17: a reader that lets go of a forwarded read is answered from here, and the local read's abort is that answer. */
  it('should reject a forwarded read its reader aborted with the local abort, not leave it unanswered', async () => {
    const project = uniqueProject();
    const holder = await playLeader(project, testChatId('chat-1'));
    const { host } = scriptedHost();
    const port = bindTab(host, { project });
    const command = port.execute(
      testChatId('chat-1'),
      cancelCommand(testCommandId('cmd-1'), testChatId('chat-1')),
      async () => applied(testCommandId('cmd-1'), 0),
    );
    holder.heartbeat();
    await until(() => holder.commands.length > 0);
    holder.answer(holder.commands[0]!.corr, applied(testCommandId('cmd-1'), 1));
    await command;
    const reader = new AbortController();
    const answered = port.read(readInput(testChatId('chat-1'), reader.signal), async () => {
      throw new DOMException('The read was aborted.', 'AbortError');
    });
    holder.heartbeat();
    await wait(50);

    reader.abort();

    await expect(within(answered, 500)).rejects.toMatchObject({ name: 'AbortError' });
    holder.close();
  });
});
