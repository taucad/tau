import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { shareCard } from '#share-card.js';
import { renderCommunityCard, renderGenericCard, renderModelCard, thumbnailMaxBytes } from '#render.js';

type Bytes = Uint8Array<ArrayBuffer>;
type Size = Readonly<{ width: number; height: number }>;
type Rect = Readonly<{ left: number; top: number; width: number; height: number }>;

/** A transparent thumbnail with one opaque red rectangle and, when asked, a barely visible border. */
const thumbnailOf = async ({ width, height }: Size, model: Rect, hasFaintBorder = false): Promise<Bytes> => {
  const pixels = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const isModel = x >= model.left && x < model.left + model.width && y >= model.top && y < model.top + model.height;
      const isBorder = Math.min(x, y, width - 1 - x, height - 1 - y) < 3;
      const alpha = isModel ? 255 : hasFaintBorder && isBorder ? 12 : 0;
      pixels.set([255, 0, 0, alpha], (y * width + x) * 4);
    }
  }
  return sharp(pixels, { raw: { width, height, channels: 4 } })
    .webp({ lossless: true, exact: true })
    .toBuffer();
};

const decode = async (card: Bytes): Promise<{ data: Bytes; width: number }> => {
  const { data, info } = await sharp(card).raw().toBuffer({ resolveWithObject: true });
  return { data: new Uint8Array(data), width: info.width };
};

/** The box of the red pixels of a card. */
const redBox = async (card: Bytes): Promise<Rect> => {
  const { data, width } = await decode(card);
  let [left, top, right, bottom] = [width, data.length, -1, -1];
  for (let index = 0; index < data.length; index += 3) {
    if (data[index]! > 200 && data[index + 1]! < 80) {
      const x = (index / 3) % width;
      const y = Math.floor(index / 3 / width);
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
    }
  }
  return { left, top, width: right - left + 1, height: bottom - top + 1 };
};

const expectBox = (actual: Rect, expected: Rect): void => {
  for (const side of ['left', 'top', 'width', 'height'] as const) {
    expect(Math.abs(actual[side] - expected[side]), side).toBeLessThanOrEqual(2);
  }
};

const noise = async (): Promise<Bytes> => {
  let state = 1;
  const pixels = Uint8Array.from({ length: 1200 * 630 * 3 }, () => {
    state = (state * 48_271) % 2_147_483_647;
    return state % 256;
  });
  return new Uint8Array(
    await sharp(pixels, { raw: { width: 1200, height: 630, channels: 3 } })
      .jpeg({ quality: 100 })
      .toBuffer(),
  );
};

describe('renderModelCard', () => {
  const small: Rect = { left: 20, top: 30, width: 100, height: 50 };

  it('should centre the model and stop enlarging at 1.5', async () => {
    const card = await renderModelCard(await thumbnailOf({ width: 400, height: 300 }, small));
    expectBox(await redBox(card), { left: 525, top: 277, width: 150, height: 75 });
  });

  it('should fit a wide model to the width, whatever faint halo surrounds it', async () => {
    const wide: Rect = { left: 200, top: 700, width: 1200, height: 200 };
    const expected = { left: 160, top: 242, width: 880, height: 147 };
    expectBox(await redBox(await renderModelCard(await thumbnailOf({ width: 1536, height: 1152 }, wide))), expected);
    expectBox(
      await redBox(await renderModelCard(await thumbnailOf({ width: 1536, height: 1152 }, wide, true))),
      expected,
    );
  });

  it('should leave the stage flat around the model', async () => {
    const { data, width } = await decode(await renderModelCard(await thumbnailOf({ width: 400, height: 300 }, small)));
    for (const channel of [0, 1, 2]) {
      expect(Math.abs(data[(4 * width + 4) * 3 + channel]! - 0xde)).toBeLessThanOrEqual(2);
    }
  });

  it('should cover the card with a picture that has its own background', async () => {
    const picture = await thumbnailOf({ width: 400, height: 300 }, { left: 0, top: 0, width: 400, height: 300 });
    expectBox(await redBox(await renderModelCard(picture)), { left: 0, top: 0, width: 1200, height: 630 });
  });

  it('should always write a baseline JPEG within the limits', async () => {
    const cards = await Promise.all(
      [await thumbnailOf({ width: 400, height: 300 }, small), await noise()].map(async (input) =>
        renderModelCard(input),
      ),
    );
    for (const card of [...cards, await renderGenericCard()]) {
      // oxlint-disable-next-line no-await-in-loop -- three small reads.
      expect(await sharp(card).metadata()).toMatchObject({
        format: 'jpeg',
        width: 1200,
        height: 630,
        channels: 3,
        isProgressive: false,
      });
      expect(card.byteLength).toBeLessThanOrEqual(shareCard.maxBytes);
    }
  });

  it('should give the generic card for a thumbnail it cannot use', async () => {
    const generic = await renderGenericCard();
    const unusable = [
      await thumbnailOf({ width: 400, height: 300 }, { left: 0, top: 0, width: 0, height: 0 }),
      new TextEncoder().encode('not an image'),
      new Uint8Array(thumbnailMaxBytes + 1),
    ];
    const cards = await Promise.all(unusable.map(async (input) => renderModelCard(input)));
    for (const card of cards) {
      expect(card).toEqual(generic);
    }
  });
});

describe('renderCommunityCard', () => {
  it('should leave the cell of an unusable thumbnail empty', async () => {
    const model = await thumbnailOf({ width: 400, height: 300 }, { left: 100, top: 100, width: 200, height: 100 });
    const card = await renderCommunityCard([new Uint8Array(3), model]);
    expectBox(await redBox(card), { left: 356, top: 141, width: 224, height: 112 });
  });

  it('should give the generic card when nothing can be shown', async () => {
    expect(await renderCommunityCard([new Uint8Array(3)])).toEqual(await renderGenericCard());
  });
});
