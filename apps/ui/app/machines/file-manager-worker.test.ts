import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  fileManagerWorkerName,
  homeBackendFromWorkerName,
  isSafeModeWorkerName,
} from '@taucad/files-ui/machines/file-manager-worker-name';
import { createFileManagerWorker } from '#machines/file-manager-worker.js';
import { repositoryApiUrlFromWorkerName } from '#machines/file-manager-worker-repository.js';

vi.mock('@taucad/ui-core/lib/worker-factory', () => ({
  createModuleWorker: (create: () => Worker) => create(),
}));

/** The names the worker was started with. */
const started: string[] = [];

/* `new Worker(url, options)` as the page module calls it: a constructible stand-in that notes the name. */
const fakeWorker = vi.fn(function fakeWorker(_url: URL, options: WorkerOptions) {
  started.push(options.name ?? '');
});

beforeEach(() => {
  started.length = 0;
  vi.stubGlobal('Worker', fakeWorker);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/*
 * Project identity OQ11: the worker restores a missing identity record from the remote whose URL is this deployment's
 * repository URL, so the API base URL reaches it on its name, read as its module evaluates.
 */
describe('the repository URL on the worker’s name', () => {
  it('carries the API base URL beside Home’s engine and safe mode', () => {
    const name = fileManagerWorkerName('opfs', { safeMode: true });

    createFileManagerWorker({ name, apiBaseUrl: 'https://tau.test:8443/api' });

    const [given] = started;
    expect(repositoryApiUrlFromWorkerName(given)).toBe('https://tau.test:8443/api');
    expect(homeBackendFromWorkerName(given!)).toBe('opfs');
    expect(isSafeModeWorkerName(given!)).toBe(true);
  });

  it('reads no URL from a name without one, and keeps the name as it was', () => {
    const name = fileManagerWorkerName('node');

    createFileManagerWorker({ name });

    expect(started).toEqual([name]);
    expect(repositoryApiUrlFromWorkerName(name)).toBeUndefined();
    expect(repositoryApiUrlFromWorkerName(undefined)).toBeUndefined();
    expect(repositoryApiUrlFromWorkerName('repository=%E0%A4%A:fm-root:opfs')).toBeUndefined();
  });
});
