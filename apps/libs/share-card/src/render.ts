/**
 * The one renderer of share cards (Node only): a project's own thumbnail, trimmed to its model and centred on a flat
 * stage, with the wordmark. The UI build and the API call the same functions. Bump `shareCard.version` when a number
 * here changes.
 */
import sharp from 'sharp';
import type { OverlayOptions } from 'sharp';
import { shareCard } from '#share-card.js';
import { wordmarkSvg } from '#wordmark.js';

/* One render is one libvips thread, so a caller's own limit on concurrent renders is the only one. */
sharp.concurrency(1);
sharp.cache(false);

/** Largest thumbnail file read: anything over it gives the generic card. */
export const thumbnailMaxBytes = 4 * 1024 * 1024;
const thumbnailMaxPixels = 4096 * 4096;

/** Tau's light `--border` neutral, dark enough for white models and light enough for black edges. */
// oxlint-disable-next-line tau-lint/no-hardcoded-color -- an image has no CSS tokens to read.
const stage = '#dedede';
/** 0 to 255: fainter pixels, such as a ground shadow's halo, do not count as the model. */
const alphaThreshold = 24;
/** Thumbnail pixels are never enlarged by more than this. */
const maxScale = 1.5;
/** A model smaller than this on either side counts as none. */
const minBounds = 8;
const signature = { height: 34, left: 48, top: 40 };
const genericWordmarkHeight = 96;
const tray = {
  columns: 4,
  rows: 2,
  left: 72,
  top: 79,
  cellWidth: 264,
  cellHeight: 236,
  modelWidth: 224,
  modelHeight: 196,
};
/** The first that fits `shareCard.maxBytes` is used. */
const jpegSteps = [
  { quality: 88, chromaSubsampling: '4:4:4' },
  { quality: 76, chromaSubsampling: '4:2:0' },
  { quality: 40, chromaSubsampling: '4:2:0' },
];

type Bytes = Uint8Array<ArrayBuffer>;
type Rect = Readonly<{ left: number; top: number; width: number; height: number }>;

const canvas: Rect = { left: 0, top: 0, width: shareCard.width, height: shareCard.height };

const centredRect = (outer: Rect, width: number, height: number): Rect => ({
  left: outer.left + (outer.width - width) / 2,
  top: outer.top + (outer.height - height) / 2,
  width,
  height,
});

const modelBox = centredRect(canvas, 880, 486);

/** The box of the pixels that are opaque enough to be the model, or `undefined` when there are none. */
const alphaBounds = (data: Bytes, width: number, height: number): Rect | undefined => {
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if ((data[(y * width + x) * 4 + 3] ?? 0) >= alphaThreshold) {
        minX = Math.min(minX, x);
        maxX = Math.max(maxX, x);
        minY = Math.min(minY, y);
        maxY = Math.max(maxY, y);
      }
    }
  }
  return maxX < 0 ? undefined : { left: minX, top: minY, width: maxX - minX + 1, height: maxY - minY + 1 };
};

const wordmarks = new Map<number, Promise<Bytes>>();
const drawWordmark = async (height: number): Promise<Bytes> =>
  new Uint8Array(await sharp(Buffer.from(wordmarkSvg), { density: 288 }).resize({ height }).png().toBuffer());

const wordmark = async (height: number): Promise<Bytes> => {
  const drawn = wordmarks.get(height) ?? drawWordmark(height);
  wordmarks.set(height, drawn);
  return drawn;
};

const signatureLayer = async (): Promise<OverlayOptions> => ({
  input: Buffer.from(await wordmark(signature.height)),
  left: signature.left,
  top: signature.top,
});

/** The layers on the stage as a baseline JPEG, or `undefined` when no quality step fits the size limit. */
const encode = async (layers: OverlayOptions[]): Promise<Bytes | undefined> => {
  /* Compositing gives RGBA even on an RGB canvas, so the alpha is dropped before the pixels are read as raw. */
  const { data, info } = await sharp({
    create: { width: shareCard.width, height: shareCard.height, channels: 3, background: stage },
  })
    .composite(layers)
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  for (const step of jpegSteps) {
    // oxlint-disable-next-line no-await-in-loop -- a lower quality is tried only when the one before was too large.
    const encoded = await sharp(data, { raw: { width: info.width, height: info.height, channels: info.channels } })
      .jpeg({ ...step, progressive: false, mozjpeg: false })
      .toBuffer();
    if (encoded.length <= shareCard.maxBytes) {
      return new Uint8Array(encoded);
    }
  }
  return undefined;
};

/** Where a thumbnail goes: its model fits `box`, a full-frame picture covers `cover`, and nothing leaves `clip`. */
type Placement = Readonly<{ box: Rect; cover: Rect; clip: Rect }>;
type PlacedModel = Readonly<{ layer: OverlayOptions; isFullFrame: boolean }>;

/**
 * One thumbnail as a layer. A transparent one is scaled by its model's box and composited whole, so a soft shadow
 * fades out instead of being cut. One whose pixels reach all four edges is a picture with its own background.
 */
const placeModel = async (thumbnail: Bytes, placement: Placement): Promise<PlacedModel | undefined> => {
  if (thumbnail.byteLength > thumbnailMaxBytes) {
    return undefined;
  }
  const { data, info } = await sharp(thumbnail, { limitInputPixels: thumbnailMaxPixels, failOn: 'error', pages: 1 })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const bounds = alphaBounds(data, info.width, info.height);
  if (bounds === undefined || bounds.width < minBounds || bounds.height < minBounds) {
    return undefined;
  }
  const isFullFrame = bounds.width === info.width && bounds.height === info.height;
  const target = isFullFrame ? placement.cover : placement.box;
  const visible = isFullFrame ? placement.cover : placement.clip;
  const scale = isFullFrame
    ? Math.max(target.width / info.width, target.height / info.height)
    : Math.min(target.width / bounds.width, target.height / bounds.height, maxScale);
  const width = Math.max(1, Math.round(info.width * scale));
  const height = Math.max(1, Math.round(info.height * scale));
  const left = Math.round(target.left + target.width / 2 - (bounds.left + bounds.width / 2) * scale);
  const top = Math.round(target.top + target.height / 2 - (bounds.top + bounds.height / 2) * scale);
  const x0 = Math.max(visible.left, left);
  const y0 = Math.max(visible.top, top);
  const x1 = Math.min(visible.left + visible.width, left + width);
  const y1 = Math.min(visible.top + visible.height, top + height);
  const input = await sharp(data, { raw: { width: info.width, height: info.height, channels: 4 } })
    .resize(width, height, { kernel: 'lanczos3', fit: 'fill' })
    .extract({ left: x0 - left, top: y0 - top, width: x1 - x0, height: y1 - y0 })
    .png({ compressionLevel: 1 })
    .toBuffer();
  return { layer: { input, left: x0, top: y0 }, isFullFrame };
};

/** {@link placeModel}, with a thumbnail that cannot be read counted as none. */
const tryPlaceModel = async (thumbnail: Bytes, placement: Placement): Promise<PlacedModel | undefined> => {
  try {
    return await placeModel(thumbnail, placement);
  } catch {
    return undefined;
  }
};

/**
 * The wordmark alone, centred on the stage.
 *
 * @returns The card's JPEG bytes.
 */
export const renderGenericCard = async (): Promise<Bytes> => {
  const input = Buffer.from(await wordmark(genericWordmarkHeight));
  const { width } = await sharp(input).metadata();
  const place = centredRect(canvas, width, genericWordmarkHeight);
  const card = await encode([{ input, left: Math.round(place.left), top: Math.round(place.top) }]);
  if (card === undefined) {
    throw new Error('The generic share card does not fit its size limit');
  }
  return card;
};

/**
 * One project's card.
 *
 * @param thumbnail - The project's thumbnail file, as it was uploaded.
 * @returns The card's JPEG bytes; the generic card when the thumbnail cannot be used.
 */
export const renderModelCard = async (thumbnail: Bytes): Promise<Bytes> => {
  const placed = await tryPlaceModel(thumbnail, { box: modelBox, cover: canvas, clip: canvas });
  if (placed === undefined) {
    return renderGenericCard();
  }
  /* No wordmark on a full-frame picture: nothing says it would be legible there. */
  const layers = placed.isFullFrame ? [placed.layer] : [placed.layer, await signatureLayer()];
  return (await encode(layers)) ?? renderGenericCard();
};

/**
 * The Community page's card: a tray of its models.
 *
 * @param thumbnails - Thumbnail files in display order; the first eight are shown.
 * @returns The card's JPEG bytes; the generic card when no thumbnail can be used.
 */
export const renderCommunityCard = async (thumbnails: readonly Bytes[]): Promise<Bytes> => {
  const placed = await Promise.all(
    thumbnails.slice(0, tray.columns * tray.rows).map(async (thumbnail, index) => {
      const cell: Rect = {
        left: tray.left + (index % tray.columns) * tray.cellWidth,
        top: tray.top + Math.floor(index / tray.columns) * tray.cellHeight,
        width: tray.cellWidth,
        height: tray.cellHeight,
      };
      const box = centredRect(cell, tray.modelWidth, tray.modelHeight);
      return tryPlaceModel(thumbnail, { box, cover: box, clip: cell });
    }),
  );
  const layers = placed.flatMap((model) => (model === undefined ? [] : [model.layer]));
  if (layers.length === 0) {
    return renderGenericCard();
  }
  return (await encode([...layers, await signatureLayer()])) ?? renderGenericCard();
};
