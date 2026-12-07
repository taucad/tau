import { afterEach, describe, expect, it, vi } from 'vitest';
import { githubProjectBinding } from '@taucad/ui-core/lib/github-project-binding';
import {
  machineSelectionStorageKey,
  releaseWorkingCopyDeviceStores,
  revisionPinStorageKey,
} from '#lib/working-copy-device-stores.js';

const key = 'proj_W9DeviceStoresAAAAAA';
const other = 'wc_W9DeviceStoresOtherAAA';

afterEach(() => {
  vi.unstubAllGlobals();
  globalThis.localStorage.clear();
});

/* Project identity W9 (OQ22): the key a separated migrated row leaves names a project it left; nothing stays under it. */
describe('releaseWorkingCopyDeviceStores', () => {
  it('should release the route-keyed stores and the evidence databases of one key, and nothing of another', () => {
    const deleted: string[] = [];
    vi.stubGlobal('indexedDB', {
      deleteDatabase: (name: string) => {
        deleted.push(name);
        return {};
      },
    });
    for (const copy of [key, other]) {
      githubProjectBinding.set(copy, {
        connectionId: '11111111-1111-4111-8111-111111111111',
        repositoryId: 1,
        repositoryUrl: 'https://github.com/acme/gearbox',
        generation: 1,
      });
      globalThis.localStorage.setItem(revisionPinStorageKey(copy), 'checkout-1');
      globalThis.localStorage.setItem(machineSelectionStorageKey(copy), 'machine-1');
    }

    releaseWorkingCopyDeviceStores(key);

    expect(githubProjectBinding.get(key)).toBeUndefined();
    expect(globalThis.localStorage.getItem(revisionPinStorageKey(key))).toBeNull();
    expect(globalThis.localStorage.getItem(machineSelectionStorageKey(key))).toBeNull();
    expect(deleted).toEqual([`tau-agent-evidence:${key}`, `tau-agent-evidence-feedback:${key}`]);
    expect(githubProjectBinding.get(other)).toBeDefined();
    expect(globalThis.localStorage.getItem(revisionPinStorageKey(other))).toBe('checkout-1');
    expect(globalThis.localStorage.getItem(machineSelectionStorageKey(other))).toBe('machine-1');
  });
});
