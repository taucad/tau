/**
 * The chat's one image carousel: every image the agent produced in the chat, oldest first, opened at the one pressed.
 *
 * A summary line's preview, a capture row's preview and an image inside an opened row all open the same set, so there
 * is no telling which entry point holds which images. It reads the transcript as it changes: while it is open, a new
 * capture joins the end of the set, one step past the newest. The set does not wrap: the chat's first image is its
 * front and Previous stops there.
 */

import { useCallback, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import type { MyMessagePart, MyUIMessage } from '@taucad/chat';
import { admitToolPart, isToolMessagePart } from '@taucad/chat/schemas/tool-part-admission';
import { useChatAttachmentDirectories } from '#components/chat/attachment-preview.js';
import { useMarkUpCopy } from '#components/comments/copy-to-markup.js';
import { ImageCarouselDialog } from '#components/ui/image-carousel-dialog.js';
import type { ImageCarouselDialogItem } from '#components/ui/image-carousel-dialog.js';
import { useChatSelector } from '#hooks/use-chat.js';
import { ChatImageCarouselContext } from '#routes/w.$workspace.$project/chat-message-media.js';
import type { ChatMedia } from '#routes/w.$workspace.$project/chat-message-media.js';
import { screenshotMedia } from '#routes/w.$workspace.$project/chat-message-tool-screenshot.js';
import { externalPartMedia } from '#routes/w.$workspace.$project/chat-message-tool-external.js';

/**
 * Every image a group's calls produced, in the order they were made: captures and an external agent's media.
 *
 * @param parts - The group's parts.
 * @returns The media, oldest first.
 */
export const activityGroupMedia = (parts: readonly MyMessagePart[]): readonly ChatMedia[] =>
  parts.flatMap((part) => {
    if (!isToolMessagePart(part)) {
      return [];
    }
    const { rendering } = admitToolPart(part);
    if (rendering?.kind === 'tool' && rendering.name === 'screenshot') {
      return rendering.part.state === 'output-available' ? screenshotMedia(rendering.part.output) : [];
    }
    return rendering?.kind === 'dynamic' ? externalPartMedia(rendering.part) : [];
  });

/**
 * Every image the agent produced in a transcript, oldest first: its calls' captures and media, and the images it
 * wrote into its answers. A user's own attachments belong to the composer, not here.
 *
 * @param messages - The transcript, in order.
 * @returns The images, each once.
 */
export const transcriptImages = (messages: readonly MyUIMessage[]): readonly ChatMedia[] => {
  const seen = new Set<string>();
  return messages
    .filter((message) => message.role === 'assistant')
    .flatMap((message) =>
      message.parts.flatMap((part): readonly ChatMedia[] =>
        part.type === 'file'
          ? [{ url: part.url, mediaType: part.mediaType, ...(part.filename ? { filename: part.filename } : {}) }]
          : activityGroupMedia([part]),
      ),
    )
    .filter((media) => {
      if (!media.mediaType.startsWith('image/') || seen.has(media.url)) {
        return false;
      }
      seen.add(media.url);
      return true;
    });
};

const carouselItem = (media: ChatMedia, index: number): ImageCarouselDialogItem => ({
  id: media.url,
  src: media.url,
  mediaType: media.mediaType,
  alt: media.filename ?? `Agent image ${String(index + 1)}`,
  ...(media.filename === undefined ? {} : { label: media.filename }),
});

/**
 * Holds the chat's image carousel for everything inside it.
 *
 * @param properties - The transcript the carousel serves.
 * @returns The transcript, with the carousel beside it.
 */
export function ChatImageCarouselProvider({ children }: { readonly children: ReactNode }): React.JSX.Element {
  const messages = useChatSelector((state) => state.messages);
  const directory = useChatAttachmentDirectories()?.transcript;
  const images = useMemo(() => transcriptImages(messages), [messages]);
  const items = useMemo(() => images.map((media, index) => carouselItem(media, index)), [images]);
  const [openedUrl, setOpenedUrl] = useState<string>();
  const close = useCallback((): void => {
    setOpenedUrl(undefined);
  }, []);
  const { markUp, markup, endMarkUp } = useMarkUpCopy(close);
  const changeOpen = useCallback(
    (isOpen: boolean): void => {
      if (!isOpen) {
        setOpenedUrl(undefined);
        endMarkUp();
      }
    },
    [endMarkUp],
  );
  const openedIndex = openedUrl === undefined ? -1 : items.findIndex((item) => item.src === openedUrl);

  return (
    <ChatImageCarouselContext value={setOpenedUrl}>
      {children}
      <ImageCarouselDialog
        directory={directory}
        items={items}
        isOpen={openedIndex !== -1}
        initialIndex={Math.max(openedIndex, 0)}
        isLooping={false}
        onOpenChange={changeOpen}
        {...(markup ? { markup } : {})}
        {...(markUp
          ? {
              onMarkUp(image: { readonly src: string; readonly mediaType: string }) {
                void markUp(image);
              },
            }
          : {})}
      />
    </ChatImageCarouselContext>
  );
}
