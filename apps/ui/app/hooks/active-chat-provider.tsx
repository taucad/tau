/**
 * Chat composer context — unified contract
 *
 * Composer-only, Home, and active-chat providers all populate
 * the SAME `ChatComposerContextValue` shape. Consumers read one
 * `useChatComposer()` hook and never branch on which provider is in scope —
 * the runtime branch collapses to the two provider constructors.
 *
 * - **`<ChatComposerProvider surface>`** — composer-only (the
 *   library empty state). Cookie-only model/kernel; `status: 'ready'`; `stop`
 *   is a no-op; `contextUsage` and `session` are `undefined`. Its draft keeps
 *   no record, but stores attachments in the surface's own directory.
 *
 * - **`<HomeNewProjectComposerProvider>`** — the durable Home pre-project
 *   composer, bound to its composer record. Interactive from the first frame;
 *   the record hydrates whatever the user has not touched.
 *
 * - **`<ActiveChatProvider chatId>`** — session-backed (project route).
 *   Chat-row-preferred model/kernel with cookie fallback and dual-write on
 *   set; live `status` from the AI SDK `Chat`; `stop` sends a keyed host cancel;
 *   `contextUsage` is the most-recent `data-context-usage`
 *   part on any message; `session` carries the live triple.
 *
 * `useActiveChatSession()` remains the strict entry point for genuine
 * session consumers (`useCadChatClient`, `CaptureViewControl`) — it throws
 * when no session is mounted. Composer consumers should read the unified
 * context instead.
 *
 * Architectural rationale: see
 * [`docs/research/chat-composer-context-unification.md`](docs/research/chat-composer-context-unification.md).
 */

import { ShownCommentsProvider } from '#components/comments/shown-comments.js';
import { ViewerSurfacesProvider } from '#hooks/viewer-surfaces.js';
import { useActorRef, useSelector } from '@xstate/react';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import type { ChatStatus } from 'ai';
import { isResumableRun } from '@taucad/agent-host';
import type { ForeignRun } from '@taucad/agent-host';
import { createAsyncLogic } from 'xstate';
import { waitUnlessGone } from '@taucad/ui-core/lib/xstate.lib';
import type { ActorRefFrom } from 'xstate';
import type { CadAgentExecution, ContextUsageData, MyUIMessage, TauAgentHostId } from '@taucad/chat';
import type { KernelEntry, KernelId, KernelPreference } from '@taucad/types/constants';
import { isKernelId, resolveKernel } from '@taucad/types/constants';
import { isKernelAvailable } from '#constants/available-kernel-configurations.js';
import { chatKernelPreference } from '#hooks/chat-kernel-preference.js';
import { useProjectKernelOwner } from '#hooks/use-project-kernel-owner.js';
import { draftMachine } from '@taucad/chat-ui/hooks/draft.machine';
import { resizeImageActor } from '#hooks/attachment-image.actor.js';
import { useDraftImageErrorToast } from '@taucad/chat-ui/hooks/use-draft-image-error-toast';
import { inspect } from '#machines/inspector.js';
import { selectChatTurn } from '#machines/chat-session.machine.js';
import { useChatSession, useChatSessionSnapshot } from '#hooks/use-chat-session.js';
import { useChatSessionStore } from '#hooks/chat-session-store-provider.js';
import type { ChatKey, ChatPageFacts, ChatSession, StopOrigin } from '#services/chat-session-store.js';
import {
  selectCaughtUp,
  selectCurrentRun,
  selectOpenInterrupts,
  selectRunElsewhere,
} from '#machines/chat-projection.logic.js';
import { subscribeRunElsewhere } from '#hooks/run-elsewhere-clock.js';
import type { chatPersistenceMachine } from '@taucad/chat-ui/hooks/chat-persistence.machine';
import { useModels } from '#hooks/use-models.js';
import { usePlaceableExecution } from '#hooks/use-placeable-execution.js';
import type { ResolvedModel } from '#hooks/use-models.js';
import { useKernel } from '#hooks/use-kernel.js';
import { reportKernelOverride } from '#chat-clients/_internal/kernel-selection-telemetry.js';
import { pageTelemetry } from '#telemetry/runtime-telemetry.js';
import { withTauExecutionModel } from '@taucad/chat-ui/utils/chat-execution';
import { useFileManager } from '#hooks/use-file-manager.js';
import { composerRecordPaths, createComposerRecordStore } from '@taucad/chat-ui/db/composer-record-store';
import {
  draftHydrationOf,
  draftPersistenceFor,
  flushRecord,
  storeAttachmentActorFor,
  useComposerRecord,
} from '@taucad/chat-ui/hooks/composer-record';
import { useFlushOnClose } from '#hooks/use-flush-on-close.js';
import type { ComposerRecordRef } from '@taucad/chat-ui/hooks/composer-record';
import { createAttachmentStore } from '@taucad/chat-ui/db/attachment-store';
import type { AttachmentStore } from '@taucad/chat-ui/db/attachment-store';
import { attachmentUrl } from '@taucad/chat-ui/utils/attachment.utils';
import type { ChatMode, ReasoningLevel } from '@taucad/chat/constants';
import { effectiveEffort } from '#utils/model-reasoning.js';
import { useComposerRecordToasts } from '@taucad/chat-ui/hooks/use-composer-record-toasts';
import type { AutoResumePlan } from '#utils/run-auto-resume-plan.js';

// ---------------------------------------------------------------------------
// Public contract
// ---------------------------------------------------------------------------

/**
 * Resolved chat-scoped model state. Mirrors the shape that the session and
 * composer providers each populate from their own strategy (chat-row +
 * cookie dual-write vs cookie-only).
 */
export type ActiveChatModel = {
  /**
   * Chat-scoped active model id. Under the session provider this prefers
   * the model within `Chat.activeExecution`, falling back to the cookie default. Under the
   * composer provider this is the cookie default.
   */
  modelId: string;
  /** Display-resolved view of {@link ActiveChatModel.modelId}. */
  model: ResolvedModel;
  /**
   * Patch the active model. The session provider dual-writes (chat row +
   * cookie) per decision C in `chat-active-model-kernel-persistence.md`;
   * the composer provider writes the cookie only.
   */
  setActiveModel: (modelId: string) => void;
  /**
   * The reasoning level this chat runs its model at — its own choice clamped
   * to what the model offers, else the model's default. `undefined` when the
   * model offers no levels, which is what hides the control.
   */
  effort: ReasoningLevel | undefined;
  /** Choose the reasoning level; remembered for new chats like the model. */
  setActiveEffort: (effort: ReasoningLevel) => void;
};

/** Durable execution target for the active chat. */
export type ActiveChatExecution = {
  execution: CadAgentExecution;
  setActiveExecution: (execution: CadAgentExecution) => void;
  /**
   * This device's placement for the chat that this tab cannot reach, so `execution` runs locally instead (XD2). The
   * composer names it; it stays this device's placement for the tab that can reach it.
   */
  heldPlacement?: TauAgentHostId | undefined;
};

export type ChatAgentActivity = 'ready' | 'working' | 'approval-required' | 'stopping';

/**
 * Resolved chat-scoped CAD kernel state. Same dual-strategy shape as
 * {@link ActiveChatModel}. `kernel` is non-nullable because every
 * boundary that produces `kernelId` is guarded by `isKernelId` (cookie
 * read in `useKernel`, chat-row hydration in `useSessionKernel`) before
 * the resolver runs.
 */
export type ActiveChatKernel = {
  kernelId: KernelId;
  kernel: KernelEntry;
  setActiveKernel: (kernelId: KernelId) => void;
  /**
   * The chat's kernel preference, what a turn sends (blueprint D2): Auto or one kernel.
   */
  preference: KernelPreference;
  /**
   * Choose Auto or a kernel. On Home it is remembered on the device; in a chat it changes that chat only and does not
   * move the device default (E4).
   */
  setActivePreference: (preference: KernelPreference) => void;
  /**
   * The chat's own kernel when this runtime cannot execute it, such as a
   * native kernel only Tau Desktop advertises, read on the web. `kernel` is
   * the one used instead; the chat keeps its preference, so it returns
   * wherever that kernel runs. Absent when the chat's kernel is the one used.
   */
  unavailableKernel?: KernelEntry;
  /**
   * The kernel the project's model is written in, once its entry binds (blueprint D8). The pill reads it to show
   * `Auto · X` and to mark a manual pick that differs. Absent on Home and before the entry binds.
   */
  owner?: KernelId;
};

/**
 * Live session triple. Exposed via `ChatComposerContextValue.session` so
 * genuine session consumers can opt into the strict shape; composer
 * consumers leave it untouched.
 */
export type ActiveChatSessionContextValue = {
  activeChatId: string;
  /**
   * The working copy's chat the session holds (project identity W8): read the store by it, so a view of this copy never
   * reads another copy's chat of the same id.
   */
  activeChatKey: ChatKey;
  persistenceActorRef: ActorRefFrom<typeof chatPersistenceMachine>;
  draftActorRef: ActorRefFrom<typeof draftMachine>;
  /** This chat's composer record on this device: whether it is read yet decides whether a painted draft hint is taken. */
  composerRecordRef: ComposerRecordRef;
};

/**
 * Unified composer contract. Both providers populate every field — no
 * "optional" branches at consumer call sites.
 */
export type ChatComposerContextValue = {
  /**
   * Draft actor (text/images/mode/tool selection). Backed by no-op
   * persistence under the composer provider; backed by chat-row
   * persistence under the session provider.
   */
  draftActorRef: ActorRefFrom<typeof draftMachine>;
  /** Chat-scoped model resolver (composer-cookie vs session dual-write). */
  model: ActiveChatModel;
  /** Chat-scoped execution target. */
  execution: ActiveChatExecution;
  /** Chat-scoped kernel resolver (composer-cookie vs session dual-write). */
  kernel: ActiveChatKernel;
  /**
   * Live chat status. `'ready'` under the composer provider (no session to
   * stream); the run phase, else the command in flight, under the session provider (T3).
   */
  status: ChatStatus;
  /** User-facing activity for the selected execution target. */
  agentActivity: ChatAgentActivity;
  /**
   * Cancel-in-flight callback. No-op under the composer provider;
   * sends one keyed host cancel through the session store under the session provider.
   */
  stop: (origin: StopOrigin) => void;
  /** Continue a failed host run while it can still be resumed. */
  resume: (() => void) | undefined;
  /**
   * The run another device is running on this chat now (XD3): the host refuses a new run until it settles or goes
   * stale, so the composer holds its send. Always `undefined` under the composer provider.
   */
  runElsewhere: ForeignRun | undefined;
  /**
   * Most-recent `data-context-usage` part across the chat's messages, or
   * `undefined` when no usage data has streamed. Always `undefined` under
   * the composer provider (no messages exist).
   */
  contextUsage: ContextUsageData | undefined;
  /**
   * Live session triple when mounted under `<ActiveChatProvider>`,
   * otherwise `undefined`. Reserved for genuine session consumers; the
   * composer surface should leave this untouched.
   */
  session: ActiveChatSessionContextValue | undefined;
  /** Whether this surface offers execution placement selection. */
  canSelectExecution: boolean;
  /**
   * The directory a project created from this draft copies its attachments
   * from. `undefined` means the Home composer's, as it does on a pending
   * project operation.
   */
  attachmentSource: string | undefined;
  /** Consume the current draft at its persistence owner. */
  consumeDraft: () => Promise<void>;
  /**
   * Home's own composer record, which its draft persists to; a chat's is on `session`. Read for record-wins: an Enter
   * on Home's painted draft waits for it and is sent only when it holds that text (ruling 2026-11-17T03:43Z).
   */
  homeRecordRef?: ComposerRecordRef;
};

const ChatComposerContext = createContext<ChatComposerContextValue | undefined>(undefined);
const ActiveChatSessionContext = createContext<ActiveChatSessionContextValue | undefined>(undefined);

// ---------------------------------------------------------------------------
// Composer-only draft actor wiring
// ---------------------------------------------------------------------------

const noopPersistDraftActor = createAsyncLogic<void, { draft: MyUIMessage }>({ run: async () => undefined });
const noopPersistEditDraftActor = createAsyncLogic<void, { messageId: string; draft: MyUIMessage }>({
  run: async () => undefined,
});
const noopPersistSelectionActor = createAsyncLogic<void, { toolChoice?: string | string[]; mode?: ChatMode }>({
  run: async () => undefined,
});
const noopClearMessageEditActor = createAsyncLogic<void, { messageId: string }>({ run: async () => undefined });

/** A pre-project composer that keeps no record; each owns its draft-stage attachment directory. */
export type ComposerSurface = Parameters<typeof composerRecordPaths.surfaceAttachments>[0];

/**
 * The composer-only draft keeps no record, but its attachments still need
 * bytes on disk: a project created from it promotes them from this surface's
 * own directory.
 */
function useSurfaceAttachments(surface: ComposerSurface): { directory: string; attachments: AttachmentStore } {
  const { recordFiles } = useFileManager();
  return useMemo(() => {
    const directory = composerRecordPaths.surfaceAttachments(surface);
    return { directory, attachments: createAttachmentStore(recordFiles, directory) };
  }, [recordFiles, surface]);
}

function useComposerDraftMachine(attachments: AttachmentStore) {
  return useMemo(() => {
    return draftMachine.provide({
      actors: {
        persistDraftActor: noopPersistDraftActor,
        persistEditDraftActor: noopPersistEditDraftActor,
        persistSelectionActor: noopPersistSelectionActor,
        clearMessageEditActor: noopClearMessageEditActor,
        storeAttachmentActor: storeAttachmentActorFor(attachments),
        resizeImageActor,
      },
    });
  }, [attachments]);
}

// Stable no-op so the `stop` callback identity does not change across
// composer-provider renders — consumers can safely include it in dep
// arrays without forcing rerenders.
const noopStop = (): void => undefined;
/* A subscription to no chat: the session provider before its chat is known. */
const noopUnsubscribe = (): void => undefined;

// ---------------------------------------------------------------------------
// Providers
// ---------------------------------------------------------------------------

/**
 * Composer-only provider. Populates the unified contract with cookie-backed
 * model/kernel resolvers, a throwaway draft actor, and no-session sentinel
 * values for `status`/`stop`/`contextUsage`/`session`.
 */
export function ChatComposerProvider({
  children,
  surface,
}: {
  readonly children: React.ReactNode;
  readonly surface: ComposerSurface;
}): React.JSX.Element {
  const { directory, attachments } = useSurfaceAttachments(surface);
  const draftActorRef = useActorRef(useComposerDraftMachine(attachments), { input: {}, inspect });

  useDraftImageErrorToast(draftActorRef);

  const execution = useCookieExecution();
  const model = useExecutionModel(execution);
  const kernel = useCookieKernel();
  const owner = useMemo(() => ({ attachments }), [attachments]);
  const consumeDraft = useConsumeDraft(draftActorRef, owner);

  const value = useMemo<ChatComposerContextValue>(
    () => ({
      draftActorRef,
      model,
      execution,
      kernel,
      status: 'ready',
      agentActivity: 'ready',
      stop: noopStop,
      resume: undefined,
      runElsewhere: undefined,
      contextUsage: undefined,
      session: undefined,
      canSelectExecution: false,
      attachmentSource: directory,
      consumeDraft,
    }),
    [draftActorRef, model, execution, kernel, directory, consumeDraft],
  );

  return <ChatComposerContext.Provider value={value}>{children}</ChatComposerContext.Provider>;
}

/**
 * Home-workspace provider for the durable pre-project composer.
 *
 * The composer is interactive from the first frame: the record is read by its
 * own machine, and `recordLoaded` hydrates whatever the user has not touched
 * yet (D7). There is no loading state to render.
 */
export function HomeNewProjectComposerProvider({
  children,
}: {
  readonly children: React.ReactNode;
}): React.JSX.Element {
  const { recordFiles } = useFileManager();
  const store = useMemo(() => createComposerRecordStore(recordFiles, composerRecordPaths.newProject), [recordFiles]);
  /* Declared before both actors: effect cleanups run in declaration order, so the debounced keystroke
   * reaches the record while the draft and the record are still running (R9). */
  const flushDraftOnUnmount = useRef<() => void>(undefined);
  useEffect(
    () => () => {
      flushDraftOnUnmount.current?.();
    },
    [],
  );
  const recordRef = useComposerRecord(store);
  useComposerRecordToasts(recordRef);
  const homeDraftMachine = useMemo(
    () => draftMachine.provide({ actors: { ...draftPersistenceFor(recordRef, store), resizeImageActor } }),
    [recordRef, store],
  );
  const draftActorRef = useActorRef(homeDraftMachine, { input: {}, inspect });
  useDraftImageErrorToast(draftActorRef);
  useEffect(() => {
    flushDraftOnUnmount.current = () => {
      draftActorRef.send({ type: 'flushNow' });
    };
  }, [draftActorRef]);
  useFlushOnClose(
    async () => {
      draftActorRef.send({ type: 'flushNow' });
      await waitUnlessGone(draftActorRef, (state) => state.matches({ inputSaving: 'idle' }));
      await flushRecord(recordRef);
    },
    { stage: 'producer' },
  );

  useEffect(() => {
    // R2: Home keeps the selectors it renders (tool choice, mode) as a chat record does.
    const subscription = recordRef.on('recordLoaded', ({ record }) => {
      draftActorRef.send({ type: 'hydrateDraft', ...draftHydrationOf(record) });
    });
    return () => {
      subscription.unsubscribe();
    };
  }, [draftActorRef, recordRef]);

  const execution = useHomeExecution(recordRef);
  const model = useExecutionModel(execution);
  const kernel = useCookieKernel();
  const owner = useMemo(() => ({ recordRef, attachments: store.attachments }), [recordRef, store]);
  const consumeDraft = useConsumeDraft(draftActorRef, owner);
  const value = useMemo<ChatComposerContextValue>(
    () => ({
      draftActorRef,
      model,
      execution,
      kernel,
      status: 'ready',
      agentActivity: 'ready',
      stop: noopStop,
      resume: undefined,
      runElsewhere: undefined,
      contextUsage: undefined,
      session: undefined,
      canSelectExecution: true,
      attachmentSource: undefined,
      consumeDraft,
      homeRecordRef: recordRef,
    }),
    [consumeDraft, draftActorRef, execution, kernel, model, recordRef],
  );
  return <ChatComposerContext.Provider value={value}>{children}</ChatComposerContext.Provider>;
}

/**
 * Session-backed provider. Acquires the live `ChatSession` for `chatId` in its
 * own project from the app-shell `ChatSessionStore`, then populates the unified
 * composer contract from chat-row + cookie sources.
 *
 * It stays at one place in the tree and takes a chat id that may be absent (STO-25 E2b). With no chat its children
 * render with no composer and no session in scope. Once they have rendered, they keep that mount through the chat's
 * arrival and its session's acquisition (one pass with no session in scope), so a chat landing after the panes
 * mounted remounts none of them. Children first rendered with a chat id wait for its session instead, as they did.
 * Same-project switches keep the previous session until the destination is prepared, inert, so consumers below it
 * can call {@link useActiveChatSession} freely once a session is in scope.
 */
export function ActiveChatProvider({
  children,
  chatId,
  projectId,
  sessionHosts,
  placeholder,
}: {
  readonly children: React.ReactNode;
  readonly chatId: string | undefined;
  readonly projectId: string;
  /** Rendered beside the children while a session is in scope: the chat's own hosts, which need its session. */
  readonly sessionHosts?: React.ReactNode;
  /** Shown in the children's place while given, before the children may render; it does not count as their render. */
  readonly placeholder?: React.ReactNode;
}): React.JSX.Element {
  const session = useChatSession(chatId, projectId);
  /* React's "information from previous renders" pattern: once the children have rendered, they stay. */
  const [hasShownChildren, setHasShownChildren] = useState(false);
  const isShowingChildren =
    placeholder === undefined && (hasShownChildren || session !== undefined || chatId === undefined);
  if (isShowingChildren && !hasShownChildren) {
    setHasShownChildren(true);
  }
  return (
    <ActiveChatSessionProvider session={session}>
      {session === undefined ? null : sessionHosts}
      <div className='contents' inert={session !== undefined && session.chatId !== chatId}>
        {placeholder ?? (isShowingChildren ? children : null)}
      </div>
    </ActiveChatSessionProvider>
  );
}

function ActiveChatSessionProvider({
  children,
  session,
}: {
  readonly children: React.ReactNode;
  readonly session: ChatSession | undefined;
}): React.JSX.Element {
  // Single global toast site for image-resize failures across the chat
  // surface. Mounted at the provider so the 12 image entry points never
  // need their own try/catch around the resize step. See
  // `useDraftImageErrorToast` JSDoc.
  useDraftImageErrorToast(session?.draftActorRef);
  useComposerRecordToasts(session?.composerRecordRef);
  const chatId = session?.chatId;
  /* Every read below is of this working copy's chat (project identity W8). */
  const chatKey = session?.key;
  const execution = useSessionExecution(session);
  const model = useExecutionModel(execution);
  const kernel = useSessionKernel(session);
  const status = useSessionStatus(chatKey);
  const agentActivity = useSessionAgentActivity(session);
  const stop = useSessionStop(chatKey);
  const resume = useSessionResume(session);
  const runElsewhere = useSessionRunElsewhere(chatKey);
  const contextUsage = useSessionContextUsage(chatKey);
  const consumeDraft = useConsumeDraft(session?.draftActorRef);

  const persistenceActorRef = session?.persistenceActorRef;
  const draftActorRef = session?.draftActorRef;
  const composerRecordRef = session?.composerRecordRef;
  const sessionValue = useMemo<ActiveChatSessionContextValue | undefined>(
    () =>
      chatId === undefined ||
      chatKey === undefined ||
      persistenceActorRef === undefined ||
      draftActorRef === undefined ||
      composerRecordRef === undefined
        ? undefined
        : { activeChatId: chatId, activeChatKey: chatKey, persistenceActorRef, draftActorRef, composerRecordRef },
    [chatId, chatKey, persistenceActorRef, draftActorRef, composerRecordRef],
  );

  const composerValue = useMemo<ChatComposerContextValue | undefined>(
    () =>
      sessionValue === undefined
        ? undefined
        : {
            draftActorRef: sessionValue.draftActorRef,
            model,
            execution,
            kernel,
            status,
            agentActivity,
            stop,
            resume,
            runElsewhere,
            contextUsage,
            session: sessionValue,
            canSelectExecution: true,
            attachmentSource: undefined,
            consumeDraft,
          },
    [
      model,
      execution,
      kernel,
      status,
      agentActivity,
      stop,
      resume,
      runElsewhere,
      contextUsage,
      sessionValue,
      consumeDraft,
    ],
  );

  return (
    <ChatComposerContext.Provider value={composerValue}>
      <ActiveChatSessionContext.Provider value={sessionValue}>
        <ShownCommentsProvider chatId={chatId}>
          <ViewerSurfacesProvider>{children}</ViewerSurfacesProvider>
        </ShownCommentsProvider>
      </ActiveChatSessionContext.Provider>
    </ChatComposerContext.Provider>
  );
}

// ---------------------------------------------------------------------------
// Consumer hooks
// ---------------------------------------------------------------------------

/**
 * Whether a chat's session is in scope here: the focused chat is known and its session is acquired. A consumer of the
 * session hooks (`useChatComposer`, `useActiveChatSession`, `useCadChatClient`, `useChatSelector`) gates on this, not
 * on the editor's `focusedChatId`: for one pass after the chat id arrives, the provider's children render with it set
 * and no session in scope (STO-25 E2b).
 *
 * @returns `true` under an `<ActiveChatProvider>` whose session is acquired.
 */
export function useChatSessionInScope(): boolean {
  return useContext(ActiveChatSessionContext) !== undefined;
}

/**
 * Read the unified composer contract. Works under either provider —
 * `model`/`kernel`/`status`/`stop`/`contextUsage`/`session` are populated by
 * the provider itself, so consumers never branch on provider identity.
 *
 * @throws when used outside both providers.
 */
export function useChatComposer(): ChatComposerContextValue {
  const context = useContext(ChatComposerContext);
  if (!context) {
    throw new Error('useChatComposer must be used within <ChatComposerProvider> or <ActiveChatProvider>');
  }
  return context;
}

/**
 * The unified composer contract, or `undefined` outside a composer provider: for a surface that offers a composer
 * feature only where a composer is mounted.
 */
export function useOptionalChatComposer(): ChatComposerContextValue | undefined {
  return useContext(ChatComposerContext);
}

/**
 * Read the strict session triple. Use for genuine session consumers
 * (`useCadChatClient`, `CaptureViewControl`) that need the `chat` /
 * `persistenceActorRef` directly. Composer consumers should call
 * {@link useChatComposer} instead — the unified context already exposes
 * `session` as a field for the rare opt-in.
 *
 * @throws when used outside `<ActiveChatProvider>`.
 */
export function useActiveChatSession(): ActiveChatSessionContextValue {
  const context = useContext(ActiveChatSessionContext);
  if (!context) {
    throw new Error('useActiveChatSession must be used within <ActiveChatProvider>');
  }
  return context;
}

// ---------------------------------------------------------------------------
// Strategy helpers — composer-only branch
// ---------------------------------------------------------------------------

/**
 * Cookie-only execution resolver for ephemeral composer surfaces. Those
 * surfaces do not offer execution selection, so the remembered model and
 * level on the browser host are the complete contract.
 */
function useCookieExecution(): ActiveChatExecution {
  const { defaultExecution, rememberExecution } = useModels();
  return useMemo(
    () => ({ execution: defaultExecution, setActiveExecution: rememberExecution }),
    [defaultExecution, rememberExecution],
  );
}

/**
 * Cookie-only kernel resolver. Same role as {@link useCookieExecution} for the
 * CAD kernel. The cookie boundary is already healed by `useKernel` itself,
 * so the resolved `kernel` is a definite `KernelConfiguration`.
 */
function useCookieKernel(): ActiveChatKernel {
  const {
    kernel: cookieKernel,
    setKernel: setCookieKernel,
    selectedKernel: kernel,
    preference,
    setPreference,
  } = useKernel();
  const setActiveKernel = useCallback(
    (next: KernelId) => {
      setCookieKernel(next);
    },
    [setCookieKernel],
  );
  return useMemo<ActiveChatKernel>(
    () => ({ kernelId: cookieKernel, kernel, setActiveKernel, preference, setActivePreference: setPreference }),
    [cookieKernel, kernel, setActiveKernel, preference, setPreference],
  );
}

// ---------------------------------------------------------------------------
// Strategy helpers — session-backed branch
// ---------------------------------------------------------------------------

/**
 * Session-backed model resolver. Prefers the Tau model in `Chat.activeExecution` from the
 * persistence machine; falls back to the cookie default. `setActiveModel`
 * dual-writes (cookie + chat row) so reload preserves the chat-local
 * value and future new chats inherit the most recent choice.
 *
 * Mirrors the contract of the previous `useActiveChatModel` hook (now
 * deleted) but is provider-internal: external consumers read
 * `useChatComposer().model` instead.
 */
function useExecutionModel(activeExecution: ActiveChatExecution): ActiveChatModel {
  const { selectedModelId, selectedModel, resolveModel } = useModels();
  const modelId = activeExecution.execution.kind === 'tau' ? activeExecution.execution.model : selectedModelId;
  const model = useMemo<ResolvedModel>(
    () => (modelId === selectedModelId ? selectedModel : resolveModel(modelId)),
    [modelId, selectedModel, selectedModelId, resolveModel],
  );
  const setActiveModel = useCallback(
    (next: string) => {
      activeExecution.setActiveExecution(withTauExecutionModel(activeExecution.execution, next));
    },
    [activeExecution],
  );
  /* The chosen level stays on the execution across model changes and is
   * clamped where it is read, so a detour through a model with fewer levels
   * does not lose it. */
  const chosenEffort = activeExecution.execution.kind === 'tau' ? activeExecution.execution.effort : undefined;
  const effort = effectiveEffort(model.model, chosenEffort);
  const setActiveEffort = useCallback(
    (next: ReasoningLevel) => {
      if (activeExecution.execution.kind === 'tau') {
        activeExecution.setActiveExecution({ ...activeExecution.execution, effort: next });
      }
    },
    [activeExecution],
  );
  return useMemo<ActiveChatModel>(
    () => ({ modelId, model, setActiveModel, effort, setActiveEffort }),
    [modelId, model, setActiveModel, effort, setActiveEffort],
  );
}

/**
 * Home execution: the user's choice this mount, else the record's as read,
 * else the cookie model. A late read never replaces a choice already made.
 * The record is this device's, so a loopback daemon another tab was handed
 * is dropped and the new chat runs here.
 */
function useHomeExecution(recordRef: ComposerRecordRef): ActiveChatExecution {
  const { defaultExecution, rememberExecution } = useModels();
  const stored = useSelector(recordRef, (snapshot) => snapshot.context.record?.execution);
  const [chosen, setChosen] = useState<CadAgentExecution>();
  const execution = usePlaceableExecution(chosen ?? stored ?? defaultExecution);
  const setActiveExecution = useCallback(
    (next: CadAgentExecution) => {
      setChosen(next);
      rememberExecution(next);
      recordRef.send({ type: 'patch', fields: { execution: next } });
    },
    [recordRef, rememberExecution],
  );
  return useMemo(() => ({ execution, setActiveExecution }), [execution, setActiveExecution]);
}

function useConsumeDraft(
  draftActorRef: ActorRefFrom<typeof draftMachine> | undefined,
  owner?: { readonly attachments: AttachmentStore; readonly recordRef?: ComposerRecordRef },
): () => Promise<void> {
  return useCallback(async () => {
    if (draftActorRef === undefined) {
      return;
    }
    draftActorRef.send({ type: 'clearDraft' });
    await waitUnlessGone(draftActorRef, (snapshot) => snapshot.matches({ inputSaving: 'idle' }));
    if (!owner) {
      return;
    }
    // The hand-off above only queued the patch; wait for the write itself so
    // the navigation that follows cannot strand it. A failed write keeps
    // retrying and is reported by the record's toasts.
    if (owner.recordRef) {
      await waitUnlessGone(owner.recordRef, (snapshot) => !snapshot.matches({ writes: 'persisting' }));
    }
    // Project creation has already copied the draft's bytes into the new chat;
    // keep only what the draft references now.
    try {
      await owner.attachments.retainOnly(draftActorRef.getSnapshot().context.draftAttachments.map(attachmentUrl));
    } catch (error) {
      // Ponytail: orphaned draft-stage bytes are reclaimed by the next consume.
      console.warn('Failed to release draft attachments:', error);
    }
  }, [draftActorRef, owner]);
}

/**
 * Session execution: the one this device runs the chat on — the chat record's intent with this device's placement
 * for it — else the device default. A choice goes whole to the device default and to the session, whose persistence
 * splits it: the portable execution to `chat.json`, a device-relative placement to this device's placements record
 * (XD2). A placement this tab cannot reach is held, and the chat runs locally.
 */
function useSessionExecution(session: ChatSession | undefined): ActiveChatExecution {
  const persistenceActorRef = session?.persistenceActorRef;
  const persisted = useSelector(persistenceActorRef, (state) => state?.context.activeExecution);
  const heldPlacement = useSelector(persistenceActorRef, (state) => state?.context.heldPlacement);
  const { defaultExecution, rememberExecution } = useModels();
  const execution = persisted ?? defaultExecution;
  const setActiveExecution = useCallback(
    (next: CadAgentExecution) => {
      rememberExecution(next);
      persistenceActorRef?.send({ type: 'setActiveExecution', execution: next });
    },
    [persistenceActorRef, rememberExecution],
  );
  return useMemo(
    () => ({ execution, setActiveExecution, heldPlacement }),
    [execution, setActiveExecution, heldPlacement],
  );
}

/**
 * Session-backed kernel resolver. Same shape as {@link useSessionModel}.
 * The chat-row id is re-validated via {@link isKernelId} so a stale id
 * (e.g. a kernel that was retired from `kernelConfigurations` after the
 * row was persisted) heals to the cookie default instead of resurrecting
 * into the UI. A known kernel this runtime cannot execute also runs the
 * cookie default, but stays on the chat row and is named as
 * `unavailableKernel`, so the composer can say which kernel runs and why
 * (cross-device chat handoff, XD5).
 */
function useSessionKernel(session: ChatSession | undefined): ActiveChatKernel {
  const persistenceActorRef = session?.persistenceActorRef;
  const chatKey = session?.key;
  const chatActiveKernel = useSelector(persistenceActorRef, (state) => state?.context.activeKernel);
  const storedPreference = useSelector(persistenceActorRef, (state) => state?.context.kernelPreference);
  const { kernel: cookieKernel } = useKernel();
  const owner = useProjectKernelOwner();
  const store = useChatSessionStore();
  /* The row's preference decides, under the legacy-row rule; Auto runs the owner when there is one. */
  const preference: KernelPreference = chatKernelPreference({
    stored: storedPreference,
    legacyKernel: chatActiveKernel,
    ownerKernel: owner?.kernel,
  });
  const chosenKernel = preference === 'auto' ? owner?.kernel : preference;
  const sessionKernel = chosenKernel !== undefined && isKernelAvailable(chosenKernel) ? chosenKernel : undefined;
  const kernelId: KernelId = sessionKernel ?? cookieKernel;
  const kernel = resolveKernel(kernelId);
  const unavailableKernelId = sessionKernel === undefined ? chosenKernel : undefined;
  const ownerKernel = owner?.kernel;
  const setActiveKernel = useCallback(
    (next: KernelId) => {
      persistenceActorRef?.send({ type: 'setActiveKernel', kernel: next });
      persistenceActorRef?.send({ type: 'setKernelPreference', preference: next });
    },
    [persistenceActorRef],
  );
  const setActivePreference = useCallback(
    (next: KernelPreference) => {
      if (next === 'auto') {
        persistenceActorRef?.send({ type: 'setKernelPreference', preference: 'auto' });
        return;
      }
      /* Override after Auto (blueprint D10): which kernel Auto had bound, which one the person picked. */
      if (preference === 'auto') {
        const runs = chatKey === undefined ? undefined : store.getProjection(chatKey)?.ledger.runs;
        reportKernelOverride({
          resolved: ownerKernel,
          manual: next,
          turnsSince: runs === undefined ? 0 : Object.keys(runs).length,
          /* The page's resolved consent under the one rule (AR-W6-02); no page composition reads as `unknown`. */
          consent: pageTelemetry()?.consent() ?? 'unknown',
        });
      }
      setActiveKernel(next);
    },
    [persistenceActorRef, chatKey, setActiveKernel, preference, ownerKernel, store],
  );
  return useMemo<ActiveChatKernel>(
    () => ({
      kernelId,
      kernel,
      setActiveKernel,
      preference,
      setActivePreference,
      ...(unavailableKernelId === undefined ? {} : { unavailableKernel: resolveKernel(unavailableKernelId) }),
      ...(ownerKernel === undefined ? {} : { owner: ownerKernel }),
    }),
    [kernelId, kernel, setActiveKernel, preference, setActivePreference, unavailableKernelId, ownerKernel],
  );
}

/**
 * One visible status for both composer controls: the run phase, else the command in flight (T3). Returns `'ready'`
 * while the session is mounting (and under the composer-only provider).
 */
function useSessionStatus(chatKey: ChatKey | undefined): ChatStatus {
  const store = useChatSessionStore();
  const subscribe = useCallback(
    (listener: () => void) => {
      if (chatKey === undefined) {
        return noopUnsubscribe;
      }
      const unsubscribeChat = store.subscribeChat(chatKey.chatId, listener);
      const unsubscribeProjection = store.subscribeProjection(chatKey.chatId, listener);
      return () => {
        unsubscribeChat();
        unsubscribeProjection();
      };
    },
    [chatKey, store],
  );
  const snapshot = useCallback(
    (): ChatStatus => (chatKey === undefined ? 'ready' : store.getChatStatus(chatKey)),
    [chatKey, store],
  );
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

/**
 * What the composer reads of the chat's agent (turn reduction TD4): the log's current run and its open approvals, from
 * the log as last read, and the page's own turn. `approval` while a live run waits on an approval; `working` while the
 * page's turn awaits its run, or the log's run is admitted, or running with no approval open. A paused run waits for
 * the person, so the composer is theirs.
 */
const sessionRunActivityOf = (facts: ChatPageFacts | undefined): 'approval' | 'working' | 'ready' => {
  const { projection } = facts ?? {};
  const run = projection === undefined ? undefined : selectCurrentRun(projection);
  const approvals = projection === undefined ? 0 : Object.keys(selectOpenInterrupts(projection)).length;
  const live = run?.lifecycle === 'admitted' || run?.lifecycle === 'running' || run?.lifecycle === 'paused';
  if (live && approvals > 0) {
    return 'approval';
  }
  return facts?.awaiting === true || run?.lifecycle === 'admitted' || run?.lifecycle === 'running'
    ? 'working'
    : 'ready';
};

/**
 * What the chat's agent is doing, as the composer names it: the chat's log and the page's own turn (PV-S7, D12, TD4),
 * and the request's stop. No transcript scan and no SDK status.
 */
function useSessionAgentActivity(session: ChatSession | undefined): ChatAgentActivity {
  const chatKey = session?.key;
  const store = useChatSessionStore();
  /* The machine's admission, the store's own turn and Stop facts, and the log each wake it (TD4's wakes). */
  const subscribeRun = useCallback(
    (listener: () => void) => {
      if (session === undefined) {
        return noopUnsubscribe;
      }
      const machine = session.stateActorRef.subscribe(listener);
      const unsubscribeChat = store.subscribeChat(session.chatId, listener);
      const unsubscribeProjection = store.subscribeProjection(session.chatId, listener);
      return () => {
        machine.unsubscribe();
        unsubscribeChat();
        unsubscribeProjection();
      };
    },
    [session, store],
  );
  const readRun = useCallback(
    () => (chatKey === undefined ? 'ready' : sessionRunActivityOf(store.getChatPageFacts(chatKey))),
    [chatKey, store],
  );
  const runActivity = useSyncExternalStore(subscribeRun, readRun, readRun);
  const approvalRequired = runActivity === 'approval';
  const working = runActivity === 'working';
  const subscribeStop = useCallback(
    (listener: () => void) => (chatKey === undefined ? noopUnsubscribe : store.subscribeChat(chatKey.chatId, listener)),
    [chatKey, store],
  );
  const readStop = useCallback(() => chatKey !== undefined && store.isStopping(chatKey), [chatKey, store]);
  const stopping = useSyncExternalStore(subscribeStop, readStop, readStop);
  /* A send leaving for its own turn is work the person can stop before the machine has admitted it. */
  const readSending = useCallback(
    () => chatKey !== undefined && store.departingSendOf(chatKey) !== undefined,
    [chatKey, store],
  );
  const sending = useSyncExternalStore(subscribeStop, readSending, readSending);
  if (approvalRequired) {
    return 'approval-required';
  }
  if (stopping) {
    return 'stopping';
  }
  return working || sending ? 'working' : 'ready';
}

/**
 * Stable `stop()` callback for the active session's projected host run.
 */
function useSessionStop(chatKey: ChatKey | undefined): (origin: StopOrigin) => void {
  const store = useChatSessionStore();
  return useCallback(
    (origin: StopOrigin) => {
      if (chatKey !== undefined) {
        store.stopRun(chatKey, origin);
      }
    },
    [chatKey, store],
  );
}

/** Offer Resume only for a settled, resumable host failure. */
function useSessionResume(session: ChatSession | undefined): (() => void) | undefined {
  const store = useChatSessionStore();
  const chatKey = session?.key;
  const subscribe = useCallback(
    (listener: () => void) =>
      chatKey === undefined ? noopUnsubscribe : store.subscribeProjection(chatKey.chatId, listener),
    [chatKey, store],
  );
  const snapshot = useCallback(
    () => (chatKey === undefined ? undefined : store.getProjection(chatKey)),
    [chatKey, store],
  );
  const projection = useSyncExternalStore(subscribe, snapshot, snapshot);
  const turn = useSelector(session?.stateActorRef, (state) =>
    state === undefined ? undefined : selectChatTurn(state),
  );
  const persistence = useSelector(session?.persistenceActorRef, (state) => state);
  const canResume = (current = projection): boolean => {
    const run = current !== undefined && selectCaughtUp(current) ? selectCurrentRun(current) : undefined;
    return (
      chatKey !== undefined &&
      persistence !== undefined &&
      isResumableRun(run) &&
      turn === undefined &&
      persistence.matches({ requestLifecycle: 'idle', chatLoading: 'idle' }) &&
      !persistence.context.isLoadingChat &&
      store.getChatStatus(chatKey) === 'ready'
    );
  };
  const resume = useCallback(() => {
    if (session === undefined) {
      return;
    }
    const { key } = session;
    const current = store.getProjection(key);
    const run = current !== undefined && selectCaughtUp(current) ? selectCurrentRun(current) : undefined;
    if (
      !isResumableRun(run) ||
      selectChatTurn(session.stateActorRef.getSnapshot()) !== undefined ||
      !session.persistenceActorRef.getSnapshot().matches({ requestLifecycle: 'idle', chatLoading: 'idle' })
    ) {
      return;
    }
    void store.touchChatRecency(key, Date.now());
    void store.requestTurn(key, { kind: 'continue' });
  }, [session, store]);
  return canResume() ? resume : undefined;
}

/**
 * The run another device holds this chat with, kept current (XD3), by `subscribeRunElsewhere`'s clock.
 */
function useSessionRunElsewhere(chatKey: ChatKey | undefined): ForeignRun | undefined {
  const store = useChatSessionStore();
  const subscribe = useCallback(
    (listener: () => void) =>
      chatKey === undefined ? noopUnsubscribe : subscribeRunElsewhere(store, chatKey, listener),
    [chatKey, store],
  );
  /* Stable for one held run: the selector returns the run object the projection holds. */
  const snapshot = useCallback(() => {
    const projection = chatKey === undefined ? undefined : store.getProjection(chatKey);
    return projection === undefined ? undefined : selectRunElsewhere(projection, Date.now());
  }, [chatKey, store]);
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

/**
 * The automatic resume the active chat's machine is waiting out (audit R5), for its failure card to show: the store
 * offers it and the machine holds the wait, so the card only presents it.
 *
 * @returns The wait in hand, or `undefined`.
 * @public
 */
export function useChatAutoResume(): AutoResumePlan | undefined {
  const { activeChatKey } = useActiveChatSession();
  const store = useChatSessionStore();
  const subscribe = useCallback(
    (listener: () => void) => {
      const subscription = store.get(activeChatKey)?.stateActorRef.subscribe(listener);
      return () => {
        subscription?.unsubscribe();
      };
    },
    [activeChatKey, store],
  );
  const snapshot = useCallback(() => {
    const state = store.get(activeChatKey)?.stateActorRef.getSnapshot();
    // The plan is read only inside the region that holds it (MC-R26's intent, without per-state context).
    return state === undefined || state.matches({ autoResume: 'idle' }) ? undefined : state.context.autoResume;
  }, [activeChatKey, store]);
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

/**
 * Most-recent `data-context-usage` part across the chat's messages, or
 * `undefined` when no usage data has streamed yet. The reverse scan keeps
 * the lookup O(latest-message-parts) for the common case where the
 * indicator updates after each assistant turn.
 */
function useSessionContextUsage(chatKey: ChatKey | undefined): ContextUsageData | undefined {
  return useChatSessionSnapshot(chatKey, (s) => {
    if (!s) {
      return undefined;
    }
    const { messages } = s;
    for (let i = messages.length - 1; i >= 0; i--) {
      const message = messages[i]!;
      for (let j = message.parts.length - 1; j >= 0; j--) {
        const part = message.parts[j]!;
        if (part.type === 'data-context-usage') {
          return part.data;
        }
      }
    }
    return undefined;
  });
}
