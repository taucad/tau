import { createModuleWorker } from '@taucad/ui-core/lib/worker-factory';
import { withRepositoryApiUrlInWorkerName } from '#machines/file-manager-worker-repository.js';

/**
 * Create the file-manager worker. Vite bundles the worker only for the client: the server graph reaches this module
 * through the file-manager machine, and a `?worker` import there emitted the worker bundle, with every worker it
 * starts, into the server output (React Router 8 migration RR0, RD8).
 *
 * @param options - The worker's name, which carries Home's pinned storage engine to its module evaluation, and the
 *   deployment's API base URL, which its name carries too so a missing identity record can be restored from the
 *   repository's own remote (project identity OQ11).
 * @returns The started module worker.
 */
export const createFileManagerWorker = (options: { readonly name: string; readonly apiBaseUrl?: string }): Worker => {
  const name = withRepositoryApiUrlInWorkerName(options.name, options.apiBaseUrl);
  return createModuleWorker(
    () => new Worker(new URL('file-manager.worker.ts', import.meta.url), { type: 'module', name }),
    {
      name: 'file-manager',
    },
  );
};
