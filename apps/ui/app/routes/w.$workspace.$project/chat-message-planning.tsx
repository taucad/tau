import { messageRole } from '@taucad/chat/constants';
import {
  ChatActivityAnnouncement,
  ChatActivityElapsed,
  ChatActivityLabel,
  ChatActivityLeading,
  ChatActivityStatus,
} from '#components/chat/chat-activity-status.js';
import { useChatContext, useChatSelector } from '#hooks/use-chat.js';
import { useProject } from '#hooks/use-project.js';
import { useChatSidebarStatus } from '#hooks/use-sidebar-status.js';
import { selectChatActivityCue } from '@taucad/chat-ui/utils/chat-activity-cue';
import type { ChatActivityCue } from '@taucad/chat-ui/utils/chat-activity-cue';

/** The turn's live activity and when its request was sent. */
export type ChatActivity = Readonly<{
  cue: ChatActivityCue | undefined;
  /** The latest request's submission time, epoch milliseconds: the live line's time counts from it. */
  startedAt: number | undefined;
}>;

/**
 * The active chat's current activity: the one fact the transcript's live line words, wherever that line is drawn.
 *
 * @returns The cue, or `undefined` once the turn has settled, and when the request was sent.
 */
export function useChatActivity(): ChatActivity {
  const { projectId } = useProject();
  const { activeChatId } = useChatContext();
  const run = useChatSidebarStatus(projectId, activeChatId);
  const chatStatus = useChatSelector((state) => state.status);
  const trailing = useChatSelector((state) => state.messages.at(-1));
  const request = useChatSelector((state) => state.messages.findLast((message) => message.role === messageRole.user));
  const sending = useChatSelector((state) => state.departingMessageId !== undefined);
  const queued = useChatSelector((state) => state.hostWait);
  const cue = selectChatActivityCue({
    runState: run?.state,
    chatStatus,
    parts: trailing?.role === messageRole.assistant ? trailing.parts : undefined,
    sending,
    ...(queued === undefined ? {} : { queued }),
  });
  return { cue, startedAt: request?.metadata?.createdAt };
}

/**
 * The latest turn's live line while no streaming answer draws it: the request is leaving or queued, the host is
 * reconnecting, or the run is live without a streaming assistant message. Once the answer streams, its own message
 * draws the line at its tail (`AssistantParts`), so the transcript always ends on exactly one live line.
 */
export function ChatMessagePlanning({ className }: { readonly className?: string }): React.JSX.Element | undefined {
  const { cue, startedAt } = useChatActivity();
  const isAnswerStreaming = useChatSelector(
    (state) => state.status === 'streaming' && state.messages.at(-1)?.role === messageRole.assistant,
  );
  return cue && !isAnswerStreaming ? (
    <ChatActivityStatus cue={cue} startedAt={startedAt} className={className} />
  ) : undefined;
}

/**
 * A streaming answer's live line when nothing at its tail can hold it: a task card, a resting checkpoint or nothing
 * visible ends it. While its words stream there is no cue, so no line: the words themselves say the turn is writing.
 *
 * @returns The line, or nothing while the answer streams or once the turn has settled.
 */
export function ChatMessageLiveLine(): React.JSX.Element | undefined {
  const { cue, startedAt } = useChatActivity();
  return cue ? <ChatActivityStatus cue={cue} startedAt={startedAt} /> : undefined;
}

/*
 * The live slots of an activity line that is the turn's live line. Each reads the turn's activity itself, so the line
 * that holds them keeps the same props (and a memoized group does not render) as the activity changes, and each falls
 * back to the settled line once the turn ends.
 */

/** The live line's spinner, or pause glyph while the turn waits on someone. */
export function LiveActivityLeading(): React.JSX.Element | undefined {
  const { cue } = useChatActivity();
  return cue ? <ChatActivityLeading kind={cue.kind} /> : undefined;
}

/**
 * The live line's present-tense words.
 *
 * @param properties - What the line says once the turn has settled: its past-tense summary.
 * @returns The words.
 */
export function LiveActivityLabel({ fallback }: { readonly fallback: React.ReactNode }): React.ReactNode {
  const { cue } = useChatActivity();
  return cue ? <ChatActivityLabel cue={cue} isStatus={false} /> : fallback;
}

/** The live line's announcement, beside its button: the activity as it changes, for assistive technology. */
export function LiveActivityAnnouncement(): React.JSX.Element | undefined {
  const { cue } = useChatActivity();
  return cue ? <ChatActivityAnnouncement cue={cue} /> : undefined;
}

/** The live line's elapsed time since the request was sent. */
export function LiveActivityMeta(): React.JSX.Element | undefined {
  const { cue, startedAt } = useChatActivity();
  return cue && startedAt !== undefined && Number.isFinite(startedAt) ? (
    <ChatActivityElapsed key={startedAt} startedAt={startedAt} isInButton />
  ) : undefined;
}
