/**
 * {@link instrumentWrites} for Node tests: an async context tells a provider's own calls, made while it answers a
 * looked-at one, from a caller's, so they are not looked at again. Node-only, test-only.
 *
 * @module
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import type { FileSystemProvider } from '#types.js';
import { instrumentWrites as instrument } from '#testing/instrumented-writes.js';
import type { CallNesting, InstrumentedWrites } from '#testing/instrumented-writes.js';

export type { InstrumentedWrites } from '#testing/instrumented-writes.js';

/** Set while a looked-at call runs. */
const insideCall = new AsyncLocalStorage<true>();

const nodeNesting: CallNesting = {
  inside: () => insideCall.getStore() === true,
  run: (call) => insideCall.run(true, call),
};

/**
 * Instrument every mutating method of `provider` until restored, not looking again at the calls it makes on itself.
 *
 * @param provider - The instance the authority writes, or the view its registry hands out.
 * @param versioned - Whether a provider path must be marked.
 * @returns What it has seen, and how to reset and restore it.
 * @public
 */
export const instrumentWrites = (
  provider: FileSystemProvider,
  versioned: (path: string) => boolean,
): InstrumentedWrites => instrument(provider, versioned, nodeNesting);
