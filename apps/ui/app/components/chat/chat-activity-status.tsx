import { useEffect, useState } from 'react';
import { CirclePause } from 'lucide-react';
import { cn } from '@taucad/ui/utils/cn';
import { ChatActivityLineContent, ChatRow } from '@taucad/chat-ui/components/chat-activity-group';
import { defaultMorphTiming, metalMorphSpinnerSpeed } from '#components/geometry/loader/metal-morph-sequence.js';
import '#styles/shiny-text.css';
import { ChatActivitySpinner } from '#components/chat/chat-activity-spinner.js';
import type { ChatActivityCue } from '@taucad/chat-ui/utils/chat-activity-cue';

// One shimmer sweep per two rest+morph cycles; preserve the shared loader pace.
const activityShimmerStyle: React.CSSProperties & Record<'--shimmer-duration', string> = {
  '--shimmer-duration': `${(2 * (defaultMorphTiming.restDuration + defaultMorphTiming.morphDuration)) / metalMorphSpinnerSpeed}ms`,
};

/**
 * A duration as the chat shows it: "43s", "5m 32s" or "1h 2m 3s".
 *
 * @param elapsed - Milliseconds.
 * @returns The label, floored to whole seconds.
 */
export const formatElapsed = (elapsed: number): string => {
  const total = Math.max(0, Math.floor(elapsed / 1000));
  const seconds = total % 60;
  const minutes = Math.floor(total / 60) % 60;
  const hours = Math.floor(total / 3600);
  return hours > 0 ? `${hours}h ${minutes}m ${seconds}s` : total >= 60 ? `${minutes}m ${seconds}s` : `${seconds}s`;
};

/**
 * How long the turn has run, ticking once a second: the live line's time.
 *
 * Inside a line that is a button it is hidden from assistive technology, so the button's name stays its words in every
 * engine (accessible-name algorithms disagree on whether a timer's text joins a name).
 *
 * @param properties - The request's submission time in epoch milliseconds, and whether the time sits in a button.
 * @returns The timer.
 */
export function ChatActivityElapsed({
  startedAt,
  isInButton = false,
}: {
  readonly startedAt: number;
  readonly isInButton?: boolean;
}): React.JSX.Element {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const tick = setInterval(() => {
      setNow(Date.now());
    }, 1000);
    return () => {
      clearInterval(tick);
    };
  }, []);
  return (
    <span
      {...(isInButton ? { 'aria-hidden': true } : { role: 'timer', 'aria-live': 'off' })}
      data-slot='activity-elapsed'
      className='shrink-0 whitespace-nowrap text-muted-foreground/70 tabular-nums'
    >
      {formatElapsed(now - startedAt)}
    </span>
  );
}

/**
 * The live line's slot before its words: the liquid-metal spinner while the turn works, a pause glyph while it waits
 * on someone.
 *
 * @param properties - The cue's kind.
 * @returns The glyph.
 */
export function ChatActivityLeading({ kind }: { readonly kind: ChatActivityCue['kind'] }): React.JSX.Element {
  /* With the line's gap-1.5, a full gap-3 between glyph and words, as the composer status it replaced had. */
  return (
    <span data-slot='activity-leading' className='me-1.5 flex shrink-0 items-center'>
      {kind === 'waiting' ? (
        <CirclePause aria-hidden data-slot='activity-waiting' className='size-4 shrink-0' />
      ) : (
        <ChatActivitySpinner size='md' />
      )}
    </span>
  );
}

/**
 * The live line's words: the cue's sentence under the loader-paced shimmer, or still while the turn waits.
 *
 * As a standalone line it is the chat's polite status. Inside a line that is a button it is plain text, so it names the
 * button (a status or timer never contributes to a name), and {@link ChatActivityAnnouncement} beside the button
 * announces it instead.
 *
 * @param properties - The cue, and whether the words are the status themselves.
 * @returns The sentence.
 */
export function ChatActivityLabel({
  cue,
  isStatus = true,
}: {
  readonly cue: ChatActivityCue;
  readonly isStatus?: boolean;
}): React.JSX.Element {
  const isWaiting = cue.kind === 'waiting';
  return (
    <span
      {...(isStatus ? { role: 'status', 'aria-label': 'Current activity', 'data-slot': 'activity-status' } : {})}
      className={cn(!isWaiting && 'animate-activity-shimmer')}
      style={activityShimmerStyle}
    >
      {cue.sentence}
      {isWaiting ? null : <span aria-hidden='true' className='activity-shimmer-band' data-shimmer={cue.sentence} />}
    </span>
  );
}

/**
 * The polite status for a live line that is a button: visually hidden, outside the button, so the activity is announced
 * as it changes while the button keeps the visible words as its name.
 *
 * @param properties - The cue.
 * @returns The status.
 */
export function ChatActivityAnnouncement({ cue }: { readonly cue: ChatActivityCue }): React.JSX.Element {
  return (
    <span role='status' aria-label='Current activity' data-slot='activity-status' className='sr-only'>
      {cue.sentence}
    </span>
  );
}

/** The live slot, words and time of a live line, for a host that draws the line itself (an activity group). */
export type ChatActivityLiveParts = Readonly<{
  leading: React.ReactNode;
  label: React.ReactNode;
  meta: React.ReactNode;
}>;

/**
 * The parts every live line draws from one cue: spinner or pause, shimmering sentence, elapsed time.
 *
 * @param cue - The turn's current activity.
 * @param startedAt - When the request was sent, in epoch milliseconds, when known.
 * @returns The line's parts.
 */
export const chatActivityLiveParts = (cue: ChatActivityCue, startedAt: number | undefined): ChatActivityLiveParts => ({
  leading: <ChatActivityLeading kind={cue.kind} />,
  label: <ChatActivityLabel cue={cue} />,
  meta:
    startedAt !== undefined && Number.isFinite(startedAt) ? (
      <ChatActivityElapsed key={startedAt} startedAt={startedAt} />
    ) : undefined,
});

type ChatActivityStatusProperties = {
  readonly cue: ChatActivityCue;
  /** Request submission time in epoch milliseconds, preserved across remounts. */
  readonly startedAt?: number;
  readonly className?: string;
};

/**
 * The transcript's live line when nothing it holds can open: the turn is starting, between steps or
 * waiting on someone. It has the anatomy of every activity line, so it reads as the same line an open-able group shows
 * while live. Also used by the design canvas.
 *
 * @param properties - The cue, when the request was sent and the line's placement classes.
 * @returns The line.
 */
export const ChatActivityStatus = ({ cue, startedAt, className }: ChatActivityStatusProperties): React.JSX.Element => {
  const { leading, label, meta } = chatActivityLiveParts(cue, startedAt);
  return (
    <ChatRow className={className}>
      <div
        data-slot='activity-live-line'
        className='flex min-w-0 flex-1 items-center gap-1.5 text-sm font-normal text-muted-foreground'
      >
        <ChatActivityLineContent leading={leading} label={label} meta={meta} isCollapsible={false} />
      </div>
    </ChatRow>
  );
};
