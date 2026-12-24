/*
 * The object store's id kinds (TypeScript policy § 14; branded ids GI5). Except for the account, the store mints them,
 * each vendor in its own shape, so every format is any text that is not empty: an answer the store gave is never refused.
 *
 * App-private: no published package names them.
 */
import { idSchema, opaqueIdFormat } from '@taucad/ids';
import type { Id, IdSchema } from '@taucad/ids';

const anyText = Number.MAX_SAFE_INTEGER;

/**
 * An account that holds bytes: a provider, endpoint, bucket and credentials (charter D26). A project's row and its
 * repository's locator name one that is not Tau's default. It is not a user, a credit account or the store vendor's
 * own account number.
 */
export type StorageAccountId = Id<'StorageAccountId'>;
/** Validates and brands a storage account id: any text that is not empty. */
export const storageAccountIdSchema: IdSchema<StorageAccountId> = idSchema(
  opaqueIdFormat({ noun: 'storage account id', maxLength: anyText, alphabet: 'any' }),
);

/** One multipart upload, as the store names it. A client that uploads the parts sends it back. */
export type MultipartUploadId = Id<'MultipartUploadId'>;
/** Validates and brands a multipart upload id: any text that is not empty. */
export const multipartUploadIdSchema: IdSchema<MultipartUploadId> = idSchema(
  opaqueIdFormat({ noun: 'multipart upload id', maxLength: anyText, alphabet: 'any' }),
);

/**
 * One version of one object, as the store names it. The second copy reads, verifies and locks objects by it, and a
 * restore reports the version it chose. It names a version of a key, never the key's bytes: those have a digest.
 */
export type ObjectVersionId = Id<'ObjectVersionId'>;
/** Validates and brands an object version id: any text that is not empty. */
export const objectVersionIdSchema: IdSchema<ObjectVersionId> = idSchema(
  opaqueIdFormat({ noun: 'object version id', maxLength: anyText, alphabet: 'any' }),
);
