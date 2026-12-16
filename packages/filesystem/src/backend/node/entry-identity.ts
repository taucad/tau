/*
 * The entry identity kind (TypeScript policy § 14; branded ids ID5). An entry identity names one incarnation of one
 * file, directory or link as a node provider observed it without following links: a SHA-256 over the provider's own
 * salt and the entry's device, inode, birth and change times and mode. A mutation that names the identity it expects
 * is refused once the entry is replaced, so a caller re-observes after every mutation. It is bound to the provider that
 * observed it (the salt is that provider's), never stored, and never an authority or an external-writer check.
 */
import { idSchema, opaqueIdFormat } from '@taucad/ids';
import type { Id, IdSchema } from '@taucad/ids';

/**
 * Provider/root-bound no-follow entry incarnation. Re-observe after mutation; not authority or external-writer CAS.
 *
 * @public
 */
export type EntryIdentity = Id<'EntryIdentity'>;

/**
 * An entry identity: 64 lowercase hex digits, the SHA-256 a node provider hashes it to.
 *
 * @public
 */
export const entryIdentitySchema: IdSchema<EntryIdentity> = idSchema(
  opaqueIdFormat({ noun: 'entry identity', maxLength: 64 }).regex(
    /^[\da-f]{64}$/u,
    'Expected an entry identity: 64 lowercase hex digits.',
  ),
);
