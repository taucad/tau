import { createModuleWorker } from '@taucad/ui-core/lib/worker-factory';
import { isFeatureEnabled } from '#flags/feature-flags.js';
import { withTrustInWorkerName } from '#machines/file-manager-worker-trust.js';
import { withRepositoryApiUrlInWorkerName } from '#machines/file-manager-worker-repository.js';

/**
 * The `trust` option for this session, read synchronously from the `trustFromRows` flag: off by default, on only by a
 * stored local override. Read once as the worker starts, so a change applies at the next session.
 *
 * @param storage - Where the flags are read; the page's own by default.
 * @returns The option.
 */
export const fileManagerTrust = (storage?: Pick<Storage, 'getItem'>): 'off' | 'on' => {
  try {
    return isFeatureEnabled('trustFromRows', storage) ? 'on' : 'off';
  } catch {
    /* A page whose flags cannot be read keeps trust off. */
    return 'off';
  }
};

/**
 * Create the file-manager worker. Vite bundles the worker only for the client: the server graph reaches this module
 * through the file-manager machine, and a `?worker` import there emitted the worker bundle, with every worker it
 * starts, into the server output (React Router 8 migration RR0, RD8). Its name also carries the `trust` option (E1b),
 * which the worker reads synchronously before it makes its file service.
 *
 * @param options - The worker's name, which carries Home's pinned storage engine to its module evaluation, and the
 *   deployment's API base URL, which its name carries too so a missing identity record can be restored from the
 *   repository's own remote (project identity OQ11).
 * @param storage - Where the flags are read; the page's own by default.
 * @returns The started module worker.
 */
export const createFileManagerWorker = (
  options: { readonly name: string; readonly apiBaseUrl?: string },
  storage?: Pick<Storage, 'getItem'>,
): Worker => {
  const name = withRepositoryApiUrlInWorkerName(
    withTrustInWorkerName(options.name, fileManagerTrust(storage)),
    options.apiBaseUrl,
  );
  return createModuleWorker(
    () => new Worker(new URL('file-manager.worker.ts', import.meta.url), { type: 'module', name }),
    {
      name: 'file-manager',
    },
  );
};
