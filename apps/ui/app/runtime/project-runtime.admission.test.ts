/**
 * The admission fold's facts child (STO-25 E2c-2): each fact from its own emitter, fed to the real fold.
 */
import { testChatId } from '#services/agent-ids.fixture.js';
import type { ChatId } from '@taucad/project-core/chat-id';
import { describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';
import { createActor, waitFor } from 'xstate';
import { fromSafeAsync } from '@taucad/ui-core/lib/xstate.lib';
import type { MachineActors } from '@taucad/ui-core/lib/xstate.lib';
import type { EditorState } from '@taucad/ui-core/types/editor.types';
import { admissionLogic, selectAdmissionOutputs, urgentKey } from '#machines/admission.logic.js';
import { editorMachine } from '#machines/editor.machine.js';
import type { ChatSession } from '#services/chat-session-store.js';
import {
  commitAdmissionUrgent,
  createAdmissionFactsLogic,
  endAdmissionUnit,
  revisionAdmissionFacts,
} from '#runtime/project-runtime.admission.js';
import type {
  AdmissionRevisionClient,
  AdmissionRevisionStatus,
  ProjectAdmissionPorts,
} from '#runtime/project-runtime.admission.js';
import { testCheckoutId } from '#services/revision-ids.fixture.js';
import { routeKeyFixture } from '#machines/route-key.fixture.js';

const copyP = routeKeyFixture('p');

/* The projection fields the facts read. */
const projection = (fields: Partial<AdmissionRevisionStatus>): AdmissionRevisionStatus => ({
  checkoutId: testCheckoutId('live'),
  remote: { url: 'https://tau.test/p.git' },
  sync: { chats: 'loading' },
  ...fields,
});

/* A revision client that publishes the projections a test gives it. */
const createClient = (): Readonly<{
  client: AdmissionRevisionClient;
  publish: (status: AdmissionRevisionStatus) => void;
}> => {
  let current: AdmissionRevisionStatus | undefined;
  const listeners = new Set<() => void>();
  const client: AdmissionRevisionClient = {
    status: () => current,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
  return {
    client,
    publish: (status) => {
      current = status;
      for (const listener of listeners) {
        listener();
      }
    },
  };
};

/* An editor whose state loads empty and whose focused chat is `chat_1`. */
const startEditor = () => {
  const actors = {
    loadEditorStateActor: fromSafeAsync(
      async (): Promise<{ type: 'editorStateRetrieved'; state: EditorState | undefined }> => ({
        type: 'editorStateRetrieved',
        state: undefined,
      }),
    ),
    ensureFocusedChatActor: fromSafeAsync(
      async (): Promise<
        | { type: 'focusedChatEnsured'; focusedChatId: ChatId }
        | { type: 'focusedChatDeferred'; focusedChatId?: undefined }
      > => ({
        type: 'focusedChatEnsured',
        focusedChatId: testChatId('chat_1'),
      }),
    ),
    saveEditorStateActor: fromSafeAsync(async (): Promise<void> => undefined),
  } satisfies Partial<MachineActors<typeof editorMachine>>;
  const editor = createActor(editorMachine.provide({ actors }), {
    input: { projectId: copyP, requestedChatId: undefined },
  });
  editor.start();
  return editor;
};

/* A value a test sets, followed as an actor is: its snapshot and each change. */
const followable = <T>(initial: T) => {
  let current = initial;
  const listeners = new Set<(snapshot: T) => void>();
  return {
    getSnapshot: () => current,
    subscribe: (listener: (snapshot: T) => void) => {
      listeners.add(listener);
      return {
        unsubscribe: () => {
          listeners.delete(listener);
        },
      };
    },
    set: (next: T) => {
      current = next;
      for (const listener of listeners) {
        listener(next);
      }
    },
    listeners: () => listeners.size,
  };
};

/* The project's views: each view's graphics and its canvas, as the project actor holds them. */
const createView = () => {
  const canvas = followable<{ value: string }>({ value: 'creating' });
  const graphics = followable<{ context: { canvas: { ref: typeof canvas } | undefined } }>({
    context: { canvas: undefined },
  });
  return { canvas, graphics };
};

const createViews = () => {
  const first = createView();
  const second = createView();
  const project = followable<{ context: { viewGraphics: ReadonlyMap<string, typeof first.graphics> } }>({
    context: { viewGraphics: new Map() },
  });
  return {
    project,
    addView: () => {
      project.set({ context: { viewGraphics: new Map([['view_1', first.graphics]]) } });
    },
    addSecondView: () => {
      project.set({
        context: {
          viewGraphics: new Map([
            ['view_1', first.graphics],
            ['view_2', second.graphics],
          ]),
        },
      });
    },
    attachCanvas: () => {
      first.graphics.set({ context: { canvas: { ref: first.canvas } } });
    },
    attachSecondCanvas: () => {
      second.graphics.set({ context: { canvas: { ref: second.canvas } } });
    },
    canvas: first.canvas,
    secondCanvas: second.canvas,
    /* The followers on the project, on its views' graphics and on their canvases. */
    listeners: () => ({
      project: project.listeners(),
      graphics: first.graphics.listeners() + second.graphics.listeners(),
      canvas: first.canvas.listeners() + second.canvas.listeners(),
    }),
  };
};

const noFollowers = { project: 0, graphics: 0, canvas: 0 };

const setup = (chunk: Promise<unknown>) => {
  const { client, publish } = createClient();
  let registered: AdmissionRevisionClient | undefined;
  const clientListeners = new Set<() => void>();
  let transcript: ChatSession['transcript'] = 'loading';
  const session = mock<ChatSession>();
  const chatListeners = new Set<() => void>();
  const ports: ProjectAdmissionPorts = {
    loadViewerChunk: async () => chunk,
    chats: {
      get: () => ({ ...session, transcript }),
      subscribeChat: (_chatId, listener) => {
        chatListeners.add(listener);
        return () => {
          chatListeners.delete(listener);
        };
      },
      subscribeMembership: () => () => undefined,
    },
    revisionClient: () => registered,
    subscribeRevisionClients: (listener) => {
      clientListeners.add(listener);
      return () => {
        clientListeners.delete(listener);
      };
    },
  };
  const admission = createActor(admissionLogic).start();
  const editor = startEditor();
  const views = createViews();
  const facts = createActor(createAdmissionFactsLogic(ports), {
    input: { admission, editor, project: views.project },
  }).start();
  return {
    admission,
    editor,
    facts,
    views,
    registerClient: () => {
      registered = client;
      for (const listener of clientListeners) {
        listener();
      }
    },
    publish,
    settleTranscript: (next: ChatSession['transcript']) => {
      transcript = next;
      for (const listener of chatListeners) {
        listener();
      }
    },
    counts: () => ({ clients: clientListeners.size, chats: chatListeners.size, ...views.listeners() }),
  };
};

describe('admission facts', () => {
  it('should read a projection as one report with its checkout and its reading', () => {
    expect(
      revisionAdmissionFacts(
        projection({ checkoutId: testCheckoutId('c2'), readiness: 'entryReady', treeWriteFailed: true }),
      ),
    ).toEqual({
      checkout: 'c2',
      readiness: 'entryReady',
      treeWriteFailed: true,
      remote: 'https://tau.test/p.git',
      chats: 'loading',
    });
    const { chats } = revisionAdmissionFacts(projection({ sync: {} }));
    expect(chats).toBe('unknown');
  });

  it('should report the route, the revision facts once the client arrives, the focused chat and its history', async () => {
    const run = setup(Promise.resolve());
    await waitFor(run.admission, (snapshot) => snapshot.context.chunk === 'ready');
    expect(run.admission.getSnapshot().context.route).toBe('ok');

    run.editor.send({ type: 'load' });
    await waitFor(run.admission, (snapshot) => snapshot.context.focused === 'known');
    expect(run.admission.getSnapshot().context.history).toBe('loading');
    run.settleTranscript('empty');
    expect(run.admission.getSnapshot().context.history).toBe('empty');

    run.registerClient();
    run.publish(projection({ checkoutId: testCheckoutId('c1'), readiness: 'entryReady', sync: { chats: 'ready' } }));
    expect(run.admission.getSnapshot().context).toMatchObject({
      checkout: 'c1',
      readiness: 'entryReady',
      chats: 'ready',
      entryOnce: true,
    });

    run.facts.stop();
    expect(run.counts()).toEqual({ clients: 0, chats: 0, ...noFollowers });
    run.editor.stop();
  });

  it('should fail the viewer unit on a failed chunk once units may start, and still admit the others', async () => {
    const run = setup(Promise.reject(new Error('Failed to fetch dynamically imported module')));
    await waitFor(run.admission, (snapshot) => snapshot.context.chunk === 'failed');
    run.registerClient();
    run.publish(projection({ checkoutId: testCheckoutId('c1'), readiness: 'entryReady' }));
    const report = (): void => {
      run.admission.send({
        type: 'admission.urgentCommitted',
        outputs: urgentKey(selectAdmissionOutputs(run.admission.getSnapshot().context)),
      });
    };
    report();
    expect(run.admission.getSnapshot().context.units).toEqual({
      viewer: 'chunkFailed',
      workbench: 'running',
      other: 'waiting',
    });
    run.admission.send({ type: 'admission.unitCommitted', unit: 'workbench' });
    expect(run.admission.getSnapshot().context.units.other).toBe('running');
    run.facts.stop();
    run.editor.stop();
  });

  /* Ready chunk, readable entry, urgent outputs committed: the viewer runs. */
  const runViewer = async () => {
    const run = setup(Promise.resolve());
    await waitFor(run.admission, (snapshot) => snapshot.context.chunk === 'ready');
    run.registerClient();
    run.publish(projection({ checkoutId: testCheckoutId('c1'), readiness: 'entryReady' }));
    commitAdmissionUrgent(run.admission, urgentKey(selectAdmissionOutputs(run.admission.getSnapshot().context)));
    expect(run.admission.getSnapshot().context.units.viewer).toBe('running');
    return run;
  };

  it("should end the viewer unit at its canvas's first presented frame, not at the pane's mount", async () => {
    const run = await runViewer();
    run.views.addView();
    run.views.attachCanvas();
    run.views.canvas.set({ value: 'ready' });
    /* The renderer exists, but nothing has reached the screen yet. */
    expect(run.admission.getSnapshot().context.units.viewer).toBe('running');
    run.views.canvas.set({ value: 'presented' });
    expect(run.admission.getSnapshot().context.units.viewer).toBe('committed');
    expect(run.admission.getSnapshot().context.units.workbench).toBe('running');
    /* The unit is over: nothing about the canvases is followed any more, so a hover's graphics snapshot walks nothing. */
    expect(run.views.listeners()).toEqual(noFollowers);
    run.facts.stop();
    expect(run.views.listeners()).toEqual(noFollowers);
    run.editor.stop();
  });

  it('should end the viewer unit as soon as it runs when a canvas already presented', async () => {
    const run = setup(Promise.resolve());
    run.views.addView();
    run.views.attachCanvas();
    run.views.canvas.set({ value: 'presented' });
    await waitFor(run.admission, (snapshot) => snapshot.context.chunk === 'ready');
    run.registerClient();
    run.publish(projection({ checkoutId: testCheckoutId('c1'), readiness: 'entryReady' }));
    run.admission.send({
      type: 'admission.urgentCommitted',
      outputs: urgentKey(selectAdmissionOutputs(run.admission.getSnapshot().context)),
    });
    expect(run.admission.getSnapshot().context.units.viewer).toBe('committed');
    run.facts.stop();
    run.editor.stop();
  });

  it('should fail the viewer unit when its renderer could not start', async () => {
    const run = await runViewer();
    run.views.addView();
    run.views.attachCanvas();
    run.views.canvas.set({ value: 'failed' });
    expect(run.admission.getSnapshot().context.units.viewer).toBe('failed');
    expect(run.admission.getSnapshot().context.units.workbench).toBe('running');
    run.facts.stop();
    run.editor.stop();
  });

  it('should fail the viewer unit when its canvas lost its context before a frame', async () => {
    const run = await runViewer();
    run.views.addView();
    run.views.attachCanvas();
    run.views.canvas.set({ value: 'lost' });
    expect(run.admission.getSnapshot().context.units.viewer).toBe('failed');
    expect(run.views.listeners()).toEqual(noFollowers);
    run.facts.stop();
    run.editor.stop();
  });

  it('should fail the viewer unit only once every canvas has failed', async () => {
    const run = await runViewer();
    run.views.addSecondView();
    run.views.attachCanvas();
    run.views.attachSecondCanvas();
    run.views.canvas.set({ value: 'failed' });
    /* The second view's renderer may still start. */
    expect(run.admission.getSnapshot().context.units.viewer).toBe('running');
    run.views.secondCanvas.set({ value: 'lost' });
    expect(run.admission.getSnapshot().context.units.viewer).toBe('failed');
    run.facts.stop();
    run.editor.stop();
  });

  it('should follow the canvases only while the viewer unit runs, and again when its chunk arrives late', async () => {
    const run = setup(Promise.reject(new Error('Failed to fetch dynamically imported module')));
    run.views.addView();
    run.views.attachCanvas();
    await waitFor(run.admission, (snapshot) => snapshot.context.chunk === 'failed');
    run.registerClient();
    run.publish(projection({ checkoutId: testCheckoutId('c1'), readiness: 'entryReady' }));
    run.admission.send({
      type: 'admission.urgentCommitted',
      outputs: urgentKey(selectAdmissionOutputs(run.admission.getSnapshot().context)),
    });
    run.admission.send({ type: 'admission.unitCommitted', unit: 'workbench' });
    run.admission.send({ type: 'admission.unitCommitted', unit: 'other' });
    expect(run.admission.getSnapshot().context.units.viewer).toBe('chunkFailed');
    expect(run.views.listeners()).toEqual(noFollowers);

    run.admission.send({ type: 'admission.facts', facts: { chunk: 'ready' } });
    expect(run.admission.getSnapshot().context.units.viewer).toBe('running');
    expect(run.views.listeners()).toEqual({ project: 1, graphics: 1, canvas: 1 });
    run.views.canvas.set({ value: 'presented' });
    expect(run.admission.getSnapshot().context.units.viewer).toBe('committed');
    expect(run.views.listeners()).toEqual(noFollowers);
    run.facts.stop();
    run.editor.stop();
  });

  it('should mark each unit start and end, and the urgent commit, with what ended the unit', async () => {
    /* The setup stubs User Timing (jsdom's has no options form), so the marks are read from their calls. */
    const mark = vi.spyOn(performance, 'mark');
    const run = await runViewer();
    run.views.addView();
    run.views.attachCanvas();
    run.views.canvas.set({ value: 'presented' });
    const workbench = { unit: 'workbench', outcome: 'committed', source: 'workbench.pane' } as const;
    endAdmissionUnit(run.admission, workbench);
    /* A unit that is not running is not ended again, and leaves no mark. */
    endAdmissionUnit(run.admission, workbench);
    const marks = mark.mock.calls
      .filter(([name]) => name.startsWith('tau.admission.'))
      .map(([name, options]) => ({ name, detail: options?.detail as unknown }));
    expect(marks).toEqual([
      { name: 'tau.admission.urgentCommitted', detail: { outputs: run.admission.getSnapshot().context.committed } },
      { name: 'tau.admission.viewer.start', detail: undefined },
      { name: 'tau.admission.viewer.end', detail: { outcome: 'committed', source: 'canvas.presented' } },
      { name: 'tau.admission.workbench.start', detail: undefined },
      { name: 'tau.admission.workbench.end', detail: { outcome: 'committed', source: 'workbench.pane' } },
      { name: 'tau.admission.other.start', detail: undefined },
    ]);
    mark.mockRestore();
    run.facts.stop();
    run.editor.stop();
  });

  it('should be a noop without a fold', () => {
    const loadViewerChunk = vi.fn(async () => undefined);
    const editor = startEditor();
    const facts = createActor(
      createAdmissionFactsLogic({
        loadViewerChunk,
        chats: {
          get: () => undefined,
          subscribeChat: () => () => undefined,
          subscribeMembership: () => () => undefined,
        },
        revisionClient: () => undefined,
        subscribeRevisionClients: () => () => undefined,
      }),
      { input: { admission: undefined, editor, project: createViews().project } },
    ).start();
    expect(loadViewerChunk).not.toHaveBeenCalled();
    facts.stop();
    editor.stop();
  });
});
