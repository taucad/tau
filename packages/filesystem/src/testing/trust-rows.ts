/**
 * Test support for the trust table's rows (E1a, E1b-1): providers bound to a trust table, a fresh table with its
 * `origin` record, and the git blob id rows carry.
 *
 * Test-only: reachable through the package's internal `#*` imports and absent from `exports`.
 *
 * @module
 */
import { bindTrust } from '#write-seam.js';
import { exactPathKey, openTrustTable } from '#backend/trust-table.js';
import type { TrustTable } from '#backend/trust-table.js';
import type { BoundProvider, TrustBinding } from '#write-seam.js';
import type { FileSystemProvider } from '#types.js';

/**
 * Bind a provider to the trust table (`bindTrust`).
 *
 * @param provider - The provider, or a view of one.
 * @param binding - The binding.
 * @returns The provider.
 */
export const bindSeeded = <Provider extends BoundProvider>(provider: Provider, binding: TrustBinding): Provider => {
  bindTrust(provider, binding);
  return provider;
};

let databaseSequence = 0;

/** A fresh table with its `origin` record, as registration makes it, and its database's name. */
export const newSeededTable = async (): Promise<{
  table: TrustTable;
  name: string;
}> => {
  const name = `tau-fs-trust-rows-${String(databaseSequence++)}`;
  const table = openTrustTable(name)!;
  await table.chooseKey(exactPathKey);
  return { table, name };
};

const hex = (bytes: ArrayBuffer): string =>
  [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, '0')).join('');

/**
 * A file's git blob id: the SHA-1 of `blob <length>\0` and its bytes.
 *
 * @param content - The file's bytes.
 * @returns The 40-hex blob id.
 */
export const gitBlobOid = async (content: Uint8Array<ArrayBuffer>): Promise<string> => {
  const header = new TextEncoder().encode(`blob ${String(content.byteLength)}\0`);
  const framed = new Uint8Array(header.byteLength + content.byteLength);
  framed.set(header);
  framed.set(content, header.byteLength);
  return hex(await crypto.subtle.digest('SHA-1', framed));
};

/** The storage root key bound providers' tokens are named under. */
export const trustStorageRootKey = 'memory:trust';

/**
 * The id `proj` is keyed by.
 *
 * @param storage - The storage it is on.
 * @returns Its `root-id`.
 */
export const projRootId = async (storage: Pick<FileSystemProvider, 'readFile'>): Promise<string> => {
  const id = await storage.readFile('proj/.tau/index/root-id', 'utf8');
  return id.trim();
};
