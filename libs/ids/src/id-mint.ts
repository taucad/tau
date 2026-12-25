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
