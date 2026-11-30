/**
 * The admission fold's facts child (STO-25 E2c-2): each fact from its own emitter, fed to the real fold.
 */
import { describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';
import { createActor, waitFor } from 'xstate';
import { fromSafeAsync } from '@taucad/ui-core/lib/xstate.lib';
import type { MachineActors } from '@taucad/ui-core/lib/xstate.lib';
import type { EditorState } from '@taucad/ui-core/types/editor.types';
import { admissionLogic, selectAdmissionOutputs, urgentKey } from '#machines/admission.logic.js';
import { editorMachine } from '#machines/editor.machine.js';
import type { ChatSession } from '#services/chat-session-store.js';
import { createAdmissionFactsLogic, revisionAdmissionFacts } from '#runtime/project-runtime.admission.js';
import type {
  AdmissionRevisionClient,
  AdmissionRevisionStatus,
  ProjectAdmissionPorts,
} from '#runtime/project-runtime.admission.js';

/* The projection fields the facts read. */
const projection = (fields: Partial<AdmissionRevisionStatus>): AdmissionRevisionStatus => ({
  checkoutId: 'live',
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
        | { type: 'focusedChatEnsured'; focusedChatId: string }
        | { type: 'focusedChatDeferred'; focusedChatId?: undefined }
      > => ({
        type: 'focusedChatEnsured',
        focusedChatId: 'chat_1',
      }),
    ),
    saveEditorStateActor: fromSafeAsync(async (): Promise<void> => undefined),
  } satisfies Partial<MachineActors<typeof editorMachine>>;
  const editor = createActor(editorMachine.provide({ actors }), {
    input: { projectId: 'p', requestedChatId: undefined },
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
const createViews = () => {
  const canvas = followable<{ value: string }>({ value: 'creating' });
  const graphics = followable<{ context: { canvas: { ref: typeof canvas } | undefined } }>({
    context: { canvas: undefined },
  });
  const project = followable<{ context: { viewGraphics: ReadonlyMap<string, typeof graphics> } }>({
    context: { viewGraphics: new Map() },
  });
  return {
    project,
    addView: () => {
      project.set({ context: { viewGraphics: new Map([['view_1', graphics]]) } });
    },
    attachCanvas: () => {
      graphics.set({ context: { canvas: { ref: canvas } } });
    },
    canvas,
    listeners: () => project.listeners() + graphics.listeners() + canvas.listeners(),
  };
};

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
    counts: () => ({ clients: clientListeners.size, chats: chatListeners.size }),
  };
};

describe('admission facts', () => {
  it('should read a projection as one report with its checkout and its reading', () => {
    expect(
      revisionAdmissionFacts(projection({ checkoutId: 'c2', readiness: 'entryReady', treeWriteFailed: true })),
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
    run.publish(projection({ checkoutId: 'c1', readiness: 'entryReady', sync: { chats: 'ready' } }));
    expect(run.admission.getSnapshot().context).toMatchObject({
      checkout: 'c1',
      readiness: 'entryReady',
      chats: 'ready',
      entryOnce: true,
    });

    run.facts.stop();
    expect(run.counts()).toEqual({ clients: 0, chats: 0 });
    run.editor.stop();
  });

  it('should fail the viewer unit on a failed chunk once units may start, and still admit the others', async () => {
    const run = setup(Promise.reject(new Error('Failed to fetch dynamically imported module')));
    await waitFor(run.admission, (snapshot) => snapshot.context.chunk === 'failed');
    run.registerClient();
    run.publish(projection({ checkoutId: 'c1', readiness: 'entryReady' }));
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
    run.publish(projection({ checkoutId: 'c1', readiness: 'entryReady' }));
    run.admission.send({
      type: 'admission.urgentCommitted',
      outputs: urgentKey(selectAdmissionOutputs(run.admission.getSnapshot().context)),
    });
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
    run.facts.stop();
    expect(run.views.listeners()).toBe(0);
    run.editor.stop();
  });

  it('should end the viewer unit as soon as it runs when a canvas already presented', async () => {
    const run = setup(Promise.resolve());
    run.views.addView();
    run.views.attachCanvas();
    run.views.canvas.set({ value: 'presented' });
    await waitFor(run.admission, (snapshot) => snapshot.context.chunk === 'ready');
    run.registerClient();
    run.publish(projection({ checkoutId: 'c1', readiness: 'entryReady' }));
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
