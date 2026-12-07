import { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import type { ActorRefFrom } from 'xstate';
import type { draftMachine } from '@taucad/chat-ui/hooks/draft.machine';
import { readFileAsDataUrl } from '@taucad/chat-ui/utils/attachment-intake';
import { toast } from '@taucad/ui/components/sonner';
import { lazyCode } from '@taucad/ui-core/lib/lazy-code';
import { useChatAttachmentDirectories } from '#components/chat/attachment-preview.js';
import { useFeatureState } from '#flags/use-feature.js';
import { useOptionalChatComposer } from '#hooks/active-chat-provider.js';
import { attachmentModelForExecution } from '#utils/chat.utils.js';

/* Loaded when mark up first opens: most images are never marked up. */
const DraftImageMarkup = lazyCode(async () => {
  const module = await import('#components/comments/draft-image-markup.js');
  return { default: module.DraftImageMarkup };
});

/** Where a copied image lands: after the draft's attachments and every image still queued for it. */
const selectCopyIndex = (draftRef: ActorRefFrom<typeof draftMachine>): number => {
  const { draftAttachments, attachmentQueue } = draftRef.getSnapshot().context;
  return draftAttachments.length + attachmentQueue.filter((entry) => entry.target === 'main').length;
};

/** An image shown somewhere other than the composer, by a URL the page can read now. */
export type MarkUpSource = Readonly<{ src: string; mediaType: string }>;

/**
 * Mark up of an image from the transcript or a file pane (charter I1): it is copied into the new message's draft
 * first, then marked up there, and finishing says "Add to chat". The host's image viewer shows the mark up in place.
 *
 * @param onFinish - Runs when "Add to chat" is pressed, after mark up ends: the host closes its viewer.
 * @returns `markUp`, or `undefined` while mark up is not offered here; the viewer's mark up mode while one is open;
 *   and `endMarkUp`, for the host to call when its viewer closes.
 */
export function useMarkUpCopy(onFinish?: () => void): Readonly<{
  markUp: ((source: MarkUpSource) => Promise<void>) | undefined;
  markup: React.ReactNode;
  endMarkUp: () => void;
}> {
  const isOn = useFeatureState('commentPins') === 'on';
  const composer = useOptionalChatComposer();
  const draftRef = composer?.draftActorRef;
  const directories = useChatAttachmentDirectories();
  // The draft the composer holds now: a copy that finishes after the composer moved to another chat is dropped.
  const currentDraft = useRef(draftRef);
  useEffect(() => {
    currentDraft.current = draftRef;
  }, [draftRef]);
  // Where the copy lands, in the draft it was added to.
  const [opened, setOpened] = useState<{ index: number; draft: typeof draftRef }>();
  // Advances on each close: a copy that started before the viewer closed lands nowhere.
  const viewerGeneration = useRef(0);
  const close = useCallback((): void => {
    viewerGeneration.current += 1;
    setOpened(undefined);
  }, []);
  const execution = composer?.execution.execution;
  const selectedModel = composer?.model.model;
  const markUp = useCallback(
    async ({ src, mediaType }: MarkUpSource): Promise<void> => {
      if (!draftRef || !execution || !selectedModel) {
        return;
      }
      const generation = viewerGeneration.current;
      try {
        const response = await fetch(src);
        const blob = await response.blob();
        const dataUrl = await readFileAsDataUrl(blob.type === '' ? new Blob([blob], { type: mediaType }) : blob);
        if (viewerGeneration.current !== generation) {
          return;
        }
        if (currentDraft.current !== draftRef) {
          toast.error('The image was not copied: the chat changed before it was ready. Mark it up again here.');
          return;
        }
        const index = selectCopyIndex(draftRef);
        draftRef.send({
          type: 'addDraftAttachment',
          dataUrl,
          model: attachmentModelForExecution(execution, selectedModel),
        });
        setOpened({ index, draft: draftRef });
      } catch {
        toast.error("Couldn't copy the image into your message");
      }
    },
    [draftRef, execution, selectedModel],
  );
  const isOffered = isOn && draftRef !== undefined && directories !== undefined;
  const finish = useRef(onFinish);
  useEffect(() => {
    finish.current = onFinish;
  });
  const done = useCallback((): void => {
    setOpened(undefined);
    finish.current?.();
  }, []);
  return {
    markUp: isOffered ? markUp : undefined,
    markup:
      opened === undefined || opened.draft !== draftRef || directories === undefined ? undefined : (
        <Suspense fallback={null}>
          <DraftImageMarkup
            mode='main'
            attachmentIndex={opened.index}
            directory={[directories.composer, directories.transcript]}
            finishLabel='Add to chat'
            isDiscardedOnCancel
            onDone={done}
            onCancel={close}
          />
        </Suspense>
      ),
    endMarkUp: close,
  };
}
