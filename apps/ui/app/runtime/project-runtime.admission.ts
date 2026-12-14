/**
 * The project runtime's admission fold and the child that feeds it its facts (STO-25 E2c; filesystem speed unified
 * design, "Admission: one fold, no holds"), behind the `admissionOrder` flag.
 *
 * With the flag on, the session's runtime spawns a child that loads this module's own chunk and calls
 * {@link startAdmission}: the fold (`admission.logic.ts`) and {@link createAdmissionFactsLogic}, a callback child that
 * reports each fact from its own emitter, as focus's ports do (`app-runtime-focus.ts`), and the kit the page reads them
 * through (`hooks/use-admission.ts`), reporting its commits from the place each pane commits. Nothing statically imports
 * this module, so none of it is in the page's critical chunks. With the flag off nothing is loaded or spawned.
 *
 * The child starts once this chunk has loaded, not with the runtime. Every fact it reports is read from its emitter's
 * current state when it starts (the projection, the editor, the chat store, the canvases; the chunk's import is the
 * one the viewer pane shares), so a late start delays those reports and loses none; until it starts, every gate waits.
 *
 * | Fact | Emitter |
 * | --- | --- |
 * | `route` | The runtime's start: a session's runtime is built only for a route focus accepted, and a refused route builds none (the error page is focus's) |
 * | `chunk` | The viewer chunk's shared import (`loadChatViewer`), started on the route fact |
 * | `checkout`, `readiness`, `treeWriteFailed`, `remote`, `chats` | The project's revision projection, one report per change, so a new checkout's reading arrives with it |
 * | `focused` | The editor's focused chat: its id, its ensure, its error |
 * | `unitCommitted` / `unitFailed` (viewer) | Any view's canvas reaching its first presented frame, or every view's renderer failing or lost before one |
 * | `history` | The focused chat's transcript load state (`ChatSession.transcript`, I21); no session yet reads `loading` |
 *
 * `writable` and `importFailed` are E4c's: nothing emits them yet, so they stay at the fold's defaults.
 *
 * @module
 */
import type { ChatId } from '@taucad/project-core/chat-id';
import { createActor, createCallbackLogic } from 'xstate';
import type { ActorRefFrom, CallbackActorLogic } from 'xstate';
import type { RevisionStatusProjection } from '@taucad/revisions';
import type { ChatSessionStore } from '#services/chat-session-store.js';
import { admissionLogic, admissionUnits, selectAdmissionOutputs, urgentKey } from '#machines/admission.logic.js';
import type { AdmissionContext, AdmissionFacts, AdmissionUnit } from '#machines/admission.logic.js';
import type { editorMachine } from '#machines/editor.machine.js';
import { startOutboxLane } from '#runtime/project-runtime.outbox.js';
import type { AdmissionOutbox, OutboxPorts } from '#runtime/project-runtime.outbox.js';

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
  /** E2d: the input lane's Home filesystem and chat store; without them Send waits for the composer, as before. */
  outbox?: OutboxPorts;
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
    const starts = markUnitStarts(admission);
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
    let chatId: ChatId | undefined;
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
      starts.unsubscribe();
      stopViewer();
      unsubscribeClients();
      unsubscribeStatus?.();
      editorSubscription.unsubscribe();
      unsubscribeMembership();
      unsubscribeChat?.();
    };
  });

/*
 * What a view's canvas says of the viewer unit: its scene reached the screen, its renderer is gone (`failed`, or `lost`
 * before a frame, which waits for a person's Retry), or neither yet. A view with no canvas yet is neither.
 */
const canvasOutcome = (canvas: AdmissionCanvas | undefined): 'presented' | 'failed' | undefined => {
  const value = canvas?.getSnapshot().value;
  if (value === 'presented') {
    return 'presented';
  }
  return value === 'failed' || value === 'lost' ? 'failed' : undefined;
};

/**
 * Ends the viewer unit at the first presented frame of any view's canvas (`canvas.machine`: `presented` is the first
 * frame with area on the screen), and fails it once every view's renderer is gone, so the unit ends at the scene's
 * commit rather than the pane's (the R3F canvas builds its renderer after the pane mounts).
 *
 * It follows the project, its views' graphics and their canvases only while the viewer unit runs, re-reading them on
 * each change, and drops them all when the unit ends; it follows the fold until the unit is committed or failed, since a
 * viewer whose chunk failed runs again when the chunk arrives.
 *
 * The canvas element is still the viewer chunk's, not the shell's on the route fact (the design's E2c shell lane): R3F
 * 9's `createRoot(canvas)` can adopt an element the shell made, but rewriting the canvas host for it is deferred on cost
 * and recorded as an E2c exit deviation.
 *
 * A canvas that stays in `creating` keeps the unit running: rule 4's stall deadline is not built here, because the
 * design gives no value for a unit's deadline (E2c-2 fix round 2, reported to the coordinator).
 */
const followViewerCanvases = (admission: AdmissionRef, project: AdmissionProject): (() => void) => {
  const followed = new Map<AdmissionFollowable<unknown>, Readonly<{ unsubscribe: () => void }>>();
  const unfollow = (): void => {
    for (const subscription of followed.values()) {
      subscription.unsubscribe();
    }
    followed.clear();
  };
  const refresh = (): void => {
    const { viewer } = admission.getSnapshot().context.units;
    if (viewer !== 'running') {
      unfollow();
      if (viewer === 'committed' || viewer === 'failed') {
        fold.unsubscribe();
      }
      return;
    }
    const graphics = [...project.getSnapshot().context.viewGraphics.values()];
    const canvases = graphics.map((view) => view.getSnapshot().context.canvas?.ref);
    const wanted = new Set<AdmissionFollowable<unknown> | undefined>([project, ...graphics, ...canvases]);
    for (const [actor, subscription] of followed) {
      if (!wanted.has(actor)) {
        subscription.unsubscribe();
        followed.delete(actor);
      }
    }
    for (const actor of wanted) {
      if (actor !== undefined && !followed.has(actor)) {
        followed.set(actor, actor.subscribe(refresh));
      }
    }
    const outcomes = canvases.map((canvas) => canvasOutcome(canvas));
    if (outcomes.includes('presented')) {
      endAdmissionUnit(admission, { unit: 'viewer', outcome: 'committed', source: 'canvas.presented' });
    } else if (outcomes.length > 0 && outcomes.every((outcome) => outcome === 'failed')) {
      endAdmissionUnit(admission, { unit: 'viewer', outcome: 'failed', source: 'canvas.failed' });
    }
  };
  const fold = admission.subscribe(refresh);
  refresh();
  return () => {
    fold.unsubscribe();
    unfollow();
  };
};

/**
 * One User Timing mark, `tau.admission.<name>`, so staging and the render gate read the units' order and length
 * without a debugger (G8, E2c's "longest unit of any pane"). Synchronous and never throws, as `markChatTiming`.
 */
const markAdmission = (name: string, detail?: Readonly<Record<string, string>>): void => {
  try {
    performance.mark(`tau.admission.${name}`, detail === undefined ? undefined : { detail });
  } catch {
    /* No User Timing API: nothing to record. */
  }
};

/**
 * Report the urgent lanes' outputs as committed, marking `tau.admission.urgentCommitted` when they changed.
 *
 * @param admission - The fold.
 * @param outputs - The committed outputs (`urgentKey`).
 * @public
 */
export const commitAdmissionUrgent = (admission: AdmissionRef, outputs: string): void => {
  if (admission.getSnapshot().context.committed !== outputs) {
    markAdmission('urgentCommitted', { outputs });
  }
  admission.send({ type: 'admission.urgentCommitted', outputs });
};

/**
 * End a running unit, marking `tau.admission.<unit>.end` with its outcome and the source that ended it. A unit that is
 * not running is left as it is, unmarked (the fold ignores the report too).
 *
 * @param admission - The fold.
 * @param end - The unit, its outcome, and what ended it (for the mark: a canvas state, a pane's commit, an empty dock).
 * @public
 */
export const endAdmissionUnit = (
  admission: AdmissionRef,
  { unit, outcome, source }: Readonly<{ unit: AdmissionUnit; outcome: 'committed' | 'failed'; source: string }>,
): void => {
  if (admission.getSnapshot().context.units[unit] !== 'running') {
    return;
  }
  /* Marked before the report: the report may start the next unit, whose start then follows this end. */
  markAdmission(`${unit}.end`, { outcome, source });
  admission.send({ type: outcome === 'committed' ? 'admission.unitCommitted' : 'admission.unitFailed', unit });
};

/* Marks each unit's start, from the fold's snapshots: the fold starts units itself (rule 3). */
const markUnitStarts = (admission: AdmissionRef): Readonly<{ unsubscribe: () => void }> => {
  let previous = admission.getSnapshot().context.units;
  return admission.subscribe(({ context: { units } }) => {
    for (const unit of admissionUnits) {
      if (units[unit] === 'running' && previous[unit] !== 'running') {
        markAdmission(`${unit}.start`);
      }
    }
    previous = units;
  });
};

/** How a unit ended, and what ended it (the end mark's detail). @public */
export type AdmissionEnd = Parameters<typeof endAdmissionUnit>[1];

/**
 * The fold as the page reads it: the fold, and the functions its readers call on it. It arrives with this module's
 * chunk, which only the `admissionOrder` flag loads, so the page's critical chunks hold none of the fold.
 *
 * @public
 */
export type AdmissionKit = Readonly<{
  ref: AdmissionRef;
  /** The urgent lanes' outputs the fold says now, as `admission.urgentCommitted` reports them. */
  urgentKey: (context: AdmissionContext) => string;
  commitUrgent: (outputs: string) => void;
  endUnit: (end: AdmissionEnd) => void;
  /** E2d: the input lane, which sends to the outbox before the chat binds; absent without its ports. */
  outbox: AdmissionOutbox | undefined;
}>;

/**
 * The kit of a running fold.
 *
 * @param ref - The fold.
 * @returns Its kit.
 * @public
 */
export const admissionKitOf = (ref: AdmissionRef, outbox?: AdmissionOutbox): AdmissionKit => ({
  ref,
  outbox,
  urgentKey: (context) => urgentKey(selectAdmissionOutputs(context)),
  commitUrgent: (outputs) => {
    commitAdmissionUrgent(ref, outputs);
  },
  endUnit: (end) => {
    endAdmissionUnit(ref, end);
  },
});

/**
 * Start the fold and the child that feeds it, for one runtime (its editor and project), and hand the page its kit.
 *
 * @param ports - The viewer chunk, the chat store and the revision client.
 * @param input - The runtime's editor and project.
 * @param started - Given the kit once the facts child is reporting.
 * @returns Stops the child and the fold.
 * @public
 */
export const startAdmission = (
  ports: ProjectAdmissionPorts,
  input: Omit<AdmissionFactsInput, 'admission'>,
  started: (kit: AdmissionKit) => void,
): (() => void) => {
  const ref = createActor(admissionLogic).start();
  const facts = createActor(createAdmissionFactsLogic(ports), { input: { ...input, admission: ref } }).start();
  const outbox =
    ports.outbox === undefined
      ? undefined
      : startOutboxLane(ports.outbox, {
          admission: ref,
          editor: input.editor,
          projectId: input.editor.getSnapshot().context.projectId,
        });
  started(admissionKitOf(ref, outbox));
  return () => {
    outbox?.stop();
    facts.stop();
    ref.stop();
  };
};
