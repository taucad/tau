import { afterEach, describe, expect, it, vi } from 'vitest';
import { githubConnectionIdSchema } from '@taucad/types/github-connection-id';
import { githubProjectBinding } from '@taucad/ui-core/lib/github-project-binding';
import { generateWorkingCopyId, migratedWorkingCopyId, projectIdSchema } from '@taucad/project-core/project-id';
import {
  machineSelectionStoragePrefix,
  releaseWorkingCopyDeviceStores,
  revisionPinStoragePrefix,
} from '#lib/working-copy-device-stores.js';

const key = migratedWorkingCopyId(projectIdSchema.parse('proj_W9DeviceStoresAAAAAAA'));
const other = generateWorkingCopyId();

/* As `use-machines-selection.ts` writes it: the route's key qualified by the host authority it was chosen on. */
const selectionKey = (hostId: string, copy: string): string =>
  `${machineSelectionStoragePrefix}${JSON.stringify([hostId, copy])}`;

afterEach(() => {
  vi.unstubAllGlobals();
  globalThis.localStorage.clear();
});

/* Project identity W9 (OQ22): the key a separated migrated row leaves names a project it left; nothing stays under it. */
describe('releaseWorkingCopyDeviceStores', () => {
  it('should release the route-keyed stores and the evidence databases of one key, and nothing of another', async () => {
    const deleted: string[] = [];
    vi.stubGlobal('indexedDB', {
      deleteDatabase: (name: string) => {
        deleted.push(name);
        return {};
      },
    });
    for (const copy of [key, other]) {
      githubProjectBinding.set(copy, {
        connectionId: githubConnectionIdSchema.parse('11111111-1111-4111-8111-111111111111'),
        repositoryId: 1,
        repositoryUrl: 'https://github.com/acme/gearbox',
        generation: 1,
      });
      globalThis.localStorage.setItem(`${revisionPinStoragePrefix}${copy}`, 'checkout-1');
      globalThis.localStorage.setItem(selectionKey('', copy), 'machine-1');
      globalThis.localStorage.setItem(selectionKey('host-1', copy), 'machine-2');
    }
    globalThis.localStorage.setItem(`${machineSelectionStoragePrefix}not json`, 'machine-3');

    await releaseWorkingCopyDeviceStores(key);

    expect(githubProjectBinding.get(key)).toBeUndefined();
    expect(globalThis.localStorage.getItem(`${revisionPinStoragePrefix}${key}`)).toBeNull();
    expect(globalThis.localStorage.getItem(selectionKey('', key))).toBeNull();
    expect(globalThis.localStorage.getItem(selectionKey('host-1', key))).toBeNull();
    expect(deleted).toEqual([`tau-agent-evidence:${key}`, `tau-agent-evidence-feedback:${key}`]);
    expect(githubProjectBinding.get(other)).toBeDefined();
    expect(globalThis.localStorage.getItem(`${revisionPinStoragePrefix}${other}`)).toBe('checkout-1');
    expect(globalThis.localStorage.getItem(selectionKey('', other))).toBe('machine-1');
    expect(globalThis.localStorage.getItem(selectionKey('host-1', other))).toBe('machine-2');
    expect(globalThis.localStorage.getItem(`${machineSelectionStoragePrefix}not json`)).toBe('machine-3');
  });
});
