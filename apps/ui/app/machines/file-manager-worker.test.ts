import { beforeEach, describe, expect, it, vi } from 'vitest';
import { resetFlagCache } from '#flags/feature-flags.js';
import {
  experimentalFeatureFlagNames,
  featureFlagDefaults,
  featureFlagStorageKey,
  flagRegistry,
} from '#flags/flag.constants.js';
import type { FlagDefinition } from '#flags/flag.constants.js';
import {
  createFileManagerWorker,
  fileManagerTrustMessage,
  fileManagerTrustMessageType,
} from '#machines/file-manager-worker.js';
import source from '#machines/file-manager.worker.ts?raw';

/*
 * STO-25 E1b-2: the `trustFromRows` flag reaches the file-manager worker in its first message, read synchronously as
 * the page starts the worker, so a change applies at the next session.
 */

const posted = vi.hoisted(() => [] as unknown[]);

vi.mock('@taucad/ui-core/lib/worker-factory', () => ({
  createModuleWorker: () => ({
    postMessage: (message: unknown) => {
      posted.push(message);
    },
  }),
}));

const storageWith = (flags: Record<string, unknown> | undefined): Pick<Storage, 'getItem'> => ({
  getItem: (key) => (key === featureFlagStorageKey && flags !== undefined ? JSON.stringify(flags) : null),
});

beforeEach(() => {
  posted.length = 0;
  resetFlagCache();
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
});

describe('the file-manager worker’s first message', () => {
  it('carries trust off by default, and on only by a stored override', () => {
    expect(fileManagerTrustMessage(storageWith(undefined))).toEqual({
      type: fileManagerTrustMessageType,
      trust: 'off',
    });
    expect(fileManagerTrustMessage(storageWith({ trustFromRows: false }))).toEqual({
      type: fileManagerTrustMessageType,
      trust: 'off',
    });
    expect(fileManagerTrustMessage(storageWith({ trustFromRows: true }))).toEqual({
      type: fileManagerTrustMessageType,
      trust: 'on',
    });
    expect(fileManagerTrustMessage(storageWith({ trustFromRows: 'yes' }))).toEqual({
      type: fileManagerTrustMessageType,
      trust: 'off',
    });
  });

  it('keeps trust off when the flags cannot be read', () => {
    const broken: Pick<Storage, 'getItem'> = {
      getItem: () => {
        throw new Error('blocked');
      },
    };
    expect(fileManagerTrustMessage(broken).trust).toBe('off');
  });

  it('is posted first, as the page starts the worker, defaulting to off', () => {
    createFileManagerWorker({ name: 'file-manager' });

    expect(posted).toEqual([{ type: fileManagerTrustMessageType, trust: 'off' }]);
  });

  it('is what the worker waits for before it makes its file service, and nothing but on turns trust on', () => {
    expect(source).toContain(`event.data.type === '${fileManagerTrustMessageType}'`);
    expect(source).toContain("resolve(event.data.trust === 'on' ? 'on' : 'off')");
    expect(source).toContain('trust: await trustOption,');
    /* The listener is installed before the first top-level await, so the first message is never missed. */
    expect(source.indexOf('const trustOption')).toBeLessThan(source.indexOf('await '));
  });
});
