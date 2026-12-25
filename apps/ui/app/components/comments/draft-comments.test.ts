import { describe, expect, it } from 'vitest';
import type { AnnotationCamera, MessageAnnotations } from '@taucad/chat/annotations';
import {
  isAnyPinOutOfFrame,
  movePin,
  nextCommentNumber,
  offCapComments,
  outdatedComments,
  placePin,
  removeComments,
  sendableAnnotations,
  setCommentText,
} from '#components/comments/draft-comments.js';
import type { PinPlacement } from '#components/comments/draft-comments.js';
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

const placement = (patch: Partial<PinPlacement> = {}): PinPlacement => ({
  point: [0.01, 0.02, 0.03],
  normal: [0, 0, 1],
  camera,
  scene: { path: 'main.ts', revision: 'r1', scene: 's1' },
  size: { width: 1568, height: 1045 },
  newImageId: annotationImageIdSchema.parse('img-new'),
  ...patch,
});

const stored = (annotations: MessageAnnotations, id: string, attachment: string): MessageAnnotations => ({
  ...annotations,
  images: annotations.images.map((image) => (image.id === id ? { ...image, attachment } : image)),
});

describe('placePin', () => {
  it('should give the first pin number 1 and a new picture of what the viewer showed', () => {
    const placed = placePin(undefined, placement({ newImageId: annotationImageIdSchema.parse('img-1') }));

    expect(placed).toMatchObject({ number: 1, imageId: 'img-1', needsPicture: true });
    expect(placed.annotations.comments).toEqual([
      { number: 1, text: '', image: 'img-1', model: { point: [0.01, 0.02, 0.03], normal: [0, 0, 1] } },
    ]);
    expect(placed.annotations.images).toEqual([
      {
        id: 'img-1',
        width: 1568,
        height: 1045,
        forPin: true,
        marks: [],
        view: { path: 'main.ts', revision: 'r1', scene: 's1', camera },
      },
    ]);
  });

  it('should share one picture between pins placed from the same camera on the same scene', () => {
    const first = placePin(undefined, placement({ newImageId: annotationImageIdSchema.parse('img-1') }));
    const second = placePin(
      first.annotations,
      placement({ newImageId: annotationImageIdSchema.parse('img-2'), point: [0.05, 0, 0] }),
    );

    expect(second).toMatchObject({ number: 2, imageId: 'img-1', needsPicture: false });
    expect(second.annotations.images).toHaveLength(1);
  });

  it('should take another picture once the camera, the model or what is shown differs', () => {
    const first = placePin(undefined, placement({ newImageId: annotationImageIdSchema.parse('img-1') }));
    const moved = placePin(
      first.annotations,
      placement({ newImageId: annotationImageIdSchema.parse('img-2'), camera: { ...camera, position: [-1, 1, 1] } }),
    );
    const rebuilt = placePin(
      first.annotations,
      placement({
        newImageId: annotationImageIdSchema.parse('img-3'),
        scene: { path: 'main.ts', revision: 'r2', scene: 's1' },
      }),
    );
    const hidden = placePin(
      first.annotations,
      placement({
        newImageId: annotationImageIdSchema.parse('img-4'),
        scene: { path: 'main.ts', revision: 'r1', scene: 's2' },
      }),
    );

    expect([moved.imageId, rebuilt.imageId, hidden.imageId]).toEqual(['img-2', 'img-3', 'img-4']);
    expect([moved.needsPicture, rebuilt.needsPicture, hidden.needsPicture]).toEqual([true, true, true]);
  });

  it('should take the newest pin picture again after a small orbit, and carry its pins onto it', () => {
    const first = placePin(undefined, placement({ newImageId: annotationImageIdSchema.parse('img-1') }));
    const drafted = stored(first.annotations, 'img-1', 'attachments/a.webp');
    const orbited = placePin(
      drafted,
      placement({
        newImageId: annotationImageIdSchema.parse('img-2'),
        point: [0.05, 0, 0],
        camera: { ...camera, position: [1.2, 1, 1] },
      }),
    );

    expect(orbited).toMatchObject({ number: 2, imageId: 'img-2', needsPicture: true });
    expect(orbited.retakenAttachment).toBe('attachments/a.webp');
    expect(orbited.annotations.images.map(({ id }) => id)).toEqual(['img-2']);
    expect(orbited.annotations.comments.map(({ number, image }) => [number, image])).toEqual([
      [1, 'img-2'],
      [2, 'img-2'],
    ]);
  });

  it('should keep the earlier picture when one of its pins would leave the frame or face away', () => {
    const first = placePin(undefined, placement({ newImageId: annotationImageIdSchema.parse('img-1') }));
    const panned = placePin(
      first.annotations,
      placement({
        newImageId: annotationImageIdSchema.parse('img-2'),
        camera: { ...camera, position: [6, -4, 1], target: [5, -5, 0] },
        point: [5, -5, 0],
      }),
    );
    const below = placePin(
      placePin(undefined, placement({ newImageId: annotationImageIdSchema.parse('img-1'), normal: [0, 0, -1] }))
        .annotations,
      placement({ newImageId: annotationImageIdSchema.parse('img-3'), camera: { ...camera, position: [1.2, 1, 1] } }),
    );

    expect(panned.retakenAttachment).toBeUndefined();
    expect(panned.annotations.images.map(({ id }) => id)).toEqual(['img-1', 'img-2']);
    expect(below.annotations.images.map(({ id }) => id)).toEqual(['img-1', 'img-3']);
  });

  it('should not retake a picture the person drew on', () => {
    const first = placePin(undefined, placement({ newImageId: annotationImageIdSchema.parse('img-1') }));
    const marked: MessageAnnotations = {
      ...first.annotations,
      images: first.annotations.images.map((image) => ({
        ...image,
        marks: [{ kind: 'rectangle', from: [0, 0], to: [1, 1] }],
      })),
    };
    const orbited = placePin(
      marked,
      placement({ newImageId: annotationImageIdSchema.parse('img-2'), camera: { ...camera, position: [1.2, 1, 1] } }),
    );

    expect(orbited.annotations.images.map(({ id }) => id)).toEqual(['img-1', 'img-2']);
  });

  it('should give the next number after the last, so numbers run 1 to n', () => {
    const first = placePin(undefined, placement({ newImageId: annotationImageIdSchema.parse('img-1') }));
    const second = placePin(first.annotations, placement());
    const { annotations } = removeComments(second.annotations, (comment) => comment.number === 2);

    expect(nextCommentNumber(annotations)).toBe(2);
    expect(placePin(annotations, placement()).number).toBe(2);
  });

  it('should take the number after the highest on a draft kept from before with a gap, ignoring its old counter', () => {
    const legacy: MessageAnnotations = {
      version: 1,
      comments: [
        { number: 1, text: 'a', at: [0.1, 0.1] },
        { number: 3, text: 'c', at: [0.3, 0.3] },
      ],
      images: [],
      nextNumber: 7,
    };

    expect(nextCommentNumber(legacy)).toBe(4);
  });
});

describe('removeComments', () => {
  const words = (annotations: MessageAnnotations): Array<[number, string]> =>
    annotations.comments.map(({ number, text }) => [number, text]);
  const listed = (count: number): MessageAnnotations => ({
    version: 1,
    comments: Array.from({ length: count }, (_, index) => ({
      number: index + 1,
      text: String.fromCodePoint(97 + index),
      at: [0.5, 0.5] as const,
    })),
    images: [],
  });

  it('should close the later comments up like a numbered list, and name the numbers removed', () => {
    const removed = removeComments(listed(4), (comment) => comment.number === 2);

    expect(words(removed.annotations)).toEqual([
      [1, 'a'],
      [2, 'c'],
      [3, 'd'],
    ]);
    expect(removed.removed).toEqual([2]);
    expect(nextCommentNumber(removed.annotations)).toBe(4);
  });

  it('should close up a draft kept from before with gaps at its next removal', () => {
    const legacy: MessageAnnotations = {
      ...listed(0),
      comments: [
        { number: 1, text: 'a', at: [0.5, 0.5] },
        { number: 3, text: 'c', at: [0.5, 0.5] },
        { number: 6, text: 'f', at: [0.5, 0.5] },
      ],
    };

    expect(words(removeComments(legacy, (comment) => comment.number === 1).annotations)).toEqual([
      [1, 'c'],
      [2, 'f'],
    ]);
  });

  it("should drop a pin's picture with its last pin, and keep it while another pin stands on it", () => {
    const first = placePin(undefined, placement({ newImageId: annotationImageIdSchema.parse('img-1') }));
    const second = placePin(first.annotations, placement());
    const drafted = stored(second.annotations, 'img-1', 'attachments/a.webp');

    const one = removeComments(drafted, (comment) => comment.number === 1);
    expect(one.orphanedAttachments).toEqual([]);
    expect(one.annotations.images).toHaveLength(1);

    // Comment 2 closed up to 1 when comment 1 went.
    const both = removeComments(one.annotations, (comment) => comment.number === 1);
    expect(both.orphanedAttachments).toEqual(['attachments/a.webp']);
    expect(both.annotations.images).toEqual([]);
  });
});

describe('sendableAnnotations', () => {
  it('should send only the comments that say something, trimmed, without the draft counter', () => {
    const first = placePin(undefined, placement({ newImageId: annotationImageIdSchema.parse('img-1') }));
    const second = placePin(
      first.annotations,
      placement({ newImageId: annotationImageIdSchema.parse('img-2'), camera: { ...camera, position: [-1, 1, 1] } }),
    );
    const drafted = stored(
      stored(setCommentText(second.annotations, 1, '  Round this edge  '), 'img-1', 'attachments/a.webp'),
      'img-2',
      'attachments/b.webp',
    );

    const sent = sendableAnnotations(drafted);

    expect(sent.annotations.comments.map(({ number, text }) => ({ number, text }))).toEqual([
      { number: 1, text: 'Round this edge' },
    ]);
    expect(sent.annotations.images.map(({ id }) => id)).toEqual(['img-1']);
    expect(sent.annotations.nextNumber).toBeUndefined();
    expect(sent.orphanedAttachments).toEqual(['attachments/b.webp']);
  });

  it('should close the numbers up when a comment without words stays behind', () => {
    const drafted: MessageAnnotations = {
      version: 1,
      comments: [
        { number: 1, text: 'One', at: [0.1, 0.1] },
        { number: 2, text: ' ', at: [0.2, 0.2] },
        { number: 3, text: 'Three', at: [0.3, 0.3] },
      ],
      images: [],
    };

    expect(sendableAnnotations(drafted).annotations.comments.map(({ number, text }) => [number, text])).toEqual([
      [1, 'One'],
      [2, 'Three'],
    ]);
  });
});

describe('outdatedComments', () => {
  const placed = placePin(undefined, placement()).annotations;
  const annotations: MessageAnnotations = {
    ...placed,
    comments: [
      ...placed.comments,
      { number: 2, text: 'On the picture', image: annotationImageIdSchema.parse('img-new'), at: [0.5, 0.5] },
    ],
  };

  it('marks every comment on a picture of other geometry', () => {
    expect([...outdatedComments(annotations, annotations.comments, 'r2')]).toEqual([1, 2]);
  });

  it('marks none on the geometry the picture was taken of', () => {
    expect(outdatedComments(annotations, annotations.comments, 'r1').size).toBe(0);
  });

  it('marks none before any geometry is on screen', () => {
    expect(outdatedComments(annotations, annotations.comments, '').size).toBe(0);
  });
});

describe('isAnyPinOutOfFrame', () => {
  const pinned = (point: [number, number, number]) => [
    { number: 1, text: '', image: annotationImageIdSchema.parse('img-new'), model: { point } },
  ];

  it('keeps the camera when every pin is in frame', () => {
    expect(isAnyPinOutOfFrame(camera, pinned([0, 0, 0]))).toBe(false);
  });

  it('asks for a fit when a pin is beside the frame', () => {
    expect(isAnyPinOutOfFrame(camera, pinned([5, -5, 0]))).toBe(true);
  });

  it('asks for a fit when a pin is behind the camera', () => {
    expect(isAnyPinOutOfFrame(camera, pinned([3, 3, 3]))).toBe(true);
  });

  it('never fits for a comment on the picture alone', () => {
    expect(
      isAnyPinOutOfFrame(camera, [
        { number: 1, text: '', image: annotationImageIdSchema.parse('img-new'), at: [2, 2] },
      ]),
    ).toBe(false);
  });
});

describe('movePin', () => {
  const twoPins = (): MessageAnnotations => {
    const first = placePin(undefined, placement()).annotations;
    const second = placePin(
      first,
      placement({ point: [0.05, 0, 0], newImageId: annotationImageIdSchema.parse('img-2') }),
    ).annotations;
    return setCommentText(setCommentText(second, 1, 'Taller'), 2, 'Round this');
  };

  it('keeps the picture when the camera has not moved', () => {
    const moved = movePin(
      twoPins(),
      1,
      placement({ point: [0.04, 0.04, 0], newImageId: annotationImageIdSchema.parse('img-unused') }),
    )!;
    expect(moved.needsPicture).toBe(false);
    expect(moved.imageId).toBe('img-new');
    expect(moved.annotations.comments.map(({ number, text }) => [number, text])).toEqual([
      [1, 'Taller'],
      [2, 'Round this'],
    ]);
    expect(moved.annotations.comments[0]?.model?.point).toEqual([0.04, 0.04, 0]);
    expect(moved.annotations.images).toHaveLength(1);
  });

  it('takes a new picture from a far view and keeps the number and words', () => {
    const turned: AnnotationCamera = { ...camera, position: [-1, 1, -1] };
    const moved = movePin(
      twoPins(),
      1,
      placement({ camera: turned, newImageId: annotationImageIdSchema.parse('img-far') }),
    )!;
    expect(moved.needsPicture).toBe(true);
    expect(moved.imageId).toBe('img-far');
    expect(moved.annotations.comments.map(({ number, text, image }) => [number, text, image])).toEqual([
      [1, 'Taller', 'img-far'],
      [2, 'Round this', 'img-new'],
    ]);
    expect(moved.annotations.nextNumber).toBeUndefined();
  });

  it('drops the old picture when the moved pin was the last on it', () => {
    const one = stored(
      setCommentText(placePin(undefined, placement()).annotations, 1, 'Taller'),
      'img-new',
      'blob:old',
    );
    const turned: AnnotationCamera = { ...camera, position: [-1, 1, -1] };
    const moved = movePin(one, 1, placement({ camera: turned, newImageId: annotationImageIdSchema.parse('img-far') }))!;
    expect(moved.orphanedAttachments).toEqual(['blob:old']);
    expect(moved.annotations.images.map(({ id }) => id)).toEqual(['img-far']);
  });

  it('has nothing to move for an unknown number', () => {
    expect(movePin(twoPins(), 9, placement())).toBeUndefined();
  });
});

describe('pins on a section cap', () => {
  const cut = {
    kind: 'plane',
    plane: 'xy',
    offset: 0,
    isFlipped: false,
  } as const;
  const section = { normal: [0, 0, 1], offset: 0, cut } as const;

  it('keeps the cut face on a placed and a moved pin', () => {
    const placed = placePin(undefined, placement({ section: { ...section, normal: [0, 0, 1] } }));
    expect(placed.annotations.comments[0]?.model?.section).toEqual(section);
    const moved = movePin(placed.annotations, 1, placement({ point: [0.02, 0, 0] }));
    expect(moved?.annotations.comments[0]?.model?.section).toBeUndefined();
  });

  it('flags a pin whose cut the viewer is not showing, and none whose cut it shows', () => {
    const { annotations } = placePin(undefined, placement({ section: { ...section, normal: [0, 0, 1] } }));
    const plain = placePin(annotations, placement({ point: [0.05, 0, 0] })).annotations;
    expect([...offCapComments(plain.comments, [])]).toEqual([1]);
    expect([...offCapComments(plain.comments, [{ ...cut, offset: 0.01 }])]).toEqual([1]);
    const live = { ...cut, id: 'live' };
    expect(offCapComments(plain.comments, [live]).size).toBe(0);
  });
});
