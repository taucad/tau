import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  fileManagerWorkerName,
  homeBackendFromWorkerName,
  isSafeModeWorkerName,
} from '@taucad/files-ui/machines/file-manager-worker-name';
import { resetFlagCache } from '#flags/feature-flags.js';
import {
  experimentalFeatureFlagNames,
  featureFlagDefaults,
  featureFlagStorageKey,
  flagRegistry,
} from '#flags/flag.constants.js';
import type { FlagDefinition } from '#flags/flag.constants.js';
import { createFileManagerWorker, fileManagerTrust } from '#machines/file-manager-worker.js';
import {
  trustFromWorkerName,
  trustWorkerNameSegment,
  withTrustInWorkerName,
} from '#machines/file-manager-worker-trust.js';
import { repositoryApiUrlFromWorkerName } from '#machines/file-manager-worker-repository.js';

/*
 * STO-25 E1b-2: the `trustFromRows` flag reaches the file-manager worker on its name, read synchronously as the page
 * starts the worker and as the worker's module evaluates, so no message can be missed and a change applies at the
 * next session.
 */

vi.mock('@taucad/ui-core/lib/worker-factory', () => ({
  createModuleWorker: (create: () => Worker) => create(),
}));

/** The names the worker was started with. */
const started: string[] = [];

/* `new Worker(url, options)` as the page module calls it: a constructible stand-in that notes the name. */
const fakeWorker = vi.fn(function fakeWorker(_url: URL, options: WorkerOptions) {
  started.push(options.name ?? '');
});

const storageWith = (flags: Record<string, unknown> | undefined): Pick<Storage, 'getItem'> => ({
  getItem: (key) => (key === featureFlagStorageKey && flags !== undefined ? JSON.stringify(flags) : null),
});

beforeEach(() => {
  started.length = 0;
  resetFlagCache();
  vi.stubGlobal('Worker', fakeWorker);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('the trustFromRows flag', () => {
  it('is off by default, hidden from Experimental, with no PostHog key, and a local override allowed', () => {
    const definition: FlagDefinition = flagRegistry.trustFromRows;
    expect(featureFlagDefaults.trustFromRows).toBe(false);
    expect(definition.showInExperimental).toBe(false);
    expect(definition.posthogKey).toBeUndefined();
    expect(definition.requires).toBeUndefined();
    expect(definition.localOverride).toBeUndefined();
    expect(experimentalFeatureFlagNames).not.toContain('trustFromRows');
  });

  it('reads off by default, on only by a stored override, and off when the flags cannot be read', () => {
    expect(fileManagerTrust(storageWith(undefined))).toBe('off');
    expect(fileManagerTrust(storageWith({ trustFromRows: false }))).toBe('off');
    expect(fileManagerTrust(storageWith({ trustFromRows: true }))).toBe('on');
    expect(fileManagerTrust(storageWith({ trustFromRows: 'yes' }))).toBe('off');
    const broken: Pick<Storage, 'getItem'> = {
      getItem: () => {
        throw new Error('blocked');
      },
    };
    expect(fileManagerTrust(broken)).toBe('off');
  });
});

describe('the trust option on the worker’s name', () => {
  it.each([
    [undefined, 'off'],
    [{ trustFromRows: true }, 'on'],
  ] as const)('starts the worker with flags %j, and the worker reads %s', (flags, trust) => {
    const name = fileManagerWorkerName('opfs', { safeMode: true });

    createFileManagerWorker({ name }, storageWith(flags));

    expect(started).toHaveLength(1);
    const [given] = started;
    expect(trustFromWorkerName(given)).toBe(trust);
    expect(given === name).toBe(trust === 'off');
    /* Home's engine and safe mode read as before. */
    expect(homeBackendFromWorkerName(given!)).toBe('opfs');
    expect(isSafeModeWorkerName(given!)).toBe(true);
  });

  it('reads off from any name without the segment, and from no name', () => {
    expect(trustFromWorkerName(undefined)).toBe('off');
    expect(trustFromWorkerName('')).toBe('off');
    expect(trustFromWorkerName(fileManagerWorkerName('node'))).toBe('off');
    expect(trustFromWorkerName(`x-${trustWorkerNameSegment}:fm-root:opfs`)).toBe('off');
    expect(trustFromWorkerName(withTrustInWorkerName(fileManagerWorkerName('indexeddb'), 'on'))).toBe('on');
    expect(homeBackendFromWorkerName(withTrustInWorkerName(fileManagerWorkerName('node'), 'on'))).toBe('node');
  });
});

/*
 * Project identity OQ11: the worker restores a missing identity record from the remote whose URL is this deployment's
 * repository URL, so the API base URL reaches it on its name, read as its module evaluates.
 */
describe('the repository URL on the worker’s name', () => {
  it('carries the API base URL beside Home’s engine, safe mode and trust', () => {
    const name = fileManagerWorkerName('opfs', { safeMode: true });

    createFileManagerWorker({ name, apiBaseUrl: 'https://tau.test:8443/api' }, storageWith({ trustFromRows: true }));

    const [given] = started;
    expect(repositoryApiUrlFromWorkerName(given)).toBe('https://tau.test:8443/api');
    expect(homeBackendFromWorkerName(given!)).toBe('opfs');
    expect(isSafeModeWorkerName(given!)).toBe(true);
    expect(trustFromWorkerName(given)).toBe('on');
  });

  it('reads no URL from a name without one, and keeps the name as it was', () => {
    const name = fileManagerWorkerName('node');

    createFileManagerWorker({ name }, storageWith(undefined));

    expect(started).toEqual([name]);
    expect(repositoryApiUrlFromWorkerName(name)).toBeUndefined();
    expect(repositoryApiUrlFromWorkerName(undefined)).toBeUndefined();
    expect(repositoryApiUrlFromWorkerName('repository=%E0%A4%A:fm-root:opfs')).toBeUndefined();
  });
});
