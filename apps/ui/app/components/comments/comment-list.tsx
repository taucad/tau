import { annotationLimits } from '@taucad/chat/annotations';
import { Box, MapPin } from 'lucide-react';
import { CloseIcon } from '@taucad/ui/components/close-icon';
import { Button } from '@taucad/ui/components/button';
import { Input } from '@taucad/ui/components/input';
import type { MessageAnnotations } from '@taucad/chat/annotations';
import { attachmentUrl } from '@taucad/chat-ui/utils/attachment.utils';
import { CommentNumber } from '#components/comments/comment-number.js';
import { partLabelOf, removeComments, setCommentText } from '#components/comments/draft-comments.js';
import { useShownComments } from '#components/comments/shown-comments.js';
import { useDraftActions, useDraftSelector } from '#hooks/use-chat.js';

const whereOf = partLabelOf;

/** The remove button of a comment row: the composer's 28px round ghost control, on the same column as Send. */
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
      size='icon-sm'
      shape='round'
      className='shrink-0 text-muted-foreground hover:text-foreground'
      aria-label={`Remove comment ${number}`}
      onClick={onRemove}
    >
      <CloseIcon aria-hidden />
    </Button>
  );
}

/**
 * A draft's comments, in its composer: each can be reworded or removed without the viewer.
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
  // The composer's columns: the badge starts where its text does (12px) and centres on +, and remove centres on Send.
  return (
    <ul aria-label='Comments' className='flex flex-col pr-2 pb-1 pl-3' data-testid='draft-comments'>
      {annotations.comments.map((comment) => (
        <li key={comment.number} className='flex h-7 items-center gap-2'>
          <CommentNumber number={comment.number} />
          <Input
            variant='inline'
            type='text'
            value={comment.text}
            maxLength={annotationLimits.commentCharacters}
            aria-label={`Comment ${comment.number}`}
            placeholder={whereOf(comment) ? `Comment on ${whereOf(comment)}` : 'Comment'}
            className='flex-1 rounded-sm'
            onChange={(event) => {
              setDraftAnnotations(setCommentText(annotations, comment.number, event.target.value));
            }}
          />
          <RemoveCommentButton
            number={comment.number}
            onRemove={() => {
              remove(comment.number);
            }}
          />
        </li>
      ))}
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
          <MapPin className='size-3.5 group-aria-pressed/show:text-markup-badge-foreground' />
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
    <ol
      aria-label='Comments'
      className='flex flex-col divide-y overflow-hidden rounded-md bg-muted text-sm'
      data-testid='message-comments'
    >
      {annotations.comments.map((comment) => {
        const where = whereOf(comment);
        return (
          <li key={comment.number} className='flex items-start gap-2 p-2'>
            <CommentNumber number={comment.number} />
            <div className='min-w-0 flex-1'>
              {where ? (
                <p className='flex h-5 items-center gap-1 text-xs text-muted-foreground'>
                  <Box aria-hidden className='size-3 shrink-0' />
                  <span className='truncate'>{where}</span>
                </p>
              ) : null}
              <p className='leading-5 break-words whitespace-pre-wrap'>{comment.text}</p>
            </div>
          </li>
        );
      })}
      <ShowInViewerRow messageId={messageId} annotations={annotations} />
    </ol>
  );
}
