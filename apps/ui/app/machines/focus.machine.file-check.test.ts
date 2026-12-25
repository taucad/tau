// @vitest-environment jsdom
/**
 * The first file check is not a fact focus joins on (STO-25 E2c, T9, amending A14's join; U13 and the race part of
 * U20; I15, I20, D25).
 *
 * Focus and a real registry, composed as the runtime composes them, with each session's `revisions` child a stand-in
 * the row drives: its module loads when the row says so, and it reports the file check when the row says so. The
 * session's check patience (`modelCheckPatienceMilliseconds`) runs on a step clock; focus has no timer.
 *
 * - Focus shows the editor once the session is live, while its first check is still `pending`: the viewer stage shows
 *   `filesChecking` while mounted (A15e), so no timer decides when a project shows.
 * - The U13/U20 defect was the editor shown and then withdrawn for a first `filesChecking`. Nothing withdraws it now:
 *   the route state stays `editor` through the check's `pending`, `slow` and `settled`, and through a later check.
 */
import type { WorkingCopyId } from '@taucad/project-core/project-id';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createActor } from 'xstate';
import { StepClock } from '@taucad/xstate-testing/clock';
import { createProjectFixture } from '@taucad/ui-core/lib/project.fixture';
import type { FocusAccessAnswer } from '#machines/focus.machine.js';
import type { ProjectSessionMachineEvent } from '#machines/project-session.machine.js';
import { selectProjectRouteState } from '#machines/focus.route-state.js';
import { modelCheckPatienceMilliseconds } from '#machines/session-file-check.machine.js';
import { startFocusHost } from '#runtime/app-runtime-focus.fixture.js';
import { openSessionFileManagerStandIn } from '#runtime/session-file-manager.fixture.js';
import type { SessionRevisionsCallback, SessionRevisionsPorts } from '#runtime/session-revisions.js';
import { createSessionsRegistryLogic } from '#services/sessions-store.js';
import type { SessionWiring } from '#services/sessions-store.js';
import { routeKeyFixture } from '#machines/route-key.fixture.js';
import { routeIdOf } from '@taucad/project-library/types/project-library.types';

const keyP1 = routeKeyFixture('p1');
const keyP2 = routeKeyFixture('p2');

vi.mock('#services/project-agent-host-registration.js', () => ({
  registerProjectAgentHost: async () => ({ release: async () => undefined }),
}));

const projectId = keyP1;

const ready = (id: string): FocusAccessAnswer => ({
  status: 'ready',
  project: createProjectFixture({
    id: routeIdOf(id),
    name: id,
    description: '',
    tags: [],
    assets: { main: { entryPath: 'main.ts' } },
  }),
});

/** The `revisions` children the row drives: each one's report, and the module load they wait behind. */
const createRevisionsStandIn = () => {
  const module = Promise.withResolvers<void>();
  const children: Array<(event: ProjectSessionMachineEvent) => void> = [];
  const byProject = new Map<string, (event: ProjectSessionMachineEvent) => void>();
  const callback: SessionRevisionsCallback = ({ input, sendBack }) => {
    children.push(sendBack as (event: ProjectSessionMachineEvent) => void);
    byProject.set(input.routeKey, sendBack as (event: ProjectSessionMachineEvent) => void);
    return () => undefined;
  };
  return {
    load: () => {
      module.resolve();
    },
    /** Report the file check from the newest child, as `session-revisions.ts` does on each projection. */
    report: (settled: boolean) => {
      children.at(-1)?.({ type: 'fileCheckChanged', settled, judged: true });
    },
    /** Report the file check from one project's newest child. */
    reportFor: (id: string, settled: boolean) => {
      byProject.get(id)?.({ type: 'fileCheckChanged', settled, judged: true });
    },
    children,
    loadRevisions: async () => {
      await module.promise;
      return {
        sessionRevisionsCallback: () => callback,
        createSessionRevisionsPorts: (ports: unknown) => ports as SessionRevisionsPorts,
      };
    },
  };
};

const unwiredChatSessions = {
  setRevisionFacts: () => undefined,
  publishProjectHostConnector: () => () => undefined,
} as unknown as SessionWiring['chatSessions'];

const flushTasks = async (): Promise<void> => {
  for (let turn = 0; turn < 5; turn += 1) {
    // oxlint-disable-next-line no-await-in-loop -- each turn lets one more task land, in order
    await new Promise<void>((resolve) => {
      globalThis.setTimeout(resolve, 0);
    });
  }
};

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) {
    cleanup();
  }
});

/** A registry whose sessions start the stand-in `revisions` child on a stand-in file manager, and focus over it. */
const compose = () => {
  const revisions = createRevisionsStandIn();
  const registryClock = new StepClock();
  const focusClock = new StepClock();
  const wiring: SessionWiring = {
    loadRevisions: revisions.loadRevisions,
    loadHostConnector: async () => ({ hostConnectorCallback: () => () => () => undefined }),
    registerCloseCut: () => () => undefined,
    registerProducer: () => () => undefined,
    focusedProject: { get: () => undefined, subscribe: () => () => undefined },
    documentVisible: { get: () => true, subscribe: () => () => undefined },
    chatSessions: unwiredChatSessions,
    choices: () => {
      throw new Error('no chat attaches in these rows');
    },
    rootSync: () => ({ syncProjectRoots: async () => undefined, close: () => undefined }),
  };
  const registry = createActor(
    createSessionsRegistryLogic({
      sharedWorker: () => undefined,
      openFileManager: (id) => openSessionFileManagerStandIn(id),
      wiring,
    }),
    { input: { budget: 8 }, clock: registryClock },
  ).start();
  const host = startFocusHost({
    sessions: registry,
    library: { routeAccess: async (id) => ready(id), epoch: () => 0, onEpochChanged: () => () => undefined },
    loadModule: async () => undefined,
    clock: focusClock,
  });
  cleanups.push(() => {
    host.stop();
    registry.stop();
  });
  let committed = { slugs: { workspaceSlug: 'ws', projectSlug: projectId }, routeKey: projectId, chatId: undefined };
  let requests = 0;
  return {
    registry,
    host,
    revisions,
    registryClock,
    focusClock,
    route: (id: WorkingCopyId = projectId) => {
      requests += 1;
      committed = { slugs: { workspaceSlug: 'ws', projectSlug: id }, routeKey: id, chatId: undefined };
      host.focus.send({
        type: 'routeRequested',
        requestId: `route:${requests}`,
        slugs: committed.slugs,
        routeKey: id,
      });
    },
    routeState: () =>
      selectProjectRouteState(host.focus.getSnapshot(), registry.getSnapshot().context, committed)?.kind,
    status: () => registry.getSnapshot().context.status[projectId],
  };
};

describe("the first file check is the viewer stage's, not focus's (T9)", () => {
  /** The route states seen after each step, deduplicated in order. */
  const watch = (routeState: () => string | undefined) => {
    const seen: Array<string | undefined> = [];
    return {
      step: () => {
        const kind = routeState();
        if (seen.at(-1) !== kind) {
          seen.push(kind);
        }
      },
      seen,
    };
  };

  it('should show the editor once the session is live while its first check is pending, and never withdraw it', async () => {
    const { focusClock, host, registryClock, revisions, route, routeState, status } = compose();
    const states = watch(routeState);
    route();
    await flushTasks();
    states.step();

    /* Live and module loaded: only the file check is out, and its child has not even started. */
    expect(status()).toMatchObject({ state: 'live', availability: 'pending' });
    expect(host.focus.getSnapshot().hasTag('focused')).toBe(true);
    expect(routeState()).toBe('editor');
    expect(focusClock.nextDue()).toBeUndefined();

    revisions.load();
    await flushTasks();
    states.step();
    revisions.report(false);
    await flushTasks();
    states.step();
    registryClock.advance(modelCheckPatienceMilliseconds);
    await flushTasks();
    states.step();
    expect(status()?.availability).toBe('slow');

    revisions.report(true);
    await flushTasks();
    states.step();
    expect(status()?.availability).toBe('settled');

    /* A later check moves no focus either. */
    revisions.report(false);
    await flushTasks();
    states.step();

    expect(states.seen).toEqual(['editor']);
  });

  /* Opens A, settles it, starts a later check on A, and moves to B, which settles. */
  const leaveWhileChecking = async () => {
    const composed = compose();
    const { revisions, route, routeState } = composed;
    route(projectId);
    revisions.load();
    await flushTasks();
    revisions.reportFor(projectId, true);
    await flushTasks();
    revisions.reportFor(projectId, false);
    route(keyP2);
    await flushTasks();
    revisions.reportFor(keyP2, true);
    await flushTasks();
    expect(routeState()).toBe('editor');
    expect(composed.host.focus.getSnapshot().hasTag('focused')).toBe(true);
    return composed;
  };

  it('should show the editor at once on a return to a live project whose later check still runs (I20, B6)', async () => {
    const { host, route, routeState, status } = await leaveWhileChecking();

    route(projectId);
    await flushTasks();

    expect(status()?.availability).toBe('settled');
    expect(host.focus.getSnapshot().hasTag('focused')).toBe(true);
    expect(routeState()).toBe('editor');
  });

  /* D14: a later check stuck past its patience is `slow`; a return no longer waits for it (T9). */
  it('should show the editor at once on a return to a live project whose later check has turned slow', async () => {
    const { host, registryClock, route, routeState, status } = await leaveWhileChecking();
    registryClock.advance(modelCheckPatienceMilliseconds);
    await flushTasks();
    expect(status()?.availability).toBe('slow');

    route(projectId);
    await flushTasks();

    expect(host.focus.getSnapshot().hasTag('focused')).toBe(true);
    expect(routeState()).toBe('editor');
  });
});

describe('a session with no revision client (A14)', () => {
  it('should report its file check settled at once', async () => {
    const registry = createActor(createSessionsRegistryLogic({ sharedWorker: () => undefined }), {
      input: { budget: 8 },
      clock: new StepClock(),
    }).start();
    cleanups.push(() => {
      registry.stop();
    });
    registry.send({ type: 'open', routeKey: projectId, request: { workspace: '' } });
    await flushTasks();

    expect(registry.getSnapshot().context.status[projectId]).toMatchObject({ state: 'live', availability: 'settled' });
  });

  it('should settle the check of a composition with a file manager and no wiring', async () => {
    const registry = createActor(
      createSessionsRegistryLogic({
        sharedWorker: () => undefined,
        openFileManager: (id) => openSessionFileManagerStandIn(id),
      }),
      { input: { budget: 8 }, clock: new StepClock() },
    ).start();
    cleanups.push(() => {
      registry.stop();
    });
    registry.send({ type: 'open', routeKey: projectId, request: { workspace: '' } });
    await flushTasks();

    expect(registry.getSnapshot().context.status[projectId]).toMatchObject({ state: 'live', availability: 'settled' });
  });
});
