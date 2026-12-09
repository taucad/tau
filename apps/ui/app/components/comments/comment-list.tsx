import { annotationLimits } from '@taucad/chat/annotations';
import { Box, MapPin } from 'lucide-react';
import { CloseIcon } from '@taucad/ui/components/close-icon';
import { Button } from '@taucad/ui/components/button';
import { Textarea } from '@taucad/ui/components/textarea';
import { cn } from '@taucad/ui/utils/cn';
import type { MessageAnnotations } from '@taucad/chat/annotations';
import { attachmentUrl } from '@taucad/chat-ui/utils/attachment.utils';
import { CommentNumber } from '#components/comments/comment-number.js';
import { partLabelOf, removeComments, setCommentText } from '#components/comments/draft-comments.js';
import { useShownComments } from '#components/comments/shown-comments.js';
import { useDraftActions, useDraftSelector } from '#hooks/use-chat.js';

const whereOf = partLabelOf;

/**
 * The surface both lists share: one quiet card, a row each between hairlines. The composer's draft and the sent
 * message draw their comments on it, so a comment looks the same before and after it is sent.
 */
const commentSurfaceClassName = 'flex flex-col divide-y overflow-hidden rounded-md bg-muted text-sm';

/** A comment row: its number, then the part and the words in one column, then the row's own control. */
const commentRowClassName = 'flex items-start gap-2 p-2';

/** The part a comment is on, over its words. */
function CommentPart({ where }: { readonly where: string }): React.JSX.Element {
  return (
    <p className='flex h-5 items-center gap-1 text-xs text-muted-foreground'>
      <Box aria-hidden className='size-3 shrink-0' />
      <span className='truncate'>{where}</span>
    </p>
  );
}

/** The remove button of a draft comment's row, on the row's first line. */
function RemoveCommentButton({
  number,
  onRemove,
}: {
  readonly number: number;
  readonly onRemove: () => void;
}): React.JSX.Element {
  return (
    <Button
      variant='ghost'
      size='icon-xs'
      shape='round'
      className='-my-0.5 shrink-0 text-muted-foreground hover:text-foreground'
      aria-label={`Remove comment ${number}`}
      onClick={onRemove}
    >
      <CloseIcon aria-hidden />
    </Button>
  );
}

/**
 * A draft's comments, in its composer, on the surface its sent message will show them on: each row's words are
 * edited in place, and the row is outlined while they are.
 *
 * @param props - Which draft: the new message's, or the open edit's.
 * @returns The list, or nothing for a draft without comments.
 */
export function DraftCommentList({ mode }: { readonly mode: 'main' | 'edit' }): React.JSX.Element | undefined {
  const isEdit = mode === 'edit';
  const annotations = useDraftSelector((state) => (isEdit ? state.editDraftAnnotations : state.draftAnnotations));
  const attachments = useDraftSelector((state) => (isEdit ? state.editDraftAttachments : state.draftAttachments));
  const actions = useDraftActions();
  const setDraftAnnotations = isEdit ? actions.setEditDraftAnnotations : actions.setDraftAnnotations;
  const removeDraftAttachment = isEdit ? actions.removeEditDraftAttachment : actions.removeDraftAttachment;
  if (!annotations || annotations.comments.length === 0) {
    return undefined;
  }
  const remove = (number: number): void => {
    const removed = removeComments(annotations, (comment) => comment.number === number);
    setDraftAnnotations(removed.annotations);
    for (const url of removed.orphanedAttachments) {
      const index = attachments.findIndex((attachment) => attachmentUrl(attachment) === url);
      if (index !== -1) {
        removeDraftAttachment(index);
      }
    }
  };
  // Inset by the attachment rail's margin, so the card lines up with the pictures above it.
  return (
    <ul aria-label='Comments' className={cn(commentSurfaceClassName, 'mx-3 mb-2')} data-testid='draft-comments'>
      {annotations.comments.map((comment) => {
        const where = whereOf(comment);
        return (
          // The first and last rows take the card's corners, so the inset editing outline follows them, not the clip.
          <li
            key={comment.number}
            className={cn(
              commentRowClassName,
              'first:rounded-t-md last:rounded-b-md has-[textarea:focus-visible]:focus-outline',
            )}
          >
            <CommentNumber number={comment.number} />
            <div className='min-w-0 flex-1'>
              {where ? <CommentPart where={where} /> : null}
              <Textarea
                rows={1}
                value={comment.text}
                maxLength={annotationLimits.commentCharacters}
                aria-label={`Comment ${comment.number}`}
                placeholder='Comment'
                // The row draws the field: it sits on the card as the sent words do, and the row shows its focus.
                className='min-h-0 resize-none rounded-none border-0 bg-transparent p-0 leading-5 break-words shadow-none focus-visible:outline-none dark:bg-transparent'
                onChange={(event) => {
                  setDraftAnnotations(setCommentText(annotations, comment.number, event.target.value));
                }}
                onKeyDown={(event) => {
                  // As in the pin's card: Shift+Enter starts a new line, and Enter alone adds none.
                  if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                    event.preventDefault();
                  }
                }}
              />
            </div>
            <RemoveCommentButton
              number={comment.number}
              onRemove={() => {
                remove(comment.number);
              }}
            />
          </li>
        );
      })}
    </ul>
  );
}

/**
 * The last row of a sent message's comments: shows its pins on the model, in place of the draft's, or hides them. Its
 * glyph sits in the badge column and its label in the text column, so it reads as part of the list's surface.
 */
function ShowInViewerRow({
  messageId,
  annotations,
}: {
  readonly messageId: string;
  readonly annotations: MessageAnnotations;
}): React.JSX.Element | undefined {
  const shownComments = useShownComments();
  if (!shownComments || !annotations.comments.some((comment) => comment.model !== undefined)) {
    return undefined;
  }
  const isShown = shownComments.shown?.messageId === messageId;
  return (
    <li className='flex p-2 text-xs'>
      <Button
        variant='link'
        size='inline'
        glyph='sm'
        tone={isShown ? 'foreground' : 'muted'}
        aria-pressed={isShown}
        className='group/show gap-2'
        onClick={(event) => {
          // The bubble under it opens the edit; this only shows the pins.
          event.stopPropagation();
          if (isShown) {
            shownComments.hide();
          } else {
            shownComments.show({ messageId, annotations });
          }
        }}
      >
        <span aria-hidden className='flex size-5 items-center justify-center'>
          <MapPin className='group-aria-pressed/show:text-markup-badge-foreground' />
        </span>
        {isShown ? 'Hide from viewer' : 'Show in viewer'}
      </Button>
    </li>
  );
}

/**
 * A sent message's comments on one quiet surface inside the bubble, a row each between hairlines: its number, the part
 * it is on, then the words. The surface's last row shows them on the model.
 *
 * @param props - The message and its annotations.
 * @returns The list, or nothing for a message without comments.
 */
export function MessageCommentList({
  messageId,
  annotations,
}: {
  readonly messageId: string;
  readonly annotations: MessageAnnotations | undefined;
}): React.JSX.Element | undefined {
  if (!annotations || annotations.comments.length === 0) {
    return undefined;
  }
  return (
    <ol aria-label='Comments' className={commentSurfaceClassName} data-testid='message-comments'>
      {annotations.comments.map((comment) => {
        const where = whereOf(comment);
        return (
          <li key={comment.number} className={commentRowClassName}>
            <CommentNumber number={comment.number} />
            <div className='min-w-0 flex-1'>
              {where ? <CommentPart where={where} /> : null}
              <p className='leading-5 break-words whitespace-pre-wrap'>{comment.text}</p>
            </div>
          </li>
        );
      })}
      <ShowInViewerRow messageId={messageId} annotations={annotations} />
    </ol>
  );
}
