import type { MyUIMessage } from '@taucad/chat';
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
import { selectLiveLine } from '@taucad/chat-ui/utils/chat-live-line';
import { selectMessageShows } from '#routes/w.$workspace.$project/chat-message-shows.js';
import { chatBlockStackClassName } from '@taucad/chat-ui/components/chat-block-stack';
import { useIsMobile } from '@taucad/ui/hooks/use-mobile';
import { cn } from '@taucad/ui/utils/cn';
import type { ChatActivityCue } from '@taucad/chat-ui/utils/chat-activity-cue';
import type { LiveLinePlacement } from '@taucad/chat-ui/utils/chat-live-line';

/** The turn's live line, where it is drawn, and when its request was sent. */
export type ChatActivity = Readonly<{
  cue: ChatActivityCue | undefined;
  /** Where the line is drawn: the one decision every renderer of the line reads (`selectLiveLine`). */
  placement: LiveLinePlacement;
  /** The latest request's submission time, epoch milliseconds: the live line's time counts from it. */
  startedAt: number | undefined;
  /** The latest message is an answer that draws its surface, so a standalone line continues that surface. */
  isAnswerDrawn: boolean;
}>;

/**
 * The active chat's live line: what it says and where it is drawn, wherever that line is drawn. Every renderer of the
 * line reads this one answer, so they cannot disagree about whether the line exists.
 *
 * @returns The cue (`undefined` once the turn has settled), its placement, and when the request was sent.
 */
export function useChatActivity(): ChatActivity {
  const { routeKey } = useProject();
  const { activeChatId } = useChatContext();
  const run = useChatSidebarStatus(routeKey, activeChatId);
  const chatStatus = useChatSelector((state) => state.status);
  const trailing = useChatSelector((state) => state.messages.at(-1));
  /* The answer as the transcript displays it: placement groups the parts its renderer groups. */
  const displayed = useChatSelector((state) => {
    const lastId = state.messageOrder.at(-1);
    return lastId === undefined ? undefined : state.messagesById.get(lastId);
  });
  const promotedPart = useChatSelector((state) => state.latestTaskList?.part);
  const request = useChatSelector((state) => state.messages.findLast((message) => message.role === messageRole.user));
  const sending = useChatSelector((state) => state.departingMessageId !== undefined);
  const queued = useChatSelector((state) => state.hostWait);
  const isMobile = useIsMobile();
  const isAnswerDrawn = useChatSelector((state) => {
    const lastId = state.messageOrder.at(-1);
    return (
      lastId !== undefined &&
      state.messagesById.get(lastId)?.role === messageRole.assistant &&
      selectMessageShows(state, lastId, isMobile) !== 'nothing'
    );
  });
  const { cue, placement } = selectLiveLine({
    runState: run?.state,
    chatStatus,
    parts: trailing?.role === messageRole.assistant ? trailing.parts : undefined,
    sending,
    ...(queued === undefined ? {} : { queued }),
    ...(displayed?.role === messageRole.assistant ? { answer: displayed } : {}),
    ...(promotedPart === undefined ? {} : { promotedPart }),
  });
  return { cue, placement, startedAt: request?.metadata?.createdAt, isAnswerDrawn };
}

/**
 * The latest turn's standalone live line: the only component that draws it. It stands at the turn's end whenever the
 * line is not merged into the streaming answer's trailing thought or tool row, so a message that draws nothing (only
 * `step-start` or an empty thought yet, a phone's hidden task list) never takes the line with it.
 *
 * It stands where the row that takes it over will stand, so the handoff moves nothing: in the answer's column (`mx-4`)
 * and on the answer surface's 4 px of padding below it. Before the answer draws, it also takes the padding above, as
 * the first block of the surface that answer will draw; after, that surface's own padding stands above it, and its last
 * block and the line are the stack's 8 px apart.
 */
export function ChatMessagePlanning(): React.JSX.Element | undefined {
  const { cue, placement, startedAt, isAnswerDrawn } = useChatActivity();
  return cue && placement.at === 'tail' ? (
    <div data-slot='chat-live-tail' className={cn('mx-4', chatBlockStackClassName, isAnswerDrawn ? 'pb-1' : 'py-1')}>
      <ChatActivityStatus cue={cue} startedAt={startedAt} />
    </div>
  ) : undefined;
}

/**
 * The live line of a message that failed to render while the line was merged into one of its rows: the failure took
 * that row with it, so the line stands beneath the failed step instead.
 */
export function ChatMessageFailedLiveLine({
  messageId,
}: {
  readonly messageId: MyUIMessage['id'];
}): React.JSX.Element | undefined {
  const { cue, placement, startedAt } = useChatActivity();
  return cue && placement.at === 'group' && placement.messageId === messageId ? (
    <ChatActivityStatus cue={cue} startedAt={startedAt} />
  ) : undefined;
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
