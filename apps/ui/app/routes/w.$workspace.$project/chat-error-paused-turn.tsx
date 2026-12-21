import { memo } from 'react';
import type React from 'react';
import type { LucideIcon } from 'lucide-react';
import { CircleAlert, Play, RefreshCcw, Repeat } from 'lucide-react';
import { Button } from '@taucad/ui/components/button';
import { CodeViewer } from '@taucad/editor-ui/components/code/code-viewer';
import { ChatModelSelector } from '#components/chat/chat-model-selector.js';
import { useChatActions } from '#hooks/use-chat.js';
import { ChatErrorCard, turnSavedSentence } from '#routes/w.$workspace.$project/chat-error-card.js';
import { ChatErrorDetails } from '#routes/w.$workspace.$project/chat-error-details.js';

type ChatErrorPausedTurnProps = {
  readonly className?: string;
  /** An actionable cause, omitted when the heading already describes the interruption. */
  readonly reason?: string;
  /**
   * Whether the host will continue this run rather than replay it, decided once
   * by `chat-error.tsx` from `isResumableRunFailure`. A card promises the turn
   * and says Resume only when it is `true`.
   */
  readonly resumable: boolean;
  /** Overrides the paused-turn heading; the refusal (S6) names itself. */
  readonly title?: string;
  readonly icon?: LucideIcon;
  /** What to change before resuming, said on the same line as the consequence. */
  readonly guidance?: string;
  /** Offer the composer's model picker ahead of Resume (S6). */
  readonly canSwitchModel?: boolean;
  /** A one-press recovery shown first, such as the agent's default model (R10). */
  readonly recoveryAction?: React.ReactNode;
  /** Keep the destructive replay available after the safer Resume action. */
  readonly canTryAgain?: boolean;
  /** The raw failure payload, available only through Tau Debug. */
  readonly raw?: string;
};

/**
 * A model call that failed with the turn intact.
 *
 * A resumable one states any actionable cause, the promise that the turn is
 * saved, and **Resume**, which re-issues that one call
 * with every settled tool result still in the history. The verb states the
 * behaviour, so a failure the host rules unrecoverable makes no promise and
 * keeps *Try again* — the gesture it will actually get. Callers may retain a
 * separate replay action after Resume.
 */
export const ChatErrorPausedTurn = memo(function ({
  className,
  reason,
  resumable,
  title = 'Tau paused this turn',
  icon = CircleAlert,
  guidance,
  canSwitchModel = false,
  recoveryAction,
  canTryAgain = false,
  raw,
}: ChatErrorPausedTurnProps): React.JSX.Element {
  const { continueChat, regenerate } = useChatActions();

  return (
    <ChatErrorCard
      tone='warning'
      icon={icon}
      className={className}
      title={title}
      description={
        <>
          {reason === undefined ? null : <p>{reason}</p>}
          {resumable ? (
            <p>{guidance === undefined ? turnSavedSentence : `${turnSavedSentence} ${guidance}`}</p>
          ) : undefined}
        </>
      }
      actions={
        <>
          {recoveryAction}
          {canSwitchModel ? (
            /* The composer's picker is the owner, opened here as the credits
             * card opens it, without claiming its shortcut. */
            <ChatModelSelector popoverProperties={{ align: 'end' }}>
              {() => (
                <Button variant='outline' size='xs' glyph='sm'>
                  <Repeat />
                  Switch model
                </Button>
              )}
            </ChatModelSelector>
          ) : null}
          <Button
            variant={resumable && canTryAgain ? 'default' : 'outline'}
            size='xs'
            glyph='sm'
            onClick={() => {
              if (resumable) {
                continueChat();
              } else {
                regenerate();
              }
            }}
          >
            {resumable ? <Play /> : <RefreshCcw />}
            {resumable ? 'Resume' : 'Try again'}
          </Button>
          {resumable && canTryAgain ? (
            <Button
              variant='outline'
              size='xs'
              glyph='sm'
              onClick={() => {
                regenerate();
              }}
            >
              <RefreshCcw />
              Try again
            </Button>
          ) : null}
        </>
      }
    >
      {raw === undefined ? null : (
        <ChatErrorDetails>
          <CodeViewer text={raw} language='json' className='mt-1 text-xs whitespace-pre-wrap' />
        </ChatErrorDetails>
      )}
    </ChatErrorCard>
  );
});
