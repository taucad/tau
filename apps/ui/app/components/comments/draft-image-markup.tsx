import { useMemo } from 'react';
import type { AttachmentDirectories } from '@taucad/chat-ui/hooks/use-attachment-source';
import { attachmentUrl } from '@taucad/chat-ui/utils/attachment.utils';
import { ImageMarkup } from '#components/comments/image-markup-dialog.js';
import type { MarkupRecord } from '#components/comments/image-markup-dialog.js';
import { useDraftActions, useDraftSelector } from '#hooks/use-chat.js';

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
}: Readonly<{
  /** The new message's draft, or the open edit's. */
  mode: 'main' | 'edit';
  /** The image's index among the draft's attachments. */
  attachmentIndex: number;
  directory: AttachmentDirectories;
  /** The finishing button's words; "Done" unless the image was just copied in. */
  finishLabel?: string;
  /** The finishing button was pressed. */
  onDone: () => void;
}>): React.JSX.Element | undefined {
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
      key={url}
      url={url}
      mediaType={attachment.mediaType}
      directory={directory}
      record={record}
      {...(finishLabel === undefined ? {} : { finishLabel })}
      onDone={onDone}
    />
  );
}
