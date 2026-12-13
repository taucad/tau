import { memo, Suspense, useCallback, useMemo, useState } from 'react';
import { ImageCarouselDialog } from '#components/ui/image-carousel-dialog.js';
import { OmniScroller } from '@taucad/ui-kit/components/omni-scroller';
import { cn } from '@taucad/ui/utils/cn';
import { Button } from '@taucad/ui/components/button';
import { ButtonBase } from '@taucad/ui/components/button-base';
import { focusTrapAttribute } from '@taucad/chat-ui/components/use-composer-exit';
import { AttachmentFileChip, AttachmentImage } from '#components/chat/attachment-preview.js';
import { Skeleton } from '@taucad/ui/components/skeleton';
import type { DraftAttachment, PendingDraftImage } from '@taucad/chat-ui/hooks/draft.machine';
import type { AttachmentDirectories } from '@taucad/chat-ui/hooks/use-attachment-source';
import { attachmentKind, attachmentUrl } from '@taucad/chat-ui/utils/attachment.utils';
import type { AnnotatedImage, AnnotationComment } from '@taucad/chat/annotations';
import { lazyCode } from '@taucad/ui-core/lib/lazy-code';
import { CloseIcon } from '@taucad/ui/components/close-icon';

/** What a composer image carries to its tile: its annotated record and the comments pinned on it. */
export type TileMarkupInput = Readonly<{ image: AnnotatedImage; comments: readonly AnnotationComment[] }>;

/* Loaded when a tile first has pins or marks to draw: most drafts have none. */
const TileMarkup = lazyCode(async () => {
  const module = await import('#components/comments/tile-markup.js');
  return { default: module.TileMarkup };
});

type ChatTextareaAttachmentRailSize = 'desktop' | 'mobile';

type ChatTextareaAttachmentRailProperties = {
  readonly attachments: readonly DraftAttachment[];
  /** Images still converting or storing, after the stored ones: each holds the slot its thumbnail will take. */
  readonly pendingImages?: readonly PendingDraftImage[];
  /** The directories the draft's attachment references resolve against, in order. */
  readonly directory: AttachmentDirectories;
  /** Why Send is disabled for these attachments, shown under them (D20). */
  readonly blockReason?: string;
  /** The block reason's element id, so Send can point at it. */
  readonly blockReasonId?: string;
  readonly onRemove: (index: number) => void;
  /**
   * Mark up of an image by attachment index, shown in place by the image viewer from its annotate button: `onDone`
   * closes the viewer, `onCancel` returns to it. Without it, the viewer offers no mark up.
   */
  readonly renderMarkUp?: (index: number, onDone: () => void, onCancel: () => void) => React.ReactNode;
  /** Each marked up image's record and pinned comments, by attachment URL: its pins and marks are drawn on its tile. */
  readonly markupByAttachment?: ReadonlyMap<string, TileMarkupInput>;
  readonly size: ChatTextareaAttachmentRailSize;
};

/* At phone width a tile is 64 px: a picture and a comment then fit a sheet at half above the editor and the bar. */
const thumbnailSize: Record<ChatTextareaAttachmentRailSize, string> = {
  desktop: 'size-30 max-md:size-16',
  mobile: 'size-21',
};

/* The tile's corner actions: an outline icon button, round, muted until hovered. */
const tileActionClassName = 'absolute right-1 z-10 rounded-full text-muted-foreground hover:text-foreground';

const pinClassName =
  'flex h-4 items-center justify-center rounded-full border border-white bg-markup-ink text-[10px] leading-none font-semibold text-white';

/**
 * The numbers of the comments pinned on an image, at a fixed readable size, so a glance says which are where. One row
 * that never wraps: up to three pins, or the first two and a `+N` pin, so the row fits the 64 px phone tile.
 */
function TilePinNumbers({
  numbers,
}: {
  readonly numbers: readonly number[] | undefined;
}): React.JSX.Element | undefined {
  if (numbers === undefined || numbers.length === 0) {
    return undefined;
  }
  const shown = numbers.length <= 3 ? numbers : numbers.slice(0, 2);
  return (
    <span aria-label={`Comments ${numbers.join(', ')}`} className='absolute bottom-1 left-1 z-10 flex gap-0.5'>
      {shown.map((number) => (
        <span key={number} className={cn(pinClassName, 'w-4')}>
          {number}
        </span>
      ))}
      {numbers.length > shown.length ? (
        <span className={cn(pinClassName, 'min-w-4 px-0.5')}>{`+${numbers.length - 2}`}</span>
      ) : null}
    </span>
  );
}

/**
 * The composer's attachment rail: image thumbnails that open the preview
 * carousel, document chips with name and size, and the reason Send is
 * disabled when the selected model cannot read one of them.
 */
export const ChatTextareaAttachmentRail = memo(function ({
  attachments,
  pendingImages = [],
  directory,
  blockReason,
  blockReasonId,
  onRemove,
  renderMarkUp,
  markupByAttachment,
  size,
}: ChatTextareaAttachmentRailProperties): React.JSX.Element | undefined {
  const [previewOpen, setPreviewOpen] = useState(false);
  const [previewInitialIndex, setPreviewInitialIndex] = useState(0);
  // The attachment the viewer is marking up, if any.
  const [markingUp, setMarkingUp] = useState<number>();
  const changePreviewOpen = useCallback((isOpen: boolean): void => {
    setPreviewOpen(isOpen);
    if (!isOpen) {
      setMarkingUp(undefined);
    }
  }, []);
  const finishMarkUp = useCallback((): void => {
    changePreviewOpen(false);
  }, [changePreviewOpen]);
  const cancelMarkUp = useCallback((): void => {
    setMarkingUp(undefined);
  }, []);
  const entries = useMemo(
    () =>
      attachments.map((attachment, index) => ({
        attachment,
        index,
        url: attachmentUrl(attachment),
        isImage: attachmentKind(attachment.mediaType) === 'image',
      })),
    [attachments],
  );
  const images = useMemo(() => entries.filter((entry) => entry.isImage), [entries]);
  const carouselItems = useMemo(
    () =>
      images.map((entry, imageIndex) => ({
        id: `image-${entry.index}-${entry.url}`,
        src: entry.url,
        mediaType: entry.attachment.mediaType,
        alt: entry.attachment.filename ?? `Uploaded ${imageIndex + 1}`,
      })),
    [images],
  );

  if (attachments.length === 0 && pendingImages.length === 0) {
    return undefined;
  }

  return (
    <>
      <OmniScroller
        aria-label='Attachments'
        className={cn('w-full scroll-shadows-x', size === 'desktop' ? 'px-3 pb-3 max-md:pb-2' : 'pb-1')}
      >
        <div
          className={cn(
            'flex w-max min-w-full max-w-none flex-nowrap items-center justify-start',
            size === 'desktop' ? 'gap-3 max-md:gap-2' : 'gap-2',
          )}
        >
          {entries.map((entry) => {
            if (!entry.isImage) {
              const name = entry.attachment.filename ?? 'document';
              return (
                <div
                  // oxlint-disable-next-line react/no-array-index-key -- the same bytes can be attached twice
                  key={`document-${entry.index}-${entry.url}`}
                  className='relative shrink-0'
                >
                  <AttachmentFileChip
                    directory={directory}
                    part={{
                      url: entry.url,
                      mediaType: entry.attachment.mediaType,
                      filename: entry.attachment.filename,
                    }}
                    className={cn(
                      'max-w-56',
                      size === 'desktop' ? 'h-30 pr-8 max-md:h-16 max-md:p-2 max-md:pr-8' : 'h-21 p-2 pr-8',
                    )}
                  />
                  <Button
                    variant='outline'
                    size='icon-xs'
                    className={cn(tileActionClassName, 'top-1')}
                    aria-label={`Remove ${name}`}
                    onPointerDown={(event) => {
                      event.stopPropagation();
                    }}
                    onClick={(event) => {
                      event.stopPropagation();
                      onRemove(entry.index);
                    }}
                  >
                    <CloseIcon />
                  </Button>
                </div>
              );
            }
            const imageIndex = images.indexOf(entry);
            const markup = markupByAttachment?.get(entry.url);
            return (
              <div
                // oxlint-disable-next-line react/no-array-index-key -- the same bytes can be attached twice
                key={`image-${entry.index}-${entry.url}`}
                className='group/image-item relative shrink-0 text-muted-foreground hover:text-foreground'
              >
                <ButtonBase
                  aria-label={`Open uploaded image ${imageIndex + 1}`}
                  className={cn(
                    // `relative`: the tile's pins and marks are drawn over the thumbnail, inside its rounded crop.
                    // `block`: an inline-block button sits on the wrapper's text line, whose descender space would add
                    // height under the thumbnail that the pending tile does not have, moving the composer as it lands.
                    'relative block overflow-hidden rounded-md border bg-background hover:bg-accent',
                    thumbnailSize[size],
                  )}
                  onMouseDown={(event) => {
                    event.preventDefault();
                  }}
                  onClick={(event) => {
                    event.stopPropagation();
                    setPreviewInitialIndex(imageIndex);
                    // A picture with comments opens in mark up, so its comments can be edited beside the picture.
                    if (renderMarkUp && markup !== undefined) {
                      setMarkingUp(entry.index);
                    }
                    setPreviewOpen(true);
                  }}
                >
                  <AttachmentImage
                    directory={directory}
                    part={{ url: entry.url, mediaType: entry.attachment.mediaType }}
                    alt={`Uploaded ${imageIndex + 1}`}
                    className='size-full object-cover'
                  />
                  {markup === undefined ? null : (
                    <Suspense fallback={null}>
                      <TileMarkup image={markup.image} comments={markup.comments} />
                    </Suspense>
                  )}
                </ButtonBase>
                <Button
                  variant='outline'
                  size='icon-xs'
                  className={cn(tileActionClassName, 'top-1')}
                  aria-label={`Remove uploaded image ${imageIndex + 1}`}
                  onPointerDown={(event) => {
                    event.stopPropagation();
                  }}
                  onClick={(event) => {
                    event.stopPropagation();
                    onRemove(entry.index);
                  }}
                >
                  <CloseIcon />
                </Button>
                <TilePinNumbers numbers={markup?.comments.map(({ number }) => number)} />
              </div>
            );
          })}
          {pendingImages.map((pending, index) => (
            /* The thumbnail's own box, drawn as a skeleton until the stored image takes the slot (UI policy §5). */
            <div
              // oxlint-disable-next-line react/no-array-index-key -- a pending image has no identity until it is stored
              key={`pending-${index}`}
              role='status'
              aria-busy='true'
              className={cn('relative shrink-0 overflow-hidden rounded-md border', thumbnailSize[size])}
            >
              <Skeleton aria-hidden='true' className='size-full rounded-none' />
              <span className='sr-only'>{pending.isConverting ? 'Converting image…' : 'Adding image…'}</span>
            </div>
          ))}
        </div>
      </OmniScroller>
      {blockReason === undefined ? null : (
        <p
          id={blockReasonId}
          role='status'
          className={cn('text-xs text-feature', size === 'desktop' ? 'px-3 pb-3' : 'pb-1')}
        >
          {blockReason}
        </p>
      )}
      <ImageCarouselDialog
        dialogProps={{ [focusTrapAttribute]: focusTrapAttribute }}
        directory={directory}
        initialIndex={previewInitialIndex}
        isOpen={previewOpen}
        items={carouselItems}
        onOpenChange={changePreviewOpen}
        {...(renderMarkUp
          ? {
              onMarkUp(_image: unknown, imageIndex: number) {
                setMarkingUp(images[imageIndex]?.index);
              },
            }
          : {})}
        {...(renderMarkUp && markingUp !== undefined
          ? { markup: renderMarkUp(markingUp, finishMarkUp, cancelMarkUp) }
          : {})}
      />
    </>
  );
});
