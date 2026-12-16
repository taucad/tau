/* oxlint-disable no-bitwise -- PNG rows pack samples as bit fields. */
import { Unzlib } from 'fflate';

/** A decoded PNG: one channel for grey, four for everything else, 8 bits each, rows top to bottom. */
export type DecodedPng = Readonly<{ width: number; height: number; channels: 1 | 4; texels: Uint8Array<ArrayBuffer> }>;

/** A PNG the kernel cannot read, with the reason in words for the author. */
export class PngError extends Error {
  public override readonly name = 'PngError';
}

const signature = [137, 80, 78, 71, 13, 10, 26, 10];

/** Samples a pixel carries, by PNG colour type. */
const samplesByColorType: Readonly<Record<number, number | undefined>> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

/**
 * Compressed bytes fed to the inflater at a time. Deflate expands at most about 1032 to 1, so one slice can produce
 * at most about 1 MiB before the decoder sees the running total and stops (bug B1: a 256 KiB IDAT once inflated to
 * 256 MiB in a single call).
 */
const inflateSlice = 1024;

/**
 * Inflate a zlib stream into exactly `expected` bytes. Output past that size is refused as soon as it appears, so a
 * decompression bomb costs at most one slice of work and never more memory than the image the header declares.
 *
 * @param compressed - The concatenated IDAT data.
 * @param expected - `(stride + 1) * height`: every filtered row with its filter byte.
 * @returns The filtered rows.
 */
const inflateBounded = (compressed: Uint8Array<ArrayBuffer>, expected: number): Uint8Array<ArrayBuffer> => {
  const raw = new Uint8Array(expected);
  let written = 0;
  const inflater = new Unzlib((data) => {
    if (written + data.length > expected) {
      throw new PngError(
        `The PNG holds more image data than its ${String(expected)}-byte header size; it may be a decompression bomb.`,
      );
    }
    raw.set(data, written);
    written += data.length;
  });
  try {
    if (compressed.length === 0) {
      inflater.push(compressed, true);
    }
    for (let offset = 0; offset < compressed.length; offset += inflateSlice) {
      const end = Math.min(offset + inflateSlice, compressed.length);
      inflater.push(compressed.subarray(offset, end), end === compressed.length);
    }
  } catch (error) {
    if (error instanceof PngError) {
      throw error;
    }
    throw new PngError('The PNG image data is corrupt.');
  }
  if (written < expected) {
    throw new PngError('The PNG ends before its last row.');
  }
  return raw;
};

const paeth = (left: number, up: number, upLeft: number): number => {
  const estimate = left + up - upLeft;
  const toLeft = Math.abs(estimate - left);
  const toUp = Math.abs(estimate - up);
  const toUpLeft = Math.abs(estimate - upLeft);
  return toLeft <= toUp && toLeft <= toUpLeft ? left : toUp <= toUpLeft ? up : upLeft;
};

/**
 * Read a PNG's size from its header without inflating anything, so a caller can check limits first.
 *
 * @param bytes - The file.
 * @returns Width and height in texels.
 */
export function readPngSize(bytes: Uint8Array<ArrayBuffer>): Readonly<{ width: number; height: number }> {
  if (bytes.length < 33 || signature.some((value, index) => bytes[index] !== value)) {
    throw new PngError('The file is not a PNG.');
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { width: view.getUint32(16), height: view.getUint32(20) };
}

/**
 * Decode a PNG with Tau's own decoder: no colour management, no gamma, no premultiplied alpha, so every host gets the
 * same texels (blueprint section 4.11). Grey without transparency decodes to one channel; everything else to RGBA.
 * 16-bit samples keep their high byte. Interlaced images are refused.
 *
 * @param bytes - The file.
 * @returns The texels.
 */
export function decodePng(bytes: Uint8Array<ArrayBuffer>): DecodedPng {
  const { width, height } = readPngSize(bytes);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const depth = bytes[24]!;
  const colorType = bytes[25]!;
  if (bytes[28] !== 0) {
    throw new PngError('Interlaced PNGs are not supported; save it without interlacing.');
  }
  const samplesPerPixel = samplesByColorType[colorType];
  const depthAllowed = colorType === 3 ? [1, 2, 4, 8].includes(depth) : depth === 8 || depth === 16;
  if (samplesPerPixel === undefined || !depthAllowed || width === 0 || height === 0) {
    throw new PngError(`Unsupported PNG (colour type ${String(colorType)}, ${String(depth)}-bit).`);
  }
  const chunks: Array<Uint8Array<ArrayBuffer>> = [];
  let palette: Uint8Array<ArrayBuffer> | undefined;
  let transparency: Uint8Array<ArrayBuffer> | undefined;
  for (let offset = 8; offset + 8 <= bytes.length; ) {
    const length = view.getUint32(offset);
    const type = String.fromCodePoint(...bytes.subarray(offset + 4, offset + 8));
    const data = bytes.subarray(offset + 8, offset + 8 + length);
    if (type === 'IEND') {
      break;
    }
    switch (type) {
      case 'IDAT': {
        chunks.push(data);
        break;
      }
      case 'PLTE': {
        palette = data;
        break;
      }
      case 'tRNS': {
        transparency = data;
        break;
      }
      default: {
        break;
      }
    }
    offset += 12 + length;
  }
  const compressed = new Uint8Array(chunks.reduce((total, chunk) => total + chunk.length, 0));
  let cursor = 0;
  for (const chunk of chunks) {
    compressed.set(chunk, cursor);
    cursor += chunk.length;
  }
  const bitsPerPixel = samplesPerPixel * depth;
  const stride = Math.ceil((width * bitsPerPixel) / 8);
  const bytesPerPixel = Math.max(1, bitsPerPixel >> 3);
  const raw = inflateBounded(compressed, (stride + 1) * height);
  const rows = new Uint8Array(stride * height);
  for (let row = 0; row < height; row += 1) {
    const filter = raw[row * (stride + 1)]!;
    if (filter > 4) {
      throw new PngError(`The PNG has an unknown row filter ${String(filter)}.`);
    }
    const source = raw.subarray(row * (stride + 1) + 1, (row + 1) * (stride + 1));
    const target = rows.subarray(row * stride, (row + 1) * stride);
    const previous = row === 0 ? undefined : rows.subarray((row - 1) * stride, row * stride);
    for (let index = 0; index < stride; index += 1) {
      const left = index >= bytesPerPixel ? target[index - bytesPerPixel]! : 0;
      const up = previous?.[index] ?? 0;
      const upLeft = index >= bytesPerPixel ? (previous?.[index - bytesPerPixel] ?? 0) : 0;
      const value = source[index]!;
      target[index] =
        filter === 0
          ? value
          : filter === 1
            ? value + left
            : filter === 2
              ? value + up
              : filter === 3
                ? value + ((left + up) >> 1)
                : value + paeth(left, up, upLeft);
    }
  }

  const sample = (row: number, column: number, channel: number): number => {
    const base = row * stride;
    if (depth === 16) {
      return rows[base + (column * samplesPerPixel + channel) * 2]!;
    }
    if (depth === 8) {
      return rows[base + column * samplesPerPixel + channel]!;
    }
    const bit = column * depth;
    return (rows[base + (bit >> 3)]! >> (8 - depth - (bit & 7))) & ((1 << depth) - 1);
  };
  const grey = colorType === 0 && transparency === undefined;
  const channels = grey ? 1 : 4;
  const texels = new Uint8Array(width * height * channels);
  // A tRNS key for grey or RGB is 16-bit per sample; compare the byte the decoder keeps (the high byte at 16 bits).
  const keyByte = depth === 16 ? 0 : 1;
  const transparentKey =
    transparency && (colorType === 0 || colorType === 2)
      ? Array.from({ length: colorType === 0 ? 1 : 3 }, (_, sampleIndex) => transparency[sampleIndex * 2 + keyByte])
      : undefined;
  const keyed = (values: readonly number[]): boolean =>
    transparentKey !== undefined && values.every((value, sampleIndex) => value === transparentKey[sampleIndex]);
  const pixel = (row: number, column: number): [number, number, number, number] => {
    switch (colorType) {
      case 3: {
        const index = sample(row, column, 0);
        if (!palette || index * 3 + 2 >= palette.length) {
          throw new PngError('The PNG uses a palette entry it does not define.');
        }
        return [palette[index * 3]!, palette[index * 3 + 1]!, palette[index * 3 + 2]!, transparency?.[index] ?? 255];
      }
      case 0: {
        const value = sample(row, column, 0);
        return [value, value, value, keyed([value]) ? 0 : 255];
      }
      case 4: {
        const value = sample(row, column, 0);
        return [value, value, value, sample(row, column, 1)];
      }
      default: {
        const rgb = [sample(row, column, 0), sample(row, column, 1), sample(row, column, 2)] as const;
        const alpha = colorType === 6 ? sample(row, column, 3) : keyed(rgb) ? 0 : 255;
        return [...rgb, alpha];
      }
    }
  };
  for (let row = 0; row < height; row += 1) {
    for (let column = 0; column < width; column += 1) {
      const target = (row * width + column) * channels;
      if (grey) {
        texels[target] = sample(row, column, 0);
        continue;
      }
      texels.set(pixel(row, column), target);
    }
  }
  return { width, height, channels, texels };
}
