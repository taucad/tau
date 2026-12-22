/*
 * The random body of a prefixed id. Its own module, so an owner that bundles only a format does not import `nanoid`.
 */

/**
 * The characters `generatePrefixedId` mints an id's body from. For an owner that derives an id rather than minting one.
 *
 * @public
 */
export const prefixedIdAlphabet = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

/**
 * The length of the body `generatePrefixedId` mints after `<prefix>_`.
 *
 * @public
 */
export const prefixedIdBodyLength = 21;
