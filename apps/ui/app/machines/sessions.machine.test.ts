/* eslint-disable no-await-in-loop -- settling is sequential by nature: each
   microtask turn has to land before the next one starts. */

import { testChatId } from '#services/agent-ids.fixture.js';
import type { WorkingCopyId } from '@taucad/project-core/project-id';
import { createActor, createCallbackLogic } from 'xstate';
import type { EventObject } from 'xstate';
import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import { fromSafeAsync } from '@taucad/ui-core/lib/xstate.lib';

import * as machineModule from './sessions.machine.js';
import { guardActors } from '@taucad/xstate-testing/inspect';
import { unansweredEvents } from '@taucad/xstate-testing/paths';
import {
  browserLiveProjectBudget,
  constrainedLiveProjectBudget,
  liveProjectBudgetFor,
  routeKeysIn,
  sessionsCloseSuggestions,
  sessionsIgnoredEvents,
  sessionsMachine,
} from './sessions.machine.js';
import type { SessionsMachineEmitted, SessionsMachineEvent } from './sessions.machine.js';
import type { ProjectSessionOpenRequest, ProjectSessionRegion } from './project-session.machine.js';
import { projectSessionIgnoredEvents, projectSessionMachine } from './project-session.machine.js';
import { routeKeyFixture } from '#machines/route-key.fixture.js';

const keyProj0 = routeKeyFixture('proj0');
const keyProj1 = routeKeyFixture('proj1');
const keyProjA = routeKeyFixture('projA');
const keyProjB = routeKeyFixture('projB');
const keyProjC = routeKeyFixture('projC');
const keyProjClean = routeKeyFixture('projClean');
const keyProjDirty = routeKeyFixture('projDirty');
const keyProjFirst = routeKeyFixture('projFirst');
const keyProjGone = routeKeyFixture('projGone');
const keyProjMissing = routeKeyFixture('projMissing');
const keyProjNinth = routeKeyFixture('projNinth');
const keyProjRun = routeKeyFixture('projRun');
const keyProjRunning = routeKeyFixture('projRunning');
const keyProjSecond = routeKeyFixture('projSecond');
const keyProjTenth = routeKeyFixture('projTenth');
const keyProjUnpushed = routeKeyFixture('projUnpushed');
const keyProjGuard = routeKeyFixture('proj_guard');
const keyA = routeKeyFixture('a');

const isMachine = (value: unknown): boolean =>
  typeof value === 'object' && value !== null && 'getInitialSnapshot' in value && 'transition' in value;

/**
 * The registry over **real** project sessions with scripted children.
 *
 * A fake session would type-check only by assertion and would not run the real
 * `closing`, which is the half the registry's slot accounting depends on: the
 * slot frees when the child reports `sessionClosed`, not when `close` is sent.
 */
const harness = (options?: {
  readonly budget?: number;
  readonly closeNever?: boolean;
  /** Hold the real close flush until the test releases it. */
  readonly closeFlush?: Promise<void> | (() => Promise<void>);
  /** Hold a producer refusal until navigation has requested the closing project again. */
  readonly producerFlush?: Promise<void>;
  /** The producer flush refuses, as it does while an editor's conflict is being recorded. */
  readonly flushRefuses?: boolean;
  readonly inspect?: ReturnType<typeof guardActors>['inspect'];
}) => {
  const started: string[] = [];
  const stopped: string[] = [];
  const closeSteps: string[] = [];
  const readyChild = (region: ProjectSessionRegion) =>
    createCallbackLogic<EventObject, { routeKey: WorkingCopyId }>(({ sendBack }) => {
      sendBack({ type: 'childReady', region });
      return () => undefined;
    });
  /* The compute child is this session's liveness probe: its cleanup runs when
   * — and only when — the session stops its children. */
  const computeChild = createCallbackLogic<EventObject, { routeKey: WorkingCopyId }>(({ input, sendBack }) => {
    started.push(input.routeKey);
    sendBack({ type: 'childReady', region: 'compute' });
    return () => stopped.push(input.routeKey);
  });

  /* The file manager stand-in hands the session a file manager, so the real `revisions` child slot is filled and
   * the close's sync step runs through it. */
  const fileManagerChild = createCallbackLogic<EventObject, { routeKey: WorkingCopyId }>(({ sendBack }) => {
    sendBack({ type: 'childReady', region: 'views' });
    sendBack({ type: 'fileManagerChanged', fileManagerRef: createActor(createCallbackLogic(() => undefined)) });
    return () => undefined;
  });
  type Command = EventObject & Readonly<{ requestId: string; kind?: string }>;
  /* The runtime stand-in answers the session's flush and close commands, as `runtimeRegionOn` does. */
  const projectChild = createCallbackLogic<EventObject, { routeKey: WorkingCopyId }>(({ input, sendBack, receive }) => {
    sendBack({ type: 'childReady', region: 'runtime' });
    receive((received) => {
      const event = received as Command;
      if (event.type === 'flushRuntime' && event.kind === 'close') {
        closeSteps.push(`producers:${input.routeKey}`);
        // async-iife: bootstrap -- `receive` is synchronous; the child answers through `sendBack`.
        void (async () => {
          try {
            await options?.producerFlush;
            if (options?.flushRefuses === true) {
              throw new Error('An editor conflict is being recorded');
            }
            sendBack({ type: 'runtimeFlushSettled', requestId: event.requestId });
          } catch (error) {
            sendBack({
              type: 'runtimeFlushSettled',
              requestId: event.requestId,
              error: error instanceof Error ? error.message : String(error),
            });
          }
        })();
        return;
      }
      switch (event.type) {
        case 'flushRuntime': {
          sendBack({ type: 'runtimeFlushSettled', requestId: event.requestId });
          break;
        }
        case 'closeParameters': {
          sendBack({ type: 'parametersClosed', requestId: event.requestId });
          break;
        }
        case 'closeRuntime': {
          sendBack({ type: 'runtimeClosed', requestId: event.requestId });
          break;
        }
        default: {
          break;
        }
      }
    });
    return () => undefined;
  });
  /* The revisions stand-in reports its first file check settled (A14), and answers `quiesce` once the test's sync
   * flush settles. */
  const revisionsChild = createCallbackLogic<EventObject, { routeKey: WorkingCopyId }>(
    ({ input, sendBack, receive }) => {
      sendBack({ type: 'fileCheckChanged', settled: true, judged: true });
      receive((received) => {
        const event = received as Command;
        if (event.type !== 'quiesce') {
          return;
        }
        closeSteps.push(`flush:${input.routeKey}`);
        // async-iife: bootstrap -- `receive` is synchronous; the child answers through `sendBack`.
        void (async () => {
          try {
            await (typeof options?.closeFlush === 'function' ? options.closeFlush() : options?.closeFlush);
            if (options?.closeNever === true) {
              await new Promise<void>(() => {
                /* Never settles: the session that cannot finish closing. */
              });
            }
            sendBack({ type: 'syncQuiesced', requestId: event.requestId });
          } catch (error) {
            sendBack({
              type: 'syncQuiesced',
              requestId: event.requestId,
              error: error instanceof Error ? error.message : String(error),
            });
          }
        })();
      });
      return () => undefined;
    },
  );

  const projectSession = projectSessionMachine.provide({
    actors: {
      cancelRuns: fromSafeAsync<void, { routeKey: WorkingCopyId; runs: readonly string[] }>(async ({ input }) => {
        closeSteps.push(`cancel:${input.routeKey}`);
      }),
      releaseAgentHost: fromSafeAsync<void, { routeKey: WorkingCopyId }>(async () => undefined),
      fileManager: fileManagerChild,
      project: projectChild,
      agentHost: readyChild('agentHost'),
      compute: computeChild,
      revisions: revisionsChild,
      hostConnector: createCallbackLogic(() => undefined),
    },
  });

  const actor = createActor(sessionsMachine.provide({ actors: { projectSession } }), {
    input: options?.budget === undefined ? {} : { budget: options.budget },
    ...(options?.inspect === undefined ? {} : { inspect: options.inspect }),
  });
  const emitted: SessionsMachineEmitted[] = [];
  for (const type of ['liveSetChanged', 'budgetRefused', 'quiesced', 'pendingOpenDropped'] as const) {
    actor.on(type, (event) => emitted.push(event));
  }
  actor.start();
  return { actor, started, stopped, emitted, closeSteps };
};

/** Let the session's own promise actors settle. */
const settle = async (): Promise<void> => {
  for (let index = 0; index < 6; index += 1) {
    await vi.advanceTimersByTimeAsync(0);
  }
};

/** Say what a session's facts are, the way the real child reports them. */
const report = (
  actor: ReturnType<typeof harness>['actor'],
  routeKey: WorkingCopyId,
  facts?: { runs?: number; dirty?: boolean; pushed?: boolean },
): void => {
  actor.send({
    type: 'sessionState',
    routeKey,
    state: 'live',
    runs: facts?.runs ?? 0,
    dirty: facts?.dirty ?? false,
    pushed: facts?.pushed ?? true,
  });
};

const openIdle = async (actor: ReturnType<typeof harness>['actor'], routeKey: WorkingCopyId): Promise<void> => {
  actor.send({ type: 'open', routeKey, request: { workspace: '' } });
  await settle();
  report(actor, routeKey);
};

describe('sessionsMachine', async () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('starts headlessly and exports exactly one machine value', async () => {
    const { actor } = harness();

    expect(actor.getSnapshot().matches('ready')).toBe(true);
    expect(Object.values(machineModule).filter((value) => isMachine(value))).toEqual([sessionsMachine]);

    actor.stop();
  });

  it('opens a project once and treats a second open as a touch (I22)', async () => {
    const { actor, started } = harness();

    actor.send({ type: 'open', routeKey: keyProjA, request: { workspace: '' } });
    actor.send({ type: 'open', routeKey: keyProjA, request: { workspace: '' } });
    await settle();

    expect(started).toEqual([keyProjA]);
    expect(Object.keys(actor.getSnapshot().context.refs)).toEqual([keyProjA]);
    actor.stop();
  });

  it('waits for a closing slot without restarting its flush or closing another live project', async () => {
    const closeFlush = Promise.withResolvers<void>();
    const guard = guardActors({
      ignore: { sessions: sessionsIgnoredEvents, 'project-session': projectSessionIgnoredEvents },
    });
    const { actor, started, stopped, closeSteps } = harness({
      budget: 2,
      closeFlush: closeFlush.promise,
      inspect: guard.inspect,
    });
    await openIdle(actor, keyProjA);
    await openIdle(actor, keyProjB);
    actor.send({ type: 'releaseMemory', keepRouteKey: keyProjB });
    await settle();
    expect(closeSteps).toEqual([`cancel:${keyProjA}`, `producers:${keyProjA}`, `flush:${keyProjA}`]);

    actor.send({ type: 'open', routeKey: keyProjC, request: { workspace: '' } });
    actor.send({ type: 'releaseMemory', keepRouteKey: keyProjB });
    actor.send({ type: 'idleExpired', routeKey: keyProjA });
    await settle();
    expect(closeSteps).toEqual([`cancel:${keyProjA}`, `producers:${keyProjA}`, `flush:${keyProjA}`]);
    expect(started).toEqual([keyProjA, keyProjB]);
    expect(stopped).toEqual([]);
    expect(actor.getSnapshot().context.pendingOpen?.routeKey).toBe(keyProjC);
    expect(sessionsCloseSuggestions(actor.getSnapshot().context)).toEqual([keyProjB]);

    closeFlush.resolve();
    await settle();
    expect(stopped).toEqual([keyProjA]);
    expect(started).toEqual([keyProjA, keyProjB, keyProjC]);
    expect(Object.keys(actor.getSnapshot().context.refs)).toEqual([keyProjB, keyProjC]);
    expect(actor.getSnapshot().context.status[keyProjC]?.state).toBe('live');
    expect(actor.getSnapshot().context.pendingOpen).toBeUndefined();
    actor.stop();
  });

  it('reopens a project requested while its memory close is still flushing', async () => {
    const closeFlush = Promise.withResolvers<void>();
    const guard = guardActors({
      ignore: { sessions: sessionsIgnoredEvents, 'project-session': projectSessionIgnoredEvents },
    });
    const { actor, started, stopped } = harness({
      budget: 1,
      closeFlush: closeFlush.promise,
      inspect: guard.inspect,
    });
    await openIdle(actor, keyProjA);
    const firstRef = actor.getSnapshot().context.refs[keyProjA];
    actor.send({ type: 'releaseMemory' });
    await settle();
    expect(actor.getSnapshot().context.status[keyProjA]?.state).toBe('closing');

    actor.send({ type: 'open', routeKey: keyProjB, request: { workspace: '' } });
    actor.send({ type: 'open', routeKey: keyProjA, request: { workspace: '' } });
    actor.send({ type: 'open', routeKey: keyProjA, request: { workspace: '' } });
    expect(started).toEqual([keyProjA]);
    expect(stopped).toEqual([]);
    expect(Object.keys(actor.getSnapshot().context.refs)).toEqual([keyProjA]);

    closeFlush.resolve();
    await settle();

    expect(stopped).toEqual([keyProjA]);
    expect(started).toEqual([keyProjA, keyProjA]);
    expect(Object.keys(actor.getSnapshot().context.refs)).toEqual([keyProjA]);
    expect(actor.getSnapshot().context.status[keyProjA]?.state).toBe('live');
    expect(actor.getSnapshot().context.refs[keyProjA]).not.toBe(firstRef);
    actor.stop();
  });

  it.each(['existing', 'new'] as const)(
    'forgets a queued reopen when navigation selects an %s destination',
    async (destination) => {
      const closeFlush = Promise.withResolvers<void>();
      const guard = guardActors({
        ignore: { sessions: sessionsIgnoredEvents, 'project-session': projectSessionIgnoredEvents },
      });
      const { actor, started, stopped } = harness({
        budget: 2,
        closeFlush: closeFlush.promise,
        inspect: guard.inspect,
      });
      await openIdle(actor, keyProjA);
      if (destination === 'existing') {
        await openIdle(actor, keyProjB);
      }
      actor.send({ type: 'releaseMemory', keepRouteKey: keyProjB });
      await settle();
      actor.send({ type: 'open', routeKey: keyProjA, request: { workspace: '' } });
      actor.send({ type: 'open', routeKey: keyProjB, request: { workspace: '' } });
      closeFlush.resolve();
      await settle();

      expect(started).toEqual([keyProjA, keyProjB]);
      expect(stopped).toEqual([keyProjA]);
      expect(Object.keys(actor.getSnapshot().context.refs)).toEqual([keyProjB]);
      expect(actor.getSnapshot().context.pendingOpen).toBeUndefined();
      actor.stop();
    },
  );

  it('keeps a reopened project live when its producer refuses close without a stale pending open', async () => {
    const producerFlush = Promise.withResolvers<void>();
    const guard = guardActors({
      ignore: { sessions: sessionsIgnoredEvents, 'project-session': projectSessionIgnoredEvents },
    });
    const { actor, started, stopped, emitted } = harness({
      budget: 2,
      producerFlush: producerFlush.promise,
      inspect: guard.inspect,
    });
    await openIdle(actor, keyProjA);
    actor.send({ type: 'releaseMemory' });
    await settle();
    actor.send({ type: 'open', routeKey: keyProjA, request: { workspace: '' } });
    producerFlush.reject(new Error('Editor save refused'));
    await settle();

    expect(started).toEqual([keyProjA]);
    expect(stopped).toEqual([]);
    expect(actor.getSnapshot().context.status[keyProjA]?.state).toBe('live');
    expect(actor.getSnapshot().context.pendingOpen).toBeUndefined();
    expect(emitted.filter((event) => event.type === 'budgetRefused')).toEqual([]);
    actor.stop();
  });

  it('should retain a failed close and queued reopen until an explicit close retry succeeds', async () => {
    const closeFlush = Promise.withResolvers<void>();
    const flush = vi
      .fn<() => Promise<void>>()
      .mockImplementationOnce(async () => closeFlush.promise)
      .mockResolvedValue(undefined);
    const guard = guardActors({
      ignore: { sessions: sessionsIgnoredEvents, 'project-session': projectSessionIgnoredEvents },
    });
    const { actor, started, stopped, emitted } = harness({
      budget: 1,
      closeFlush: flush,
      inspect: guard.inspect,
    });
    try {
      await openIdle(actor, keyProjA);
      const firstRef = actor.getSnapshot().context.refs[keyProjA];
      actor.send({ type: 'releaseMemory' });
      await settle();
      expect(actor.getSnapshot().context.status[keyProjA]?.state).toBe('closing');
      actor.send({ type: 'open', routeKey: keyProjA, request: { workspace: '' } });
      closeFlush.reject(new Error('Sync flush failed'));
      await settle();

      expect(actor.getSnapshot().context.status[keyProjA]?.state).toBe('failed');
      expect(actor.getSnapshot().context.refs[keyProjA]).toBe(firstRef);
      expect(started).toEqual([keyProjA]);
      expect(stopped).toEqual([]);
      expect(flush).toHaveBeenCalledTimes(1);
      expect(actor.getSnapshot().context.pendingOpen?.routeKey).toBe(keyProjA);
      expect(emitted.filter((event) => event.type === 'budgetRefused')).toEqual([
        { type: 'budgetRefused', routeKey: keyProjA, suggestions: [keyProjA] },
      ]);

      actor.send({ type: 'close', routeKey: keyProjA, reason: 'user' });
      await settle();
      expect(flush).toHaveBeenCalledTimes(2);
      expect(stopped).toEqual([keyProjA]);
      expect(started).toEqual([keyProjA, keyProjA]);
      expect(Object.keys(actor.getSnapshot().context.refs)).toEqual([keyProjA]);
      expect(actor.getSnapshot().context.refs[keyProjA]).not.toBe(firstRef);
      expect(actor.getSnapshot().context.status[keyProjA]?.state).toBe('live');
      expect(actor.getSnapshot().context.pendingOpen).toBeUndefined();
    } finally {
      actor.stop();
    }
  });

  it('drains a closing project at quit without starting its queued reopen', async () => {
    const closeFlush = Promise.withResolvers<void>();
    const guard = guardActors({
      ignore: { sessions: sessionsIgnoredEvents, 'project-session': projectSessionIgnoredEvents },
    });
    const { actor, started, stopped } = harness({ budget: 1, closeFlush: closeFlush.promise, inspect: guard.inspect });
    await openIdle(actor, keyProjA);
    actor.send({ type: 'releaseMemory' });
    await settle();
    actor.send({ type: 'open', routeKey: keyProjA, request: { workspace: '' } });
    actor.send({ type: 'quit' });
    closeFlush.resolve();
    await settle();

    expect(started).toEqual([keyProjA]);
    expect(stopped).toEqual([keyProjA]);
    expect(actor.getSnapshot().matches('quiesced')).toBe(true);
    actor.stop();
  });

  it('keeps both projects live across navigation between them (pin a)', async () => {
    const { actor, started, stopped } = harness();

    actor.send({ type: 'open', routeKey: keyProjA, request: { workspace: '' } });
    const firstRef = actor.getSnapshot().context.refs[keyProjA];
    actor.send({ type: 'open', routeKey: keyProjB, request: { workspace: '' } });
    actor.send({ type: 'touch', routeKey: keyProjA });
    await settle();

    expect(started).toEqual([keyProjA, keyProjB]);
    expect(stopped).toEqual([]);
    expect(actor.getSnapshot().context.refs[keyProjA]).toBe(firstRef);
    actor.stop();
  });

  it('closes the least recently touched idle project for a ninth open (pin b, P47)', async () => {
    const { actor, emitted, started, stopped } = harness();
    for (let index = 0; index < browserLiveProjectBudget; index += 1) {
      await openIdle(actor, routeKeyFixture(`proj${index}`));
    }
    /* Everything but `proj0` has been looked at since it was opened. */
    for (let index = 1; index < browserLiveProjectBudget; index += 1) {
      actor.send({ type: 'touch', routeKey: routeKeyFixture(`proj${index}`) });
    }

    actor.send({ type: 'open', routeKey: keyProjNinth, request: { workspace: '' } });
    await settle();

    /* Room is made, not refused: the ninth opens and the row it replaced says
     * why (`Closed · memory budget · reopen any time`). */
    expect(emitted.find((event) => event.type === 'budgetRefused')).toBeUndefined();
    expect(stopped).toEqual([keyProj0]);
    expect(started).toContain(keyProjNinth);
    expect(actor.getSnapshot().context.closed[keyProj0]?.reason).toBe('budget');
    expect(Object.keys(actor.getSnapshot().context.refs)).toHaveLength(browserLiveProjectBudget);
    actor.stop();
  });

  it('never evicts a project whose editor conflict is being recorded, and refuses when every one is (RV-W5b2 R2-1)', async () => {
    const { actor, emitted, stopped } = harness();
    for (let index = 0; index < browserLiveProjectBudget; index += 1) {
      await openIdle(actor, routeKeyFixture(`proj${index}`));
    }
    for (let index = 1; index < browserLiveProjectBudget; index += 1) {
      actor.send({ type: 'touch', routeKey: routeKeyFixture(`proj${index}`) });
    }
    const recording = (projectId: string): void => {
      actor.getSnapshot().context.refs[projectId]?.send({
        type: 'revisionState',
        dirty: false,
        pushed: true,
        recording: true,
      });
    };
    /* The least recently touched project is the one recording. */
    recording(keyProj0);

    actor.send({ type: 'open', routeKey: keyProjNinth, request: { workspace: '' } });
    await settle();

    expect(stopped).toEqual([keyProj1]);
    expect(actor.getSnapshot().context.refs[keyProj0]).toBeDefined();

    for (const projectId of Object.keys(actor.getSnapshot().context.refs)) {
      recording(projectId);
    }
    actor.send({ type: 'open', routeKey: keyProjTenth, request: { workspace: '' } });
    await settle();

    expect(emitted.find((event) => event.type === 'budgetRefused')?.routeKey).toBe(keyProjTenth);
    expect(stopped).toEqual([keyProj1]);
    actor.stop();
  });

  it('refuses a ninth open when nothing is idle, naming the candidates (pin b2, I28)', async () => {
    const { actor, emitted, started } = harness();
    for (let index = 0; index < browserLiveProjectBudget; index += 1) {
      const projectId = routeKeyFixture(`proj${index}`);
      actor.send({ type: 'open', routeKey: projectId, request: { workspace: '' } });
      await settle();
      report(actor, projectId, { runs: 1 });
    }

    actor.send({ type: 'open', routeKey: keyProjNinth, request: { workspace: '' } });

    const refusal = emitted.find((event) => event.type === 'budgetRefused');
    expect(refusal?.routeKey).toBe(keyProjNinth);
    expect(refusal?.suggestions).toHaveLength(browserLiveProjectBudget);
    expect(started).not.toContain(keyProjNinth);
    actor.stop();
  });

  it.each([
    { label: 'dirty', facts: { dirty: true } },
    { label: 'unpushed', facts: { pushed: false } },
  ])(
    'closes the $label project without asking when another opens on a one-project device (B-08)',
    async ({ facts }) => {
      const { actor, emitted, started, stopped } = harness({ budget: constrainedLiveProjectBudget });
      actor.send({ type: 'open', routeKey: keyProjFirst, request: { workspace: '' } });
      await settle();
      report(actor, keyProjFirst, facts);

      actor.send({ type: 'open', routeKey: keyProjSecond, request: { workspace: '' } });
      await settle();

      /* Opening the second project is the only way forward from the first, so it
       * takes the dialog's one answer: the person's own close, flush included (I25). */
      expect(emitted.find((event) => event.type === 'budgetRefused')).toBeUndefined();
      expect(stopped).toEqual([keyProjFirst]);
      expect(started).toEqual([keyProjFirst, keyProjSecond]);
      expect(actor.getSnapshot().context.closed[keyProjFirst]?.reason).toBe('user');
      expect(Object.keys(actor.getSnapshot().context.refs)).toEqual([keyProjSecond]);
      actor.stop();
    },
  );

  it('still asks before stopping a running project on a one-project device (I24)', async () => {
    const { actor, emitted, started, stopped } = harness({ budget: constrainedLiveProjectBudget });
    actor.send({ type: 'open', routeKey: keyProjFirst, request: { workspace: '' } });
    await settle();
    report(actor, keyProjFirst, { runs: 1 });

    actor.send({ type: 'open', routeKey: keyProjSecond, request: { workspace: '' } });
    await settle();

    expect(emitted.find((event) => event.type === 'budgetRefused')).toMatchObject({
      routeKey: keyProjSecond,
      suggestions: [keyProjFirst],
    });
    expect(stopped).toEqual([]);
    expect(started).toEqual([keyProjFirst]);
    actor.stop();
  });

  it('keeps refusing a ninth open in the browser when every project is dirty (desktop budget unchanged)', async () => {
    const { actor, emitted, started } = harness();
    for (let index = 0; index < browserLiveProjectBudget; index += 1) {
      const projectId = routeKeyFixture(`proj${index}`);
      actor.send({ type: 'open', routeKey: projectId, request: { workspace: '' } });
      await settle();
      report(actor, projectId, { dirty: true });
    }

    actor.send({ type: 'open', routeKey: keyProjNinth, request: { workspace: '' } });
    await settle();

    expect(emitted.find((event) => event.type === 'budgetRefused')?.routeKey).toBe(keyProjNinth);
    expect(started).not.toContain(keyProjNinth);
    actor.stop();
  });

  it('asks the person when the project closed to make room refuses to close (R4)', async () => {
    const { actor, emitted, started, stopped } = harness({ budget: constrainedLiveProjectBudget, flushRefuses: true });
    await openIdle(actor, keyProjFirst);

    actor.send({ type: 'open', routeKey: keyProjSecond, request: { workspace: '' } });
    await settle();

    /* The close came back live with its reason recorded; the open is not left
     * waiting on a slot that will never free. */
    expect(stopped).toEqual([]);
    expect(started).toEqual([keyProjFirst]);
    expect(emitted.find((event) => event.type === 'budgetRefused')).toMatchObject({
      routeKey: keyProjSecond,
      suggestions: [keyProjFirst],
    });
    expect(actor.getSnapshot().context.pendingOpen?.routeKey).toBe(keyProjSecond);
    actor.stop();
  });

  it('offers the idle window again once the refusal is gone (R6)', async () => {
    const { actor, stopped } = harness();
    actor.send({ type: 'open', routeKey: keyProjA, request: { workspace: '' } });
    await settle();
    report(actor, keyProjA, { runs: 1 });

    actor.send({ type: 'idleExpired', routeKey: keyProjA });
    expect(actor.getSnapshot().context.refusals[keyProjA]).toBe('running');
    expect(stopped).toEqual([]);

    /* The run settled: the reason is gone and the row stops saying it. */
    report(actor, keyProjA);
    expect(actor.getSnapshot().context.refusals[keyProjA]).toBeUndefined();

    actor.send({ type: 'idleExpired', routeKey: keyProjA });
    await settle();
    expect(stopped).toEqual([keyProjA]);
    expect(actor.getSnapshot().context.closed[keyProjA]?.reason).toBe('idle');
    actor.stop();
  });

  it('suggests only projects a policy could close', async () => {
    const { actor } = harness({ budget: 3 });
    await openIdle(actor, keyProjClean);
    actor.send({ type: 'open', routeKey: keyProjRunning, request: { workspace: '' } });
    report(actor, keyProjRunning, { runs: 1 });
    actor.send({ type: 'open', routeKey: keyProjDirty, request: { workspace: '' } });
    report(actor, keyProjDirty, { dirty: true });

    expect(sessionsCloseSuggestions(actor.getSnapshot().context)).toEqual([keyProjClean]);
    actor.stop();
  });

  it('never closes a running, dirty or unpushed project on the idle window (pin c)', async () => {
    const { actor, stopped } = harness();
    actor.send({ type: 'open', routeKey: keyProjRunning, request: { workspace: '' } });
    report(actor, keyProjRunning, { runs: 1 });
    actor.send({ type: 'open', routeKey: keyProjDirty, request: { workspace: '' } });
    report(actor, keyProjDirty, { dirty: true });
    actor.send({ type: 'open', routeKey: keyProjUnpushed, request: { workspace: '' } });
    report(actor, keyProjUnpushed, { pushed: false });

    for (const projectId of [keyProjRunning, keyProjDirty, keyProjUnpushed]) {
      actor.send({ type: 'idleExpired', routeKey: projectId });
    }

    expect(stopped).toEqual([]);
    expect(actor.getSnapshot().context.refusals).toEqual({
      [keyProjRunning]: 'running',
      [keyProjDirty]: 'dirty',
      [keyProjUnpushed]: 'unpushed',
    });
    actor.stop();
  });

  it('closes an idle project on the idle window and records the reason', async () => {
    const { actor, stopped } = harness();
    await openIdle(actor, keyProjA);

    actor.send({ type: 'idleExpired', routeKey: keyProjA });
    await settle();

    expect(stopped).toEqual([keyProjA]);
    expect(actor.getSnapshot().context.refs).toEqual({});
    expect(actor.getSnapshot().context.closed[keyProjA]?.reason).toBe('idle');
    actor.stop();
  });

  it('clears the closed record and the refusal when the project is opened again', async () => {
    const { actor } = harness();
    await openIdle(actor, keyProjA);
    actor.send({ type: 'idleExpired', routeKey: keyProjA });
    await settle();
    expect(actor.getSnapshot().context.closed[keyProjA]).toBeDefined();

    actor.send({ type: 'open', routeKey: keyProjA, request: { workspace: '' } });

    expect(actor.getSnapshot().context.closed[keyProjA]).toBeUndefined();
    actor.stop();
  });

  it('announces the live set on every open and close', async () => {
    const { actor, emitted } = harness();
    await openIdle(actor, keyProjA);
    await openIdle(actor, keyProjB);
    actor.send({ type: 'close', routeKey: keyProjA, reason: 'user' });
    await settle();

    expect(emitted.filter((event) => event.type === 'liveSetChanged')).toEqual([
      { type: 'liveSetChanged', routeKeys: [keyProjA] },
      { type: 'liveSetChanged', routeKeys: [keyProjA, keyProjB] },
      { type: 'liveSetChanged', routeKeys: [keyProjB] },
    ]);
    actor.stop();
  });

  it('runs every session closing before it is quiesced, and quitAnyway short-circuits (pin e)', async () => {
    const closed = harness();
    await openIdle(closed.actor, keyProjA);
    await openIdle(closed.actor, keyProjB);

    closed.actor.send({ type: 'quit' });
    await settle();

    expect(closed.stopped).toEqual([keyProjA, keyProjB]);
    expect(closed.actor.getSnapshot().matches('quiesced')).toBe(true);
    expect(closed.emitted).toContainEqual({ type: 'quiesced', forced: false });
    closed.actor.stop();

    const stuck = harness({ closeNever: true });
    await openIdle(stuck.actor, keyProjA);
    stuck.actor.send({ type: 'quit' });
    await settle();
    expect(stuck.actor.getSnapshot().matches('quitting')).toBe(true);

    stuck.actor.send({ type: 'quitAnyway' });
    expect(stuck.actor.getSnapshot().matches('forced')).toBe(true);
    expect(stuck.emitted).toContainEqual({ type: 'quiesced', forced: true });
    stuck.actor.stop();
  });

  it('does not claim quiescence when a session never finishes closing', async () => {
    const { actor, emitted } = harness({ closeNever: true });
    await openIdle(actor, keyProjA);
    actor.send({ type: 'quit' });

    await vi.advanceTimersByTimeAsync(1100);

    expect(actor.getSnapshot().matches('quitting')).toBe(true);
    expect(emitted).not.toContainEqual(expect.objectContaining({ type: 'quiesced' }));
    actor.stop();
  });

  it('quiesces immediately when nothing is live', async () => {
    const { actor } = harness();

    actor.send({ type: 'quit' });

    expect(actor.getSnapshot().matches('quiesced')).toBe(true);
    actor.stop();
  });

  it('ignores a touch or close for a project that is not live', async () => {
    const { actor, stopped } = harness();

    actor.send({ type: 'touch', routeKey: keyProjMissing });
    actor.send({ type: 'close', routeKey: keyProjMissing, reason: 'user' });
    await settle();

    expect(stopped).toEqual([]);
    expect(actor.getSnapshot().context.refs).toEqual({});
    actor.stop();
  });

  it('closes every idle project but the focused one when memory must be freed, and says why (B-08, D-UI-01)', async () => {
    const { actor, stopped } = harness();
    await openIdle(actor, keyProjA);
    await openIdle(actor, keyProjB);
    await openIdle(actor, keyProjC);
    actor.send({ type: 'open', routeKey: keyProjRunning, request: { workspace: '' } });
    await settle();
    report(actor, keyProjRunning, { runs: 1 });

    actor.send({ type: 'releaseMemory', keepRouteKey: keyProjB });
    await settle();

    expect(stopped.sort()).toEqual([keyProjA, keyProjC]);
    expect(Object.keys(actor.getSnapshot().context.refs).sort()).toEqual([keyProjB, keyProjRunning]);
    expect(actor.getSnapshot().context.closed[keyProjA]?.reason).toBe('memory');
    expect(actor.getSnapshot().context.closed[keyProjC]?.reason).toBe('memory');
    /* A running project is never a policy's to close (I24); its row says why. */
    expect(actor.getSnapshot().context.refusals[keyProjRunning]).toBe('running');
    actor.stop();
  });

  it('releases every idle project when no project is focused (D-MEAS-05)', async () => {
    const { actor, stopped } = harness();
    await openIdle(actor, keyProjA);

    actor.send({ type: 'releaseMemory' });
    await settle();

    expect(stopped).toEqual([keyProjA]);
    expect(actor.getSnapshot().context.refs).toEqual({});
    actor.stop();
  });

  it('budgets one live project on a memory-constrained browser and none on desktop (D-UI-01)', () => {
    expect(liveProjectBudgetFor({ desktop: false, constrained: true })).toBe(constrainedLiveProjectBudget);
    expect(constrainedLiveProjectBudget).toBe(1);
    expect(liveProjectBudgetFor({ desktop: false, constrained: false })).toBe(browserLiveProjectBudget);
    expect(liveProjectBudgetFor({ desktop: true, constrained: true })).toBe(Number.POSITIVE_INFINITY);
  });

  it('holds no function in context', async () => {
    const { actor } = harness();
    await openIdle(actor, keyProjA);

    for (const [key, value] of Object.entries(actor.getSnapshot().context)) {
      expect(typeof value, key).not.toBe('function');
    }
    actor.stop();
  });
});

/** A request as focus will build it (R3-F2): the workspace, the S34 kernel id, the route's chat, the answer's epoch. */
const requestFor = (projectId: string, extra?: Partial<ProjectSessionOpenRequest>): ProjectSessionOpenRequest => ({
  workspace: `ws-${projectId}`,
  nativeKernelId: 'build123d',
  chatId: testChatId(`chat-${projectId}`),
  ...extra,
});

const sessionRequest = (
  actor: ReturnType<typeof harness>['actor'],
  projectId: string,
): ProjectSessionOpenRequest | undefined => actor.getSnapshot().context.refs[projectId]?.getSnapshot().context.request;

describe('sessionsMachine — the open request carrier (A5c, R3-F2)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('should give the request of an open to the session it spawns', async () => {
    const { actor } = harness();
    const request = requestFor(keyProjA, { createdChatId: testChatId('chat-new'), epoch: 3 });

    actor.send({ type: 'open', routeKey: keyProjA, request });
    await settle();

    expect(sessionRequest(actor, keyProjA)).toEqual(request);
    actor.stop();
  });

  /* A10 made `request` required (every sender is focus, D7); this row held the bare open the sidebar and the notice
   * sent until A5b, which no sender can build now. */
  it('should spawn every open with the request it carries, since no open is bare', async () => {
    const { actor } = harness();

    await openIdle(actor, keyProjA);

    expect(sessionRequest(actor, keyProjA)).toEqual({ workspace: '' });
    expectTypeOf<
      Extract<SessionsMachineEvent, { type: 'open' }>['request']
    >().toEqualTypeOf<ProjectSessionOpenRequest>();
    actor.stop();
  });

  it('should resume a pending open with the request it came with', async () => {
    const closeFlush = Promise.withResolvers<void>();
    const { actor, started } = harness({ budget: 2, closeFlush: closeFlush.promise });
    await openIdle(actor, keyProjA);
    await openIdle(actor, keyProjB);
    const request = requestFor(keyProjC);

    actor.send({ type: 'open', routeKey: keyProjC, request });
    await settle();
    expect(actor.getSnapshot().context.pendingOpen).toEqual({ routeKey: keyProjC, request });
    expect(started).toEqual([keyProjA, keyProjB]);

    closeFlush.resolve();
    await settle();
    expect(started).toEqual([keyProjA, keyProjB, keyProjC]);
    expect(sessionRequest(actor, keyProjC)).toEqual(request);
    expect(actor.getSnapshot().context.pendingOpen).toBeUndefined();
    actor.stop();
  });

  it('should keep only the latest destination and its request in the single slot: A to B to C while A closes', async () => {
    const closeFlush = Promise.withResolvers<void>();
    const { actor, started, stopped } = harness({
      budget: constrainedLiveProjectBudget,
      closeFlush: closeFlush.promise,
    });
    await openIdle(actor, keyProjA);

    actor.send({ type: 'open', routeKey: keyProjB, request: requestFor(keyProjB) });
    await settle();
    expect(actor.getSnapshot().context.status[keyProjA]?.state).toBe('closing');
    expect(actor.getSnapshot().context.pendingOpen).toEqual({ routeKey: keyProjB, request: requestFor(keyProjB) });

    actor.send({ type: 'open', routeKey: keyProjC, request: requestFor(keyProjC) });
    await settle();
    expect(actor.getSnapshot().context.pendingOpen).toEqual({ routeKey: keyProjC, request: requestFor(keyProjC) });

    closeFlush.resolve();
    await settle();
    expect(stopped).toEqual([keyProjA]);
    expect(started).toEqual([keyProjA, keyProjC]);
    expect(Object.keys(actor.getSnapshot().context.refs)).toEqual([keyProjC]);
    expect(sessionRequest(actor, keyProjC)).toEqual(requestFor(keyProjC));
    actor.stop();
  });

  it('should keep the request of an open that switch-closes an unpushed project on a one-project device (B-08)', async () => {
    const closeFlush = Promise.withResolvers<void>();
    const { actor, started } = harness({ budget: constrainedLiveProjectBudget, closeFlush: closeFlush.promise });
    actor.send({ type: 'open', routeKey: keyProjA, request: { workspace: '' } });
    await settle();
    report(actor, keyProjA, { pushed: false });
    const request = requestFor(keyProjB);

    actor.send({ type: 'open', routeKey: keyProjB, request });
    await settle();
    expect(actor.getSnapshot().context.status[keyProjA]?.state).toBe('closing');
    expect(actor.getSnapshot().context.pendingOpen).toEqual({ routeKey: keyProjB, request });

    closeFlush.resolve();
    await settle();
    expect(started).toEqual([keyProjA, keyProjB]);
    expect(sessionRequest(actor, keyProjB)).toEqual(request);
    actor.stop();
  });

  it('should replace a pending request with a newer open of the same project', async () => {
    const closeFlush = Promise.withResolvers<void>();
    const { actor } = harness({ budget: constrainedLiveProjectBudget, closeFlush: closeFlush.promise });
    await openIdle(actor, keyProjA);

    actor.send({ type: 'open', routeKey: keyProjB, request: requestFor(keyProjB) });
    actor.send({ type: 'open', routeKey: keyProjB, request: requestFor(keyProjB, { chatId: testChatId('chat-2') }) });
    await settle();
    closeFlush.resolve();
    await settle();

    expect(sessionRequest(actor, keyProjB)).toEqual(requestFor(keyProjB, { chatId: testChatId('chat-2') }));
    actor.stop();
  });

  it('should resume a budget-refused open with its request once the person closes a project (R8)', async () => {
    const { actor, started, emitted } = harness({ budget: 2 });
    actor.send({ type: 'open', routeKey: keyProjA, request: { workspace: '' } });
    await settle();
    report(actor, keyProjA, { runs: 1 });
    actor.send({ type: 'open', routeKey: keyProjRun, request: { workspace: '' } });
    await settle();
    report(actor, keyProjRun, { runs: 1 });
    const request = requestFor(keyProjB);

    actor.send({ type: 'open', routeKey: keyProjB, request });
    await settle();
    expect(emitted.find((event) => event.type === 'budgetRefused')?.routeKey).toBe(keyProjB);
    expect(actor.getSnapshot().context.pendingOpen).toEqual({ routeKey: keyProjB, request });

    report(actor, keyProjA);
    actor.send({ type: 'close', routeKey: keyProjA, reason: 'user' });
    await settle();

    expect(started).toEqual([keyProjA, keyProjRun, keyProjB]);
    expect(sessionRequest(actor, keyProjB)).toEqual(request);
    actor.stop();
  });

  it('should keep a return to a closing project with its request and resume it once the close lands', async () => {
    const closeFlush = Promise.withResolvers<void>();
    const { actor, started } = harness({ budget: 2, closeFlush: closeFlush.promise });
    await openIdle(actor, keyProjA);
    actor.send({ type: 'close', routeKey: keyProjA, reason: 'user' });
    await settle();
    const request = requestFor(keyProjA, { chatId: testChatId('chat-back') });

    actor.send({ type: 'open', routeKey: keyProjA, request });
    await settle();
    expect(actor.getSnapshot().context.pendingOpen).toEqual({ routeKey: keyProjA, request });

    closeFlush.resolve();
    await settle();
    expect(started).toEqual([keyProjA, keyProjA]);
    expect(sessionRequest(actor, keyProjA)).toEqual(request);
    actor.stop();
  });

  it('should touch a live project on an open and forward the chat of its request to its session', async () => {
    const { actor, started } = harness();
    actor.send({ type: 'open', routeKey: keyProjA, request: requestFor(keyProjA, { chatId: testChatId('chat-1') }) });
    await settle();
    const before = actor.getSnapshot().context.touchOrder[keyProjA] ?? 0;

    actor.send({
      type: 'open',
      routeKey: keyProjA,
      request: requestFor(keyProjA, {
        chatId: testChatId('chat-2'),
        createdChatId: testChatId('chat-2'),
        nativeKernelId: 'replicad',
      }),
    });
    await settle();

    expect(started).toEqual([keyProjA]);
    expect(actor.getSnapshot().context.touchOrder[keyProjA]).toBeGreaterThan(before);
    /* Only the chat fields move: the session keeps the kernel and workspace it opened with. */
    expect(sessionRequest(actor, keyProjA)).toEqual(
      requestFor(keyProjA, {
        chatId: testChatId('chat-2'),
        createdChatId: testChatId('chat-2'),
        nativeKernelId: 'build123d',
      }),
    );
    actor.stop();
  });

  it.each([
    ['a chat id alone', { chatId: testChatId('chat-9') }, { chatId: testChatId('chat-9'), createdChatId: undefined }],
    [
      'a created chat id alone',
      { createdChatId: testChatId('chat-new') },
      { chatId: undefined, createdChatId: testChatId('chat-new') },
    ],
  ])('should forward the chat of a live open whose request carries %s', async (_name, chat, expected) => {
    const { actor } = harness();
    actor.send({ type: 'open', routeKey: keyProjA, request: requestFor(keyProjA, { chatId: testChatId('chat-1') }) });
    await settle();

    actor.send({ type: 'open', routeKey: keyProjA, request: { workspace: `ws-${keyProjA}`, ...chat } });
    await settle();

    expect(sessionRequest(actor, keyProjA)).toEqual({ ...requestFor(keyProjA), ...expected });
    actor.stop();
  });

  it('should forward the chat to a closing session, so a return its refused close keeps live holds the new chat', async () => {
    const producerFlush = Promise.withResolvers<void>();
    const { actor } = harness({ producerFlush: producerFlush.promise, flushRefuses: true });
    actor.send({ type: 'open', routeKey: keyProjA, request: requestFor(keyProjA, { chatId: testChatId('chat-1') }) });
    await settle();
    actor.send({ type: 'close', routeKey: keyProjA, reason: 'user' });
    await settle();
    expect(actor.getSnapshot().context.status[keyProjA]?.state).toBe('closing');

    actor.send({ type: 'open', routeKey: keyProjA, request: requestFor(keyProjA, { chatId: testChatId('chat-2') }) });
    producerFlush.resolve();
    await settle();

    expect(actor.getSnapshot().context.status[keyProjA]?.state).toBe('live');
    expect(actor.getSnapshot().context.pendingOpen).toBeUndefined();
    expect(sessionRequest(actor, keyProjA)?.chatId).toBe('chat-2');

    actor.send({ type: 'close', routeKey: keyProjA, reason: 'user' });
    await settle();
    actor.send({ type: 'chatRequested', routeKey: keyProjA, chatId: testChatId('chat-3') });
    await settle();
    expect(sessionRequest(actor, keyProjA)?.chatId).toBe('chat-3');
    actor.stop();
  });

  it('should forward chatRequested from the registry to a session that is closing', async () => {
    const closeFlush = Promise.withResolvers<void>();
    const { actor } = harness({ closeFlush: closeFlush.promise });
    actor.send({ type: 'open', routeKey: keyProjA, request: requestFor(keyProjA, { chatId: testChatId('chat-1') }) });
    await settle();
    actor.send({ type: 'close', routeKey: keyProjA, reason: 'user' });
    await settle();
    expect(actor.getSnapshot().context.status[keyProjA]?.state).toBe('closing');

    actor.send({ type: 'chatRequested', routeKey: keyProjA, chatId: testChatId('chat-3') });

    expect(sessionRequest(actor, keyProjA)?.chatId).toBe('chat-3');
    closeFlush.resolve();
    actor.stop();
  });

  it('should forward a chatRequested that names no chat, clearing both fields', async () => {
    const { actor } = harness();
    actor.send({
      type: 'open',
      routeKey: keyProjA,
      request: requestFor(keyProjA, { createdChatId: testChatId('chat-new') }),
    });
    await settle();

    actor.send({ type: 'chatRequested', routeKey: keyProjA });

    expect(sessionRequest(actor, keyProjA)).toEqual({
      workspace: `ws-${keyProjA}`,
      nativeKernelId: 'build123d',
      chatId: undefined,
      createdChatId: undefined,
    });
    actor.stop();
  });

  /* A10 (D14): an open with no request only touched a live project. Every open now carries one, so a live project
   * always hears the open's chat; the next row holds a request that names none. Only the chat fields move. */
  it('should forward the chat of every open to a live project, keeping its workspace and kernel', async () => {
    const { actor } = harness();
    actor.send({ type: 'open', routeKey: keyProjA, request: requestFor(keyProjA, { chatId: testChatId('chat-1') }) });
    await settle();

    actor.send({ type: 'open', routeKey: keyProjA, request: { workspace: '' } });
    await settle();

    expect(sessionRequest(actor, keyProjA)).toEqual({
      ...requestFor(keyProjA),
      chatId: undefined,
      createdChatId: undefined,
    });
    actor.stop();
  });

  /* A6d (D14): the route of a chatless open names no chat, so the session hears it and answers with the chat its
   * editor shows; before A6d the provider's prop carried that to the editor. */
  it('should hand a live project the chat of an open whose request carries none, clearing its chat', async () => {
    const { actor } = harness();
    actor.send({ type: 'open', routeKey: keyProjA, request: requestFor(keyProjA, { chatId: testChatId('chat-1') }) });
    await settle();

    actor.send({ type: 'open', routeKey: keyProjA, request: { workspace: `ws-${keyProjA}` } });
    await settle();

    expect(sessionRequest(actor, keyProjA)).toMatchObject({ chatId: undefined, createdChatId: undefined });
    actor.stop();
  });

  it('should forward chatRequested to a live session, an undefined chat clearing its field', async () => {
    const { actor } = harness();
    actor.send({
      type: 'open',
      routeKey: keyProjA,
      request: requestFor(keyProjA, { createdChatId: testChatId('chat-new') }),
    });
    await settle();

    actor.send({ type: 'chatRequested', routeKey: keyProjA, chatId: testChatId('chat-2') });
    await settle();

    expect(sessionRequest(actor, keyProjA)).toEqual({
      workspace: `ws-${keyProjA}`,
      nativeKernelId: 'build123d',
      chatId: testChatId('chat-2'),
      createdChatId: undefined,
    });
    actor.stop();
  });

  it('should forward both chat fields of chatRequested to a live session', async () => {
    const { actor } = harness();
    actor.send({ type: 'open', routeKey: keyProjA, request: requestFor(keyProjA) });
    await settle();

    actor.send({
      type: 'chatRequested',
      routeKey: keyProjA,
      chatId: testChatId('chat-2'),
      createdChatId: testChatId('chat-3'),
    });
    await settle();

    expect(sessionRequest(actor, keyProjA)).toEqual(
      requestFor(keyProjA, { chatId: testChatId('chat-2'), createdChatId: testChatId('chat-3') }),
    );
    actor.stop();
  });

  it('should keep the open facts a session reports on its status', async () => {
    const { actor } = harness();
    await openIdle(actor, keyProjA);

    actor.send({
      type: 'sessionState',
      routeKey: keyProjA,
      state: 'live',
      runs: 0,
      dirty: false,
      pushed: true,
      availability: 'pending',
    });

    expect(actor.getSnapshot().context.status[keyProjA]).toMatchObject({ availability: 'pending' });
    actor.stop();
  });

  it('should keep the status entry and map when a session reports the facts it already has (U2)', async () => {
    const { actor } = harness();
    await openIdle(actor, keyProjA);
    const report = {
      type: 'sessionState',
      routeKey: keyProjA,
      state: 'live',
      runs: 0,
      dirty: false,
      pushed: true,
      pending: 0,
      availability: 'settled',
    } as const;
    actor.send(report);
    const before = actor.getSnapshot().context.status;

    actor.send(report);

    expect(actor.getSnapshot().context.status).toBe(before);
    actor.send({ ...report, dirty: true });
    expect(actor.getSnapshot().context.status[keyProjA]).toMatchObject({ dirty: true });
    actor.stop();
  });

  it('should change nothing on chatRequested for a project that is not live (MC-R18)', async () => {
    const { actor, started, emitted } = harness();
    await openIdle(actor, keyProjA);
    const before = actor.getSnapshot().context;

    actor.send({ type: 'chatRequested', routeKey: keyProjGone, chatId: testChatId('chat-1') });
    await settle();

    expect(actor.getSnapshot().context).toBe(before);
    expect(started).toEqual([keyProjA]);
    expect(emitted.filter((event) => event.type !== 'liveSetChanged')).toEqual([]);
    actor.stop();
  });

  it("should report the first file check settled on a session's status", async () => {
    const { actor } = harness();

    actor.send({ type: 'open', routeKey: keyProjA, request: { workspace: '' } });
    await settle();

    expect(actor.getSnapshot().context.status[keyProjA]).toMatchObject({
      state: 'live',
      availability: 'settled',
    });
    actor.stop();
  });
});

describe('sessionsMachine — the stale-epoch resume (A5c, spec-pf RegistryChecksEpoch)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** A one-project device whose open of B waits for A's held close, with B's request built at `epoch`. */
  const waitingOpen = async (epoch: number | undefined) => {
    const closeFlush = Promise.withResolvers<void>();
    const registry = harness({ budget: constrainedLiveProjectBudget, closeFlush: closeFlush.promise });
    registry.actor.send({ type: 'libraryEpochChanged', epoch: 1 });
    await openIdle(registry.actor, keyProjA);
    registry.actor.send({
      type: 'open',
      routeKey: keyProjB,
      request: epoch === undefined ? { workspace: 'ws-projB' } : requestFor(keyProjB, { epoch }),
    });
    await settle();
    expect(registry.actor.getSnapshot().context.pendingOpen?.routeKey).toBe(keyProjB);
    return { ...registry, release: closeFlush.resolve };
  };

  it('should drop a resumed open whose epoch a library change made stale, and say so to focus', async () => {
    const { actor, started, stopped, emitted, release } = await waitingOpen(1);

    actor.send({ type: 'libraryEpochChanged', epoch: 2 });
    release();
    await settle();

    expect(stopped).toEqual([keyProjA]);
    expect(started).toEqual([keyProjA]);
    expect(actor.getSnapshot().context.refs).toEqual({});
    expect(actor.getSnapshot().context.pendingOpen).toBeUndefined();
    expect(emitted.filter((event) => event.type === 'pendingOpenDropped')).toEqual([
      { type: 'pendingOpenDropped', routeKey: keyProjB, epoch: 1 },
    ]);
    expect(emitted).toContainEqual({ type: 'liveSetChanged', routeKeys: [] });
    actor.stop();
  });

  it('should resume a waiting open whose epoch is still current', async () => {
    const { actor, started, emitted, release } = await waitingOpen(1);

    release();
    await settle();

    expect(started).toEqual([keyProjA, keyProjB]);
    expect(sessionRequest(actor, keyProjB)).toEqual(requestFor(keyProjB, { epoch: 1 }));
    expect(emitted.filter((event) => event.type === 'pendingOpenDropped')).toEqual([]);
    actor.stop();
  });

  it('should resume a waiting open whose request names no epoch, which it cannot judge', async () => {
    const { actor, started, emitted, release } = await waitingOpen(undefined);

    actor.send({ type: 'libraryEpochChanged', epoch: 2 });
    release();
    await settle();

    expect(started).toEqual([keyProjA, keyProjB]);
    expect(emitted.filter((event) => event.type === 'pendingOpenDropped')).toEqual([]);
    actor.stop();
  });

  it('should drop a waiting open built at an epoch the registry has not heard of, which it cannot judge current', async () => {
    const { actor, started, emitted, release } = await waitingOpen(5);

    release();
    await settle();

    expect(started).toEqual([keyProjA]);
    expect(emitted.filter((event) => event.type === 'pendingOpenDropped')).toEqual([
      { type: 'pendingOpenDropped', routeKey: keyProjB, epoch: 5 },
    ]);
    actor.stop();
  });

  it('should drop a waiting open that names an epoch while the registry has heard of none', async () => {
    const closeFlush = Promise.withResolvers<void>();
    const { actor, started, emitted } = harness({
      budget: constrainedLiveProjectBudget,
      closeFlush: closeFlush.promise,
    });
    await openIdle(actor, keyProjA);
    actor.send({ type: 'open', routeKey: keyProjB, request: requestFor(keyProjB, { epoch: 0 }) });
    await settle();

    closeFlush.resolve();
    await settle();

    expect(started).toEqual([keyProjA]);
    expect(emitted.filter((event) => event.type === 'pendingOpenDropped')).toEqual([
      { type: 'pendingOpenDropped', routeKey: keyProjB, epoch: 0 },
    ]);
    actor.stop();
  });

  it('should never move its library epoch back on a late report of an older one', () => {
    const { actor } = harness();

    actor.send({ type: 'libraryEpochChanged', epoch: 3 });
    actor.send({ type: 'libraryEpochChanged', epoch: 2 });

    expect(actor.getSnapshot().context.libraryEpoch).toBe(3);
    actor.stop();
  });

  it('should take a fresh open after a drop, so the re-send of focus from its fresh answer goes live', async () => {
    const { actor, started, release } = await waitingOpen(1);
    actor.send({ type: 'libraryEpochChanged', epoch: 2 });
    release();
    await settle();

    actor.send({ type: 'open', routeKey: keyProjB, request: requestFor(keyProjB, { epoch: 2 }) });
    await settle();

    expect(started).toEqual([keyProjA, keyProjB]);
    expect(sessionRequest(actor, keyProjB)).toEqual(requestFor(keyProjB, { epoch: 2 }));
    actor.stop();
  });
});

describe('routeKeysIn', () => {
  it('should read a record back by its route keys, dropping a key that is none rather than throwing', () => {
    const minted = routeKeyFixture('a');
    const record = { [minted]: 1, 'not-a-route-key': 2 };
    expect(() => routeKeysIn(record)).not.toThrow();
    expect(routeKeysIn(record)).toEqual([minted]);
  });
});

describe('sessionsMachine — the machine contract (PV-S5, MC-R17)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('answers every sampled event, or declares it ignored, in every reachable state', () => {
    const events = [
      { type: 'open', routeKey: keyA, request: { workspace: '' } },
      { type: 'touch', routeKey: keyA },
      { type: 'close', routeKey: keyA, reason: 'user' },
      { type: 'idleExpired', routeKey: keyA },
      { type: 'quit' },
      { type: 'quitAnyway' },
      { type: 'cancelPendingOpen' },
      { type: 'releaseMemory', keepRouteKey: keyA },
      { type: 'chatRequested', routeKey: keyA, chatId: testChatId('chat-1') },
      { type: 'libraryEpochChanged', epoch: 1 },
    ] satisfies SessionsMachineEvent[];
    expect(
      unansweredEvents(sessionsMachine, {
        input: { budget: 2 },
        events,
        limit: 100_000,
        ignore: sessionsIgnoredEvents,
        serializeState: (snapshot) =>
          JSON.stringify([snapshot.value, Object.keys(snapshot.context.refs as Record<string, unknown>)]),
      }),
    ).toEqual([]);
  });

  it('leaves no dead letter, unanswered delivery or fault from open to close', async () => {
    const guard = guardActors({
      ignore: { sessions: sessionsIgnoredEvents, 'project-session': projectSessionIgnoredEvents },
    });
    const { actor } = harness({ inspect: guard.inspect });
    await openIdle(actor, keyProjGuard);
    actor.send({ type: 'close', routeKey: keyProjGuard, reason: 'user' });
    await settle();
    expect(actor.getSnapshot().context.refs[keyProjGuard]).toBeUndefined();
    actor.stop();
  });
});
