/**
 * The `trust` option's handoff to the file-manager worker (STO-25 E1b): the `trustFromRows` flag, read on the page,
 * travels as a segment of the worker's name, as Home's engine and safe mode do (`file-manager-worker-name.ts`), so the
 * worker reads it synchronously while its module evaluates and no message can be missed. A change applies at the next
 * session. Dependency-free, so the worker imports it without the page's flag modules.
 *
 * @module
 */

/** The name segment that turns trust on; a name without it keeps trust off. */
export const trustWorkerNameSegment = 'trust-from-rows';

/**
 * A worker name that carries the `trust` option: the segment in front, so the name's last segment stays Home's engine.
 *
 * @param name - The worker's name, as `fileManagerWorkerName` makes it.
 * @param trust - The option.
 * @returns The name to start the worker with.
 */
export const withTrustInWorkerName = (name: string, trust: 'off' | 'on'): string =>
  trust === 'on' ? `${trustWorkerNameSegment}:${name}` : name;

/**
 * The `trust` option a worker name carries: `on` only with the segment, `off` for any other name.
 *
 * @param name - The worker's `self.name`.
 * @returns The option.
 */
export const trustFromWorkerName = (name: string | undefined): 'off' | 'on' =>
  name?.split(':').includes(trustWorkerNameSegment) === true ? 'on' : 'off';
