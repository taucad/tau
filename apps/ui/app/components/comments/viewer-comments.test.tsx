import { testChatId } from '#services/agent-ids.fixture.js';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AnnotationCamera, MessageAnnotations } from '@taucad/chat/annotations';
import { useCommentPins } from '@taucad/viewer/cad/comment-pins';
import type { CommentSurfacePick } from '@taucad/viewer/cad/comment-pins';
import { TooltipProvider } from '@taucad/ui/components/tooltip';
import {
  ViewerCommentHeads,
  ViewerComments,
  withoutFailedPicture,
  withoutFailedRetake,
} from '#components/comments/viewer-comments.js';
import { ShownCommentsProvider, useShownComments } from '#components/comments/shown-comments.js';
import { annotationImageIdSchema } from '@taucad/chat/annotations';

const camera: AnnotationCamera = {
  frameId: 'tau:root',
  position: [1, 1, 1],
  target: [0, 0, 0],
  up: [0, 0, 1],
  projection: { kind: 'perspective', verticalFieldOfView: 45, zoom: 1 },
  clipping: { near: 0.01, far: 10 },
  aspect: 1.5,
};

const scene = { path: 'main.ts', revision: 'r1', scene: 's1' };

const annotations: MessageAnnotations = {
  version: 1,
  comments: [
    {
      number: 1,
      text: 'Taller',
      image: annotationImageIdSchema.parse('img-1'),
      model: { point: [0, 0, 0], normal: [0, 0, 1] },
    },
  ],
  images: [
    {
      id: annotationImageIdSchema.parse('img-1'),
      width: 800,
      height: 533,
      view: { ...scene, camera },
      forPin: true,
      marks: [],
    },
  ],
  nextNumber: 2,
};

type DraftContext = {
  draftAnnotations: MessageAnnotations | undefined;
  draftAttachments: readonly unknown[];
  activeEditMessageId?: string;
};

const draft = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  const context: Record<string, unknown> = {};
  const state = { snapshot: { context } };
  return {
    state,
    actor: {
      send: vi.fn(),
      getSnapshot: () => state.snapshot,
      subscribe(listener: () => void) {
        listeners.add(listener);
        return { unsubscribe: () => listeners.delete(listener) };
      },
    },
  };
});
const graphics = vi.hoisted(() => ({
  actor: { send: vi.fn(), getSnapshot: () => ({ context: {} }), subscribe: () => ({ unsubscribe: vi.fn() }) },
}));

const phone = vi.hoisted(() => ({ isPhone: false }));
vi.mock('@taucad/ui/hooks/use-mobile', () => ({ useIsMobile: () => phone.isPhone }));
vi.mock('#hooks/active-chat-provider.js', () => ({
  useOptionalChatComposer: () => ({
    draftActorRef: draft.actor,
    execution: { execution: undefined },
    model: { model: undefined },
  }),
}));
vi.mock('#hooks/use-cad.js', () => ({ useCad: () => ({}) }));
vi.mock('#hooks/use-project.js', () => ({ useProject: () => ({ projectRef: { send: vi.fn() } }) }));
vi.mock('#providers/headless-image-provider.js', () => ({ useOptionalHeadlessImageService: () => ({}) }));
vi.mock('#services/headless-capture.js', () => ({
  captureCadImages: vi.fn(),
  captureFilesToDataUrls: vi.fn(),
  pinPictureSize: () => [800, 533],
  presentedSceneHash: () => 's1',
}));
vi.mock('#utils/chat.utils.js', () => ({ attachmentModelForExecution: () => undefined }));
vi.mock('#components/dictation/use-dictation.js', () => ({
  useDictation: () => ({
    available: true,
    phase: 'idle',
    transcript: '',
    waveform: [],
    start: vi.fn(),
    stop: vi.fn(),
    cancel: vi.fn(),
  }),
}));
vi.mock('#components/dictation/dictation-controls.js', () => ({
  DictationControl: () => <button type='button'>Dictate</button>,
  DictationFeedback: () => null,
}));
vi.mock('@taucad/viewer/hooks/use-graphics', () => ({
  useOptionalGraphics: () => graphics.actor,
  useOptionalGraphicsSelector: (_selector: unknown, fallback: unknown) => (Array.isArray(fallback) ? fallback : 'r1'),
}));
vi.mock('@taucad/viewer/graphics/graphics-camera', () => ({ getGraphicsCameraState: () => camera }));

// The jsdom environment has no PointerEvent, so fireEvent's pointer events would lose their pointer id.
class TestPointerEvent extends MouseEvent {
  public readonly pointerId: number;
  public readonly isPrimary: boolean;
  public constructor(type: string, init: PointerEventInit = {}) {
    super(type, init);
    this.pointerId = init.pointerId ?? 0;
    this.isPrimary = init.isPrimary ?? false;
  }
}
Object.defineProperty(globalThis, 'PointerEvent', { value: TestPointerEvent, configurable: true });

const pickAt = (point: [number, number, number]): CommentSurfacePick => ({
  point,
  normal: [0, 0, 1],
  geometryKey: 'r1',
  camera: camera as unknown as CommentSurfacePick['camera'],
});

/** Stands in for the scene: gives the heads a surface whose pick is set per test. */
function Surface({ pick }: { readonly pick: CommentSurfacePick | undefined }): undefined {
  const pins = useCommentPins();
  if (pins) {
    pins.heads.surface.current = { pick: () => pick, hover: vi.fn(), pickRay: vi.fn() };
    pins.heads.place('1', { x: 5, y: 5, isOccluded: false, isOffscreen: false });
  }
  return undefined;
}

/** Stands in for the viewer's bar, which shows the earlier comments' row from the host. */
function EarlierRow(): React.JSX.Element | undefined {
  const earlier = useCommentPins()?.earlier;
  if (!earlier) {
    return undefined;
  }
  return (
    <button type='button' onClick={earlier.onHide}>
      Hide {earlier.count} earlier
    </button>
  );
}

function ShowSent(): React.JSX.Element {
  const shown = useShownComments();
  return (
    <button type='button' onClick={() => shown?.show({ messageId: 'msg-1', annotations })}>
      Show sent
    </button>
  );
}

const renderViewer = (pick?: CommentSurfacePick): void => {
  // The app's root layout holds the tooltip provider the card's actions need.
  render(
    <TooltipProvider>
      <ShownCommentsProvider chatId={testChatId('chat-1')}>
        <ShowSent />
        <ViewerComments entryPath='main.ts' kernelView={undefined} instance={undefined} isOffered>
          <Surface pick={pick} />
          <EarlierRow />
          <ViewerCommentHeads />
        </ViewerComments>
      </ShownCommentsProvider>
    </TooltipProvider>,
  );
};

const sentAnnotations = (): MessageAnnotations | undefined =>
  draft.actor.send.mock.calls
    .map(([event]) => event as { type: string; annotations?: MessageAnnotations })
    .findLast((event) => event.type === 'setDraftAnnotations')?.annotations;

describe('withoutFailedRetake', () => {
  const previous: MessageAnnotations = {
    version: 1,
    comments: [
      { number: 1, text: 'Taller', image: annotationImageIdSchema.parse('old'), model: { point: [0, 0, 0] } },
      { number: 2, text: 'Here', image: annotationImageIdSchema.parse('old'), model: { point: [1, 0, 0] } },
    ],
    images: [
      {
        id: annotationImageIdSchema.parse('old'),
        width: 10,
        height: 10,
        attachment: 'a-old',
        forPin: true,
        view: { ...scene, camera },
        marks: [],
      },
    ],
  };
  const applied: MessageAnnotations = {
    ...previous,
    comments: [
      { ...previous.comments[0]!, image: annotationImageIdSchema.parse('new'), model: { point: [5, 5, 5] } },
      previous.comments[1]!,
    ],
    images: [
      ...previous.images,
      { id: annotationImageIdSchema.parse('new'), width: 10, height: 10, forPin: true, marks: [] },
    ],
  };
  const retake = { attachment: 'a-old', number: 1, previous, applied };

  it('should restore the earlier record when nothing changed meanwhile', () => {
    expect(withoutFailedRetake(applied, retake, annotationImageIdSchema.parse('new'))).toBe(previous);
  });

  it('should undo only the moved pin and its new picture, keeping words typed meanwhile', () => {
    const typed: MessageAnnotations = {
      ...applied,
      comments: applied.comments.map((comment) => ({ ...comment, text: `${comment.text}!` })),
    };
    const restored = withoutFailedRetake(typed, retake, annotationImageIdSchema.parse('new'));
    expect(restored?.comments).toEqual([
      { ...previous.comments[0]!, text: 'Taller!' },
      { ...previous.comments[1]!, text: 'Here!' },
    ]);
    expect(restored?.images.map(({ id }) => id)).toEqual(['old']);
  });

  it('should undo the moved pin, not its neighbour, after another removal closed the numbers up', () => {
    const movedSecond: MessageAnnotations = {
      ...previous,
      comments: [
        previous.comments[0]!,
        { ...previous.comments[1]!, image: annotationImageIdSchema.parse('new'), model: { point: [5, 5, 5] } },
      ],
      images: [
        ...previous.images,
        { id: annotationImageIdSchema.parse('new'), width: 10, height: 10, forPin: true, marks: [] },
      ],
    };
    // Comment 1 was removed meanwhile, so the moved pin is comment 1 now.
    const closedUp: MessageAnnotations = { ...movedSecond, comments: [{ ...movedSecond.comments[1]!, number: 1 }] };
    const restored = withoutFailedRetake(
      closedUp,
      { attachment: 'a-old', number: 2, previous, applied: movedSecond },
      annotationImageIdSchema.parse('new'),
    );
    expect(restored?.comments).toEqual([{ ...previous.comments[1]!, number: 1 }]);
  });
});

describe('withoutFailedPicture', () => {
  const pending: MessageAnnotations = {
    version: 1,
    comments: [
      { number: 1, text: 'Taller', image: annotationImageIdSchema.parse('new'), model: { point: [0, 0, 0] } },
      // Placed from the same camera while the picture was being taken, so it shares it.
      { number: 2, text: 'Here', image: annotationImageIdSchema.parse('new'), model: { point: [1, 0, 0] } },
      { number: 3, text: 'Elsewhere', image: annotationImageIdSchema.parse('kept'), model: { point: [2, 0, 0] } },
    ],
    images: [
      { id: annotationImageIdSchema.parse('new'), width: 10, height: 10, forPin: true, marks: [] },
      {
        id: annotationImageIdSchema.parse('kept'),
        width: 10,
        height: 10,
        attachment: 'a-kept',
        forPin: true,
        marks: [],
      },
    ],
  };

  it('should drop the dead picture and keep its pins and their words without one', () => {
    const next = withoutFailedPicture(pending, annotationImageIdSchema.parse('new'));
    expect(next?.images.map(({ id }) => id)).toEqual(['kept']);
    expect(next?.comments).toEqual([
      { number: 1, text: 'Taller', model: { point: [0, 0, 0] } },
      { number: 2, text: 'Here', model: { point: [1, 0, 0] } },
      pending.comments[2],
    ]);
  });

  it('should leave a picture that landed, or one already gone, as it is', () => {
    expect(withoutFailedPicture(pending, annotationImageIdSchema.parse('kept'))).toBe(pending);
    expect(withoutFailedPicture(pending, annotationImageIdSchema.parse('missing'))).toBe(pending);
  });
});

describe('ViewerComments', () => {
  beforeEach(() => {
    // The jsdom environment has no pointer capture.
    HTMLElement.prototype.setPointerCapture = vi.fn();
    phone.isPhone = false;
    draft.actor.send.mockClear();
    graphics.actor.send.mockClear();
    const context: DraftContext = { draftAnnotations: annotations, draftAttachments: [] };
    draft.state.snapshot = { context };
  });

  it('should tell the person a draft pin moves by dragging its head, and offer no Move on its card', async () => {
    const user = userEvent.setup();
    renderViewer();
    const head = await screen.findByRole('button', { name: 'Comment 1: Taller' });
    expect(head).toHaveAttribute('data-draggable', 'true');
    await user.hover(head);
    expect(await screen.findByRole('tooltip')).toHaveTextContent('Drag to move');
    await user.click(head);
    expect(screen.getByRole('button', { name: 'Dictate' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Move' })).not.toBeInTheDocument();
    expect(screen.queryByRole('tooltip', { name: 'Drag to move' })).not.toBeInTheDocument();
  });

  it("should open a pin's card as a sheet on a phone, which Add to chat and Escape close", async () => {
    phone.isPhone = true;
    const user = userEvent.setup();
    renderViewer();
    await user.click(await screen.findByRole('button', { name: 'Comment 1: Taller' }));
    const sheet = screen.getByRole('dialog', { name: 'Comment 1' });
    expect(sheet.parentElement).toBe(document.body);
    await user.click(within(sheet).getByRole('button', { name: 'Add to chat' }));
    expect(screen.queryByRole('dialog', { name: 'Comment 1' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Comment 1: Taller' }));
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog', { name: 'Comment 1' })).not.toBeInTheDocument();
  });

  it('should offer to turn the section on for a pin placed on a cut that is off, and turn it on', async () => {
    const cut = {
      kind: 'plane',
      plane: 'xy',
      offset: 0,
      isFlipped: false,
    } as const;
    const [comment] = annotations.comments;
    const onCap: MessageAnnotations = {
      ...annotations,
      comments: [
        {
          ...comment!,
          model: {
            ...comment!.model!,
            section: { normal: [0, 0, 1], offset: 0, cut },
          },
        },
      ],
    };
    draft.state.snapshot = {
      context: { draftAnnotations: onCap, draftAttachments: [] },
    };
    const user = userEvent.setup();
    renderViewer();
    await user.click(await screen.findByRole('button', { name: 'Comment 1: Taller' }));
    expect(screen.getByText('This pin is on a section cut that is not showing.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Turn section on' }));
    expect(graphics.actor.send).toHaveBeenCalledWith({
      type: 'adoptSectionView',
      section: { active: true, cuts: [cut] },
    });
  });

  it('should move a draft pin when its head is dragged onto the model', async () => {
    renderViewer(pickAt([0.02, 0, 0]));
    const head = await screen.findByRole('button', { name: 'Comment 1: Taller' });
    act(() => {
      fireEvent.pointerDown(head, { button: 0, isPrimary: true, pointerId: 1, clientX: 10, clientY: 10 });
      fireEvent.pointerMove(head, { pointerId: 1, clientX: 40, clientY: 30 });
      fireEvent.pointerUp(head, { pointerId: 1, clientX: 40, clientY: 30 });
    });
    const moved = sentAnnotations();
    expect(moved?.comments.map(({ number, text, model }) => [number, text, model?.point])).toEqual([
      [1, 'Taller', [0.02, 0, 0]],
    ]);
    expect(moved?.images).toHaveLength(1);
  });

  it('should leave a pin where it was when a drag ends over nothing', async () => {
    renderViewer(undefined);
    const head = await screen.findByRole('button', { name: 'Comment 1: Taller' });
    act(() => {
      fireEvent.pointerDown(head, { button: 0, isPrimary: true, pointerId: 1, clientX: 10, clientY: 10 });
      fireEvent.pointerMove(head, { pointerId: 1, clientX: 40, clientY: 30 });
      fireEvent.pointerUp(head, { pointerId: 1, clientX: 40, clientY: 30 });
    });
    expect(sentAnnotations()).toBeUndefined();
  });

  it("should show a sent message's pins read-only, with a bar row that hides them", async () => {
    const user = userEvent.setup();
    draft.state.snapshot = { context: { draftAnnotations: undefined, draftAttachments: [] } };
    renderViewer(pickAt([0.02, 0, 0]));
    await user.click(screen.getByRole('button', { name: 'Show sent' }));
    const head = await screen.findByRole('button', { name: 'Comment 1: Taller' });
    expect(head).toHaveAttribute('data-sent', 'true');
    expect(head).toHaveAttribute('data-draggable', 'false');
    await user.click(head);
    expect(screen.queryByRole('button', { name: 'Move' })).not.toBeInTheDocument();
    act(() => {
      fireEvent.pointerDown(head, { button: 0, isPrimary: true, pointerId: 1, clientX: 10, clientY: 10 });
      fireEvent.pointerMove(head, { pointerId: 1, clientX: 40, clientY: 30 });
      fireEvent.pointerUp(head, { pointerId: 1, clientX: 40, clientY: 30 });
    });
    expect(sentAnnotations()).toBeUndefined();
    await user.click(screen.getByRole('button', { name: 'Hide 1 earlier' }));
    expect(screen.queryByRole('button', { name: 'Comment 1: Taller' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /earlier/ })).not.toBeInTheDocument();
  });
});
