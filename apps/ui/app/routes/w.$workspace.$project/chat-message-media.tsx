/**
 * Media an agent produced, shown in the transcript where it was produced.
 *
 * An image renders at reading size in a rounded frame and opens in the
 * workbench's side image viewer; audio gets a player; anything else is the
 * attachment chip a user's own file already renders as. One component serves an
 * agent's assistant blocks and the media on its tool calls, so a Codex render,
 * a Claude screenshot read and a Tau capture look and open the same way.
 */

import { createContext, useCallback, useContext, useState } from 'react';
import type { ReactNode } from 'react';
import { ButtonBase } from '@taucad/ui/components/button-base';
import { cn } from '@taucad/ui/utils/cn';
import {
  AttachmentFileChip,
  AttachmentImage,
  useChatAttachmentDirectories,
} from '#components/chat/attachment-preview.js';
import { useMarkUpCopy } from '#components/comments/copy-to-markup.js';
import { ImageCarouselDialog } from '#components/ui/image-carousel-dialog.js';
import { useProject } from '#hooks/use-project.js';
import { isProjectPathUrl, useAttachmentSource } from '@taucad/chat-ui/hooks/use-attachment-source';
import { attachmentUrlPrefix, isAttachmentUrl } from '@taucad/chat-ui/utils/attachment.utils';

/**
 * One piece of media: an `attachments/…` reference, a project path or a `data:` URL, and what its bytes are.
 *
 * `url` is what is shown. `identity` is what the media is, when that differs: a presented capture shows its card picture but
 * is still that capture, so the chat's carousel holds the two as one slide. `downloadName` is the name the carousel's
 * Download saves it under.
 */
export type ChatMedia = {
  readonly url: string;
  readonly mediaType: string;
  readonly filename?: string;
  readonly identity?: string;
  readonly downloadName?: string;
};

/**
 * Opens the chat's image carousel at one of its images, given the image's `url`. Absent outside a chat transcript,
 * where an image opens on its own.
 */
export const ChatImageCarouselContext = createContext<((url: string) => void) | undefined>(undefined);

/**
 * The project path of a chat attachment, which the workbench opens like any file.
 *
 * The transcript directory is `/projects/<id>/.tau/chats/<chatId>/attachments`;
 * the project's own view is rooted one `/projects/<id>/` below it.
 *
 * @param directory - The chat's transcript attachment directory.
 * @param url - An `attachments/…` reference.
 * @returns The project-relative path, or `undefined` when either is not a chat attachment.
 */
export const chatAttachmentProjectPath = (directory: string | undefined, url: string): string | undefined => {
  const root = /^\/projects\/[^/]+\/(?<path>\.tau\/chats\/[^/]+\/attachments)$/u.exec(directory ?? '')?.groups?.[
    'path'
  ];
  return root === undefined || !isAttachmentUrl(url) ? undefined : `${root}/${url.slice(attachmentUrlPrefix.length)}`;
};

/**
 * The address a delivered project path is shown by: a file in this chat's own attachment directory is its
 * `attachments/…` reference, so a capture and its hand-over are one picture; any other path stays a project path.
 *
 * @param directory - The chat's transcript attachment directory.
 * @param path - A delivered file's project-relative path.
 * @returns The address.
 */
export const deliveredMediaUrl = (directory: string | undefined, path: string): string => {
  const root = /^\/projects\/[^/]+\/(?<path>\.tau\/chats\/[^/]+\/attachments)$/u.exec(directory ?? '')?.groups?.[
    'path'
  ];
  if (root === undefined || !path.startsWith(`${root}/`)) {
    return path;
  }
  const reference = `${attachmentUrlPrefix}${path.slice(root.length + 1)}`;
  return isAttachmentUrl(reference) ? reference : path;
};

function ChatMediaAudio({ media, directory }: { readonly media: ChatMedia; readonly directory: string | undefined }) {
  const source = useAttachmentSource(directory, media);
  if (source.status !== 'ready') {
    return <AttachmentFileChip directory={directory} part={media} />;
  }
  return (
    // oxlint-disable-next-line jsx-a11y/media-has-caption -- agent audio carries no caption track to offer.
    <audio
      controls
      preload='metadata'
      src={source.src}
      className='w-full max-w-md'
      aria-label={media.filename ?? 'Agent audio'}
    />
  );
}

/**
 * One agent image, sized for reading and opened on click.
 *
 * In a chat it opens the chat's image carousel, at itself among every image the agent produced. Elsewhere an
 * attachment opens as a read-only file of the project, so the workbench's native image viewer (zoom, fit, download)
 * shows it beside the chat, and a legacy inline image, with no file to open, falls back to the image lightbox.
 */
function ChatMediaImage({
  media,
  directory,
  alt,
  className,
}: {
  readonly media: ChatMedia;
  readonly directory: string | undefined;
  readonly alt: string;
  readonly className?: string;
}): ReactNode {
  const project = useProject({ enableNoContext: true });
  const openCarousel = useContext(ChatImageCarouselContext);
  const [isPreviewOpen, setPreviewOpen] = useState(false);
  const closePreview = useCallback((): void => {
    setPreviewOpen(false);
  }, []);
  const { markUp, markup, endMarkUp } = useMarkUpCopy(closePreview);
  const changePreviewOpen = useCallback(
    (isOpen: boolean): void => {
      setPreviewOpen(isOpen);
      if (!isOpen) {
        endMarkUp();
      }
    },
    [endMarkUp],
  );
  const [isUnavailable, setUnavailable] = useState(false);
  const path = isProjectPathUrl(media.url) ? media.url : chatAttachmentProjectPath(directory, media.url);
  const markUnavailable = useCallback(() => {
    setUnavailable(true);
  }, []);

  if (isUnavailable) {
    return <AttachmentFileChip directory={directory} part={media} isError />;
  }

  return (
    <>
      <ButtonBase
        aria-label={`Open ${alt}`}
        className={cn(
          'block w-fit max-w-full cursor-zoom-in overflow-hidden rounded-xl border bg-background hover:border-primary',
          className,
        )}
        onClick={(event) => {
          event.stopPropagation();
          if (openCarousel) {
            openCarousel(media.url);
            return;
          }
          if (project && path !== undefined) {
            project.editorRef.send({
              type: 'openFile',
              path,
              source: 'user',
              lineNumber: 1,
              column: 1,
              readOnly: true,
            });
            return;
          }
          setPreviewOpen(true);
        }}
      >
        <AttachmentImage
          directory={directory}
          part={media}
          alt={alt}
          className='block max-h-96 w-auto max-w-full object-contain'
          onUnavailable={markUnavailable}
        />
      </ButtonBase>
      {!openCarousel && (path === undefined || !project) ? (
        <ImageCarouselDialog
          directory={directory}
          initialIndex={0}
          isOpen={isPreviewOpen}
          items={[
            {
              id: media.url,
              src: media.url,
              mediaType: media.mediaType,
              alt,
              label: media.filename,
              ...(media.downloadName === undefined ? {} : { downloadName: media.downloadName }),
            },
          ]}
          onOpenChange={changePreviewOpen}
          {...(markup ? { markup } : {})}
          {...(markUp
            ? {
                onMarkUp(image: { readonly src: string; readonly mediaType: string }) {
                  void markUp(image);
                },
              }
            : {})}
        />
      ) : null}
    </>
  );
}

/**
 * Agent media, rendered by what its bytes are.
 *
 * @param properties - The media and its type, what an image shows (for assistive technology) and its frame classes.
 * @returns The image, player or file chip.
 */
export function ChatMessageMedia({
  media,
  alt,
  className,
}: {
  readonly media: ChatMedia;
  readonly alt?: string;
  readonly className?: string;
}): ReactNode {
  const directory = useChatAttachmentDirectories()?.transcript;
  if (media.mediaType.startsWith('image/')) {
    return (
      <ChatMediaImage
        media={media}
        directory={directory}
        alt={alt ?? media.filename ?? 'Agent image'}
        {...(className === undefined ? {} : { className })}
      />
    );
  }
  if (media.mediaType.startsWith('audio/')) {
    return <ChatMediaAudio media={media} directory={directory} />;
  }
  return <AttachmentFileChip directory={directory} part={media} className='w-fit max-w-full' />;
}

/** How many thumbnails a collapsed line shows: the latest, with a count of the earlier ones before them. */
export const maxMediaThumbnails = 3;

/**
 * A small preview of agent images for a collapsed line, so the pictures are visible before the line is opened.
 *
 * The latest images win: a line shows its last three in the order they were made, oldest of the three first, and a
 * muted "+N" before them counts the earlier images it does not show. In a narrow activity line (under 28rem, the
 * `activity-line` container) it shows the last two, so the line's words keep their room, and the count grows by one.
 * The previews sit on the line's own disclosure button, so they stay out of its name and its keyboard order: opening the
 * line shows each image at reading size, as a button. A pointer press on a preview opens the chat's image carousel at
 * that image instead of toggling the line, and on the count at the line's first image, so every image the line holds is
 * one step through the carousel away.
 *
 * @param properties - The line's media, in the order it was made; anything that is not an image is left out.
 * @returns Up to three thumbnails and the count before them, or nothing when the line holds no image.
 */
export function ChatMessageMediaThumbnails({ media }: { readonly media: readonly ChatMedia[] }): ReactNode {
  const directory = useChatAttachmentDirectories()?.transcript;
  const openCarousel = useContext(ChatImageCarouselContext);
  const images = media.filter((item) => item.mediaType.startsWith('image/'));
  if (images.length === 0) {
    return null;
  }
  const shown = images.slice(-maxMediaThumbnails);
  const earlier = images.length - shown.length;
  /* A pointer shortcut on decoration: the opened line's images are the keyboard's way in. */
  const opens = (url: string) =>
    openCarousel === undefined
      ? {}
      : {
          onClick(event: React.MouseEvent) {
            event.preventDefault();
            event.stopPropagation();
            openCarousel(url);
          },
        };
  const zoom = openCarousel === undefined ? undefined : 'cursor-zoom-in';
  return (
    <span aria-hidden='true' data-slot='media-thumbnails' className='flex items-center gap-1'>
      {earlier > 0 ? (
        <span
          data-slot='media-thumbnails-more'
          {...opens(images[0]!.url)}
          className={cn(
            'pr-0.5 text-sm text-muted-foreground/80 tabular-nums',
            zoom,
            shown.length === maxMediaThumbnails && '@max-md/activity-line:hidden',
          )}
        >
          +{earlier}
        </span>
      ) : null}
      {/* The narrow line's count, which also counts the oldest of the three it hides. */}
      {shown.length === maxMediaThumbnails ? (
        <span
          data-slot='media-thumbnails-more-narrow'
          {...opens(images[0]!.url)}
          className={cn(
            'hidden pr-0.5 text-sm text-muted-foreground/80 tabular-nums @max-md/activity-line:inline',
            zoom,
          )}
        >
          +{earlier + 1}
        </span>
      ) : null}
      {shown.map((item, index) => (
        <span
          key={item.url}
          data-slot='media-thumbnail'
          {...opens(item.url)}
          className={cn(
            'block h-6 w-8 overflow-hidden rounded-sm border bg-background',
            zoom && cn(zoom, 'transition-colors hover:border-foreground/40'),
            index === 0 && shown.length === maxMediaThumbnails && '@max-md/activity-line:hidden',
          )}
        >
          <AttachmentImage directory={directory} part={item} alt='' className='size-full object-cover object-top' />
        </span>
      ))}
    </span>
  );
}
