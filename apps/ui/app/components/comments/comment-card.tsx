import { useCallback, useLayoutEffect, useRef } from 'react';
import { CornerDownLeft, Move, Trash2 } from 'lucide-react';
import { annotationLimits } from '@taucad/chat/annotations';
import type { AnnotationComment } from '@taucad/chat/annotations';
import { Button } from '@taucad/ui/components/button';
import { KeyShortcut } from '@taucad/ui/components/key-shortcut';
import { Textarea } from '@taucad/ui/components/textarea';
import { Tooltip, TooltipContent, TooltipTrigger } from '@taucad/ui/components/tooltip';
import { chatComposerActionButtonClassName } from '#components/chat/chat-textarea-submit-button.js';
import { CommentNumber } from '#components/comments/comment-number.js';
import { partLabelOf } from '#components/comments/draft-comments.js';
import { DictationControl, DictationFeedback } from '#components/dictation/dictation-controls.js';
import { useDictation } from '#components/dictation/use-dictation.js';

/*
 * A comment's card, where its words are written: over a pin in the viewer, and over a pin on an image in mark up.
 */

const outdatedNote = 'The model has changed since this comment.';

/**
 * The note under a pin on a section cap whose cut is not showing, with the action that shows it again.
 *
 * @param props - What turning the section on does.
 * @returns The note.
 */
function SectionOffNote({ onShowSection }: { readonly onShowSection: () => void }): React.JSX.Element {
  return (
    <div className='flex items-center gap-2'>
      <p className='min-w-0 flex-1 text-xs text-muted-foreground'>This pin is on a section cut that is not showing.</p>
      <Button variant='outline' size='xs' onClick={onShowSection}>
        Turn section on
      </Button>
    </div>
  );
}

/**
 * A sent or edited comment's card: its words, to read.
 *
 * @param props - The comment, and whether its model has changed since.
 * @returns The card.
 */
export function ReadOnlyCommentCard({
  comment,
  isOutdated,
  onShowSection,
}: {
  readonly comment: AnnotationComment;
  readonly isOutdated: boolean;
  /** Shows the pin's section cut again, when the pin is on a cap the viewer is not showing. */
  readonly onShowSection?: () => void;
}): React.JSX.Element {
  return (
    <div className='flex flex-col gap-2' data-comment-ui=''>
      <div className='flex items-center gap-2'>
        <CommentNumber number={comment.number} />
        <span className='min-w-0 flex-1 truncate text-xs text-muted-foreground'>
          {partLabelOf(comment) ?? 'Comment'}
        </span>
      </div>
      <p className='text-sm break-words whitespace-pre-wrap'>{comment.text}</p>
      {isOutdated ? <p className='text-xs text-muted-foreground'>{outdatedNote}</p> : null}
      {onShowSection === undefined ? null : <SectionOffNote onShowSection={onShowSection} />}
    </div>
  );
}

/** A header action of the draft card: a 24px nested icon button, named by its tooltip. */
function CardAction({
  label,
  icon: Icon,
  onClick,
}: {
  readonly label: string;
  readonly icon: typeof Move;
  readonly onClick: () => void;
}): React.JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button variant='nested' size='icon-xs' aria-label={label} onClick={onClick}>
          <Icon aria-hidden />
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

/**
 * A draft comment's card: its words, with Move and Remove above them and, below, the composer's microphone (charter
 * D15) beside Add to chat, which finishes the comment into the draft as Enter does.
 *
 * @param props - The comment, and what its controls do.
 * @returns The card.
 */
export function CommentCard({
  comment,
  onText,
  onRemove,
  onDone,
  onMove,
  isOutdated,
  onShowSection,
}: {
  readonly comment: AnnotationComment;
  readonly onText: (text: string) => void;
  readonly onRemove: () => void;
  readonly onDone: () => void;
  /** Starts a move without a drag; a pin that cannot move has none. */
  readonly onMove?: () => void;
  readonly isOutdated: boolean;
  /** Shows the pin's section cut again, when the pin is on a cap the viewer is not showing. */
  readonly onShowSection?: () => void;
}): React.JSX.Element {
  // The composer's microphone, here for the comment's words (charter D15). Final text joins what is typed.
  const latestText = useRef(comment.text);
  useLayoutEffect(() => {
    latestText.current = comment.text;
  }, [comment.text]);
  const insertTranscript = useCallback(
    (text: string): void => {
      const previous = latestText.current;
      const next = `${previous}${previous === '' || /\s$/u.test(previous) ? '' : ' '}${text}`.slice(
        0,
        annotationLimits.commentCharacters,
      );
      latestText.current = next;
      onText(next);
    },
    [onText],
  );
  const dictation = useDictation(insertTranscript, `comment-${comment.number}`);
  const finish = async (): Promise<void> => {
    if (dictation.phase !== 'idle' && !(await dictation.stop())) {
      return;
    }
    onDone();
  };
  // An empty comment is discarded on finish, so it has nothing to add until it has words or is being dictated.
  const canAdd = comment.text.trim() !== '' || dictation.phase !== 'idle';
  return (
    <div className='flex flex-col gap-2' data-comment-ui=''>
      {/* 24px, the height of its actions, so the card's 12px inset reads the same on all four sides. */}
      <div className='flex h-6 items-center gap-2'>
        <CommentNumber number={comment.number} />
        <span className='min-w-0 flex-1 truncate text-xs text-muted-foreground'>
          {partLabelOf(comment) ?? 'Comment'}
        </span>
        {onMove === undefined ? null : <CardAction label='Move' icon={Move} onClick={onMove} />}
        <CardAction label='Remove' icon={Trash2} onClick={onRemove} />
      </div>
      <Textarea
        // oxlint-disable-next-line jsx-a11y/no-autofocus -- the card opens from the person's own click, to be typed in.
        autoFocus
        rows={3}
        maxLength={annotationLimits.commentCharacters}
        value={comment.text}
        aria-label={`Comment ${comment.number}`}
        placeholder='What should change here?'
        className='min-h-0 resize-none p-2'
        onChange={(event) => {
          onText(event.target.value);
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            void finish();
          }
        }}
      />
      <DictationFeedback transcript={dictation.transcript} />
      {isOutdated ? <p className='text-xs text-muted-foreground'>{outdatedNote}</p> : null}
      {onShowSection === undefined ? null : <SectionOffNote onShowSection={onShowSection} />}
      {/* The composer's own pair, in its order: the microphone, then the action that puts the words in the chat. */}
      <div className='flex items-center justify-end gap-1'>
        {dictation.available === true ? (
          <DictationControl
            phase={dictation.phase}
            waveform={dictation.waveform}
            onStart={dictation.start}
            onStop={dictation.stop}
            onCancel={dictation.cancel}
          />
        ) : null}
        <Tooltip>
          <TooltipTrigger asChild>
            {/* Send's own face: the composer's round action button. */}
            <Button
              variant='ghost'
              size='icon-sm'
              aria-label='Add to chat'
              aria-keyshortcuts='Enter'
              disabled={!canAdd}
              className={chatComposerActionButtonClassName}
              onClick={() => {
                void finish();
              }}
            >
              <CornerDownLeft aria-hidden />
            </Button>
          </TooltipTrigger>
          <TooltipContent>
            <span className='flex items-center gap-1.5'>
              Add to chat
              <KeyShortcut variant='tooltip'>Enter</KeyShortcut>
            </span>
          </TooltipContent>
        </Tooltip>
      </div>
    </div>
  );
}
