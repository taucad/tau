import { customAlphabet } from 'nanoid';
import type { IdPrefix } from '#id-prefix.js';

/**
 * The length of the body `generatePrefixedId` mints after `<prefix>_`.
 *
 * @public
 */
export const prefixedIdBodyLength = 21;

/**
 * The characters `generatePrefixedId` mints an id's body from. For an owner that derives an id rather than minting one.
 * Kept in this module: a module of its own would add a file to every published package that mints.
 *
 * @public
 */
export const prefixedIdAlphabet = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

const nanoid = customAlphabet(prefixedIdAlphabet, prefixedIdBodyLength);

/**
 * Mints `<prefix>_` and 21 letters or digits. An owner wraps it in its kind's schema, so a mint whose prefix
 * disagrees with its kind's format throws on its first test.
 *
 * @param prefix - The kind's prefix from `idPrefix`.
 * @returns A fresh id in the format `prefixedIdFormat` accepts.
 *
 * @example <caption>Mint a project id</caption>
 * ```typescript
 * import { generatePrefixedId, idPrefix } from '@taucad/ids';
 *
 * const id = generatePrefixedId(idPrefix.project); // 'proj_…'
 * ```
 *
 * @public
 */
export const generatePrefixedId = <Prefix extends IdPrefix>(prefix: Prefix): `${Prefix}_${string}` =>
  `${prefix}_${nanoid()}`;

/**
 * An RFC 4122 v4 UUID. `crypto.randomUUID` is secure-context-only in browsers (absent on a plain-http LAN origin);
 * `getRandomValues` is not, so fall back to it with the version and variant bits set so `z.uuid()` still accepts it.
 *
 * @returns A v4 UUID string.
 *
 * @public
 */
export const randomUuid = (): string => {
  const c = globalThis.crypto;
  if (typeof c.randomUUID === 'function') {
    return c.randomUUID();
  }
  const b = c.getRandomValues(new Uint8Array(16));
  // oxlint-disable-next-line no-bitwise -- RFC 4122 version nibble
  b[6] = (b[6]! & 0x0f) | 0x40;
  // oxlint-disable-next-line no-bitwise -- RFC 4122 variant bits
  b[8] = (b[8]! & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
};
