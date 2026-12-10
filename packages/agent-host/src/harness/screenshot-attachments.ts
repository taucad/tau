/**
 * Screenshot captures as chat attachments (D-UI-04).
 *
 * A `screenshot` result arrives with each view as a base64 `data:` URL: one
 * lossless 1600² view is megabytes, and the durable row is copied into the
 * worker log, its replay cache, the page's projection and the session
 * recorder. The bytes are written once beside the chat as
 * `attachments/<sha256>.<ext>` and the row keeps only that reference; a model
 * request restores the `data:` URL transiently, as a `file-ref` is restored.
 *
 * The model reads each capture's reference (chat file delivery blueprint, WP6), so it can hand a capture over with
 * `send_files`: the host names it from the bytes as soon as the result returns ({@link nameScreenshotImages}), and
 * the restored copy keeps it. A capture of a 3D view may carry a card picture, the same view in the delivery card's
 * look; it is stored beside the capture, named on the row as `cardPicture`, and never restored into a model request.
 *
 * @module
 */
import { base64ToUint8Array } from 'uint8array-extras';
import { util as zodUtility } from 'zod';
import { encodeBase64 } from '#harness/base64.js';
import { attachmentPathPattern } from '#log/event-schema.js';
import type { JsonObject, JsonValue, ProviderMessage } from '#log/event-types.js';
import { attachmentExtensionOf, attachmentMedia, isAttachmentMediaType } from '@taucad/utils/attachment-media';
import type { AttachmentMediaType } from '@taucad/utils/attachment-media';
import { sniffAttachmentMediaType } from '#wire/attachment-media.js';

/* Captures are PNG or WebP and a machine camera still is JPEG (WP5); any stored image type is admitted, so the
 * stored set has one owner (I2). */
const dataUrlPattern = /^data:(image\/[\w.+-]+);base64,(.+)$/u;

type InlineCapture = { readonly mediaType: AttachmentMediaType; readonly base64: string };

/**
 * The reference form `send_files` takes for a capture: a PNG or WebP stored under the chat. A JPEG machine camera
 * still is stored too, but is not a capture the model can hand over, so it is never named to the model.
 *
 * @internal
 */
export const captureReferencePattern = /^attachments\/[\da-f]{64}\.(?:png|webp)$/u;

const sha256Hex = async (bytes: Uint8Array<ArrayBuffer>): Promise<string> =>
  Array.from(new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', bytes)), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('');

type ToolOutputMessage = Extract<ProviderMessage, { role: 'tool-output' }>;

type Screenshot = {
  readonly message: ToolOutputMessage;
  readonly result: JsonObject;
  readonly images: readonly JsonValue[];
};

/** The screenshot result a tool-output row carries, when it carries one. */
const screenshotOf = (message: ProviderMessage): Screenshot | undefined => {
  if (message.role !== 'tool-output' || !zodUtility.isObject(message.content) || Array.isArray(message.content)) {
    return undefined;
  }
  const result: JsonObject = message.content;
  const { images } = result;
  return Array.isArray(images) ? { message, result, images } : undefined;
};

/** A capture this host stored: an attachment path and no file of its own for an external agent to open. */
const isStoredImage = (image: JsonValue): image is JsonObject & { readonly path: string; readonly mimeType: string } =>
  zodUtility.isObject(image) &&
  typeof image['path'] === 'string' &&
  attachmentPathPattern.test(image['path']) &&
  typeof image['mimeType'] === 'string' &&
  image['dataUrl'] === undefined &&
  image['absolutePath'] === undefined;

/**
 * Whether a row holds a stored capture a model request must restore.
 *
 * @param message - A durable provider message.
 * @returns `true` for a screenshot result naming at least one stored capture.
 * @internal
 */
export const hasStoredScreenshot = (message: ProviderMessage): boolean =>
  screenshotOf(message)?.images.some((image) => isStoredImage(image)) ?? false;

const inlineCapture = (image: JsonValue): InlineCapture | undefined => {
  if (!zodUtility.isObject(image) || typeof image['dataUrl'] !== 'string') {
    return undefined;
  }
  const [, mediaType, base64] = dataUrlPattern.exec(image['dataUrl']) ?? [];
  return mediaType !== undefined &&
    base64 !== undefined &&
    isAttachmentMediaType(mediaType) &&
    attachmentMedia[mediaType].kind === 'image'
    ? { mediaType, base64 }
    : undefined;
};

/** The reference a capture's bytes are stored under: content-addressed, so it is known before the write. */
const referenceOf = async (
  capture: InlineCapture,
): Promise<{ readonly path: string; readonly sha256: string; readonly bytes: Uint8Array<ArrayBuffer> }> => {
  const bytes = base64ToUint8Array(capture.base64);
  const sha256 = await sha256Hex(bytes);
  return { path: `attachments/${sha256}.${attachmentExtensionOf(capture.mediaType)}`, sha256, bytes };
};

/** The inline card picture a capture carries, when it carries a valid one. */
const inlineCardPicture = (image: JsonValue): InlineCapture | undefined =>
  zodUtility.isObject(image) && zodUtility.isObject(image['cardPicture']) && !Array.isArray(image['cardPicture'])
    ? inlineCapture(image['cardPicture'])
    : undefined;

/**
 * Name each inline capture of a screenshot result by the reference its bytes will be stored under.
 *
 * The live result and the row a later request is rebuilt from then show the model the same reference line, so the
 * request prefix holds across the store (context engineering policy, Part 3). A result with no inline capture is
 * returned as it is.
 *
 * @param content - A tool result, as the registry returned it.
 * @returns The result, each inline capture with its `path`.
 * @internal
 */
export const nameScreenshotImages = async (content: JsonValue): Promise<JsonValue> => {
  if (!zodUtility.isObject(content) || Array.isArray(content) || !Array.isArray(content['images'])) {
    return content;
  }
  const result: JsonObject = content;
  const candidates: readonly JsonValue[] = Array.isArray(result['images']) ? result['images'] : [];
  if (!candidates.some((image) => inlineCapture(image) !== undefined)) {
    return content;
  }
  const images = await Promise.all(
    candidates.map(async (image): Promise<JsonValue> => {
      const match = inlineCapture(image);
      if (match === undefined || !zodUtility.isObject(image)) {
        return image;
      }
      const { path } = await referenceOf(match);
      return captureReferencePattern.test(path) ? { ...image, path } : image;
    }),
  );
  return { ...result, images };
};

/** Write a capture's card picture beside it; `undefined` when there is none or its write failed. */
const storeCardPicture = async (
  card: InlineCapture | undefined,
  write: (path: string, bytes: Uint8Array<ArrayBuffer>) => Promise<void>,
): Promise<JsonObject | undefined> => {
  if (card === undefined) {
    return undefined;
  }
  const { path, bytes } = await referenceOf(card);
  try {
    await write(path, bytes);
  } catch (error) {
    console.warn(`Tau could not store a card picture as ${path}; the card shows the capture.`, error);
    return undefined;
  }
  return { path };
};

/**
 * Write each inline capture of a screenshot result once and keep only its reference.
 *
 * A row with no inline capture is returned as it is. A capture whose write
 * fails stays inline, with the reference the model was already shown. A card
 * picture is written beside its capture and named on the row as
 * `cardPicture: { path }`; one whose write fails, or whose capture stayed
 * inline, is dropped: it is best effort and the card then shows the capture.
 *
 * @param message - The row about to be appended.
 * @param write - Writes one attachment path of the owning chat.
 * @returns The row as it is to be stored.
 * @internal
 */
export const storeScreenshotImages = async (
  message: ProviderMessage,
  write: (path: string, bytes: Uint8Array<ArrayBuffer>) => Promise<void>,
): Promise<ProviderMessage> => {
  const screenshot = screenshotOf(message);
  if (screenshot === undefined || !screenshot.images.some((image) => inlineCapture(image) !== undefined)) {
    return message;
  }
  const images = await Promise.all(
    screenshot.images.map(async (image): Promise<JsonValue> => {
      const match = inlineCapture(image);
      if (match === undefined || !zodUtility.isObject(image)) {
        return image;
      }
      const { mediaType: mimeType } = match;
      const { path, sha256, bytes } = await referenceOf(match);
      const { cardPicture: _card, ...capture } = image;
      try {
        await write(path, bytes);
      } catch (error) {
        console.warn(`Tau could not store a screenshot as ${path}; it stays inline.`, error);
        return { ...capture, path };
      }
      const { dataUrl: _inline, ...facts } = capture;
      const cardPicture = await storeCardPicture(inlineCardPicture(image), write);
      return {
        ...facts,
        path,
        mimeType,
        byteLength: bytes.byteLength,
        sha256,
        ...(cardPicture === undefined ? {} : { cardPicture }),
      };
    }),
  );
  return { ...screenshot.message, content: { ...screenshot.result, images } };
};

/**
 * Restore each stored capture of a screenshot result as the `data:` URL a model reads.
 *
 * Returns a transient copy that keeps each capture's reference, which the model
 * reads and may pass to `send_files`, and leaves out its card picture, which no
 * model request holds. A capture whose bytes are absent or unreadable is
 * omitted and its path reported in `absent`; it never throws.
 *
 * @param message - A row for which {@link hasStoredScreenshot} holds.
 * @param read - Reads one attachment path of the owning chat; may reject.
 * @param absent - Collects the paths whose bytes could not be read.
 * @returns The restored copy.
 * @internal
 */
export const restoreScreenshotImages = async (
  message: ProviderMessage,
  read: (path: string) => Promise<Uint8Array<ArrayBuffer> | undefined>,
  absent: string[],
): Promise<ProviderMessage> => {
  const screenshot = screenshotOf(message);
  if (screenshot === undefined) {
    return message;
  }
  const images = await Promise.all(
    screenshot.images.map(async (image): Promise<JsonValue[]> => {
      if (!isStoredImage(image)) {
        return [image];
      }
      const { path, mimeType, byteLength: _length, sha256: _hash, cardPicture: _card, ...facts } = image;
      const bytes = await read(path).catch(() => undefined);
      if (bytes === undefined) {
        absent.push(path);
        return [];
      }
      // Labelled from the bytes, as a `file-ref` is (I1); the recorded type only names bytes no probe recognises.
      const label = sniffAttachmentMediaType(bytes) ?? mimeType;
      const dataUrl = `data:${label};base64,${encodeBase64(bytes)}`;
      return [captureReferencePattern.test(path) ? { ...facts, dataUrl, path } : { ...facts, dataUrl }];
    }),
  );
  return { ...screenshot.message, content: { ...screenshot.result, images: images.flat() } };
};
