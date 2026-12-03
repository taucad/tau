/**
 * In-call cancellation hand-off (BP-8). A kernel whose native calls watch interrupt words in shared memory arms each
 * build through `KernelRuntime.armInterrupt`. The worker hands the words to its client once, with a slot that names
 * the native operation (its document-abort sequence) and the build epoch that operation runs. A client that wins the
 * document-abort CAS for that sequence raises the cancel word to the epoch from its own thread, which stops the call
 * the worker is blocked in.
 *
 * @internal
 */

/* oxlint-disable unicorn/prefer-math-trunc, no-bitwise -- interrupt epochs wrap as signed 32-bit integers, as the native side compares them. */

/** The words a worker hands its client, and the slot it publishes each armed build's sequence and epoch in. @internal */
export type InterruptHandoff = {
  readonly buffer: SharedArrayBuffer;
  readonly index: number;
  readonly slot: SharedArrayBuffer;
};

/** Byte length of the slot: one unsigned 64-bit word, the sequence above the epoch. @internal */
export const interruptSlotByteLength = 8;

const epochSpan = 4_294_967_296n;

/**
 * Raise the cancel word at `index + 1` to `epoch`, comparing with signed 32-bit wrap. A cancel word already at or past
 * `epoch` is left as it is, so a late cancel never reaches a later epoch. Words outside the buffer are ignored.
 *
 * @internal
 * @param buffer - The module's interrupt words.
 * @param index - The call word's index; the cancel word follows it.
 * @param epoch - The epoch to stop.
 */
export const raiseCancelWord = (buffer: SharedArrayBuffer, index: number, epoch: number): void => {
  const words = new Int32Array(buffer);
  const cancel = index + 1;
  if (!Number.isSafeInteger(index) || index < 0 || cancel >= words.length) {
    return;
  }
  const target = epoch | 0;
  for (let word = Atomics.load(words, cancel); ((target - word) | 0) > 0; word = Atomics.load(words, cancel)) {
    Atomics.compareExchange(words, cancel, word, target);
  }
};

/**
 * Publish the build epoch that the native operation `sequence` runs.
 *
 * @internal
 * @param slot - The hand-off's slot.
 * @param sequence - The operation's document-abort sequence.
 * @param epoch - The build's epoch.
 */
export const publishInterruptEpoch = (slot: SharedArrayBuffer, sequence: number, epoch: number): void => {
  Atomics.store(new BigUint64Array(slot, 0, 1), 0, BigInt(sequence) * epochSpan + BigInt(epoch >>> 0));
};

/**
 * Stop the build that the native operation `sequence` runs, if the slot names that operation. Call it only after
 * winning the document-abort CAS for `sequence`, so the operation is the one running.
 *
 * @internal
 * @param handoff - The words and slot the worker handed over.
 * @param sequence - The aborted operation's document-abort sequence.
 * @returns True when the slot named `sequence` and its epoch's cancel word was raised.
 */
export const cancelInterruptEpoch = (handoff: InterruptHandoff, sequence: number): boolean => {
  if (handoff.slot.byteLength < interruptSlotByteLength) {
    return false;
  }
  const published = Atomics.load(new BigUint64Array(handoff.slot, 0, 1), 0);
  if (published / epochSpan !== BigInt(sequence)) {
    return false;
  }
  raiseCancelWord(handoff.buffer, handoff.index, Number(published % epochSpan));
  return true;
};
