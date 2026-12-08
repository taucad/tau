import { memo } from 'react';
import { ArrowUp, ListPlus, Play, Square } from 'lucide-react';
import { Button } from '@taucad/ui/components/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@taucad/ui/components/tooltip';
import { KeyShortcut } from '@taucad/ui/components/key-shortcut';
import { usePlatform } from '@taucad/ui/hooks/use-platform';
import { ariaKeyShortcuts, formatKeyCombination } from '@taucad/ui/utils/keys';
import type { KeyCombination } from '@taucad/ui/utils/keys';
import { Loader } from '@taucad/ui/components/loader';
import { cn } from '@taucad/ui/utils/cn';
import {
  chatComposerCircleProps,
  chatComposerResumeProps,
  chatComposerSendProps,
} from '@taucad/chat-ui/components/chat-input-styles';

/**
 * What a send does while a turn runs, from the Queue follow-ups setting: `steer` stops the turn and sends now (the
 * setting is off; its button reads Send now), `queue` holds the message until the turn finishes (the setting is on).
 */
export type ChatFollowUpMode = 'steer' | 'queue';

/** What the primary action does: send, resume interrupted work, or a follow-up while a turn runs. */
type ChatSendActionKind = 'send' | 'resume' | ChatFollowUpMode;

/** Each primary action's control, glyph, visible label (none for Send's circle) and tooltip words. */
const sendActions = {
  send: {
    props: chatComposerSendProps,
    Icon: ArrowUp,
    iconClassName: 'size-5',
    label: 'Send',
    isLabelled: false,
    description: 'Send',
  },
  resume: {
    props: chatComposerResumeProps,
    Icon: Play,
    iconClassName: 'fill-current',
    label: 'Resume',
    isLabelled: true,
    description: 'Resume',
  },
  steer: {
    props: chatComposerResumeProps,
    Icon: ArrowUp,
    iconClassName: undefined,
    label: 'Send now',
    isLabelled: true,
    description: 'Stop the current turn and send this now. Work so far is kept.',
  },
  queue: {
    props: chatComposerResumeProps,
    Icon: ListPlus,
    iconClassName: undefined,
    label: 'Queue',
    isLabelled: true,
    description: 'Send this when the current turn finishes',
  },
} as const;

/**
 * The key combination that cancels the stream. Kept here rather than with the composer logic so the served Send button
 * (the project route's workspace frame) does not pull the composer providers into its bundle.
 */
export const cancelChatStreamKeyCombination = {
  key: 'Backspace',
  modKey: true,
  shiftKey: true,
  requireAllModifiers: true,
} satisfies KeyCombination;

/**
 * The key combination that sends the draft now while a turn runs: the turn stops and this message is sent, even while
 * Queue follow-ups holds ordinary sends. Kept beside the cancel combination for the same bundle reason.
 */
export const sendNowKeyCombination = {
  key: 'Enter',
  modKey: true,
  requireAllModifiers: true,
} satisfies KeyCombination;

/**
 * Monochrome action treatment for a raw solid action outside the composer (a comment's send). The composer itself
 * draws Send from `chatComposerSendProps` (`Button variant='inverse'`); the comment card moves to that with its own
 * surface's migration.
 */
export const chatComposerActionButtonClassName =
  'rounded-full bg-foreground text-background shadow-xs hover:bg-foreground/85 hover:text-background dark:bg-foreground dark:text-background dark:hover:bg-foreground/85 dark:hover:text-background';

/** A refused Send stays solid and dims; a send queued before the rich composer arrived shows at full strength. */
const sendStateClassName =
  'aria-disabled:cursor-not-allowed aria-disabled:opacity-50 aria-disabled:hover:bg-foreground [[data-queued-send]_&]:opacity-100 [[data-early-text]_&]:opacity-100';

type ChatStreamingStopButtonProperties = {
  readonly formattedCancelKeyCombination: string;
  readonly onCancel: () => void;
  /** Beside a follow-up action, Stop steps back to a quiet circle so the follow-up is the primary action. */
  readonly isSecondary?: boolean;
};

/** Circular composer stop control with its keyboard shortcut exposed (F1). */
const ChatStreamingStopButton = memo(function ({
  formattedCancelKeyCombination,
  onCancel,
  isSecondary = false,
}: ChatStreamingStopButtonProperties): React.JSX.Element {
  const platform = usePlatform();
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type='button'
          {...(isSecondary ? chatComposerCircleProps : chatComposerSendProps)}
          aria-label='Stop'
          aria-keyshortcuts={ariaKeyShortcuts(cancelChatStreamKeyCombination, platform)}
          onClick={(event) => {
            event.stopPropagation();
            onCancel();
          }}
        >
          <Square aria-hidden='true' className={isSecondary ? 'size-3.5 fill-current' : 'size-4 fill-background'} />
        </Button>
      </TooltipTrigger>
      <TooltipContent className='flex items-center gap-2 align-baseline'>
        Stop <KeyShortcut variant='tooltip'>{formattedCancelKeyCombination}</KeyShortcut>
      </TooltipContent>
    </Tooltip>
  );
});

type ChatSendActionProperties = {
  readonly kind: ChatSendActionKind;
  readonly isSubmitting: boolean;
  readonly refusal: string | undefined;
  readonly describedBy?: string;
  readonly onSubmit: () => void;
};

/** The composer's primary action as {@link sendActions} draws it, refusing with its reason in the tooltip (F14). */
function ChatSendAction({
  kind,
  isSubmitting,
  refusal,
  describedBy,
  onSubmit,
}: ChatSendActionProperties): React.JSX.Element {
  const { props, Icon, iconClassName, label, isLabelled, description } = sendActions[kind];
  const platform = usePlatform();
  const isFollowUp = kind === 'steer' || kind === 'queue';
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type='button'
          {...props}
          {...(isFollowUp ? { 'data-follow-up': kind } : {})}
          aria-label={label}
          aria-keyshortcuts='Enter'
          aria-disabled={refusal !== undefined}
          className={cn(props.className, sendStateClassName)}
          // Only when set: an explicit `undefined` would replace the tooltip's own description.
          {...(describedBy === undefined ? {} : { 'aria-describedby': describedBy })}
          onClick={() => {
            if (refusal === undefined) {
              onSubmit();
            }
          }}
        >
          {isSubmitting ? (
            <Loader className='size-4' />
          ) : (
            /* Before the rich composer is here, an Enter in the served input queues the send and marks the box
             * (`data-queued-send`, set by the early input's script): the button shows its pending state at once. */
            <>
              <span className='contents [[data-queued-send]_&]:hidden'>
                <Icon aria-hidden='true' className={iconClassName} />
              </span>
              <Loader className='hidden size-4 [[data-queued-send]_&]:block' />
            </>
          )}
          {isLabelled ? label : undefined}
        </Button>
      </TooltipTrigger>
      <TooltipContent className='flex flex-col items-start gap-1'>
        {refusal ?? (
          <>
            <span className='flex items-center gap-2 align-baseline'>
              {description} <KeyShortcut variant='tooltip'>{formatKeyCombination({ key: 'Enter' })}</KeyShortcut>
            </span>
            {/* Queue follow-ups is on: the send-now chord still hands the turn over at once. */}
            {kind === 'queue' ? (
              <span className='flex items-center gap-2 align-baseline'>
                Send now instead{' '}
                <KeyShortcut variant='tooltip'>{formatKeyCombination(sendNowKeyCombination, platform)}</KeyShortcut>
              </span>
            ) : null}
          </>
        )}
      </TooltipContent>
    </Tooltip>
  );
}

type ChatTextareaSubmitButtonProperties = {
  readonly status: string;
  /**
   * A run that cannot stream still holds the chat: paused on an approval, or stopping until its host settles it. Stop
   * is offered then too, so a run paused on an approval can always be stopped.
   */
  readonly canStop?: boolean;
  readonly canResume?: boolean;
  readonly isSubmitting: boolean;
  /** Dictation is under way: a running turn offers its follow-up action beside the dictation's own stop. */
  readonly isDictating?: boolean;
  /**
   * The draft holds something to send. While a turn runs, Stop then gives the primary place to the follow-up action
   * (`followUpMode`) and stays beside it as a quiet circle; an empty draft keeps the single Stop.
   */
  readonly hasDraft?: boolean;
  /** What a send does while a turn runs (the Queue follow-ups setting); see {@link ChatFollowUpMode}. */
  readonly followUpMode?: ChatFollowUpMode;
  /** Why Send refuses right now, or `undefined` when it would send. */
  readonly refusal: string | undefined;
  /** The id of the text beside the attachments saying why Send refuses, when there is one (S14). */
  readonly describedBy?: string;
  readonly formattedCancelKeyCombination: string;
  readonly onSubmit: () => void;
  readonly onCancel: () => void;
};

/**
 * Send a draft, Resume interrupted work, or Stop while a turn runs. While a turn runs and the draft holds something
 * to send, the primary action becomes the follow-up the Queue follow-ups setting chooses, Send now or Queue, with Stop
 * kept beside it. While dictating, a running turn offers the follow-up alone, so the dictation pill's stop square
 * never sits beside a second Stop.
 *
 * A refusing Send stays focusable (F14): it is `aria-disabled`, not
 * `disabled`, so a keyboard reaches it and its tooltip says why.
 */
export const ChatTextareaSubmitButton = memo(function ({
  status,
  canStop = false,
  canResume = false,
  isSubmitting,
  isDictating = false,
  hasDraft = false,
  followUpMode = 'steer',
  refusal,
  describedBy,
  formattedCancelKeyCombination,
  onSubmit,
  onCancel,
}: ChatTextareaSubmitButtonProperties): React.JSX.Element {
  const isTurnRunning = canStop || ['streaming', 'submitted'].includes(status);
  const isFollowUp = isTurnRunning && !canResume && (hasDraft || isDictating);
  if (isTurnRunning && !isFollowUp) {
    return (
      <ChatStreamingStopButton formattedCancelKeyCombination={formattedCancelKeyCombination} onCancel={onCancel} />
    );
  }

  const kind: ChatSendActionKind = canResume ? 'resume' : isFollowUp ? followUpMode : 'send';
  const action = (
    <ChatSendAction
      kind={kind}
      isSubmitting={isSubmitting}
      refusal={refusal}
      {...(describedBy === undefined ? {} : { describedBy })}
      onSubmit={onSubmit}
    />
  );

  if (!isFollowUp || isDictating) {
    return action;
  }
  return (
    <div data-slot='composer-follow-up' className='flex shrink-0 items-center gap-1'>
      <ChatStreamingStopButton
        isSecondary
        formattedCancelKeyCombination={formattedCancelKeyCombination}
        onCancel={onCancel}
      />
      {action}
    </div>
  );
});

/**
 * Send at rest, as the served composer draws it before the rich composer is here: the same button face as
 * {@link ChatTextareaSubmitButton}'s Send, with no tooltip (the served page has no tooltip provider). A tap or click
 * on it queues the send for the rich composer, as an Enter typed into the served input does, where its caller marks
 * it for the hand-off recorder (`handOffSendAttribute`), which works before any bundle runs. Its pending state shows
 * while the send is queued.
 *
 * @param props - Whether the input holds nothing to send, and the caller's data attributes.
 * @returns The button.
 */
export function ServedSendButton({
  isEmpty,
  ...dataAttributes
}: { readonly isEmpty: boolean } & Readonly<Record<`data-${string}`, string>>): React.JSX.Element {
  return (
    <Button
      type='button'
      {...chatComposerSendProps}
      aria-label='Send'
      aria-keyshortcuts='Enter'
      aria-disabled={isEmpty}
      /* The hand-off recorder says whether the served input holds text to send, before and after hydration. */
      suppressHydrationWarning
      {...dataAttributes}
      className={cn(chatComposerSendProps.className, sendStateClassName)}
    >
      <span className='contents [[data-queued-send]_&]:hidden'>
        <ArrowUp aria-hidden='true' className='size-5' />
      </span>
      <Loader className='hidden size-4 [[data-queued-send]_&]:block' />
    </Button>
  );
}
