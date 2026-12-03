// oxlint-disable-next-line import/no-unassigned-import -- Side-effect import to polyfill IndexedDB for the trust table.
import 'fake-indexeddb/auto';
import { afterEach, expect, it, vi } from 'vitest';
import { OPFSProvider } from '#backend/opfs-provider.js';
import { tauPathPolicy } from '#path-registry.js';
import { createMockRootHandle } from '#testing/mock-handle-factory.js';
import { openTrustTable } from '#backend/trust-table.js';
import { committedCanary, noUnmarkedWriter } from '#backend/canary.js';

afterEach(() => {
  vi.unstubAllGlobals();
});

/*
 * STO-25 E1a sub-lane 3 through an OPFS realm. A realm registers once and holds its owner lock for its life, which in a
 * test is the whole file, so each OPFS realm test has a file of its own (see `canary.opfs-lock.test.ts`).
 */
it('an OPFS realm starts its table above the canaries it finds, plants its epoch on registration and keeps it out of its sweep', async () => {
  const root = createMockRootHandle() as unknown as FileSystemDirectoryHandle;
  const older = await root.getDirectoryHandle('.tau-staging', { create: true });
  await older.getFileHandle('canary-4', { create: true });
  vi.stubGlobal('navigator', { storage: { getDirectory: async () => root }, locks: navigator.locks });
  const provider = new OPFSProvider({ trustPolicy: tauPathPolicy });

  await provider.initialize();

  vi.unstubAllGlobals();
  const table = openTrustTable()!;
  expect(await table.epoch()).toBe(6);
  const committed = await committedCanary(table);
  expect(committed).toMatch(/^canary-6-/u);
  expect(await provider.readdir('.tau-staging')).toEqual([committed]);
  const staging = await provider.readdir('.tau/staging');
  expect(staging.filter((name) => name.startsWith('canary-'))).toEqual([committed]);
  expect(await noUnmarkedWriter({ table, store: provider })).toBe(true);
});
