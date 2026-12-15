import { base64DecodedLength, decodeBase64 } from '#base64.js';
import type { FieldTexture } from '#field-program.js';
import { fieldTexelBytes } from '#field-program.js';

/**
 * The raw texels of a checked texture, for upload with one mip level. Throws `TypeError` when the base64 length
 * does not match the size and format, checked before anything is decoded.
 * @public
 */
export function decodeFieldTexels(texture: Pick<FieldTexture, 'format' | 'size' | 'data'>): Uint8Array<ArrayBuffer> {
  const expected = texture.size[0] * texture.size[1] * texture.size[2] * fieldTexelBytes[texture.format];
  if (base64DecodedLength(texture.data) !== expected) {
    throw new TypeError(`Texture data must decode to exactly ${String(expected)} bytes.`);
  }
  return decodeBase64(texture.data);
}
