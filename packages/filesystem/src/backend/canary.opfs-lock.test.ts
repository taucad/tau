// oxlint-disable-next-line import/no-unassigned-import -- Side-effect import to polyfill IndexedDB for the trust table.
import 'fake-indexeddb/auto';
import { afterEach, expect, it, vi } from 'vitest';
import { OPFSProvider } from '#backend/opfs-provider.js';
import { tauPathPolicy } from '#path-registry.js';
import { createMockRootHandle } from '#testing/mock-handle-factory.js';
import { unmarkedLockName } from '#backend/canary.js';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/*
 * STO-25 E1a sub-lane 3 (fix round 2, fix 5) through an OPFS realm, in a file of its own: a realm registers once and
 * holds its owner lock for its life, which in a test is the whole file.
 */
it('an OPFS realm whose registration reset cannot ask for the lock still initialises', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  const root = createMockRootHandle() as unknown as FileSystemDirectoryHandle;
  const request = navigator.locks.request.bind(navigator.locks);
  const locks = Object.create(navigator.locks) as LockManager;
  Object.assign(locks, {
    request: async (name: string, options: LockOptions, callback: LockGrantedCallback<unknown>): Promise<unknown> => {
      if (name === unmarkedLockName) {
        throw new DOMException('not fully active', 'InvalidStateError');
      }
      return request(name, options, callback);
    },
  });
  vi.stubGlobal('navigator', { storage: { getDirectory: async () => root }, locks });
  const provider = new OPFSProvider({ trustPolicy: tauPathPolicy });

  const outcome = await provider.initialize().catch((error: unknown) => error);

  vi.unstubAllGlobals();
  expect(outcome).toBeUndefined();
});
