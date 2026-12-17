import type { FieldRender, FieldTextureFormat, FieldVector } from '@taucad/field-core';
import { fieldLimits, fieldTexelBytes } from '@taucad/field-core';
import { resolveRootedPath } from '@taucad/runtime/kernel';

import { PngError, decodePng, readPngSize } from '#png.js';
import type { SourceTexture } from '#source.js';

/** A texture ready for the envelope. */
export type LoadedTexture = NonNullable<FieldRender['textures']>[number];

/** Why a texture line failed, for an issue at that line. */
export type TextureProblem = Readonly<{ message: string; code: 'SHADER_INVALID' | 'RESOURCE_LIMIT' }>;

/**
 * The project path of a texture file: relative to the entry's folder, inside the project. An absolute path, a URL
 * and an escape through `..` are refused; nothing is fetched (blueprint section 4.11).
 *
 * @param entry - The entry's rooted path.
 * @param file - The `file=` value.
 * @returns The rooted path, or the reason it is refused.
 */
export function resolveTexturePath(entry: string, file: string): Readonly<{ path: string } | { problem: string }> {
  if (/^[a-z][\w+.-]*:/iu.test(file) || file.startsWith('/') || file.startsWith('\\')) {
    return { problem: `Texture file "${file}" must be a path relative to this file, inside the project.` };
  }
  const folder = entry.includes('/') ? entry.slice(0, entry.lastIndexOf('/') + 1) : '';
  try {
    return { path: resolveRootedPath(`${folder}${file}`) };
  } catch {
    return { problem: `Texture file "${file}" is outside the project; keep textures inside it.` };
  }
}

const sideLimit = (dimension: '2d' | '3d'): number =>
  dimension === '2d' ? fieldLimits.texture2dSide : fieldLimits.texture3dSide;

/** Whether a binary16 value is infinite or NaN: its exponent bits are all ones. */
// oxlint-disable-next-line no-bitwise -- a binary16 exponent is a bit field.
const isNonFiniteHalf = (half: number): boolean => ((half >> 10) & 0x1f) === 0x1f;

/**
 * Turn one `@texture` line and its file's bytes into envelope texels. A `.png` is decoded by the kernel's own decoder
 * to `r8unorm` (grey) or `rgba8unorm-srgb` (colour) unless `format` says another 8-bit format; any other file is raw
 * texels and needs `size` and `format`. Sizes and limits are checked before decoding, and a non-finite `r16float` or
 * `rgba16float` texel is refused (blueprint section 4.11).
 *
 * @param texture - The declaration.
 * @param bytes - The file's bytes.
 * @returns The texture, or the problem to report at its line.
 */
export function loadTexture(
  texture: SourceTexture,
  bytes: Uint8Array<ArrayBuffer>,
): Readonly<{ texture: LoadedTexture } | { problem: TextureProblem }> {
  const invalid = (message: string): { problem: TextureProblem } => ({ problem: { message, code: 'SHADER_INVALID' } });
  const limit = (message: string): { problem: TextureProblem } => ({ problem: { message, code: 'RESOURCE_LIMIT' } });
  const isPng = /\.png$/iu.test(texture.file);
  let size: FieldVector;
  let dimension: '2d' | '3d';
  let format: FieldTextureFormat;
  let texels: Uint8Array<ArrayBuffer>;
  if (isPng) {
    if (texture.format !== undefined && !['r8unorm', 'rgba8unorm', 'rgba8unorm-srgb'].includes(texture.format)) {
      return invalid(
        `Texture "${texture.name}": a PNG decodes to r8unorm, rgba8unorm or rgba8unorm-srgb, not ${texture.format}.`,
      );
    }
    let header: Readonly<{ width: number; height: number }>;
    try {
      header = readPngSize(bytes);
    } catch (error) {
      return invalid(`Texture "${texture.name}": ${(error as Error).message}`);
    }
    if (header.width > fieldLimits.texture2dSide || header.height > fieldLimits.texture2dSide) {
      return limit(
        `Texture "${texture.name}" is ${String(header.width)} x ${String(header.height)} texels; a 2d texture has at most ${String(fieldLimits.texture2dSide)} a side.`,
      );
    }
    // The fewest texel bytes the PNG can decode to: one channel unless the declared format needs four. Checked
    // before anything is inflated, so a header that asks for more than the artifact may hold costs nothing.
    const leastTexelBytes =
      header.width * header.height * (texture.format === undefined || texture.format === 'r8unorm' ? 1 : 4);
    if (leastTexelBytes > fieldLimits.texelBytes) {
      return limit(
        `Texture "${texture.name}" is ${String(header.width)} x ${String(header.height)} texels, at least ${String(leastTexelBytes)} texel bytes; an artifact holds at most ${String(fieldLimits.texelBytes)}.`,
      );
    }
    let decoded: ReturnType<typeof decodePng>;
    try {
      decoded = decodePng(bytes);
    } catch (error) {
      return invalid(
        `Texture "${texture.name}": ${error instanceof PngError ? error.message : 'the PNG could not be decoded.'}`,
      );
    }
    size = [decoded.width, decoded.height, 1];
    dimension = '2d';
    format = texture.format ?? (decoded.channels === 1 ? 'r8unorm' : 'rgba8unorm-srgb');
    if (format === 'r8unorm' && decoded.channels === 4) {
      texels = new Uint8Array(decoded.width * decoded.height);
      for (let index = 0; index < texels.length; index += 1) {
        texels[index] = decoded.texels[index * 4]!;
      }
    } else if (format !== 'r8unorm' && decoded.channels === 1) {
      texels = new Uint8Array(decoded.width * decoded.height * 4);
      for (let index = 0; index < decoded.texels.length; index += 1) {
        const value = decoded.texels[index]!;
        texels.set([value, value, value, 255], index * 4);
      }
    } else {
      ({ texels } = decoded);
    }
  } else {
    if (texture.size === undefined || texture.format === undefined || texture.dimension === undefined) {
      return invalid(
        `Texture "${texture.name}" reads raw texels from "${texture.file}": give size=WxH or WxHxD and format=.`,
      );
    }
    ({ size, dimension, format } = { size: texture.size, dimension: texture.dimension, format: texture.format });
    const side = sideLimit(dimension);
    if (size.some((value) => value > side)) {
      return limit(
        `Texture "${texture.name}" is ${size.join(' x ')}; a ${dimension} texture has at most ${String(side)} texels a side.`,
      );
    }
    const expected = size[0] * size[1] * size[2] * fieldTexelBytes[format];
    if (bytes.length !== expected) {
      return invalid(
        `Texture "${texture.name}": "${texture.file}" has ${String(bytes.length)} bytes; ${size.join(' x ')} ${format} needs ${String(expected)}.`,
      );
    }
    texels = bytes;
    if (format === 'r16float' || format === 'rgba16float') {
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      for (let offset = 0; offset < bytes.length; offset += 2) {
        if (isNonFiniteHalf(view.getUint16(offset, true))) {
          return invalid(
            `Texture "${texture.name}" has a non-finite texel (NaN or infinity) at texel ${String(offset / fieldTexelBytes[format])}; a field that reads one draws nothing.`,
          );
        }
      }
    }
  }
  return {
    texture: {
      name: texture.name,
      dimension,
      format,
      size,
      filter: texture.filter,
      address: texture.address,
      texels,
    },
  };
}
