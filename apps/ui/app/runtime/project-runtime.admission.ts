/**
 * The project runtime's admission fold and the child that feeds it its facts (STO-25 E2c; filesystem speed unified
 * design, "Admission: one fold, no holds"), behind the `admissionOrder` flag.
 *
 * With the flag on, the session's runtime spawns the fold (`admission.logic.ts`) beside the editor and invokes
 * {@link createAdmissionFactsLogic}, a callback child that reports each fact from its own emitter, as focus's ports do
 * (`app-runtime-focus.ts`). React reads the fold's outputs through a selector (`hooks/use-admission.ts`) and reports
 * its commits from the place each pane commits. With the flag off neither is spawned and nothing changes.
 *
 * | Fact | Emitter |
 * | --- | --- |
 * | `route` | The runtime's start: a session's runtime is built only for a route focus accepted, and a refused route builds none (the error page is focus's) |
 * | `chunk` | The viewer chunk's shared import (`loadChatViewer`), started on the route fact |
 * | `checkout`, `readiness`, `treeWriteFailed`, `remote`, `chats` | The project's revision projection, one report per change, so a new checkout's reading arrives with it |
 * | `focused` | The editor's focused chat: its id, its ensure, its error |
 * | `unitCommitted` / `unitFailed` (viewer) | Any view's canvas reaching its first presented frame, or failing to start its renderer |
 * | `history` | The focused chat's transcript load state (`ChatSession.transcript`, I21); no session yet reads `loading` |
 *
 * `writable` and `importFailed` are E4c's: nothing emits them yet, so they stay at the fold's defaults.
 *
 * @module
 */
import { createCallbackLogic } from 'xstate';
import type { ActorRefFrom, CallbackActorLogic } from 'xstate';
import type { RevisionStatusProjection } from '@taucad/revisions';
import type { ChatSessionStore } from '#services/chat-session-store.js';
import type { admissionLogic, AdmissionFacts } from '#machines/admission.logic.js';
import type { editorMachine } from '#machines/editor.machine.js';

/** The admission fold, as a child of its runtime. @public */
export type AdmissionRef = ActorRefFrom<typeof admissionLogic>;

type EditorRef = ActorRefFrom<typeof editorMachine>;

/** The projection fields the fold's revision facts are read from. @public */
export type AdmissionRevisionStatus = Readonly<
  Pick<RevisionStatusProjection, 'checkoutId' | 'readiness' | 'treeWriteFailed'> & {
    remote: Pick<RevisionStatusProjection['remote'], 'url'>;
    sync: Pick<RevisionStatusProjection['sync'], 'chats'>;
  }
>;

/** What the fold reads of the project's revision client: its projection and its changes. @public */
export type AdmissionRevisionClient = Readonly<{
  status: () => AdmissionRevisionStatus | undefined;
  subscribe: (listener: () => void) => () => void;
}>;

/** What the facts child reads outside the runtime: the viewer chunk, the chat store and the project's revision client. @public */
export type ProjectAdmissionPorts = Readonly<{
  /** The viewer's chunk: the one import its pane's `lazy` shares. */
  loadViewerChunk: () => Promise<unknown>;
  chats: Pick<ChatSessionStore, 'get' | 'subscribeChat' | 'subscribeMembership'>;
  /** The project's revision client, if its route has opened one. */
  revisionClient: () => AdmissionRevisionClient | undefined;
  /** Hear each change of which client the project has. @returns The unsubscription. */
  subscribeRevisionClients: (listener: () => void) => () => void;
}>;

/** An actor the child follows: its snapshot now and each change. @public */
export type AdmissionFollowable<Snapshot> = Readonly<{
  getSnapshot: () => Snapshot;
  subscribe: (listener: (snapshot: Snapshot) => void) => Readonly<{ unsubscribe: () => void }>;
}>;

/** A view's canvas actor, as the child reads it: its state (`creating → ready → presented ; lost ; failed`). @public */
export type AdmissionCanvas = AdmissionFollowable<Readonly<{ value: unknown }>>;

/** A view's graphics actor, as the child reads it: the canvas its surface attached. @public */
export type AdmissionGraphics = AdmissionFollowable<
  Readonly<{ context: Readonly<{ canvas: Readonly<{ ref: AdmissionCanvas }> | undefined }> }>
>;

/** The project actor, as the child reads it: each view's graphics. @public */
export type AdmissionProject = AdmissionFollowable<
  Readonly<{ context: Readonly<{ viewGraphics: ReadonlyMap<string, AdmissionGraphics> }> }>
>;

/** The facts child's input: the fold it reports to, the editor (focused chat) and the project (views' canvases). @public */
export type AdmissionFactsInput = Readonly<{
  admission: AdmissionRef | undefined;
  editor: EditorRef;
  project: AdmissionProject;
}>;

/**
 * The revision facts of one projection, in one report: the checkout and its reading together (the emitter contract: a
 * new checkout's readiness arrives in the same report as the checkout, or after it).
 *
 * @param status - The projection.
 * @returns The facts.
 */
export const revisionAdmissionFacts = (status: AdmissionRevisionStatus): Partial<AdmissionFacts> => ({
  checkout: status.checkoutId,
  readiness: status.readiness,
  treeWriteFailed: status.treeWriteFailed === true,
  remote: status.remote.url,
  chats: status.sync.chats ?? 'unknown',
});

/* The focused chat: its error first, then a known id, then an ensure in flight. */
const focusedOf = (editor: ReturnType<EditorRef['getSnapshot']>): AdmissionFacts['focused'] => {
  if (editor.context.focusedChatError !== undefined) {
    return 'error';
  }
  if (editor.context.focusedChatId !== undefined) {
    return 'known';
  }
  const ensuring =
    editor.matches({ loading: 'ensuringFocusedChat' }) ||
    editor.matches({ ready: { operation: 'ensuringFocusedChat' } });
  return ensuring ? 'asked' : 'none';
};

const historyByTranscript = { loading: 'loading', loaded: 'nonEmpty', empty: 'empty' } as const;

/**
 * The child that feeds the admission fold. A noop without a fold or its ports (the flag off, or a shared workbench).
 *
 * `history` is never `failed`: the chat store settles a transcript whose read failed or was refused as `empty` (I21),
 * so no separate failure reaches it (E2c-2 ruling 3: reported, not invented).
 *
 * @param ports - The viewer chunk, the chat store and the revision client; none while the flag is off.
 * @returns The child's callback logic.
 * @public
 */
export const createAdmissionFactsLogic = (
  ports: ProjectAdmissionPorts | undefined,
): CallbackActorLogic<{ type: 'never' }, AdmissionFactsInput> =>
  createCallbackLogic<{ type: 'never' }, AdmissionFactsInput>(({ input: { admission, editor, project } }) => {
    if (admission === undefined || ports === undefined) {
      return undefined;
    }
    let stopped = false;
    const report = (facts: Partial<AdmissionFacts>): void => {
      if (!stopped) {
        admission.send({ type: 'admission.facts', facts });
      }
    };

    /* The route fact, and the viewer chunk fetched on it. */
    report({ route: 'ok', chunk: 'loading' });
    // async-iife: bootstrap -- the chunk's arrival or failure is a fact the fold reads; nothing awaits it here.
    void (async () => {
      try {
        await ports.loadViewerChunk();
        report({ chunk: 'ready' });
      } catch {
        report({ chunk: 'failed' });
      }
    })();

    /* The revision projection, followed across the client the project's route opens or replaces. */
    let client: AdmissionRevisionClient | undefined;
    let unsubscribeStatus: (() => void) | undefined;
    const readStatus = (): void => {
      const status = client?.status();
      if (status !== undefined) {
        report(revisionAdmissionFacts(status));
      }
    };
    const followClient = (): void => {
      const next = ports.revisionClient();
      if (next === client) {
        return;
      }
      unsubscribeStatus?.();
      client = next;
      unsubscribeStatus = client?.subscribe(readStatus);
      readStatus();
    };
    const unsubscribeClients = ports.subscribeRevisionClients(followClient);
    followClient();

    /* The focused chat and its transcript, followed across a chat switch. */
    let chatId: string | undefined;
    let unsubscribeChat: (() => void) | undefined;
    const readHistory = (): void => {
      report({
        history: chatId === undefined ? 'none' : historyByTranscript[ports.chats.get(chatId)?.transcript ?? 'loading'],
      });
    };
    const readEditor = (snapshot: ReturnType<EditorRef['getSnapshot']>): void => {
      report({ focused: focusedOf(snapshot) });
      const next = snapshot.context.focusedChatId;
      if (next !== chatId) {
        unsubscribeChat?.();
        chatId = next;
        unsubscribeChat = chatId === undefined ? undefined : ports.chats.subscribeChat(chatId, readHistory);
      }
      readHistory();
    };
    const editorSubscription = editor.subscribe(readEditor);
    const unsubscribeMembership = ports.chats.subscribeMembership(readHistory);
    readEditor(editor.getSnapshot());

    const stopViewer = followViewerCanvases(admission, project);

    return () => {
      stopped = true;
      stopViewer();
      unsubscribeClients();
      unsubscribeStatus?.();
      editorSubscription.unsubscribe();
      unsubscribeMembership();
      unsubscribeChat?.();
    };
  });

/* What a canvas state says of the viewer unit: its scene reached the screen, its renderer failed, or neither yet. */
const canvasOutcome = (canvas: AdmissionCanvas): 'presented' | 'failed' | undefined => {
  const { value } = canvas.getSnapshot();
  return value === 'presented' || value === 'failed' ? value : undefined;
};

/**
 * Ends the viewer unit at the first presented frame of any view's canvas (`canvas.machine`: `presented` is the first
 * frame with area on the screen), and fails it when a renderer could not start, so the unit ends at the scene's commit
 * rather than the pane's (the R3F canvas builds its renderer after the pane mounts). It reads the canvases each time
 * the fold, the project's views, a view's canvas or a canvas's state changes, and reports only while the viewer runs.
 */
const followViewerCanvases = (admission: AdmissionRef, project: AdmissionProject): (() => void) => {
  const followed = new Map<AdmissionFollowable<unknown>, Readonly<{ unsubscribe: () => void }>>();
  let canvases: readonly AdmissionCanvas[] = [];
  const report = (): void => {
    if (admission.getSnapshot().context.units.viewer !== 'running') {
      return;
    }
    const outcomes = new Set(canvases.map((canvas) => canvasOutcome(canvas)));
    if (outcomes.has('presented')) {
      admission.send({ type: 'admission.unitCommitted', unit: 'viewer' });
    } else if (outcomes.has('failed')) {
      admission.send({ type: 'admission.unitFailed', unit: 'viewer' });
    }
  };
  /* Follows exactly the project, its views' graphics and their canvases, and reports. */
  const refresh = (): void => {
    const graphics = [...project.getSnapshot().context.viewGraphics.values()];
    canvases = graphics.flatMap((view) => {
      const canvas = view.getSnapshot().context.canvas?.ref;
      return canvas === undefined ? [] : [canvas];
    });
    const wanted = new Set<AdmissionFollowable<unknown>>([project, ...graphics, ...canvases]);
    for (const [actor, subscription] of followed) {
      if (!wanted.has(actor)) {
        subscription.unsubscribe();
        followed.delete(actor);
      }
    }
    for (const actor of wanted) {
      if (!followed.has(actor)) {
        followed.set(actor, actor.subscribe(refresh));
      }
    }
    report();
  };
  const fold = admission.subscribe(report);
  refresh();
  return () => {
    fold.unsubscribe();
    for (const subscription of followed.values()) {
      subscription.unsubscribe();
    }
    followed.clear();
  };
};

/** The default slot: no fold, nothing to feed (MC-R8). */
export const noAdmissionFacts: CallbackActorLogic<{ type: 'never' }, AdmissionFactsInput> = createCallbackLogic<
  { type: 'never' },
  AdmissionFactsInput
>(() => undefined);
