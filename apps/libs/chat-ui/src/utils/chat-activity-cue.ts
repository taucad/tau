import { unified } from 'unified';
import remarkParse from 'remark-parse';
import { visit } from 'unist-util-visit';
import type { MyMessagePart } from '@taucad/chat';
import type { ChatSidebarState } from '#types/chat-sidebar.types.js';
import {
  describeActivity,
  findLastMeaningfulPartIndex,
  isActivityPartActive,
} from '#utils/assistant-message-activity.js';

/**
 * The turn's current activity, as the transcript's one live line words it: present tense, no trailing ellipsis (the
 * spinner beside it already says it is under way).
 */
export type ChatActivityCue = Readonly<{
  kind: 'working' | 'waiting' | 'reconnecting';
  sentence: string;
}>;

/** Authoritative run state and the latest assistant output. */
export type ChatActivityFacts = Readonly<{
  runState: ChatSidebarState | undefined;
  chatStatus: 'submitted' | 'streaming' | 'ready' | 'error';
  parts?: readonly MyMessagePart[];
  /** A send is leaving for its own turn, before the chat's machine has admitted it. */
  sending?: boolean;
  /** A send waits for its host, which will take it later: what the chat says meanwhile (PERF-5). */
  queued?: string;
}>;

/** Select an honest current action without cycling through invented progress. */
export const selectChatActivityCue = ({
  runState,
  chatStatus,
  parts = [],
  sending = false,
  queued,
}: ChatActivityFacts): ChatActivityCue | undefined => {
  if (runState === 'reconnecting') {
    return { kind: 'reconnecting', sentence: 'Reconnecting' };
  }
  /* Nothing runs for it yet, and it goes on its own once the host can take it: the send is queued, and says why. */
  if (queued !== undefined) {
    return { kind: 'waiting', sentence: queued };
  }
  if (runState === 'approval') {
    return { kind: 'waiting', sentence: 'Waiting for approval' };
  }
  if (runState === 'question') {
    return { kind: 'waiting', sentence: 'Waiting for your answer' };
  }
  /* A send that starts a turn is not queued behind anything: from the moment it is sent, the turn is under way and
   * reads like one. Admission and the host's own start are not states the person waits on (chat UX F1). */
  const starting = sending || runState === 'queued';
  // Terminal host state wins over stale streaming parts/status during settlement.
  if (
    !starting &&
    chatStatus !== 'submitted' &&
    (runState === 'done' || runState === 'failed' || runState === 'stopped')
  ) {
    return undefined;
  }
  const isLive =
    starting ||
    runState === 'working' ||
    runState === 'tool' ||
    chatStatus === 'submitted' ||
    chatStatus === 'streaming';
  if (!isLive) {
    return undefined;
  }
  /* Until the new turn streams, the parts on screen are the previous turn's. */
  return selectPartActivity(chatStatus === 'submitted' || starting ? [] : parts);
};

const summaryParser = unified().use(remarkParse);

// Parse the entire typed summary for display; Markdown never determines eligibility or section selection.
const summaryDisplayText = (summary: string): string => {
  const text: string[] = [];
  visit(summaryParser.parse(summary), (node) => {
    if (node.type === 'text' || node.type === 'inlineCode' || node.type === 'code') {
      text.push(node.value);
    } else if (node.type === 'paragraph' || node.type === 'heading' || node.type === 'break') {
      text.push(' ');
    }
  });
  return text.join('').trim();
};

/**
 * What a thought says it is doing: its typed summary, else the last title it wrote for itself. Models that summarise
 * their reasoning open each section with one ("**Testing the room layout**"); raw thinking prose never names the work.
 *
 * @param part - Any message part; only a thought has a title.
 * @returns The title as plain text, or undefined when the part is not a thought or names nothing.
 */
export const reasoningTitle = (part: MyMessagePart): string | undefined => {
  if (part.type !== 'reasoning') {
    return undefined;
  }
  const summary = part.providerMetadata?.['common']?.['reasoningSummary'];
  if (typeof summary === 'string' && summary.trim() !== '') {
    const sentence = summaryDisplayText(summary);
    return sentence === '' ? undefined : sentence;
  }
  const { text } = part;
  const titles = summaryParser
    .parse(text)
    .children.filter(
      (block) =>
        block.type === 'heading' ||
        (block.type === 'paragraph' && block.children.length === 1 && block.children[0]!.type === 'strong'),
    );
  const last = titles.at(-1)?.position;
  const title = last === undefined ? '' : summaryDisplayText(text.slice(last.start.offset, last.end.offset));
  return title === '' ? undefined : title;
};

const selectPartActivity = (parts: readonly MyMessagePart[]): ChatActivityCue | undefined => {
  const pendingApproval = parts.some((part) => Reflect.get(part, 'state') === 'approval-requested');
  if (pendingApproval) {
    return { kind: 'waiting', sentence: 'Waiting for approval' };
  }
  const tool = parts.findLast(
    (part) => (part.type === 'dynamic-tool' || part.type.startsWith('tool-')) && isActivityPartActive(part),
  );
  if (tool) {
    return { kind: 'working', sentence: describeActivity([tool]) };
  }
  const tail = parts[findLastMeaningfulPartIndex(parts)];
  // Only a thought's summary or its own title names the work; its prose never does.
  const latestAction = parts.findLast(
    (part) =>
      part.type === 'text' ||
      part.type === 'dynamic-tool' ||
      part.type.startsWith('tool-') ||
      reasoningTitle(part) !== undefined,
  );
  const title = latestAction === undefined ? undefined : reasoningTitle(latestAction);
  if (title !== undefined) {
    return { kind: 'working', sentence: title };
  }
  /* Commentary is not repeated: the live line sits directly under the paragraph it would echo. */
  if (tail?.type === 'reasoning' && tail.state === 'streaming') {
    return { kind: 'working', sentence: 'Thinking' };
  }
  if (
    tail?.type === 'text' &&
    tail.state === 'streaming' &&
    tail.providerMetadata?.['common']?.['streamState'] !== 'checkpoint'
  ) {
    /* The answer's own streaming words say the turn is writing: no line beneath them, as in Claude. */
    return undefined;
  }
  return { kind: 'working', sentence: 'Planning next moves' };
};
