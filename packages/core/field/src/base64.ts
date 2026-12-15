/* oxlint-disable no-bitwise -- base64 regroups 8-bit bytes into 6-bit digits. */
const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const lookup = new Map([...alphabet].map((character, index) => [character, index]));

/** Padded base64 (RFC 4648) of `bytes`. */
export function encodeBase64(bytes: Uint8Array<ArrayBuffer>): string {
  let output = '';
  for (let index = 0; index < bytes.length; index += 3) {
    const a = bytes[index]!;
    const b = bytes[index + 1];
    const c = bytes[index + 2];
    const triple = (a << 16) | ((b ?? 0) << 8) | (c ?? 0);
    output += alphabet[(triple >> 18) & 63]! + alphabet[(triple >> 12) & 63]!;
    output += b === undefined ? '=' : alphabet[(triple >> 6) & 63]!;
    output += c === undefined ? '=' : alphabet[triple & 63]!;
  }
  return output;
}

/** Bytes that a padded base64 string of this length and padding decodes to, or undefined when it is malformed. */
export function base64DecodedLength(text: string): number | undefined {
  if (text.length % 4 !== 0) {
    return undefined;
  }
  const padding = text.endsWith('==') ? 2 : text.endsWith('=') ? 1 : 0;
  return (text.length / 4) * 3 - padding;
}

/** Bytes of a padded base64 string; throws `TypeError` on a character outside the alphabet or bad padding. */
export function decodeBase64(text: string): Uint8Array<ArrayBuffer> {
  const length = base64DecodedLength(text);
  if (length === undefined) {
    throw new TypeError('base64 text length must be a multiple of 4.');
  }
  const bytes = new Uint8Array(length);
  let written = 0;
  for (let index = 0; index < text.length; index += 4) {
    let triple = 0;
    for (let offset = 0; offset < 4; offset++) {
      const character = text[index + offset]!;
      const value = character === '=' && index + 4 === text.length && offset >= 2 ? 0 : lookup.get(character);
      if (value === undefined) {
        throw new TypeError(`base64 text has an invalid character at ${String(index + offset)}.`);
      }
      triple = (triple << 6) | value;
    }
    for (let shift = 16; shift >= 0 && written < length; shift -= 8) {
      bytes[written++] = (triple >> shift) & 255;
    }
  }
  return bytes;
}
