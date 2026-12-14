import type { MyMessagePart, MyUIMessage } from '@taucad/chat';
import { groupAssistantParts } from '#utils/assistant-message-activity.js';
import { selectChatActivityCue } from '#utils/chat-activity-cue.js';
import type { ChatActivityCue, ChatActivityFacts } from '#utils/chat-activity-cue.js';

/**
 * Where the turn's one live line is drawn. The decision is made here, once, and every renderer reads it, so no
 * renderer decides on its own whether the line exists (a message that draws nothing never takes the line with it).
 *
 * - `none`: the turn has settled, or its answer's own streaming words say it is writing.
 * - `tail`: a standalone line at the end of the latest turn, drawn by the turn and nothing else.
 * - `group`: merged into the streaming answer's trailing thought or tool row, named by the row's first part index.
 */
export type LiveLinePlacement =
  | Readonly<{ at: 'none' }>
  | Readonly<{ at: 'tail' }>
  | Readonly<{ at: 'group'; messageId: MyUIMessage['id']; groupKey: number }>;

/** The streaming answer, as the transcript displays it: the parts its renderer groups. */
export type LiveLineAnswer = Readonly<Pick<MyUIMessage, 'id'> & { parts: readonly MyMessagePart[] }>;

/** The cue's facts, plus the displayed answer and the part drawn as the chat's task card. */
export type LiveLineFacts = ChatActivityFacts &
  Readonly<{
    /** The transcript's last message when it is an assistant answer, with its displayed parts. */
    answer?: LiveLineAnswer;
    /** The chat's latest task list part, which stands on its own and so never holds the line. */
    promotedPart?: MyMessagePart;
  }>;

/** What the live line says and where it is drawn. */
export type LiveLine = Readonly<{
  cue: ChatActivityCue | undefined;
  placement: LiveLinePlacement;
}>;

/**
 * Whether the live line is merged into this group of this message: the one way a message holds the line.
 *
 * @param placement - The live line's placement.
 * @param messageId - The message drawing the group.
 * @param groupKey - The group's first part index.
 * @returns Whether the group is the live line.
 */
export const isLiveLineGroup = (
  placement: LiveLinePlacement,
  messageId: MyUIMessage['id'],
  groupKey: number | undefined,
): boolean => placement.at === 'group' && placement.messageId === messageId && placement.groupKey === groupKey;

const none: LiveLinePlacement = { at: 'none' };
const tail: LiveLinePlacement = { at: 'tail' };

/**
 * Select the turn's live line. A live cue always has a place: the standalone line at the turn's end is the default,
 * and only a streaming answer whose last group is a thought or tool row takes the line into that row.
 *
 * @param facts - The run state, chat status, the trailing answer's raw parts (for the cue), its displayed form (for
 * placement) and the promoted task list part.
 * @returns The cue and its placement; the placement is `none` exactly when there is no cue.
 */
export const selectLiveLine = ({ answer, promotedPart, ...facts }: LiveLineFacts): LiveLine => {
  const cue = selectChatActivityCue(facts);
  if (cue === undefined) {
    return { cue, placement: none };
  }
  if (facts.chatStatus !== 'streaming' || answer === undefined) {
    return { cue, placement: tail };
  }
  const last = groupAssistantParts(answer.parts, promotedPart === undefined ? {} : { promotedPart }).at(-1);
  const groupKey = last?.kind === 'aggregated' ? last.partIndices[0] : undefined;
  return groupKey === undefined
    ? { cue, placement: tail }
    : { cue, placement: { at: 'group', messageId: answer.id, groupKey } };
};
