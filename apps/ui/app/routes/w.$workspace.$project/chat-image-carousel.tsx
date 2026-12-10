/**
 * The chat's one image carousel: every image the agent produced in the chat, oldest first, opened at the one pressed.
 *
 * A summary line's preview, a capture row's preview, an image inside an opened row and a picture on a delivery card
 * all open the same set, so there is no telling which entry point holds which images. It reads the transcript as it
 * changes: while it is open, a new capture joins the end of the set, one step past the newest. The set does not wrap:
 * the chat's first image is its front and Previous stops there. Each slide has a Download that saves it under the name
 * the chat gives it (chat file delivery blueprint, decision 6 and question 9).
 */

import { useCallback, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { useSelector } from '@xstate/react';
import type { MyMessagePart, MyUIMessage } from '@taucad/chat';
import { toolName } from '@taucad/chat/constants';
import { admitToolPart, isToolMessagePart } from '@taucad/chat/schemas/tool-part-admission';
import type { AdmittedToolPart } from '@taucad/chat/schemas/tool-part-admission';
import { isCaptureReference } from '@taucad/chat';
import { attachmentImageMediaTypes } from '@taucad/agent-host/wire';
import { opensInViewer } from '@taucad/files-ui/components/files/open-render-button.ignore';
import type { ViewerKernelRegistrations } from '@taucad/files-ui/components/files/open-render-button.ignore';
import { useChatAttachmentDirectories } from '#components/chat/attachment-preview.js';
import { useMarkUpCopy } from '#components/comments/copy-to-markup.js';
import { ImageCarouselDialog } from '#components/ui/image-carousel-dialog.js';
import type { ImageCarouselDialogItem } from '#components/ui/image-carousel-dialog.js';
import { useAnalytics } from '#hooks/use-analytics.js';
import { useChatSelector } from '#hooks/use-chat.js';
import { useProject } from '#hooks/use-project.js';
import { ChatImageCarouselContext, deliveredMediaUrl } from '#routes/w.$workspace.$project/chat-message-media.js';
import type { ChatMedia } from '#routes/w.$workspace.$project/chat-message-media.js';
import { screenshotMedia } from '#routes/w.$workspace.$project/chat-message-tool-screenshot.js';
import { externalPartMedia } from '#routes/w.$workspace.$project/chat-message-tool-external.js';
import { deliveredViewName, deliveryFormatOf, groupDeliveredFiles } from '#utils/delivered-parts.utils.js';
import type { DeliveryDisplayKind } from '#utils/delivered-parts.utils.js';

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

// ---------------------------------------------------------------------------
// What a `send_files` call delivered, as the card and the carousel read it
// ---------------------------------------------------------------------------

/** The image types the attachment table admits: the ones a card shows as a picture. */
const pictureTypes: ReadonlySet<string> = new Set(attachmentImageMediaTypes);

/** The image cap a picture is read under; a larger image is a file row. */
const pictureCapBytes = 4 * 1024 * 1024;

const pictureTypeOf = (path: string): string | undefined => {
  const format = deliveryFormatOf(path);
  const type = format === 'jpg' ? 'image/jpeg' : `image/${format}`;
  return pictureTypes.has(type) ? type : undefined;
};

/** A presented capture's card picture: the same view in the card's look, stored beside the capture. */
export type CapturePictures = ReadonlyMap<string, Readonly<{ url: string; mediaType: string }>>;

/**
 * The card picture a capture's row names, read by its shape: `cardPicture.path` on a stored image, or
 * `cardPicture.dataUrl` beside `path` on one still inline.
 */
const cardPictureOf = (
  image: Readonly<Record<string, unknown>>,
): Readonly<{ reference: string; url: string; mediaType: string }> | undefined => {
  const { path: reference, cardPicture: picture } = image;
  if (typeof reference !== 'string' || typeof picture !== 'object' || picture === null) {
    return undefined;
  }
  if ('path' in picture && typeof picture.path === 'string') {
    const mediaType = pictureTypeOf(picture.path);
    return mediaType === undefined ? undefined : { reference, url: picture.path, mediaType };
  }
  if ('dataUrl' in picture && typeof picture.dataUrl === 'string' && picture.dataUrl.startsWith('data:image/')) {
    return { reference, url: picture.dataUrl, mediaType: picture.dataUrl.slice(5, picture.dataUrl.indexOf(';')) };
  }
  return undefined;
};

/**
 * Every capture's card picture in a transcript, by the capture's reference (blueprint, "Feature views"). A capture with
 * none (a 2D view, one stored before card pictures, one whose picture failed) is not in the map and shows as captured.
 *
 * @param messages - The transcript.
 * @returns The card pictures.
 */
export const capturePicturesOf = (messages: readonly MyUIMessage[]): CapturePictures => {
  const pictures = new Map<string, Readonly<{ url: string; mediaType: string }>>();
  for (const message of messages) {
    if (message.role !== 'assistant') {
      continue;
    }
    for (const part of message.parts) {
      if (!isToolMessagePart(part)) {
        continue;
      }
      const { rendering } = admitToolPart(part);
      if (
        rendering?.kind !== 'tool' ||
        rendering.name !== 'screenshot' ||
        rendering.part.state !== 'output-available'
      ) {
        continue;
      }
      for (const image of rendering.part.output.images) {
        const picture = cardPictureOf(image);
        if (picture !== undefined) {
          pictures.set(picture.reference, { url: picture.url, mediaType: picture.mediaType });
        }
      }
    }
  }
  return pictures;
};

/** One delivered file: its receipt entry, the part it says it belongs to, and what the card shows for it. */
export type DeliveredFile = Readonly<{
  /** The receipt's path: a project path or a capture's reference. */
  path: string;
  /** The receipt's name: the file's own, or a capture's name from the caption. */
  name: string;
  mimeType: string;
  /** The receipt's size; a capture has none. */
  byteLength?: number;
  /** The model's render, a project path. */
  renderPath?: string;
  source?: string;
  isCapture: boolean;
  /** What a picture of it shows: its card picture for a presented capture, else its own address. */
  url: string;
  urlType: string;
}>;

/** One labelled view: a picture, not a file. */
export type DeliveredView = Readonly<{
  path: string;
  label: string;
  source?: string;
  isCapture: boolean;
  url: string;
  urlType: string;
  /** What the carousel's Download saves it as. */
  downloadName: string;
}>;

/** One `send_files` call, as its card shows it. */
export type Delivery = Readonly<{ caption: string; files: readonly DeliveredFile[]; views: readonly DeliveredView[] }>;

type SentPart = Extract<AdmittedToolPart<typeof toolName.sendFiles>, { state: 'output-available' }>;

/** What a delivered path is shown by: a capture's card picture when it has one, else the path's own address. */
const shownAs = (
  path: string,
  mediaType: string,
  context: Readonly<{ directory: string | undefined; pictures: CapturePictures }>,
): Readonly<{ url: string; urlType: string }> => {
  const { directory, pictures } = context;
  if (isCaptureReference(path)) {
    const picture = pictures.get(path);
    return picture === undefined ? { url: path, urlType: mediaType } : { url: picture.url, urlType: picture.mediaType };
  }
  return { url: deliveredMediaUrl(directory, path), urlType: mediaType };
};

/**
 * A settled `send_files` call as its card reads it: the receipt's files with the sources the input gave them, in call
 * order, and the input's views, each with what it shows and the name it is saved under.
 *
 * @param part - The settled call.
 * @param context - The chat's attachment directory and its captures' card pictures.
 * @returns The delivery.
 */
export const deliveryOf = (
  part: SentPart,
  context: Readonly<{ directory: string | undefined; pictures: CapturePictures }>,
): Delivery => {
  const { input, output } = part;
  const files = output.files.map((file, index): DeliveredFile => {
    const isCapture = isCaptureReference(file.path);
    const sent = input.files.at(index);
    const source = sent?.path === file.path ? sent.source : undefined;
    return {
      path: file.path,
      name: file.name,
      mimeType: file.mimeType,
      ...('byteLength' in file ? { byteLength: file.byteLength } : {}),
      ...('render' in file && file.render !== undefined ? { renderPath: file.render.path } : {}),
      ...(source === undefined ? {} : { source }),
      isCapture,
      ...shownAs(file.path, file.mimeType, context),
    };
  });
  const named = (input.views ?? []).map((view) => ({
    label: view.label,
    path: view.path,
    isCapture: isCaptureReference(view.path),
  }));
  const views = (input.views ?? []).map((view, index): DeliveredView => {
    const mediaType = pictureTypeOf(view.path) ?? 'image/png';
    const shown = shownAs(view.path, mediaType, context);
    return {
      path: view.path,
      label: view.label,
      ...(view.source === undefined ? {} : { source: view.source }),
      isCapture: named[index]!.isCapture,
      ...shown,
      downloadName: deliveredViewName(named[index]!, named, deliveryFormatOf(shown.urlType.replace('/', '.'))),
    };
  });
  return { caption: input.caption, files, views };
};

/**
 * How a card shows a delivered file (R8): a picture for an image within the image cap, a model for a file the viewer
 * opens, otherwise a file.
 *
 * @param file - The delivered file.
 * @param capabilities - The connected runtime's kernels; without them nothing is a model.
 * @returns The display kind.
 */
export const deliveryKindOf = (
  file: Pick<DeliveredFile, 'path' | 'mimeType' | 'byteLength' | 'isCapture'>,
  capabilities: ViewerKernelRegistrations | undefined,
): DeliveryDisplayKind => {
  if (pictureTypes.has(file.mimeType) && (file.byteLength ?? 0) <= pictureCapBytes) {
    return 'image';
  }
  return !file.isCapture && opensInViewer(file.path, capabilities) ? 'model' : 'file';
};

/**
 * A delivery's pictures in the chat's carousel: its images, then its views, each named as it is saved.
 *
 * @param delivery - The delivery.
 * @param capabilities - The connected runtime's kernels, which decide what is a model and so what is a companion.
 * @returns The media, in card order.
 */
export const deliveryMedia = (
  delivery: Delivery,
  capabilities: ViewerKernelRegistrations | undefined,
): readonly ChatMedia[] => {
  const { images } = groupDeliveredFiles(delivery.files, (file) => deliveryKindOf(file, capabilities));
  return [...images.map((file) => deliveredFileMedia(file)), ...delivery.views.map((view) => deliveredViewMedia(view))];
};

/**
 * A delivered image as media: shown by its picture, known by its path, saved under its receipt name.
 *
 * @param file - The delivered image.
 * @returns The media.
 */
export const deliveredFileMedia = (file: DeliveredFile): ChatMedia => ({
  url: file.url,
  mediaType: file.urlType,
  filename: file.name,
  identity: file.isCapture ? file.path : file.url,
  downloadName: file.name,
});

/**
 * A labelled view as media: its label names the slide.
 *
 * @param view - The view.
 * @returns The media.
 */
export const deliveredViewMedia = (view: DeliveredView): ChatMedia => ({
  url: view.url,
  mediaType: view.urlType,
  filename: view.label,
  identity: view.isCapture ? view.path : view.url,
  downloadName: view.downloadName,
});

/** What the transcript's images need beside the messages: the chat's directory and the runtime's kernels. */
export type TranscriptImageContext = Readonly<{
  directory?: string;
  capabilities?: ViewerKernelRegistrations;
}>;

/**
 * Every image the agent produced in a transcript, oldest first: its calls' captures and media, the images it wrote into
 * its answers, and the pictures it delivered. A user's own attachments belong to the composer, not here.
 *
 * An image is held once, by what it is. A capture that a card later presents keeps its place and takes the card's
 * picture, name and label, so the capture and its hand-over are one slide.
 *
 * @param messages - The transcript, in order.
 * @param context - The chat's attachment directory and the runtime's kernels.
 * @returns The images, each once.
 */
export const transcriptImages = (
  messages: readonly MyUIMessage[],
  context: TranscriptImageContext = {},
): readonly ChatMedia[] => {
  const pictures = capturePicturesOf(messages);
  const images: ChatMedia[] = [];
  const placed = new Map<string, number>();
  const partMedia = (part: MyMessagePart): readonly ChatMedia[] => {
    if (part.type === 'file') {
      return [{ url: part.url, mediaType: part.mediaType, ...(part.filename ? { filename: part.filename } : {}) }];
    }
    if (isToolMessagePart(part)) {
      const { rendering } = admitToolPart(part);
      if (rendering?.kind === 'tool' && rendering.name === toolName.sendFiles) {
        return rendering.part.state === 'output-available'
          ? deliveryMedia(deliveryOf(rendering.part, { directory: context.directory, pictures }), context.capabilities)
          : [];
      }
    }
    return activityGroupMedia([part]);
  };
  for (const message of messages) {
    if (message.role !== 'assistant') {
      continue;
    }
    for (const media of message.parts.flatMap((part) => partMedia(part))) {
      if (!media.mediaType.startsWith('image/')) {
        continue;
      }
      const key = media.identity ?? media.url;
      const at = placed.get(key);
      if (at === undefined) {
        placed.set(key, images.length);
        images.push(media);
      } else if (media.downloadName !== undefined) {
        /* A hand-over of an image already shown: its slide stays where it was and shows what the card shows. */
        images[at] = media;
      }
    }
  }
  return images;
};

const carouselItem = (media: ChatMedia, index: number): ImageCarouselDialogItem => {
  const downloadName = media.downloadName ?? media.filename;
  return {
    id: media.identity ?? media.url,
    src: media.url,
    mediaType: media.mediaType,
    alt: media.filename ?? `Agent image ${String(index + 1)}`,
    ...(media.filename === undefined ? {} : { label: media.filename }),
    ...(downloadName === undefined ? {} : { downloadName }),
  };
};

/**
 * The connected runtime's kernels, which decide what a delivered file shows as. Undefined until the main entry's
 * runtime reports them, and outside a project.
 *
 * @returns The manifest's registrations.
 */
export function useViewerKernels(): ViewerKernelRegistrations | undefined {
  const project = useProject({ enableNoContext: true });
  const unit = project?.geometryUnits.get(project.mainEntryPath);
  return useSelector(unit, (state) => state?.context.capabilities);
}

/**
 * Holds the chat's image carousel for everything inside it.
 *
 * @param properties - The transcript the carousel serves.
 * @returns The transcript, with the carousel beside it.
 */
export function ChatImageCarouselProvider({ children }: { readonly children: ReactNode }): React.JSX.Element {
  const messages = useChatSelector((state) => state.messages);
  const directory = useChatAttachmentDirectories()?.transcript;
  const capabilities = useViewerKernels();
  const analytics = useAnalytics();
  const images = useMemo(
    () =>
      transcriptImages(messages, {
        ...(directory === undefined ? {} : { directory }),
        ...(capabilities === undefined ? {} : { capabilities }),
      }),
    [capabilities, directory, messages],
  );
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
  const openedIndex =
    openedUrl === undefined ? -1 : items.findIndex((item) => item.src === openedUrl || item.id === openedUrl);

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
        onDownload={() => {
          analytics.capture('chat_files_downloaded', { kind: 'image', count: 1 });
        }}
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
