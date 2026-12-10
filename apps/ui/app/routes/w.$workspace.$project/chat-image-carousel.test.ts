import { describe, expect, it } from 'vitest';
import type { MyUIMessage } from '@taucad/chat';
import { transcriptImages } from '#routes/w.$workspace.$project/chat-image-carousel.js';

const capture = (id: string, urls: readonly string[]) => ({
  type: 'tool-screenshot',
  toolCallId: id,
  state: 'output-available',
  input: { targetFile: 'main.scad', angles: ['isometric'] },
  output: { images: urls.map((dataUrl) => ({ view: '3d', angle: 'isometric', dataUrl })) },
});
const message = (role: 'user' | 'assistant', parts: readonly unknown[]): MyUIMessage =>
  ({ id: `${role}-${String(parts.length)}`, role, parts }) as unknown as MyUIMessage;
const png = (name: string): string => `data:image/png;base64,${name}`;

describe('transcriptImages', () => {
  it("holds every image the agent produced, oldest first, across turns, and none of the user's own", () => {
    const images = transcriptImages([
      message('user', [{ type: 'file', url: png('mine'), mediaType: 'image/png' }]),
      message('assistant', [capture('s1', [png('a'), png('b')]), { type: 'text', text: 'Next.', state: 'done' }]),
      message('user', [{ type: 'text', text: 'Again', state: 'done' }]),
      message('assistant', [
        { type: 'file', url: png('c'), mediaType: 'image/png' },
        { type: 'file', url: 'attachments/report.json', mediaType: 'application/json' },
        capture('s2', [png('d')]),
      ]),
    ]);

    expect(images.map((image) => image.url)).toEqual([png('a'), png('b'), png('c'), png('d')]);
  });

  it('holds an image once, however often it is shown', () => {
    const images = transcriptImages([message('assistant', [capture('s1', [png('a')]), capture('s2', [png('a')])])]);

    expect(images).toHaveLength(1);
  });

  it('leaves out a capture still running', () => {
    const running = { type: 'tool-screenshot', toolCallId: 's1', state: 'input-available', input: {} };

    expect(transcriptImages([message('assistant', [running])])).toEqual([]);
  });
});

// ── Delivered pictures ──────────────────────────────────────────────────────

const hash = (character: string): string => character.repeat(64);
const reference = (character: string, format = 'png'): string => `attachments/${hash(character)}.${format}`;
const directory = '/projects/p1/.tau/chats/c1/attachments';

/** A capture stored as a chat attachment, with the card picture `screenshot` draws beside it when given. */
const storedCapture = (id: string, path: string, cardPicture?: string) => ({
  type: 'tool-screenshot',
  toolCallId: id,
  state: 'output-available',
  input: { targetFile: 'main.scad', angles: ['isometric'] },
  output: {
    images: [
      {
        view: '3d',
        angle: 'isometric',
        path,
        mimeType: 'image/png',
        byteLength: 10,
        sha256: path.slice('attachments/'.length, 'attachments/'.length + 64),
        ...(cardPicture === undefined ? {} : { cardPicture: { path: cardPicture } }),
      },
    ],
  },
});

const sent = (
  id: string,
  input: Readonly<{ caption: string; files: ReadonlyArray<{ path: string }>; views?: readonly unknown[] }>,
  files: readonly unknown[],
) => ({ type: 'tool-send_files', toolCallId: id, state: 'output-available', input, output: { files } });

describe('transcriptImages with delivered pictures', () => {
  it('should add a project image a card delivered after the captures, by its project path and its own name', () => {
    const images = transcriptImages(
      [
        message('assistant', [
          capture('s1', [png('a')]),
          sent('d1', { caption: 'The drawing', files: [{ path: 'drawings/plate.png' }] }, [
            { path: 'drawings/plate.png', name: 'plate.png', mimeType: 'image/png', byteLength: 2048 },
          ]),
        ]),
      ],
      { directory },
    );

    expect(images).toEqual([
      { url: png('a'), mediaType: 'image/png' },
      {
        url: 'drawings/plate.png',
        mediaType: 'image/png',
        filename: 'plate.png',
        identity: 'drawings/plate.png',
        downloadName: 'plate.png',
      },
    ]);
  });

  it("should hold a capture and its hand-over as one slide, in the capture's place, showing its card picture", () => {
    const images = transcriptImages(
      [
        message('assistant', [
          storedCapture('s1', reference('a'), reference('b', 'webp')),
          storedCapture('s2', reference('c')),
          sent(
            'd1',
            {
              caption: 'Card holder from two angles',
              files: [{ path: reference('a') }],
              views: [{ path: reference('c'), label: 'Cable notch' }],
            },
            [{ path: reference('a'), name: 'card-holder-from-two-angles-1.png', mimeType: 'image/png' }],
          ),
        ]),
      ],
      { directory },
    );

    expect(images.map((image) => [image.url, image.filename, image.downloadName])).toEqual([
      [reference('b', 'webp'), 'card-holder-from-two-angles-1.png', 'card-holder-from-two-angles-1.png'],
      [reference('c'), 'Cable notch', 'cable-notch.png'],
    ]);
  });

  it('should show a capture nobody presented as captured, though it has a card picture', () => {
    const images = transcriptImages([message('assistant', [storedCapture('s1', reference('a'), reference('b'))])]);

    expect(images.map((image) => image.url)).toEqual([reference('a')]);
  });

  it("should rewrite a delivered path in this chat's attachment directory to its reference", () => {
    const path = `.tau/chats/c1/${reference('a')}`;
    const images = transcriptImages(
      [
        message('assistant', [
          storedCapture('s1', reference('a')),
          sent('d1', { caption: 'One capture', files: [{ path }] }, [
            { path, name: `${hash('a')}.png`, mimeType: 'image/png', byteLength: 10 },
          ]),
        ]),
      ],
      { directory },
    );

    expect(images).toHaveLength(1);
    expect(images[0]?.url).toBe(reference('a'));
  });

  it('should leave out a delivered image past the image cap, a model and a document', () => {
    const images = transcriptImages([
      message('assistant', [
        sent('d1', { caption: 'Files', files: [{ path: 'big.png' }, { path: 'part.stl' }, { path: 'notes.pdf' }] }, [
          { path: 'big.png', name: 'big.png', mimeType: 'image/png', byteLength: 5 * 1024 * 1024 },
          { path: 'part.stl', name: 'part.stl', mimeType: 'model/stl', byteLength: 10 },
          { path: 'notes.pdf', name: 'notes.pdf', mimeType: 'application/pdf', byteLength: 10 },
        ]),
      ]),
    ]);

    expect(images).toEqual([]);
  });
});
