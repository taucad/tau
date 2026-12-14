import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpRight,
  Circle,
  MessageSquarePlus,
  Minus,
  Pencil,
  Redo2,
  Square,
  Trash2,
  Undo2,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { CloseIcon } from '@taucad/ui/components/close-icon';
import { annotationLimits, numberAfterRemoval } from '@taucad/chat/annotations';
import type {
  AnnotatedImage,
  AnnotationComment,
  AnnotationMark,
  AnnotationVec2,
  MessageAnnotations,
} from '@taucad/chat/annotations';
import { useAttachmentSource } from '@taucad/chat-ui/hooks/use-attachment-source';
import type { AttachmentDirectories } from '@taucad/chat-ui/hooks/use-attachment-source';
import { Button } from '@taucad/ui/components/button';
import { ButtonBase } from '@taucad/ui/components/button-base';
import { Separator } from '@taucad/ui/components/separator';
import { toast } from '@taucad/ui/components/sonner';
import { ToggleGroup, ToggleGroupItem } from '@taucad/ui/components/toggle-group';
import { Tooltip, TooltipContent, TooltipTrigger } from '@taucad/ui/components/tooltip';
import { useIsMobile } from '@taucad/ui/hooks/use-mobile';
import { cn } from '@taucad/ui/utils/cn';
import { randomUuid } from '@taucad/utils/id';
import { ViewerLayerPortal } from '@taucad/ui-kit/components/viewer-layer';
import {
  ImageCarouselDialog,
  imageCarouselOverlayControlProps,
  imagePlateClassName,
} from '#components/ui/image-carousel-dialog.js';
import { drawAnnotations, pinsOnImage } from '#components/comments/annotation-painter.js';
import { CommentCard } from '#components/comments/comment-card.js';
import { useKeyboardInset } from '#components/comments/comment-sheet.js';
import { removeComments, setCommentText } from '#components/comments/draft-comments.js';
import {
  addPictureComment,
  annotatedImageOf,
  extendMark,
  grabMark,
  liftMark,
  markSpan,
  modelAnchorOf,
  movePictureComment,
  shiftMark,
  startMark,
  withImage,
} from '#components/comments/markup-marks.js';
import type { MarkGrip, MarkTool } from '#components/comments/markup-marks.js';
import { useImageLift } from '#components/comments/image-lift.js';

/*
 * Mark up of one composer image (charter S5, W5): comment pins on the picture, pen, arrow, line, rectangle and
 * ellipse, in 2D. Marks are drawn by the same painter that flattens the image at send, so what is seen here is what
 * is sent. A press on existing ink moves it (D23). One undo history covers marks and pins.
 */

type Tool = 'comment' | MarkTool;

/** The drawing tools, in toolbar order: one is always chosen. */
const tools: ReadonlyArray<{ tool: Tool; label: string; key: string; icon: typeof Square }> = [
  { tool: 'comment', label: 'Comment', key: 'C', icon: MessageSquarePlus },
  { tool: 'pen', label: 'Pen', key: 'P', icon: Pencil },
  { tool: 'arrow', label: 'Arrow', key: 'A', icon: ArrowUpRight },
  { tool: 'line', label: 'Line', key: 'L', icon: Minus },
  { tool: 'rectangle', label: 'Rectangle', key: 'R', icon: Square },
  { tool: 'ellipse', label: 'Ellipse', key: 'E', icon: Circle },
];

const isTool = (value: string): value is Tool => tools.some((entry) => entry.tool === value);

/**
 * A pointer drawn from a tool's own icon, so the picture says which tool a press will use. A fine dark outline around a
 * white-filled body, ringed by a thin white halo, reads on light and dark pictures alike. The hot spot is where the icon
 * touches the page: the pen's nib, the comment bubble's tail.
 */
const iconCursor = (paths: string, hotSpot: readonly [number, number]): string => {
  const shape = (fill: string, stroke: string, width: number): string =>
    `<g fill='${fill}' stroke='${stroke}' stroke-width='${width}' stroke-linecap='round' stroke-linejoin='round'>${paths}</g>`;
  // oxlint-disable-next-line tau-lint/no-hardcoded-color -- a CSS cursor image cannot read theme tokens; the halo pair is theme-free by design.
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='26' height='26' viewBox='-1 -1 26 26'>${shape('white', 'white', 3)}${shape('none', 'black', 1)}</svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}") ${hotSpot[0] + 1} ${hotSpot[1] + 1}, crosshair`;
};

/** The pointer over the picture for each tool; shapes take the crosshair, whose centre is where they start. */
const toolCursors: Readonly<Record<Tool, string>> = {
  comment: iconCursor(
    "<path d='M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z'/><path d='M12 7v6'/><path d='M9 10h6'/>",
    [3, 21],
  ),
  pen: iconCursor(
    "<path d='M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z'/><path d='m15 5 4 4'/>",
    [2, 22],
  ),
  arrow: 'crosshair',
  line: 'crosshair',
  rectangle: 'crosshair',
  ellipse: 'crosshair',
};

const toolKeys: Readonly<Record<string, Tool>> = {
  c: 'comment',
  p: 'pen',
  a: 'arrow',
  l: 'line',
  r: 'rectangle',
  e: 'ellipse',
};

/** How far a press travels, in CSS pixels, before it draws or drags (D23). */
const travel = 4;

/** Mark up's zoom stays between the fitted image and four times it. */
const clampZoom = (zoom: number): number => Math.min(4, Math.max(1, zoom));

/** The grab distance, in CSS pixels, whatever the zoom (D23). */
const grabDistance = (pointerType: string): number => (pointerType === 'mouse' ? 8 : 16);

/** A mark shorter than this, in image pixels, is a slip. */
const leastSpan = 3;

const penPointsIn = (images: readonly AnnotatedImage[]): number =>
  images.reduce(
    (total, image) =>
      total + image.marks.reduce((sum, mark) => sum + (mark.kind === 'pen' ? mark.points.length : 0), 0),
    0,
  );

type Gesture =
  | { kind: 'draw'; pointerId: number; x: number; y: number; mark: AnnotationMark; hasTravelled: boolean }
  /** A shape started by a click: it follows the pointer until the next click (I7). */
  | { kind: 'anchored'; mark: AnnotationMark }
  | {
      kind: 'moveMark';
      pointerId: number;
      x: number;
      y: number;
      index: number;
      grip: MarkGrip;
      from: AnnotationVec2;
      moved: AnnotationMark | undefined;
    }
  | { kind: 'pin'; pointerId: number; x: number; y: number; at: AnnotationVec2 }
  | {
      kind: 'movePin';
      pointerId: number;
      x: number;
      y: number;
      number: number;
      base: MessageAnnotations;
      hasTravelled: boolean;
    };

/**
 * The pointer over the picture: grabbing while ink or a pin moves, a hand over ink a press would move (D23), the
 * comment bubble while a pin is placed again, and otherwise the chosen tool's own.
 *
 * @param state - The gesture, whether the pointer is over ink, whether a pin is being placed again, and the tool.
 * @returns A CSS cursor.
 */
const cursorOver = ({
  gesture,
  isOverInk,
  isRelocating,
  tool,
}: Readonly<{ gesture: Gesture | undefined; isOverInk: boolean; isRelocating: boolean; tool: Tool }>): string => {
  if (gesture?.kind === 'moveMark' || gesture?.kind === 'movePin') {
    return 'grabbing';
  }
  if (isOverInk) {
    return 'grab';
  }
  return toolCursors[isRelocating ? 'comment' : tool];
};

function ToolButton({
  label,
  ...props
}: React.ComponentProps<typeof Button> & { readonly label: string }): React.JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button variant='ghost' size='icon-dense' shape='round' aria-label={label} {...props} />
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

/** The chosen tool's tint: the brand hue behind the icon, over the toggle's neutral pressed fill (a tool is a radio). */
const toolItemClassName =
  'size-8 min-w-8 rounded-full! px-0 text-muted-foreground aria-[checked=true]:bg-primary/15 aria-[checked=true]:text-primary hover:aria-[checked=true]:bg-primary/20 hover:aria-[checked=true]:text-primary';

/** The natural size of an image source once it has loaded, or `'failed'` when it cannot be decoded. */
function useNaturalSize(imageSource: string | undefined): { width: number; height: number } | 'failed' | undefined {
  const [size, setSize] = useState<
    { imageSource: string; width: number; height: number } | { imageSource: string; failed: true }
  >();
  useEffect(() => {
    if (imageSource === undefined) {
      return undefined;
    }
    let isActive = true;
    const image = new Image();
    image.addEventListener('load', () => {
      if (isActive) {
        setSize({ imageSource, width: image.naturalWidth, height: image.naturalHeight });
      }
    });
    image.addEventListener('error', () => {
      if (isActive) {
        setSize({ imageSource, failed: true });
      }
    });
    image.src = imageSource;
    return () => {
      isActive = false;
    };
  }, [imageSource]);
  if (size === undefined || size.imageSource !== imageSource) {
    return undefined;
  }
  return 'failed' in size ? 'failed' : size;
}

/** The record a mark up session reads and changes: a draft's, or a test's. */
export type MarkupRecord = Readonly<{
  annotations: MessageAnnotations | undefined;
  setAnnotations: (annotations: MessageAnnotations | undefined) => void;
  /** Drops pictures nothing is pinned on any more, by attachment URL. */
  dropAttachments: (urls: readonly string[]) => void;
}>;

/** The direction each arrow key nudges a pin. */
const nudges: Readonly<Record<string, readonly [number, number]>> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};

/** What one mark up session needs: the image, the record it writes, and how it finishes. */
type ImageMarkupProps = Readonly<{
  url: string;
  mediaType: string;
  directory: AttachmentDirectories;
  record: MarkupRecord;
  /** The saving button: "Save" for an image already in the draft, "Add to chat" for one just copied in. */
  finishLabel?: string;
  /** The saving button was pressed: the marks stay, and the host closes the viewer. */
  onDone: () => void;
  /**
   * Close was pressed: the record is back as it was when mark up opened, and the host leaves mark up, back to its
   * viewer. Without it, Close also closes the viewer.
   */
  onCancel?: () => void;
}>;

/**
 * Mark up of an image on its own: the image viewer, opened straight into mark up. Hosts that already show the image in
 * a viewer pass the surface as its `markup` instead, so the same viewer turns into mark up.
 *
 * @param props - The image, or `undefined` while closed, its record, and how to close.
 * @returns The viewer in mark up mode.
 */
export function ImageMarkupDialog({
  image,
  directory,
  record,
  finishLabel = 'Save',
  onClose,
}: Readonly<{
  /** The image to mark up, or `undefined` while closed. */
  image: Readonly<{ url: string; mediaType: string }> | undefined;
  directory: AttachmentDirectories;
  record: MarkupRecord;
  finishLabel?: string;
  onClose: () => void;
}>): React.JSX.Element | undefined {
  return (
    <ImageCarouselDialog
      directory={directory}
      initialIndex={0}
      isOpen={image !== undefined}
      items={image === undefined ? [] : [{ id: image.url, src: image.url, mediaType: image.mediaType, alt: '' }]}
      onOpenChange={(isOpen) => {
        if (!isOpen) {
          onClose();
        }
      }}
      {...(image === undefined
        ? {}
        : {
            markup: (
              <ImageMarkup
                key={image.url}
                url={image.url}
                mediaType={image.mediaType}
                directory={directory}
                record={record}
                finishLabel={finishLabel}
                onDone={onClose}
                onCancel={onClose}
              />
            ),
          })}
    />
  );
}

/**
 * Mark up of one image, filling the viewer it is shown in: the picture with its pins and marks, and the tool bar.
 * Save keeps the marks; Close puts the record back as it was when mark up opened. Escape undoes the innermost open step
 * (a card, a half drawn mark, a move) and, with none left, is Close.
 *
 * @param props - The image, its record, and how it finishes.
 * @returns The mark up surface.
 */
export function ImageMarkup({
  url,
  mediaType,
  directory,
  record,
  finishLabel = 'Save',
  onDone,
  onCancel = onDone,
}: ImageMarkupProps): React.JSX.Element {
  const { annotations, setAnnotations: setRecord, dropAttachments } = record;
  // oxlint-disable-next-line react/hook-use-state -- the record as mark up opened, which Close puts back; read once.
  const [openingRecord] = useState(annotations);
  // Set by Close: the record is already back as it was, so finishing has nothing to tidy.
  const isCancelled = useRef(false);

  const source = useAttachmentSource(directory, { url, mediaType });
  const imageSource = source.status === 'ready' ? source.src : undefined;
  const naturalSize = useNaturalSize(imageSource);
  const natural = naturalSize === 'failed' ? undefined : naturalSize;
  // oxlint-disable-next-line react/hook-use-state -- the id a first mark gives the image; chosen once.
  const [newImageId] = useState(randomUuid);
  const stored = annotatedImageOf(annotations, url);
  const image = useMemo<AnnotatedImage | undefined>(
    () =>
      stored ??
      (natural === undefined
        ? undefined
        : { id: newImageId, width: natural.width, height: natural.height, attachment: url, marks: [] }),
    [natural, newImageId, stored, url],
  );
  const comments = useMemo(() => annotations?.comments ?? [], [annotations]);
  // A pane showing this picture's scene finds the part under a point of it (D22); otherwise marks stay 2D.
  const lift = useImageLift(image?.view);

  /** The record with a pin at a picture point: on the model when the point lifts, otherwise on the picture. */
  const pinnedAt = useCallback(
    (base: MessageAnnotations, number: number, at: AnnotationVec2): MessageAnnotations | undefined => {
      const pin = base.comments.find((comment) => comment.number === number);
      if (!pin) {
        return undefined;
      }
      const lifted = lift?.(at);
      if (lifted) {
        const { at: _picturePlace, ...rest } = pin;
        return {
          ...base,
          comments: base.comments.map((comment) =>
            comment.number === number ? { ...rest, model: modelAnchorOf(lifted) } : comment,
          ),
        };
      }
      // A model pin stays on the model: over the background, or with no pane to lift it, it does not move (D14).
      return pin.model === undefined ? movePictureComment(base, number, at) : undefined;
    },
    [lift],
  );

  const [tool, setTool] = useState<Tool>('comment');
  // Over ink a press moves it whatever the tool (D23), so the pointer says so.
  const [isOverInk, setIsOverInk] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [openNumber, setOpenNumber] = useState<number>();
  const [relocating, setRelocating] = useState<number>();
  const [gesture, setGestureState] = useState<Gesture>();
  const gestureRef = useRef<Gesture>(undefined);
  const setGesture = useCallback((next: Gesture | undefined): void => {
    gestureRef.current = next;
    setGestureState(next);
  }, []);
  /*
   * Pictures a removal left with nothing pinned on them. They leave the draft when mark up closes, and only if
   * still unpinned then, so an undo can bring their pins back.
   */
  const orphans = useRef(new Set<string>());
  const [past, setPast] = useState<ReadonlyArray<MessageAnnotations | undefined>>([]);
  const [future, setFuture] = useState<ReadonlyArray<MessageAnnotations | undefined>>([]);
  const surface = useRef<HTMLDivElement>(null);
  // State, not a ref: the canvas mounts once the image source is ready, and that must repaint the stored marks.
  const [canvas, setCanvas] = useState<HTMLCanvasElement>();

  /** One undo step: the record before it is kept. */
  const commit = useCallback(
    (next: MessageAnnotations, before: MessageAnnotations | undefined = annotations): void => {
      setPast((previous) => [...previous, before]);
      setFuture([]);
      setRecord(next);
    },
    [annotations, setRecord],
  );
  // History waits for a gesture to end: a drag in progress holds the record it would write back.
  const undo = useCallback((): void => {
    if (past.length === 0 || gestureRef.current) {
      return;
    }
    setPast(past.slice(0, -1));
    setFuture([annotations, ...future]);
    setRecord(past.at(-1));
  }, [annotations, future, past, setRecord]);
  const redo = useCallback((): void => {
    if (future.length === 0 || gestureRef.current) {
      return;
    }
    setFuture(future.slice(1));
    setPast([...past, annotations]);
    setRecord(future[0]);
  }, [annotations, future, past, setRecord]);

  const setMarks = useCallback(
    (marks: readonly AnnotationMark[]): void => {
      if (!image) {
        return;
      }
      if (marks.length > annotationLimits.marksPerImage) {
        toast.error(`An image holds up to ${annotationLimits.marksPerImage} marks.`);
        return;
      }
      const next = withImage(annotations, { ...image, marks: [...marks] });
      if (penPointsIn(next.images) > annotationLimits.penPointsPerMessage) {
        toast.error('This message has as much pen drawing as it can hold.');
        return;
      }
      if (next.images.length > annotationLimits.images) {
        toast.error(`A message holds up to ${annotationLimits.images} marked up images.`);
        return;
      }
      commit(next);
    },
    [annotations, commit, image],
  );

  const placePin = useCallback(
    (at: AnnotationVec2): void => {
      if (!image) {
        return;
      }
      let base = withImage(annotations, image);
      const open = comments.find(({ number }) => number === openNumber);
      if (relocating === undefined && open?.text.trim() === '') {
        // The open card had no words: a new pin replaces it rather than leaving it empty.
        base = removeComments(base, (comment) => comment.number === open.number).annotations;
      }
      if (relocating !== undefined) {
        const moved = pinnedAt(base, relocating, at);
        if (moved) {
          commit(moved);
          setRelocating(undefined);
        }
        return;
      }
      if (base.comments.length >= annotationLimits.comments) {
        toast.error(`A message holds up to ${annotationLimits.comments} comments.`);
        return;
      }
      if (base.images.length > annotationLimits.images) {
        toast.error(`A message holds up to ${annotationLimits.images} marked up images.`);
        return;
      }
      const added = addPictureComment(base, image.id, at);
      commit(pinnedAt(added.annotations, added.number, at) ?? added.annotations);
      setOpenNumber(added.number);
    },
    [annotations, commit, comments, image, openNumber, pinnedAt, relocating],
  );

  /** Removes a comment; the later ones close up. Returns the numbers removed, for a number held elsewhere to follow. */
  const removeComment = useCallback(
    (number: number): readonly number[] => {
      if (!annotations) {
        return [];
      }
      const removed = removeComments(annotations, (comment) => comment.number === number);
      commit(removed.annotations);
      for (const orphan of removed.orphanedAttachments) {
        orphans.current.add(orphan);
      }
      const follow = (current: number | undefined): number | undefined =>
        current === undefined ? undefined : numberAfterRemoval(current, removed.removed);
      setOpenNumber(follow);
      setRelocating(follow);
      return removed.removed;
    },
    [annotations, commit],
  );

  /** Opens a card, or none: a pin with no words says nothing, so it goes when its card closes. */
  const showCard = useCallback(
    (next: number | undefined): void => {
      const comment = comments.find(({ number }) => number === openNumber);
      const removed =
        comment && comment.number !== next && comment.text.trim() === '' ? removeComment(comment.number) : [];
      // The card to open closes up with the others when the empty one before it goes.
      setOpenNumber(next === undefined ? undefined : numberAfterRemoval(next, removed));
    },
    [comments, openNumber, removeComment],
  );
  const closeCard = useCallback((): void => {
    showCard(undefined);
  }, [showCard]);

  // Closing mark up, by any path, finishes it: the open card closes, and pictures left unpinned leave the draft.
  const finish = useRef<() => void>(undefined);
  const finishNow = (): void => {
    if (isCancelled.current) {
      return;
    }
    const open = comments.find(({ number }) => number === openNumber);
    let final = annotations;
    if (final && open?.text.trim() === '') {
      const removed = removeComments(final, (comment) => comment.number === open.number);
      final = removed.annotations;
      setRecord(final);
      for (const orphan of removed.orphanedAttachments) {
        orphans.current.add(orphan);
      }
    }
    const unpinned = [...orphans.current].filter((orphan) => annotatedImageOf(final, orphan) === undefined);
    if (unpinned.length > 0) {
      dropAttachments(unpinned);
    }
  };
  useEffect(() => {
    finish.current = finishNow;
  });
  useEffect(
    () => () => {
      finish.current?.();
    },
    [],
  );

  // What the canvas shows: the stored marks, with the one being moved or drawn in its live place.
  const shownMarks = useMemo(() => {
    const marks = [...(image?.marks ?? [])];
    if (gesture?.kind === 'moveMark' && gesture.moved) {
      marks[gesture.index] = gesture.moved;
    }
    if ((gesture?.kind === 'draw' && gesture.hasTravelled) || gesture?.kind === 'anchored') {
      marks.push(gesture.mark);
    }
    return marks;
  }, [gesture, image?.marks]);
  const pins = useMemo(() => (image ? pinsOnImage(image, comments) : []), [comments, image]);

  useEffect(() => {
    const context = canvas?.getContext('2d');
    if (!context || !image) {
      return;
    }
    context.clearRect(0, 0, image.width, image.height);
    // Model pins stand on the image with a stem and foot; their heads are the buttons drawn over it.
    drawAnnotations(context, image, { marks: shownMarks, pins: pins.filter((pin) => pin.foot !== undefined) });
  }, [canvas, image, pins, shownMarks]);

  /** Undoes the innermost step Escape reaches (I8), if any: the open card, a half drawn mark, then a move. */
  const escapeStep = useRef<() => boolean>(undefined);
  /** Close, for the Escape that finds no step left to undo. */
  const closeStep = useRef<() => void>(undefined);
  // Mark up owns its keys while open: tools, undo and redo, and Escape in order (I8).
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        // Ahead of the viewer's own Escape, which closes it: a step left to undo is undone first, and with none left
        // Escape is Close, back to the viewer with the session's changes undone.
        event.preventDefault();
        event.stopPropagation();
        if (!escapeStep.current?.()) {
          closeStep.current?.();
        }
        return;
      }
      const target = event.target instanceof HTMLElement ? event.target : undefined;
      if (target?.closest('textarea, input')) {
        return;
      }
      const isModified = event.metaKey || event.ctrlKey;
      if (isModified && event.key.toLowerCase() === 'z') {
        event.preventDefault();
        if (event.shiftKey) {
          redo();
        } else {
          undo();
        }
        return;
      }
      const next = toolKeys[event.key.toLowerCase()];
      if (!isModified && !event.altKey && next !== undefined) {
        event.stopPropagation();
        setTool(next);
      }
    };
    globalThis.addEventListener('keydown', onKey, true);
    return () => {
      globalThis.removeEventListener('keydown', onKey, true);
    };
  }, [redo, undo]);

  /** The pointer as a point of the image. */
  const pointOf = (event: { clientX: number; clientY: number }): AnnotationVec2 => {
    const rect = surface.current!.getBoundingClientRect();
    return [
      Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width)),
      Math.min(1, Math.max(0, (event.clientY - rect.top) / rect.height)),
    ];
  };
  /** Image pixels per CSS pixel. */
  const scale = (): number => (image?.width ?? 1) / (surface.current?.getBoundingClientRect().width ?? 1);

  /*
   * Two fingers pan and zoom, and never draw: the second finger down drops whatever the first began. Pinch is the
   * only zoom on a phone, where the zoom buttons are hidden; ctrl-wheel (a trackpad pinch) zooms on a desktop.
   */
  const touches = useRef(new Map<number, AnnotationVec2>());
  const pinch = useRef<{ distance: number; zoom: number; mid: AnnotationVec2; scroll: AnnotationVec2 }>(undefined);
  const scroller = useRef<HTMLDivElement>(undefined);
  const attachScroller = useCallback((element: HTMLDivElement): (() => void) => {
    scroller.current = element;
    const onWheel = (event: WheelEvent): void => {
      if (!event.ctrlKey) {
        return;
      }
      event.preventDefault();
      setZoom((previous) => clampZoom(previous * Math.exp(-event.deltaY / 100)));
    };
    element.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      element.removeEventListener('wheel', onWheel);
      scroller.current = undefined;
    };
  }, []);
  const pinchFrame = (): { distance: number; mid: AnnotationVec2 } | undefined => {
    const [first, second] = [...touches.current.values()];
    return first && second
      ? {
          distance: Math.max(1, Math.hypot(first[0] - second[0], first[1] - second[1])),
          mid: [(first[0] + second[0]) / 2, (first[1] + second[1]) / 2],
        }
      : undefined;
  };
  const startPinch = (event: React.PointerEvent<HTMLDivElement>): boolean => {
    if (event.pointerType !== 'touch') {
      return false;
    }
    touches.current.set(event.pointerId, [event.clientX, event.clientY]);
    const frame = pinchFrame();
    if (touches.current.size !== 2 || !frame) {
      return false;
    }
    event.currentTarget.setPointerCapture(event.pointerId);
    onPointerCancel();
    const view = scroller.current;
    pinch.current = { ...frame, zoom, scroll: [view?.scrollLeft ?? 0, view?.scrollTop ?? 0] };
    return true;
  };
  const movePinch = (event: React.PointerEvent<HTMLDivElement>): boolean => {
    if (!touches.current.has(event.pointerId)) {
      return false;
    }
    touches.current.set(event.pointerId, [event.clientX, event.clientY]);
    const start = pinch.current;
    const frame = pinchFrame();
    if (!start || !frame) {
      return false;
    }
    setZoom(clampZoom((start.zoom * frame.distance) / start.distance));
    const view = scroller.current;
    if (view) {
      view.scrollLeft = start.scroll[0] - (frame.mid[0] - start.mid[0]);
      view.scrollTop = start.scroll[1] - (frame.mid[1] - start.mid[1]);
    }
    return true;
  };
  const endPinch = (event: React.PointerEvent<HTMLDivElement>): boolean => {
    touches.current.delete(event.pointerId);
    if (pinch.current === undefined) {
      return false;
    }
    if (touches.current.size < 2) {
      pinch.current = undefined;
    }
    return true;
  };

  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>): void => {
    if (startPinch(event)) {
      return;
    }
    const { current } = gestureRef;
    // One pointer at a time: a press from another, while a gesture is held, is not a new gesture.
    if (!image || event.button !== 0 || !event.isPrimary || (current && 'pointerId' in current)) {
      return;
    }
    const at = pointOf(event);
    if (current?.kind === 'anchored') {
      // The second click of a click-then-click shape puts its far end down.
      setGesture(undefined);
      const mark = extendMark(current.mark, at, image);
      if (markSpan(mark, image) >= leastSpan) {
        setMarks([...image.marks, liftMark(mark, lift)]);
      }
      return;
    }
    event.currentTarget.setPointerCapture(event.pointerId);
    const base = { pointerId: event.pointerId, x: event.clientX, y: event.clientY };
    // A press on existing ink moves it, whatever the tool (D23); a pin being placed again is placed, not grabbed.
    const grabbed =
      relocating === undefined
        ? grabMark(image.marks, at, { size: image, slop: grabDistance(event.pointerType) * scale() })
        : undefined;
    if (grabbed) {
      setGesture({ kind: 'moveMark', ...base, ...grabbed, from: at, moved: undefined });
      return;
    }
    if (relocating !== undefined || tool === 'comment') {
      setGesture({ kind: 'pin', ...base, at });
      return;
    }
    setGesture({ kind: 'draw', ...base, mark: startMark(tool, at), hasTravelled: false });
  };

  const onPointerMove = (event: React.PointerEvent<HTMLDivElement>): void => {
    if (movePinch(event)) {
      return;
    }
    const { current } = gestureRef;
    if (!image) {
      return;
    }
    const at = pointOf(event);
    if (!current) {
      const isOver =
        relocating === undefined &&
        event.pointerType === 'mouse' &&
        grabMark(image.marks, at, { size: image, slop: grabDistance(event.pointerType) * scale() }) !== undefined;
      if (isOver !== isOverInk) {
        setIsOverInk(isOver);
      }
      return;
    }
    if (current.kind === 'anchored') {
      setGesture({ ...current, mark: extendMark(current.mark, at, image) });
      return;
    }
    if (current.kind === 'pin' || current.pointerId !== event.pointerId) {
      return;
    }
    const hasTravelled =
      ('hasTravelled' in current && current.hasTravelled) ||
      ('moved' in current && current.moved !== undefined) ||
      Math.hypot(event.clientX - current.x, event.clientY - current.y) > travel;
    if (!hasTravelled) {
      return;
    }
    if (current.kind === 'moveMark') {
      const mark = image.marks[current.index];
      if (mark) {
        const delta: AnnotationVec2 = [at[0] - current.from[0], at[1] - current.from[1]];
        setGesture({ ...current, moved: shiftMark(mark, current.grip, delta) });
      }
      return;
    }
    if (current.kind === 'movePin') {
      setGesture({ ...current, hasTravelled: true });
      const moved = pinnedAt(current.base, current.number, at);
      if (moved) {
        setRecord(moved);
      }
      return;
    }
    setGesture({ ...current, mark: extendMark(current.mark, at, image), hasTravelled: true });
  };

  const onPointerUp = (event: React.PointerEvent<HTMLDivElement>): void => {
    if (endPinch(event)) {
      return;
    }
    const { current } = gestureRef;
    if (!image || !current || current.kind === 'anchored' || current.pointerId !== event.pointerId) {
      return;
    }
    setGesture(undefined);
    if (current.kind === 'moveMark') {
      if (current.moved) {
        // A moved arrow or line finds its parts again where it now points (D23).
        const moved = liftMark(current.moved, lift);
        setMarks(image.marks.map((mark, index) => (index === current.index ? moved : mark)));
      } else if (tool === 'comment') {
        // A press on ink that did not travel is a click: with the comment tool it still drops a pin.
        placePin(current.from);
      }
      return;
    }
    if (current.kind === 'pin') {
      placePin(current.at);
      return;
    }
    if (current.kind === 'movePin') {
      if (current.hasTravelled) {
        setPast((previous) => [...previous, current.base]);
        setFuture([]);
      } else {
        showCard(openNumber === current.number ? undefined : current.number);
      }
      return;
    }
    if (!current.hasTravelled && current.mark.kind !== 'pen') {
      // A click with a shape tool starts it; the next click ends it (I7).
      setGesture({ kind: 'anchored', mark: current.mark });
      return;
    }
    if (markSpan(current.mark, image) >= leastSpan) {
      setMarks([...image.marks, liftMark(current.mark, lift)]);
    }
  };

  const onPointerCancel = (event?: React.PointerEvent<HTMLDivElement>): void => {
    const { current } = gestureRef;
    if (event) {
      endPinch(event);
      // A cancel ends only its own pointer's gesture.
      if (current && 'pointerId' in current && current.pointerId !== event.pointerId) {
        return;
      }
    }
    if (current?.kind === 'movePin' && current.hasTravelled) {
      setRecord(current.base);
    }
    setGesture(undefined);
  };
  useEffect(() => {
    escapeStep.current = (): boolean => {
      if (openNumber !== undefined) {
        closeCard();
      } else if (gestureRef.current) {
        onPointerCancel();
      } else if (relocating === undefined) {
        return false;
      } else {
        setRelocating(undefined);
      }
      return true;
    };
  });

  const isPhone = useIsMobile();
  const keyboardInset = useKeyboardInset();
  const cardOf = (comment: AnnotationComment, isMovable: boolean): React.JSX.Element => (
    <CommentCard
      comment={comment}
      isOutdated={false}
      onText={(text) => {
        if (annotations) {
          setRecord(setCommentText(annotations, comment.number, text));
        }
      }}
      onRemove={() => {
        removeComment(comment.number);
      }}
      onDone={closeCard}
      {...(isMovable
        ? {
            onMove() {
              setOpenNumber(undefined);
              setRelocating(comment.number);
            },
          }
        : {})}
    />
  );
  /** Close: every change of this session is undone at once, and the host leaves mark up. */
  const cancel = (): void => {
    isCancelled.current = true;
    orphans.current.clear();
    if (annotations !== openingRecord) {
      setRecord(openingRecord);
    }
    onCancel();
  };
  useEffect(() => {
    closeStep.current = cancel;
  });

  const phoneCard = isPhone ? comments.find((comment) => comment.number === openNumber) : undefined;

  const relocatingLabel = relocating === undefined ? undefined : `Click the new place for comment ${relocating}.`;

  return (
    <div className='flex size-full min-h-0 min-w-0 flex-col'>
      <div ref={attachScroller} className='@container-[size] min-h-0 flex-1 overflow-auto'>
        <div className='flex min-h-full min-w-full items-center justify-center p-6'>
          {image && imageSource ? (
            <div
              className='relative shrink-0 rounded-lg'
              style={{
                // The viewer's fit (`imageFitClassName`): the box less 1.5rem a side, never past the picture's own size,
                // so opening mark up leaves the picture where the viewer showed it.
                width: `calc(min(100cqw - 3rem, (100cqh - 3rem) * ${image.width / image.height}, ${image.width}px) * ${zoom})`,
                aspectRatio: `${image.width} / ${image.height}`,
              }}
            >
              <img
                src={imageSource}
                alt=''
                draggable={false}
                className={cn('block size-full select-none', imagePlateClassName)}
              />
              <div
                ref={surface}
                role='img'
                aria-label={`Image with ${image.marks.length} ${image.marks.length === 1 ? 'mark' : 'marks'} and ${pins.length} ${pins.length === 1 ? 'comment' : 'comments'}`}
                data-tool={tool}
                className='absolute inset-0 touch-none'
                style={{ cursor: cursorOver({ gesture, isOverInk, isRelocating: relocating !== undefined, tool }) }}
                onPointerDown={onPointerDown}
                onPointerMove={onPointerMove}
                onPointerUp={onPointerUp}
                onPointerCancel={onPointerCancel}
                onPointerLeave={() => {
                  setIsOverInk(false);
                }}
              >
                <canvas
                  ref={(element) => {
                    setCanvas(element ?? undefined);
                  }}
                  width={image.width}
                  height={image.height}
                  className='pointer-events-none size-full rounded-lg'
                />
              </div>
              {tool === 'comment' ? (
                <Button
                  variant='outline'
                  size='xs'
                  shape='round'
                  className='absolute top-1/2 left-1/2 -translate-1/2 shadow-md not-focus-visible:sr-only'
                  onClick={() => {
                    placePin([0.5, 0.5]);
                  }}
                >
                  Comment at the centre
                </Button>
              ) : null}
              {pins.map((pin) => {
                const comment = comments.find((candidate) => candidate.number === pin.number);
                if (!comment) {
                  return null;
                }
                const isOpen = openNumber === pin.number;
                // A model pin moves on a picture only while a pane shows its scene (D14, D22).
                const isMovable = comment.model === undefined || lift !== undefined;
                return (
                  <div
                    key={pin.number}
                    className='absolute -translate-x-1/2 -translate-y-1/2'
                    style={{ left: `${pin.head[0] * 100}%`, top: `${pin.head[1] * 100}%`, zIndex: isOpen ? 20 : 10 }}
                  >
                    <ButtonBase
                      aria-label={`Comment ${pin.number}${comment.text ? `: ${comment.text}` : ''}`}
                      aria-expanded={isOpen}
                      className='relative flex size-6 touch-none items-center justify-center rounded-full border-2 border-white bg-markup-ink text-xs font-semibold text-white tabular-nums shadow-sm pointer-coarse:before:absolute pointer-coarse:before:-inset-2.5'
                      onPointerDown={(event) => {
                        event.stopPropagation();
                        if (!isMovable || event.button !== 0 || !annotations || gestureRef.current) {
                          return;
                        }
                        surface.current?.setPointerCapture(event.pointerId);
                        setGesture({
                          kind: 'movePin',
                          pointerId: event.pointerId,
                          x: event.clientX,
                          y: event.clientY,
                          number: pin.number,
                          base: annotations,
                          hasTravelled: false,
                        });
                      }}
                      onClick={(event) => {
                        // A movable pin's press is handled by the surface it captured; another, or a key, opens here.
                        if (!isMovable || event.detail === 0) {
                          event.stopPropagation();
                          showCard(isOpen ? undefined : pin.number);
                        }
                      }}
                      onKeyDown={(event) => {
                        // Arrow keys nudge a pin, Shift for a larger step (I7: no drag needed).
                        const step = event.shiftKey ? 0.05 : 0.01;
                        const delta = nudges[event.key];
                        if (!delta || !isMovable || !annotations) {
                          return;
                        }
                        event.preventDefault();
                        const at: AnnotationVec2 = [
                          Math.min(1, Math.max(0, pin.head[0] + delta[0] * step)),
                          Math.min(1, Math.max(0, pin.head[1] + delta[1] * step)),
                        ];
                        const moved = pinnedAt(withImage(annotations, image), pin.number, at);
                        if (moved) {
                          commit(moved);
                        }
                      }}
                    >
                      <span>{pin.number}</span>
                    </ButtonBase>
                    {isOpen && !isPhone ? (
                      <div
                        className={cn(
                          'absolute z-20 w-72 rounded-lg border bg-popover p-3 shadow-md',
                          pin.head[0] > 0.6 ? 'right-8' : 'left-8',
                          pin.head[1] > 0.6 ? 'bottom-0' : 'top-0',
                        )}
                        onPointerDown={(event) => {
                          event.stopPropagation();
                        }}
                      >
                        {cardOf(comment, isMovable)}
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          ) : imageSource && naturalSize !== 'failed' ? (
            // Measuring: the picture in the viewer's own fit, so the switch from the viewer shows no other frame.
            <img
              src={imageSource}
              alt=''
              draggable={false}
              className={cn(
                'block max-h-[calc(100cqh-3rem)] max-w-[calc(100cqw-3rem)] select-none',
                imagePlateClassName,
              )}
            />
          ) : source.status === 'loading' ? null : (
            <p role='status' className='rounded-lg bg-background px-4 py-3 text-sm text-muted-foreground'>
              {source.status === 'absent'
                ? 'This image is not on this device.'
                : 'This image could not be opened. Close mark up and attach it again.'}
            </p>
          )}
        </div>
      </div>
      <ViewerLayerPortal>
        {/* The bottom stack, against the viewport like the viewer's other controls: what to do next, then the tools. */}
        <div
          {...imageCarouselOverlayControlProps}
          className='fixed inset-x-4 z-2 flex flex-col items-center gap-2'
          style={{ bottom: Math.max(16, keyboardInset) }}
        >
          {relocatingLabel === undefined ? null : (
            <div
              role='status'
              className='flex items-center gap-2 rounded-full bg-background py-1 pr-1 pl-4 text-xs shadow-md'
            >
              {relocatingLabel}
              <Button
                variant='ghost'
                size='xs'
                shape='round'
                onClick={() => {
                  setRelocating(undefined);
                }}
              >
                Cancel
              </Button>
            </div>
          )}
          {phoneCard === undefined ? null : (
            <div
              role='group'
              aria-label={`Comment ${phoneCard.number}`}
              className='w-full max-w-sm rounded-lg border bg-popover p-3 shadow-md'
            >
              {cardOf(phoneCard, phoneCard.model === undefined || lift !== undefined)}
            </div>
          )}
          <div
            role='toolbar'
            aria-label='Mark up tools'
            className='flex max-w-full flex-wrap items-center justify-center gap-1 rounded-full bg-background p-1 shadow-md'
          >
            <ToggleGroup
              type='single'
              size='sm'
              spacing={1}
              aria-label='Tool'
              value={tool}
              onValueChange={(value) => {
                // Pressing the chosen tool again keeps it: one tool is always chosen.
                if (isTool(value)) {
                  setTool(value);
                }
              }}
            >
              {tools.map((entry) => (
                <Tooltip key={entry.tool}>
                  <TooltipTrigger asChild>
                    <ToggleGroupItem
                      value={entry.tool}
                      aria-label={`${entry.label} (${entry.key})`}
                      className={toolItemClassName}
                    >
                      <entry.icon />
                    </ToggleGroupItem>
                  </TooltipTrigger>
                  <TooltipContent>{`${entry.label} (${entry.key})`}</TooltipContent>
                </Tooltip>
              ))}
            </ToggleGroup>
            <Separator orientation='vertical' className='mx-1 data-[orientation=vertical]:h-4' />
            <ToolButton label='Undo' disabled={past.length === 0} onClick={undo}>
              <Undo2 />
            </ToolButton>
            <ToolButton label='Redo' disabled={future.length === 0} onClick={redo}>
              <Redo2 />
            </ToolButton>
            <ToolButton
              label='Clear marks'
              disabled={(image?.marks.length ?? 0) === 0}
              onClick={() => {
                setMarks([]);
              }}
            >
              <Trash2 />
            </ToolButton>
            <Separator orientation='vertical' className='mx-1 data-[orientation=vertical]:h-4 max-sm:hidden' />
            <ToolButton
              label='Zoom out'
              className='max-sm:hidden'
              disabled={zoom <= 1}
              onClick={() => {
                setZoom(clampZoom(zoom / 1.5));
              }}
            >
              <ZoomOut />
            </ToolButton>
            <ToolButton
              label='Zoom in'
              className='max-sm:hidden'
              disabled={zoom >= 4}
              onClick={() => {
                setZoom(clampZoom(zoom * 1.5));
              }}
            >
              <ZoomIn />
            </ToolButton>
            <Separator orientation='vertical' className='mx-1 data-[orientation=vertical]:h-4' />
            <Button variant='secondary' size='sm' shape='round' onClick={onDone}>
              {finishLabel}
            </Button>
            <ToolButton label='Close' onClick={cancel}>
              <CloseIcon />
            </ToolButton>
          </div>
        </div>
      </ViewerLayerPortal>
    </div>
  );
}
