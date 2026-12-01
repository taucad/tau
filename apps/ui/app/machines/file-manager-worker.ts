import { createModuleWorker } from '@taucad/ui-core/lib/worker-factory';
import { isFeatureEnabled } from '#flags/feature-flags.js';

/** The type of the file-manager worker's first message: the `trust` option its file service is made with (E1b). */
export const fileManagerTrustMessageType = 'fileManagerTrust';

/** The worker's first message. */
export type FileManagerTrustMessage = Readonly<{ type: typeof fileManagerTrustMessageType; trust: 'off' | 'on' }>;

/**
 * The `trust` option for this session, read synchronously from the `trustFromRows` flag: off by default, on only by a
 * stored local override. Read once as the worker starts, so a change applies at the next session.
 *
 * @param storage - Where the flags are read; the page's own by default.
 * @returns The worker's first message.
 */
export const fileManagerTrustMessage = (storage?: Pick<Storage, 'getItem'>): FileManagerTrustMessage => {
  let on = false;
  try {
    on = isFeatureEnabled('trustFromRows', storage);
  } catch {
    // A page whose flags cannot be read keeps trust off.
  }
  return { type: fileManagerTrustMessageType, trust: on ? 'on' : 'off' };
};

/**
 * Create the file-manager worker. Vite bundles the worker only for the client: the server graph reaches this module
 * through the file-manager machine, and a `?worker` import there emitted the worker bundle, with every worker it
 * starts, into the server output (React Router 8 migration RR0, RD8). Its first message is the `trust` option (E1b),
 * which the worker waits for before it makes its file service.
 *
 * @param options - The worker's name, which carries Home's pinned storage engine to its module evaluation.
 * @returns The started module worker.
 */
export const createFileManagerWorker = (options: { readonly name: string }): Worker => {
  const worker = createModuleWorker(
    () => new Worker(new URL('file-manager.worker.ts', import.meta.url), { type: 'module', name: options.name }),
    { name: 'file-manager' },
  );
  worker.postMessage(fileManagerTrustMessage());
  return worker;
};
