/**
 * Test support for the trust table's rows (E1a, E1b-1): providers bound to a trust table, and a fresh table with its
 * `origin` record.
 *
 * Test-only: reachable through the package's internal `#*` imports and absent from `exports`.
 *
 * @module
 */
import { bindTrust } from '#write-seam.js';
import { exactPathKey, openTrustTable } from '#backend/trust-table.js';
import type { TrustTable } from '#backend/trust-table.js';
import type { BoundProvider, TrustBinding } from '#write-seam.js';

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

/** The storage root key bound providers' tokens are named under. */
export const trustStorageRootKey = 'memory:trust';
