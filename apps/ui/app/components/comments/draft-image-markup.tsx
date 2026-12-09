import { useMemo } from 'react';
import type { AttachmentDirectories } from '@taucad/chat-ui/hooks/use-attachment-source';
import { attachmentUrl } from '@taucad/chat-ui/utils/attachment.utils';
import { ImageMarkup } from '#components/comments/image-markup-dialog.js';
import type { MarkupRecord } from '#components/comments/image-markup-dialog.js';
import { useChatComposer } from '#hooks/active-chat-provider.js';
import { useDraftActions, useDraftSelector } from '#hooks/use-chat.js';

/* Each draft's own number, for the mark up key: an actor ref names no unique session in its type. */
const draftNumbers = new WeakMap<WeakKey, number>();
let nextDraftNumber = 0;
const draftNumberOf = (draft: WeakKey): number => {
  let number = draftNumbers.get(draft);
  if (number === undefined) {
    number = nextDraftNumber;
    nextDraftNumber += 1;
    draftNumbers.set(draft, number);
  }
  return number;
};

/**
 * Mark up of a composer image over the draft's record, shown in place by the image viewer it was opened from.
 *
 * @param props - Which draft, which of its attachments, and how it finishes.
 * @returns The mark up surface, or nothing once the image has left the draft.
 */
export function DraftImageMarkup({
  mode,
  attachmentIndex,
  directory,
  finishLabel,
  onDone,
  onCancel,
  isDiscardedOnCancel = false,
}: Readonly<{
  /** The new message's draft, or the open edit's. */
  mode: 'main' | 'edit';
  /** The image's index among the draft's attachments. */
  attachmentIndex: number;
  directory: AttachmentDirectories;
  /** The saving button's words; "Save" unless the image was just copied in. */
  finishLabel?: string;
  /** The saving button was pressed. */
  onDone: () => void;
  /** Close was pressed, after the session's changes were undone: the host leaves mark up. */
  onCancel: () => void;
  /** Close also takes the image out of the draft: it was copied in only to be marked up. */
  isDiscardedOnCancel?: boolean;
}>): React.JSX.Element | undefined {
  const { draftActorRef } = useChatComposer();
  const isEdit = mode === 'edit';
  const annotations = useDraftSelector((state) => (isEdit ? state.editDraftAnnotations : state.draftAnnotations));
  const attachments = useDraftSelector((state) => (isEdit ? state.editDraftAttachments : state.draftAttachments));
  const actions = useDraftActions();
  const setAnnotations = isEdit ? actions.setEditDraftAnnotations : actions.setDraftAnnotations;
  const removeAttachment = isEdit ? actions.removeEditDraftAttachment : actions.removeDraftAttachment;
  const attachment = attachments[attachmentIndex];
  const record = useMemo<MarkupRecord>(
    () => ({
      annotations,
      setAnnotations,
      dropAttachments(urls) {
        // The highest index first, so removing one moves no other.
        const indices = urls
          .map((url) => attachments.findIndex((candidate) => attachmentUrl(candidate) === url))
          .filter((index) => index !== -1)
          .toSorted((a, b) => b - a);
        for (const index of indices) {
          removeAttachment(index);
        }
      },
    }),
    [annotations, attachments, removeAttachment, setAnnotations],
  );
  if (attachment === undefined) {
    return undefined;
  }
  const url = attachmentUrl(attachment);
  return (
    <ImageMarkup
      // A new draft (the composer moved to another chat) starts a new session: undo never crosses drafts.
      key={`${draftNumberOf(draftActorRef)}:${url}`}
      url={url}
      mediaType={attachment.mediaType}
      directory={directory}
      record={record}
      {...(finishLabel === undefined ? {} : { finishLabel })}
      onDone={onDone}
      onCancel={() => {
        if (isDiscardedOnCancel) {
          removeAttachment(attachmentIndex);
        }
        onCancel();
      }}
    />
  );
}
