import * as React from 'react';
import { Download, Pencil } from 'lucide-react';
import { CloseIcon } from '@taucad/ui/components/close-icon';
import { Button } from '@taucad/ui/components/button';
import {
  Carousel,
  CarouselContent,
  CarouselItem,
  CarouselNext,
  CarouselPrevious,
} from '@taucad/ui/components/carousel';
import type { CarouselApi } from '@taucad/ui/components/carousel';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from '@taucad/ui/components/dialog';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@taucad/ui/components/tooltip';
import { cn } from '@taucad/ui/utils/cn';
import { ViewerLayer, ViewerLayerPortal } from '@taucad/ui-kit/components/viewer-layer';
import { attachmentAbsentLabel, useAttachmentSource } from '@taucad/chat-ui/hooks/use-attachment-source';
import type { AttachmentDirectories } from '@taucad/chat-ui/hooks/use-attachment-source';

type ImageCarouselDialogItem = {
  readonly id: string;
  /** A `data:` URL or an `attachments/…` reference resolved against the dialog's `directory`. */
  readonly src: string;
  readonly mediaType: string;
  readonly alt: string;
  readonly label?: string;
  /** The name the viewer's Download saves this image under; `image.<ext>` when absent. */
  readonly downloadName?: string;
};

type ImageCarouselDialogProperties = {
  readonly items: readonly ImageCarouselDialogItem[];
  /** The directory the items' `attachments/` references resolve against. */
  readonly directory: AttachmentDirectories;
  readonly isOpen: boolean;
  readonly initialIndex: number;
  readonly onOpenChange: (open: boolean) => void;
  readonly onImageError?: (item: ImageCarouselDialogItem, index: number) => void;
  /**
   * Whether the last image leads back to the first (the default). A chronological set turns this off, so the first image
   * is the set's front and the last its newest, with nothing beyond either until more arrive.
   */
  readonly isLooping?: boolean;
  readonly contentClassName?: string;
  /**
   * Offers mark up of the shown image, given a URL the page can read now and the image's index. The caller answers
   * by passing `markup`, which the viewer then shows in place of the image.
   */
  readonly onMarkUp?: (image: { readonly src: string; readonly mediaType: string }, index: number) => void;
  /** Told after the viewer's Download has saved an image, for the caller's analytics. */
  readonly onDownload?: (item: ImageCarouselDialogItem, index: number) => void;
  /**
   * Mark up in place: while set, this viewer becomes the mark up surface. Its slides, arrows, count, close and annotate
   * buttons give way to the content, which brings its own Save and Close, and a press on the backdrop no longer closes
   * it. Escape still does unless the content takes it (`ImageMarkup` treats it as its Close). The picture keeps its
   * place: both modes fit it to the same box.
   */
  readonly markup?: React.ReactNode;
  /** Additional props to spread onto the dialog backdrop and content (e.g., focus trap attributes). */
  readonly dialogProps?: React.HTMLAttributes<HTMLDivElement> & Record<`data-${string}`, string>;
};

const imageCarouselOverlayControlAttribute = 'data-image-carousel-overlay-control';

/** Marks caller-owned controls portalled beside the viewer, so interacting with them keeps it open. */
const imageCarouselOverlayControlProps = { [imageCarouselOverlayControlAttribute]: '' } as const;

/** The viewer's floating control finish; size and position are the caller's. */
const imageCarouselControlClassName =
  'rounded-full border-0 bg-background text-foreground shadow-md hover:bg-background/90 [&_svg]:size-5';

/** A set of two or more images loops unless its caller says otherwise. */
function loops(isLooping: boolean | undefined, itemCount: number): boolean {
  return isLooping !== false && itemCount > 1;
}

function clampImageIndex(index: number, itemCount: number): number {
  if (itemCount === 0) {
    return 0;
  }

  return Math.min(Math.max(index, 0), itemCount - 1);
}

type MarkUpButtonProperties = {
  readonly directory: AttachmentDirectories;
  readonly item: ImageCarouselDialogItem;
  readonly onMarkUp: (image: { readonly src: string; readonly mediaType: string }) => void;
};

/** One of the viewer's floating controls, named by a tooltip beside the column. */
function ControlTooltip({
  label,
  children,
}: Readonly<{ label: string; children: React.ReactElement }>): React.JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent side='right'>{label}</TooltipContent>
    </Tooltip>
  );
}

/** Annotates the current image, once its bytes can be read. */
function MarkUpButton({ directory, item, onMarkUp }: MarkUpButtonProperties): React.JSX.Element | undefined {
  const source = useAttachmentSource(directory, { url: item.src, mediaType: item.mediaType });
  if (source.status !== 'ready') {
    return undefined;
  }
  return (
    <ControlTooltip label='Annotate image'>
      <Button
        aria-label='Annotate image'
        className={imageCarouselControlClassName}
        size='icon-lg'
        type='button'
        variant='outline'
        onClick={(event) => {
          event.stopPropagation();
          onMarkUp({ src: source.src, mediaType: item.mediaType });
        }}
      >
        <Pencil />
      </Button>
    </ControlTooltip>
  );
}

/** The extension an image of this type is saved with. */
const imageExtensionOf = (mediaType: string): string => {
  const subtype = mediaType.slice(mediaType.indexOf('/') + 1).toLowerCase();
  return subtype === 'jpeg' ? 'jpg' : subtype === 'svg+xml' ? 'svg' : subtype;
};

/**
 * The name an image is saved under: the caller's, else `image.<ext>`. Never the stored attachment's name, which is a
 * hash.
 *
 * @param item - The shown image.
 * @returns For example `cable-notch.webp`.
 */
const downloadNameOf = (item: ImageCarouselDialogItem): string =>
  item.downloadName ?? `image.${imageExtensionOf(item.mediaType)}`;

type DownloadButtonProperties = {
  readonly directory: AttachmentDirectories;
  readonly item: ImageCarouselDialogItem;
  readonly onDownloaded: () => void;
};

/** Saves the shown image under its name, once its bytes can be read; until then it stays in place, disabled. */
function DownloadButton({ directory, item, onDownloaded }: DownloadButtonProperties): React.JSX.Element {
  const source = useAttachmentSource(directory, { url: item.src, mediaType: item.mediaType });
  const name = downloadNameOf(item);
  return (
    <ControlTooltip label='Download'>
      <Button
        aria-label={`Download ${name}`}
        className={imageCarouselControlClassName}
        disabled={source.status !== 'ready'}
        size='icon-lg'
        type='button'
        variant='outline'
        onClick={(event) => {
          event.stopPropagation();
          if (source.status !== 'ready') {
            return;
          }
          /* The shown bytes as they are: an object URL or a `data:` URL, saved by the browser under the name. */
          const anchor = document.createElement('a');
          anchor.href = source.src;
          anchor.download = name;
          document.body.append(anchor);
          anchor.click();
          anchor.remove();
          onDownloaded();
        }}
      >
        <Download />
      </Button>
    </ControlTooltip>
  );
}

type SlideImageProperties = {
  readonly directory: AttachmentDirectories;
  readonly item: ImageCarouselDialogItem;
  readonly onError: () => void;
  /** Receives the shown slide's picture, so the control column can stand beside it. */
  readonly imageRef?: React.RefCallback<HTMLImageElement>;
};

/**
 * The picture's fit, shared by the viewer and mark up (`ImageMarkup` sizes its picture by the same rule): the content
 * box less a 1.5rem margin on each side, never past the picture's own size. Annotate therefore keeps the picture where
 * it is.
 */
const imageFitClassName = 'max-h-[calc(80vh-3rem)] max-w-[calc(90vw-3rem)]';

/**
 * The picture's plate: a surface behind it and a hairline just inside its edge, so a transparent picture still shows
 * where it starts and ends and the controls beside it have an edge to stand by. The hairline is an inset outline, even
 * on every side; an outer ring haloed against the scrim. Paint only (no padding or border), so the fit and
 * `placeControls` measure the same box; mark up puts it on its own picture, so Annotate changes nothing.
 */
const imagePlateClassName = 'rounded-lg bg-background outline -outline-offset-1 outline-foreground/10';

function SlideImage({ directory, item, onError, imageRef }: SlideImageProperties): React.JSX.Element {
  const source = useAttachmentSource(directory, { url: item.src, mediaType: item.mediaType });
  if (source.status === 'absent') {
    return (
      <div className='pointer-events-auto rounded-lg bg-background px-4 py-3 text-sm text-muted-foreground'>
        {attachmentAbsentLabel}
      </div>
    );
  }
  return (
    <img
      ref={imageRef}
      alt={item.alt}
      className={cn('pointer-events-auto object-contain', imagePlateClassName, imageFitClassName)}
      loading='eager'
      src={source.status === 'ready' ? source.src : undefined}
      onError={onError}
    />
  );
}

function getOutsideInteractionTarget(event: Event): EventTarget | undefined {
  const originalEvent =
    event instanceof CustomEvent && event.detail && typeof event.detail === 'object' && 'originalEvent' in event.detail
      ? (event.detail as { readonly originalEvent?: Event }).originalEvent
      : undefined;

  return originalEvent?.target ?? event.target ?? undefined;
}

function isImageCarouselOverlayControlEvent(event: Event): boolean {
  const target = getOutsideInteractionTarget(event);

  return target instanceof Element && target.closest(`[${imageCarouselOverlayControlAttribute}]`) !== null;
}

/** The control column's distance from the picture and its least distance from the viewport's edge, in CSS pixels. */
const controlGap = 12;
const controlEdge = 16;
/** The column's width: one `icon-lg` control. */
const controlSize = 40;
/** The column's tallest extent: Close, Download and Annotate, 8px apart. */
const controlColumnHeight = controlSize * 3 + 8 * 2;

/**
 * Where the control column stands: beside the picture's top right edge (`beside`), in the viewport's top right corner
 * when the picture leaves no room beside it or there is no picture (`corner`), or nowhere yet while the picture has no
 * size (`pending`), so it never jumps from the corner as the picture loads.
 */
type ControlPlacement =
  | { readonly kind: 'beside'; readonly left: number; readonly top: number }
  | { readonly kind: 'corner' }
  | { readonly kind: 'pending' };

/**
 * Places the control column beside the shown picture. The picture is centred in the content box, so its edges follow
 * from the box's centre (unchanged by the box's opening zoom) and the picture's laid out size.
 *
 * @param content - The dialog's content box.
 * @param image - The shown picture, if it is an image.
 * @returns Where the column stands.
 */
function placeControls(content: HTMLElement | undefined, image: HTMLImageElement | undefined): ControlPlacement {
  if (!image) {
    return { kind: 'corner' };
  }
  const { offsetWidth: width, offsetHeight: height } = image;
  if (!content || width === 0 || height === 0) {
    return { kind: 'pending' };
  }
  const box = content.getBoundingClientRect();
  const left = box.left + box.width / 2 + width / 2 + controlGap;
  if (left + controlSize + controlEdge > window.innerWidth) {
    return { kind: 'corner' };
  }
  return { kind: 'beside', left, top: Math.max(controlEdge, box.top + box.height / 2 - height / 2) };
}

/** The label's distance from the picture, its line height (`text-sm`), and the room the bottom bar keeps. */
const labelGap = 8;
const labelLine = 20;
const navReserve = 16 + 40 + 8;
/** The narrowest the label is allowed, so a slim picture still shows a readable name. */
const labelMinWidth = 256;

/** The control column's top left corner in the viewport, or `undefined` while it is not yet placed. */
function columnBox(controls: ControlPlacement): { readonly left: number; readonly top: number } | undefined {
  if (controls.kind === 'beside') {
    return controls;
  }
  // `top-4 right-4`: the corner the column falls back to.
  return controls.kind === 'corner'
    ? { left: window.innerWidth - controlEdge - controlSize, top: controlEdge }
    : undefined;
}

type LabelPlacement = { readonly left: number; readonly top: number; readonly maxWidth: number };

/**
 * Places the shown picture's label as a caption under its bottom left corner, or above its top left corner when the
 * bottom bar leaves no room below.
 *
 * @param content - The dialog's content box.
 * @param image - The shown picture.
 * @returns Where the label stands, or `undefined` while the picture has no size.
 */
function placeLabel(
  content: HTMLElement | undefined,
  image: HTMLImageElement,
  controls: ControlPlacement,
): LabelPlacement | undefined {
  const { offsetWidth: width, offsetHeight: height } = image;
  if (!content || width === 0 || height === 0) {
    return undefined;
  }
  const box = content.getBoundingClientRect();
  const left = box.left + box.width / 2 - width / 2;
  const top = box.top + box.height / 2 - height / 2;
  const below = top + height + labelGap;
  const labelTop = below + labelLine <= window.innerHeight - navReserve ? below : top - labelGap - labelLine;
  // The caption stops short of the control column wherever the two share a row: beside the picture, or in the
  // viewport's corner (where a caption flipped above the picture can reach it).
  const column = columnBox(controls);
  const meetsColumn =
    column !== undefined && labelTop < column.top + controlColumnHeight && labelTop + labelLine > column.top;
  const right = meetsColumn ? column.left - controlGap : window.innerWidth - controlEdge;
  return { left, top: labelTop, maxWidth: Math.min(Math.max(width, labelMinWidth), right - left) };
}

/** Splits a name into the part that may truncate and the extension that stays whole. */
function splitExtension(label: string): readonly [string, string] {
  const dot = label.lastIndexOf('.');
  return dot > 0 && label.length - dot <= 6 ? [label.slice(0, dot), label.slice(dot)] : [label, ''];
}

/**
 * The shown picture's name in plain text under its bottom left corner, hidden until placed; nothing without a picture
 * or a name. A press on it still closes.
 *
 * @param props - The shown picture, its item and where the caption stands.
 * @returns The caption.
 */
function PictureCaption({
  image,
  item,
  placement,
}: Readonly<{
  image: HTMLImageElement | undefined;
  item: ImageCarouselDialogItem | undefined;
  placement: LabelPlacement | undefined;
}>): React.JSX.Element | undefined {
  if (!image || !item?.label) {
    return undefined;
  }
  const [stem, extension] = splitExtension(item.label);
  return (
    <div
      data-image-carousel-label=''
      className={cn(
        'pointer-events-none fixed z-2 flex text-sm font-medium text-white',
        placement ? undefined : 'invisible',
      )}
      style={placement}
    >
      <span className='min-w-0 truncate'>{stem}</span>
      <span className='shrink-0'>{extension}</span>
    </div>
  );
}

/**
 * The viewer's outside-press guard: a press on an overlay control never closes it, and while marking up no outside
 * press does (only Close, Escape and the finishing button leave mark up).
 *
 * @param isMarkingUp - Whether the viewer is in mark up mode.
 * @returns The dialog's outside-pointer handler.
 */
function keepOpenOnOutsidePress(isMarkingUp: boolean): (event: Event) => void {
  return (event) => {
    if (isMarkingUp || isImageCarouselOverlayControlEvent(event)) {
      event.preventDefault();
    }
  };
}

function ImageCarouselDialog({
  items,
  directory,
  isOpen,
  initialIndex,
  onOpenChange,
  onImageError,
  isLooping,
  contentClassName,
  onMarkUp,
  onDownload,
  markup,
  dialogProps,
}: ImageCarouselDialogProperties): React.JSX.Element | undefined {
  const [carouselApi, setCarouselApi] = React.useState<CarouselApi>();
  const contentReference = React.useRef<HTMLDivElement>(null);
  const [activeImage, setActiveImage] = React.useState<HTMLImageElement>();
  const [placement, setPlacement] = React.useState<ControlPlacement>({ kind: 'pending' });
  const [labelPlacement, setLabelPlacement] = React.useState<LabelPlacement>();
  /*
   * The shown slide's picture: the control column follows it as it loads or resizes (the viewport resizing resizes it
   * and the content box) and as the slide changes. A ref callback, not an effect: the observer lives exactly as long
   * as the picture is mounted, and mark up unmounts the slides.
   */
  const observeActiveImage = React.useCallback<React.RefCallback<HTMLImageElement>>((image) => {
    if (!image) {
      return undefined;
    }
    setActiveImage(image);
    // Children's refs attach before their parents', so the content box may only be known at the first observation.
    let observedContent: HTMLElement | undefined;
    const observer =
      typeof ResizeObserver === 'undefined'
        ? undefined
        : new ResizeObserver(() => {
            place();
          });
    const place = (): void => {
      const content = contentReference.current ?? undefined;
      if (content && content !== observedContent) {
        observedContent = content;
        observer?.observe(content);
      }
      const controls = placeControls(content, image);
      setPlacement(controls);
      setLabelPlacement(placeLabel(content, image, controls));
    };
    observer?.observe(image);
    // A width-only resize can leave a narrow picture and the content box their size while both move.
    globalThis.addEventListener('resize', place);
    place();
    return () => {
      observer?.disconnect();
      globalThis.removeEventListener('resize', place);
      setActiveImage((current) => (current === image ? undefined : current));
    };
  }, []);
  const clampedInitialIndex = clampImageIndex(initialIndex, items.length);
  const [activeIndex, setActiveIndex] = React.useState(clampedInitialIndex);
  const [previousState, setPreviousState] = React.useState({ isOpen, clampedInitialIndex, itemCount: items.length });
  const carouselReference = React.useRef<HTMLDivElement>(null);
  const hasMultipleItems = items.length > 1;
  const clampedActiveIndex = clampImageIndex(activeIndex, items.length);
  const currentItem = items[clampedActiveIndex];
  const canUseDocument = isOpen && typeof document !== 'undefined';
  const isMarkingUp = markup !== undefined;
  // The slide the carousel starts on when it mounts: the one opened, or, as mark up closes, the one marked up.
  const [startIndex, setStartIndex] = React.useState(clampedInitialIndex);
  const [wasMarkingUp, setWasMarkingUp] = React.useState(isMarkingUp);
  if (wasMarkingUp !== isMarkingUp) {
    setWasMarkingUp(isMarkingUp);
    if (isMarkingUp) {
      setStartIndex(clampedActiveIndex);
    }
  }
  const carouselOptions = React.useMemo(
    // Duration 0 makes prev/next and arrow keys jump instantly instead of sliding.
    () => ({ duration: 0, loop: loops(isLooping, items.length), startIndex }),
    [isLooping, items.length, startIndex],
  );

  if (
    previousState.isOpen !== isOpen ||
    previousState.clampedInitialIndex !== clampedInitialIndex ||
    previousState.itemCount !== items.length
  ) {
    setPreviousState({ isOpen, clampedInitialIndex, itemCount: items.length });
    if (previousState.isOpen !== isOpen || previousState.clampedInitialIndex !== clampedInitialIndex) {
      setActiveIndex(clampedInitialIndex);
      setStartIndex(clampedInitialIndex);
    } else {
      setActiveIndex((currentIndex) => clampImageIndex(currentIndex, items.length));
    }
    if (!isOpen) {
      setCarouselApi(undefined);
    }
  }

  React.useEffect(() => {
    if (isOpen && items.length === 0) {
      queueMicrotask(() => {
        onOpenChange(false);
      });
    }
  }, [isOpen, items.length, onOpenChange]);

  // The carousel takes focus as the viewer opens, and again as mark up returns to it.
  React.useEffect(() => {
    if (!isOpen || isMarkingUp) {
      return;
    }

    requestAnimationFrame(() => {
      carouselReference.current?.focus();
    });
  }, [isOpen, isMarkingUp]);

  React.useEffect(() => {
    if (!carouselApi) {
      return;
    }

    const handleSelect = (): void => {
      setActiveIndex(carouselApi.selectedScrollSnap());
    };

    carouselApi.on('select', handleSelect);
    carouselApi.on('reInit', handleSelect);

    return () => {
      carouselApi.off('select', handleSelect);
      carouselApi.off('reInit', handleSelect);
    };
  }, [carouselApi]);

  if (items.length === 0) {
    return undefined;
  }

  // With no picture shown (its bytes are not on this device), the column keeps to the corner.
  const controls: ControlPlacement = activeImage ? placement : { kind: 'corner' };

  return (
    <Dialog open={isOpen} modal={false} onOpenChange={onOpenChange}>
      {canUseDocument ? (
        <ViewerLayer {...dialogProps}>
          <div
            aria-hidden='true'
            className='absolute inset-0 z-0 animate-in bg-black/60 fade-in-0'
            {...dialogProps}
            onClick={() => {
              // A press beside the picture while marking it up is a slip, not a request to close.
              if (!isMarkingUp) {
                onOpenChange(false);
              }
            }}
          />
          {currentItem && !isMarkingUp ? (
            /* Close, download, then annotate, in a column beside the picture's top right edge. Mark up brings its own
               Close. */
            <div
              className={cn(
                'fixed z-2 flex flex-col items-center gap-2',
                controls.kind === 'beside' ? undefined : 'top-4 right-4',
                controls.kind === 'pending' && 'invisible',
              )}
              style={controls.kind === 'beside' ? { left: controls.left, top: controls.top } : undefined}
              data-image-carousel-overlay-control=''
              data-shortcut-scope='image-carousel'
              {...dialogProps}
            >
              <TooltipProvider>
                <ControlTooltip label='Close'>
                  <DialogClose asChild>
                    <Button
                      aria-label='Close image preview'
                      className={imageCarouselControlClassName}
                      size='icon-lg'
                      type='button'
                      variant='outline'
                    >
                      <CloseIcon />
                    </Button>
                  </DialogClose>
                </ControlTooltip>
                <DownloadButton
                  directory={directory}
                  item={currentItem}
                  onDownloaded={() => {
                    onDownload?.(currentItem, clampedActiveIndex);
                  }}
                />
                {onMarkUp ? (
                  <MarkUpButton
                    directory={directory}
                    item={currentItem}
                    onMarkUp={(image) => {
                      onMarkUp(image, clampedActiveIndex);
                    }}
                  />
                ) : null}
              </TooltipProvider>
            </div>
          ) : null}
          {/* Mark up unmounts the slides, so it has no active picture and no caption. */}
          <PictureCaption image={activeImage} item={currentItem} placement={labelPlacement} />
          <DialogContent
            {...dialogProps}
            ref={contentReference}
            scroll='contained'
            onInteractOutside={(event) => {
              if (isImageCarouselOverlayControlEvent(event)) {
                event.preventDefault();
              }
            }}
            // The backdrop covers the page, so focus leaving is never a dismissal: a menu that opened the
            // viewer returns focus to its trigger as it closes. Backdrop clicks, Close and Escape still dismiss.
            onFocusOutside={(event) => {
              event.preventDefault();
            }}
            onPointerDownOutside={keepOpenOnOutsidePress(isMarkingUp)}
            className={cn(
              'z-1 pointer-events-none flex h-[80vh]! max-h-none! w-auto! max-w-[90vw]! items-center justify-center overflow-visible rounded-none border-0 bg-transparent p-0 shadow-none *:data-[slot=dialog-close]:hidden max-md:w-[90vw]',
              // Mark up sizes its picture against the content box, so the box takes the viewer's full extent.
              isMarkingUp && 'w-[90vw]!',
              contentClassName,
            )}
          >
            <DialogTitle className='sr-only'>{isMarkingUp ? 'Mark up image' : 'Image preview carousel'}</DialogTitle>
            <DialogDescription className='sr-only'>
              {isMarkingUp
                ? 'Pin comments on the image and draw on it. The marks are sent with your next message.'
                : 'Use the previous and next controls or arrow keys to review images.'}
            </DialogDescription>
            {isMarkingUp ? (
              <div className='pointer-events-auto flex size-full min-h-0 min-w-0'>{markup}</div>
            ) : (
              <Carousel
                ref={carouselReference}
                aria-label='Image preview carousel'
                className='flex h-full w-full min-w-0 flex-col outline-none'
                opts={carouselOptions}
                setApi={setCarouselApi}
                tabIndex={0}
              >
                <div className='relative flex min-h-0 flex-1 items-center justify-center overflow-hidden'>
                  <CarouselContent className='ml-0 h-full items-center'>
                    {items.map((item, index) => (
                      <CarouselItem key={item.id} className='flex h-full items-center justify-center pl-0'>
                        <div className='relative flex h-full w-full items-center justify-center'>
                          {/* Only the image takes clicks; the rest of the dialog falls through to the closing backdrop. */}
                          <SlideImage
                            directory={directory}
                            item={item}
                            {...(index === clampedActiveIndex
                              ? {
                                  imageRef: observeActiveImage,
                                }
                              : {})}
                            onError={() => {
                              onImageError?.(item, index);
                            }}
                          />
                        </div>
                      </CarouselItem>
                    ))}
                  </CarouselContent>

                  {hasMultipleItems ? (
                    <ViewerLayerPortal>
                      {/* Previous, count, next: one bar at the bottom, so stepping either way is a short reach. */}
                      <div
                        className='fixed bottom-4 left-1/2 z-2 flex -translate-x-1/2 items-center touch-gap-2'
                        data-image-carousel-nav=''
                        data-image-carousel-overlay-control=''
                        data-shortcut-scope='image-carousel'
                        {...dialogProps}
                      >
                        <CarouselPrevious
                          className={cn(
                            imageCarouselControlClassName,
                            'relative inset-auto size-10 translate-y-0 disabled:opacity-40',
                          )}
                          size='icon-lg'
                        />
                        <div
                          data-image-carousel-count=''
                          className='pointer-events-none flex h-10 min-w-16 shrink-0 items-center justify-center rounded-full bg-background/90 px-4 text-sm font-medium whitespace-nowrap text-foreground tabular-nums shadow-md'
                        >
                          {clampedActiveIndex + 1} / {items.length}
                        </div>
                        <CarouselNext
                          className={cn(
                            imageCarouselControlClassName,
                            'relative inset-auto size-10 translate-y-0 disabled:opacity-40',
                          )}
                          size='icon-lg'
                        />
                      </div>
                    </ViewerLayerPortal>
                  ) : null}
                </div>
              </Carousel>
            )}
          </DialogContent>
        </ViewerLayer>
      ) : null}
    </Dialog>
  );
}

export { ImageCarouselDialog, imageCarouselControlClassName, imageCarouselOverlayControlProps, imagePlateClassName };
export type { ImageCarouselDialogItem };
