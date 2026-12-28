/**
 * Cooperative-abort signalling helpers used by every bundled
 * transport. The native document operation publishes an exact shared token;
 * client cancellation can signal only that token.
 *
 * @internal
 */

/* oxlint-disable unicorn/prefer-math-trunc, no-bitwise -- cancellation generations require ECMAScript ToUint32 wrap semantics. */

import type { abortReason } from '#types/runtime-wire.types.js';
import {
  documentAbortGeneration,
  documentAbortReason,
  documentAbortSequence,
  documentAbortState,
  documentAbortView,
} from '#framework/document-abort-state.js';
import { cancelInterruptEpoch } from '#framework/interrupt-handoff.js';
import type { InterruptHandoff } from '#framework/interrupt-handoff.js';
import type { RuntimeEvaluationId } from '#types/runtime-ids.js';

/**
 * Abort only the native document operation whose generation is still current. With the worker's interrupt hand-off,
 * a won CAS also raises the cancel word of the build that operation runs, which stops a native call in flight.
 *
 * @param signalBuffer - The transport's document signal buffer.
 * @param evaluationId - The operation's sequence, as its notifications carry it.
 * @param expectedGeneration - The generation the client saw, or undefined to accept the current one.
 * @param reason - Why the operation stops.
 * @param interrupt - The interrupt words and slot the worker handed over, once it has.
 * @returns True when this call aborted the operation.
 */
// oxlint-disable-next-line max-params -- the shared buffer and exact operation token, generation and reason form one CAS.
export const signalDocumentAbort = (
  signalBuffer: SharedArrayBuffer | undefined,
  evaluationId: RuntimeEvaluationId,
  expectedGeneration: number | undefined,
  reason: (typeof abortReason)['superseded' | 'timeout'],
  interrupt?: InterruptHandoff,
): boolean => {
  if (!signalBuffer) {
    return false;
  }
  const view = documentAbortView(signalBuffer);
  if (!view) {
    return false;
  }
  const sequence = Number(evaluationId);
  if (!Number.isSafeInteger(sequence) || sequence <= 0 || sequence > 4_294_967_295) {
    return false;
  }
  const current = Atomics.load(view, 0);
  const generation = documentAbortGeneration(current);
  if (expectedGeneration !== undefined && expectedGeneration !== generation) {
    return false;
  }
  if (documentAbortSequence(current) !== sequence) {
    return false;
  }
  if (documentAbortReason(current) !== 0) {
    return false;
  }
  // One 64-bit CAS publishes ownership and reason together. A native check
  // cannot observe a changed generation with the previous operation's reason.
  const aborted = documentAbortState(sequence, generation, reason);
  if (Atomics.compareExchange(view, 0, current, aborted) !== current) {
    return false;
  }
  if (interrupt) {
    cancelInterruptEpoch(interrupt, sequence);
  }
  return true;
};
