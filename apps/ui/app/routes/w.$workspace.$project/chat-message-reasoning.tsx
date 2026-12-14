import type { ReasoningUIPart } from 'ai';
import { Loader } from '@taucad/ui/components/loader';
import { useMemo, useState } from 'react';
import { getReasoningEndedAtMs, getReasoningStartedAtMs } from '@taucad/chat';
import { normalizeLatexDelimiters } from '@taucad/agent-host';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@taucad/ui/components/collapsible';
import { Button } from '@taucad/ui/components/button';
import { ThoughtBubble } from '@taucad/ui-kit/icons/thought-bubble';
import { MarkdownViewerChat } from '@taucad/chat-surfaces/components/markdown/markdown-viewer-chat';
import {
  ChatActivityLineContent,
  ChatRow,
  activityContainerClassName,
  activityLineClassName,
  useActivityRow,
} from '@taucad/chat-ui/components/chat-activity-group';
import {
  LiveActivityAnnouncement,
  LiveActivityLabel,
  LiveActivityLeading,
  LiveActivityMeta,
} from '#routes/w.$workspace.$project/chat-message-planning.js';
import { reasoningTitle } from '@taucad/chat-ui/utils/chat-activity-cue';
import { formatElapsed } from '#components/chat/chat-activity-status.js';
import { cn } from '@taucad/ui/utils/cn';

type ChatMessageReasoningProperties = {
  readonly parts: readonly ReasoningUIPart[];
  /** The thought is the turn's live tail: it names itself "Thinking" and streams; settled, it reads its own title. */
  readonly isMessageActive: boolean;
  /** The thought is the live turn's trailing group, so its line is the chat's one live line. */
  readonly isLive?: boolean;
};

/** Union valid completed reasoning intervals so overlap is never double counted. */
export const reasoningDurationMs = (parts: readonly ReasoningUIPart[]): number | undefined => {
  const intervals: Array<{ start: number; end: number }> = [];
  for (const part of parts) {
    const start = getReasoningStartedAtMs(part);
    const end = getReasoningEndedAtMs(part);
    if (start === undefined || end === undefined || end < start) {
      return undefined;
    }
    intervals.push({ start, end });
  }
  if (intervals.length === 0) {
    return undefined;
  }
  intervals.sort((left, right) => left.start - right.start);
  let total = 0;
  let currentStart = intervals[0]!.start;
  let currentEnd = intervals[0]!.end;
  for (const reasoningInterval of intervals.slice(1)) {
    if (reasoningInterval.start <= currentEnd) {
      currentEnd = Math.max(currentEnd, reasoningInterval.end);
    } else {
      total += currentEnd - currentStart;
      currentStart = reasoningInterval.start;
      currentEnd = reasoningInterval.end;
    }
  }
  return total + currentEnd - currentStart;
};

/** The title the thought last wrote for itself, across its blocks, if it wrote one. */
const thoughtTitle = (parts: readonly ReasoningUIPart[]): string | undefined => {
  for (const part of parts.toReversed()) {
    const title = reasoningTitle(part);
    if (title !== undefined) {
      return title;
    }
  }
  return undefined;
};

const thoughtLabel = (parts: readonly ReasoningUIPart[]): string => {
  const duration = reasoningDurationMs(parts);
  if (duration === undefined || duration < 1000) {
    return 'Thought briefly';
  }
  const seconds = Math.max(1, Math.round(duration / 1000));
  return `Thought for ${seconds} ${seconds === 1 ? 'second' : 'seconds'}`;
};

/**
 * One collapsible, chronological reasoning body shared by Tau and ACP agents.
 *
 * A thought rests closed whether it streams, ends a turn or was reloaded: only the reader opens it. It is a row
 * inside an activity container, and one text-first line with its own bordered detail anywhere else; as the live
 * turn's trailing group that line is the chat's live line ("Thinking 1m 12s").
 */
export function ChatMessageReasoning({
  parts,
  isMessageActive,
  isLive = false,
}: ChatMessageReasoningProperties): React.JSX.Element | undefined {
  'use no memo';

  const visibleParts = useMemo(() => parts.filter((part) => part.text.trim() !== ''), [parts]);
  const [isOpen, setIsOpen] = useState(false);
  const isContained = useActivityRow() !== undefined;
  /* A streaming thought names itself; the duration only exists once it ends (R6). */
  const isThinking = isMessageActive && visibleParts.at(-1)?.state === 'streaming';
  /* A settled thought that titled itself reads that title, as the live line did while it ran, and its time moves to
   * the meta; an untitled one says how long it thought. A streaming row stays "Thinking": the live line above it
   * already reads the title. */
  const title = isThinking ? undefined : thoughtTitle(visibleParts);
  const label = isThinking ? 'Thinking' : (title ?? thoughtLabel(visibleParts));
  const duration = title === undefined ? undefined : reasoningDurationMs(visibleParts);
  const settledMeta =
    duration === undefined || duration < 1000 ? undefined : (
      <span
        aria-hidden='true'
        data-slot='thought-duration'
        className='shrink-0 whitespace-nowrap text-muted-foreground/70 tabular-nums'
      >
        {formatElapsed(duration)}
      </span>
    );
  /* A row keeps the thought glyph that marks it among tool rows; a top-level line is text-first like every line, and
   * its live spinner hangs in the gutter (`ChatRow`'s marker), so its words stay put as the thought settles. */
  const leading = isContained ? (
    isThinking ? (
      <Loader className='size-3 shrink-0' />
    ) : (
      <ThoughtBubble aria-hidden='true' className='size-3 shrink-0' />
    )
  ) : undefined;

  if (visibleParts.length === 0) {
    return undefined;
  }

  return (
    <Collapsible open={isOpen} onOpenChange={setIsOpen}>
      <ChatRow marker={isLive ? <LiveActivityLeading /> : undefined}>
        <CollapsibleTrigger asChild>
          <Button variant='ghost' size='xs' aria-busy={isLive || undefined} className={activityLineClassName}>
            <ChatActivityLineContent
              leading={leading}
              label={isLive ? <LiveActivityLabel fallback={label} /> : label}
              meta={isLive ? <LiveActivityMeta /> : settledMeta}
            />
          </Button>
        </CollapsibleTrigger>
      </ChatRow>
      {isLive ? <LiveActivityAnnouncement /> : undefined}
      <CollapsibleContent>
        <div
          role='region'
          aria-label={`${label} details`}
          className={cn(
            'reasoning-body relative text-sm font-normal text-muted-foreground italic [&_*]:font-normal [&_*]:italic [&_h1]:text-inherit [&_h2]:text-inherit [&_h3]:text-inherit [&_h4]:text-inherit [&_h5]:text-inherit [&_h6]:text-inherit',
            isContained ? 'pb-1.5' : cn(activityContainerClassName, 'px-2.5 py-1.5'),
          )}
        >
          {visibleParts.map((part, index) => (
            <MarkdownViewerChat
              key={`${String(getReasoningStartedAtMs(part))}:${String(index)}`}
              className='text-muted-foreground'
              isStreaming={isMessageActive && index === visibleParts.length - 1}
              isStreamingFade={isMessageActive && index === visibleParts.length - 1}
            >
              {normalizeLatexDelimiters(part.text.trim())}
            </MarkdownViewerChat>
          ))}
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}
