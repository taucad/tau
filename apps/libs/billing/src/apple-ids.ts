/*
 * Apple's id kinds (TypeScript policy § 14). Apple mints a transaction id, and Tau names its products in App Store
 * Connect. Both are opaque here: Apple documents them as strings and promises nothing about a transaction id's shape.
 */
import { idSchema, opaqueIdFormat } from '@taucad/ids';
import type { Id, IdSchema } from '@taucad/ids';

const appleIdFormat = opaqueIdFormat({ noun: 'Apple id', maxLength: 255, alphabet: 'any' });

/** One purchase in Apple's records. Sandbox and Production number theirs apart. @public */
export type AppleTransactionId = Id<'AppleTransactionId'>;
/** Validates and brands an Apple transaction id: any 1 to 255 characters. @public */
export const appleTransactionIdSchema: IdSchema<AppleTransactionId> = idSchema(appleIdFormat);

/** Something a Tau app sells through Apple, such as `com.taucad.revzero.credits.500`. @public */
export type AppleProductId = Id<'AppleProductId'>;
/** Validates and brands an Apple product id: any 1 to 255 characters. @public */
export const appleProductIdSchema: IdSchema<AppleProductId> = idSchema(appleIdFormat);
