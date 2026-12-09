import { describe, expect, it } from 'vitest';
import type { MyUIMessage } from '@taucad/chat';
import { transcriptImages } from '#routes/w.$workspace.$project/chat-image-carousel.js';

const capture = (id: string, urls: readonly string[]) => ({
  type: 'tool-screenshot',
  toolCallId: id,
  state: 'output-available',
  input: { mode: 'multi_angle', targetFile: 'main.scad' },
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
