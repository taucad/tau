import type { MessageId } from '@taucad/project-core/chat-history-id';
import type { CadReference } from '@taucad/chat/references';
import { loadCode } from '@taucad/ui-core/lib/code-loading';
import { emptyAnnotations } from '@taucad/chat/annotations';
import type { MessageAnnotations } from '@taucad/chat/annotations';
import type { AnnotatedSend } from '#components/comments/prepare-annotated-send.js';
import { useCallback, useEffect, useRef } from 'react';
import type { ChatStatus } from 'ai';
import type { CadAgentConfig, MyUIMessage } from '@taucad/chat';
import { toast } from 'sonner';
import { useCadAgentConfig } from '#hooks/use-cad-agent-config.js';
import { useChatActions, useChatSelector } from '#hooks/use-chat.js';
import { useActiveChatSession } from '#hooks/active-chat-provider.js';
import { useChatSessionStore } from '#hooks/chat-session-store-provider.js';
import { useCookie } from '#hooks/use-cookie.js';
import { cookieName } from '@taucad/ui-core/constants/cookie.constants';
import { attachmentSendBlockReason, buildUserMessage } from '#utils/chat.utils.js';
import type { StoredAttachmentRef } from '@taucad/chat-ui/utils/attachment.utils';
import type { RefusedGesture } from '#utils/run-auto-resume-plan.js';
import { useModels } from '#hooks/use-models.js';
import { useTurnAdmission } from '#chat-clients/_internal/use-turn-admission.js';
import type { InterruptId } from '@taucad/agent-host/wire';

/**
 * Input payload for {@link CadChatClient.submit}. Mirrors the surface the
 * `ChatTextarea`'s `onSubmit` hands the client — a string `text` plus the
 * draft's stored attachments. `ChatTurnHost` composes the durable host command
 * from the selected agent and its current project context.
 *
 * @public
 */
export type CadChatSubmitInput = {
  readonly text: string;
  /** The draft's attachments, stored beside its record; the client promotes them before sending (D18). */
  readonly attachments?: readonly StoredAttachmentRef[];
  /** The composer chips' structured geometry references (blueprint D6). */
  readonly references?: readonly CadReference[];
  /** The draft's comments and annotated pictures; images with pins or marks are flattened before sending. */
  readonly annotations?: MessageAnnotations;
  /** Aborts the send until the chat has taken it: nothing is queued once it has aborted. */
  readonly signal?: AbortSignal;
  /**
   * Sent with the send-now chord: during a turn it stops the turn and is sent now even while Queue follow-ups is on.
   * With Queue follow-ups off every send made during a turn does this.
   */
  readonly sendNow?: boolean;
};

/**
 * Public surface of the CAD chat client. UI assembly sites express gestures
 * through these verbs, never a raw SDK request or hand-built host command.
 *
 * `ChatSessionStore` turns each gesture into one command id; its run reaches
 * the transcript through the log's projection. The persistence machine retains only chat record/error/composer state;
 * the host log owns run lifecycle, transcript and settlement.
 *
 * @public
 */
export type CadChatClient = {
  /**
   * Send a fresh user message through the chat's admission and command path.
   *
   * Settles once the message is handed to the chat or the dispatch failed, so
   * the composer can stay busy through attachment copy and workspace admission
   * (chat activity indicator closeout R8). It never rejects; failures surface
   * on the chat's error banner or a toast.
   */
  submit: (input: CadChatSubmitInput) => Promise<void>;
  /**
   * Replace the targeted user message's text/image parts and regenerate the
   * assistant turn from there. Admission uses the live agent config, never
   * historical user-message metadata (which is retained for display).
   */
  edit: (messageId: MessageId, input: CadChatSubmitInput) => void;
  /**
   * Approve or deny a durable external-tool interrupt and resume it with the current agent config.
   *
   * `optionId` is the exact choice a request that offered a list was answered
   * with; without it the host re-derives one from `approved`, which substitutes
   * its guess for the human's decision (V6).
   */
  respondToToolApproval: (
    approvalId: InterruptId,
    approved: boolean,
    decision?: { readonly reason?: string | undefined; readonly optionId?: string | undefined },
  ) => Promise<void>;
  /**
   * Hand the running Tau turn a message it reads before its next step; otherwise send it as a new message.
   *
   * A send during an external agent's live turn queues behind that turn.
   */
  steerOrSubmit: (text: string) => Promise<void>;
  /** The displayed transcript: the fold of the chat's log, with the accepted gesture (T2). */
  messages: readonly MyUIMessage[];
  /** The run phase, else the command in flight (T3). A run's failure is its log's, read from the chat's error. */
  status: ChatStatus;
  /**
   * Snapshot of the agent config the next turn's admission will use.
   */
  agent: CadAgentConfig;
};

/** Stable, so a retried send replaces its toast instead of stacking another. */
const promotionToastId = 'chat-attachment-promotion';

/** What a message without annotations is sent with: its attachments as they are. */
const plainSend = (input: CadChatSubmitInput): AnnotatedSend => ({
  attachments: input.attachments ?? [],
  annotations: undefined,
  originals: [],
});

/**
 * Profile-scoped chat client for the CAD agent.
 *
 * Composes:
 * - {@link useCadAgentConfig} — the assembler hook that builds the per-turn
 *   `agent` payload from the current UI producer hooks.
 * - {@link useChatSelector} — the chat's transcript and status, read from the
 *   chat-session store's fold of the host log.
 * - {@link useChatActions} — the gesture entry point into the session store.
 *
 * Exposes profile-aware verbs (`submit`, `edit`). Verb identities are
 * stable across renders as long as the underlying actions and agent identity
 * don't change.
 *
 * @public
 */
export const useCadChatClient = (): CadChatClient => {
  const actions = useChatActions();
  const agent = useCadAgentConfig();
  const status = useChatSelector((state) => state.status);
  // The CAD chat client is session-required by construction (it composes
  // `useChatActions`), so `activeChatId` is a
  // guaranteed `string` from the strict session context — no optional
  // branching needed.
  const { activeChatId } = useActiveChatSession();
  const store = useChatSessionStore();
  const [isQueueingFollowUps] = useCookie(cookieName.chatQueueFollowUps, false);
  const { resolveModel } = useModels();
  /* This hook is a *view*: it composes gestures and reads the live chat. The
   * chat's agent-host binding and its admission belong to `ChatTurnHost`, which
   * is mounted once — owning either here made every transcript message a writer
   * of a fact the chat can only have one of. */
  const { surfaceDispatchFailure } = useTurnAdmission(agent.execution);
  // Always the current resolver: a dispatch composed before `GET /v1/models`
  // answers must read the catalog row that arrives *while* it waits, not the
  // unresolved one its render closed over.
  const resolveModelRef = useRef(resolveModel);
  useEffect(() => {
    resolveModelRef.current = resolveModel;
  }, [resolveModel]);
  const messages = useChatSelector((state) => state.messages);

  /**
   * Refuse a draft the turn's model cannot read (D20), and copy the rest into
   * the chat's directory before anything is admitted (D18). Admission first
   * would leave a claim admitted for a turn that never sends. A failed copy
   * leaves the draft as it is and sends nothing.
   */
  const withAttachments = useCallback(
    async (
      gesture: Extract<RefusedGesture, 'send' | 'edit'>,
      attachments: readonly StoredAttachmentRef[],
      send: () => void | Promise<void>,
    ): Promise<void> => {
      if (agent.execution.kind === 'tau' && attachments.length > 0) {
        const resolved = resolveModelRef.current(agent.execution.model);
        const blocked = attachmentSendBlockReason(attachments, {
          name: resolved.name,
          support: resolved.model?.support,
        });
        if (blocked !== undefined) {
          surfaceDispatchFailure(new Error(blocked), gesture);
          return;
        }
      }
      if (attachments.length > 0) {
        try {
          await store.promoteDraftAttachments(activeChatId, attachments);
        } catch (error) {
          console.error('[useCadChatClient] attachment promotion failed', error);
          toast.error("Your attachments couldn't be saved to this chat, so the message wasn't sent.", {
            id: promotionToastId,
          });
          return;
        }
      }
      try {
        await send();
      } catch (error) {
        toast.error(error instanceof Error ? error.message : 'Your message could not be saved. Please try again.', {
          id: promotionToastId,
        });
      }
    },
    [activeChatId, agent.execution, store, surfaceDispatchFailure],
  );

  /**
   * What a message is sent with: its commented images flattened into new attachments, their originals kept beside
   * them.
   *
   * @returns `undefined` when the images could not be drawn; the person was told and nothing is sent.
   */
  const prepareSend = useCallback(
    async (input: CadChatSubmitInput): Promise<AnnotatedSend | undefined> => {
      const plain = plainSend(input);
      if (input.annotations === undefined) {
        return plain;
      }
      try {
        // Loaded when a message first carries comments, so the composer's first paint does not pay for the painter.
        const { sendAnnotated } = await loadCode(async () => import('#components/comments/annotated-send.js'));
        return await sendAnnotated({
          attachments: plain.attachments,
          annotations: input.annotations,
          store: store.draftAttachmentBytes(activeChatId),
        });
      } catch (error) {
        console.error('[useCadChatClient] annotated images could not be prepared', error);
        toast.error("Your comments couldn't be drawn on their images, so the message wasn't sent.", {
          id: promotionToastId,
        });
        return undefined;
      }
    },
    [activeChatId, store],
  );

  const submit = useCallback(
    async (input: CadChatSubmitInput): Promise<void> => {
      const queueIntent = store.captureMessageQueueIntent(activeChatId, {
        interrupt: input.sendNow === true || !isQueueingFollowUps,
      });
      // A message without annotations takes no step, and no tick, before it is sent.
      const send = input.annotations === undefined ? plainSend(input) : await prepareSend(input);
      if (send === undefined || input.signal?.aborted === true) {
        return;
      }
      const attachments = input.attachments === undefined ? undefined : send.attachments;
      const userMessage = buildUserMessage({
        text: input.text,
        ...(attachments === undefined ? {} : { attachments }),
        ...(input.references === undefined ? {} : { references: input.references }),
        ...(send.annotations === undefined ? {} : { annotations: send.annotations }),
      });
      // The untouched originals are kept with the chat beside what is sent, so an edit can start from them again.
      await withAttachments('send', [...send.attachments, ...send.originals], async () =>
        actions.sendMessage(userMessage, {
          execution: agent.execution,
          queueIntent,
          ...(attachments === undefined ? {} : { attachments }),
          ...(input.signal === undefined ? {} : { signal: input.signal }),
        }),
      );
    },
    [actions, activeChatId, agent.execution, isQueueingFollowUps, prepareSend, store, withAttachments],
  );

  const edit = useCallback(
    (messageId: MessageId, input: CadChatSubmitInput) => {
      // async-iife: bootstrap — the edit composer closes at once; failures surface on the banner or a toast.
      void (async () => {
        const send = input.annotations === undefined ? plainSend(input) : await prepareSend(input);
        if (send === undefined) {
          return;
        }
        // The originals stay with the chat beside the edited message, as a send's do.
        await withAttachments('edit', [...send.attachments, ...send.originals], () => {
          actions.editMessage(messageId, input.text, {
            ...(input.attachments === undefined ? {} : { attachments: send.attachments }),
            ...(input.references === undefined ? {} : { references: input.references }),
            // An edit that names its comments replaces the message's, so an empty record clears them.
            ...(input.annotations === undefined ? {} : { annotations: send.annotations ?? emptyAnnotations }),
          });
        });
      })();
    },
    [actions, prepareSend, withAttachments],
  );

  const respondToToolApproval = useCallback(
    async (
      approvalId: InterruptId,
      approved: boolean,
      decision?: { readonly reason?: string | undefined; readonly optionId?: string | undefined },
    ): Promise<void> => {
      const { reason, optionId } = decision ?? {};
      await store.respondToProjectedApproval(activeChatId, approvalId, { approved, reason, optionId });
    },
    [activeChatId, store],
  );

  const steerOrSubmit = useCallback(
    async (text: string): Promise<void> => {
      if (!(await store.steerProjectedRun(activeChatId, text))) {
        await submit({ text });
      }
    },
    [activeChatId, store, submit],
  );

  return {
    submit,
    edit,
    respondToToolApproval,
    steerOrSubmit,
    messages,
    status,
    agent,
  };
};
