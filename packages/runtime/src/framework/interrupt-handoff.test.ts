import { describe, expect, it } from 'vitest';
import {
  cancelInterruptEpoch,
  interruptSlotByteLength,
  publishInterruptEpoch,
  raiseCancelWord,
} from '#framework/interrupt-handoff.js';

const cancelWord = (buffer: SharedArrayBuffer, index: number): number =>
  Atomics.load(new Int32Array(buffer), index + 1);

describe('raiseCancelWord', () => {
  it('raises the cancel word after the call word to the epoch', () => {
    const buffer = new SharedArrayBuffer(16);
    raiseCancelWord(buffer, 2, 7);
    expect(cancelWord(buffer, 2)).toBe(7);
    expect(Atomics.load(new Int32Array(buffer), 1)).toBe(0);
  });

  it('never lowers a cancel word already at or past the epoch, so a late cancel misses a later build', () => {
    const buffer = new SharedArrayBuffer(8);
    raiseCancelWord(buffer, 0, 9);
    raiseCancelWord(buffer, 0, 4);
    expect(cancelWord(buffer, 0)).toBe(9);
    raiseCancelWord(buffer, 0, 9);
    expect(cancelWord(buffer, 0)).toBe(9);
  });

  it('compares epochs with signed 32-bit wrap, as the native side does', () => {
    const buffer = new SharedArrayBuffer(8);
    Atomics.store(new Int32Array(buffer), 1, 2_147_483_647);
    raiseCancelWord(buffer, 0, 2_147_483_648);
    expect(cancelWord(buffer, 0)).toBe(-2_147_483_648);
  });

  it('ignores words outside the buffer', () => {
    const buffer = new SharedArrayBuffer(8);
    raiseCancelWord(buffer, 1, 3);
    raiseCancelWord(buffer, -1, 3);
    raiseCancelWord(buffer, 0.5, 3);
    expect([...new Int32Array(buffer)]).toEqual([0, 0]);
  });
});

describe('cancelInterruptEpoch', () => {
  const handoff = (): { buffer: SharedArrayBuffer; index: number; slot: SharedArrayBuffer } => ({
    buffer: new SharedArrayBuffer(16),
    index: 2,
    slot: new SharedArrayBuffer(interruptSlotByteLength),
  });

  it('raises the epoch the slot publishes for the aborted operation', () => {
    const words = handoff();
    // Opening epoch 3_000_000_000 (-1_294_967_296 as a signed word) moved the cancel word to the epoch before it.
    Atomics.store(new Int32Array(words.buffer), 3, -1_294_967_297);
    publishInterruptEpoch(words.slot, 4_294_967_295, 3_000_000_000);
    expect(cancelInterruptEpoch(words, 4_294_967_295)).toBe(true);
    expect(cancelWord(words.buffer, 2)).toBe(-1_294_967_296);
  });

  it('leaves the words alone when the slot names another operation', () => {
    const words = handoff();
    publishInterruptEpoch(words.slot, 5, 2);
    expect(cancelInterruptEpoch(words, 6)).toBe(false);
    expect(cancelWord(words.buffer, 2)).toBe(0);
  });

  it('leaves the words alone before any build was armed', () => {
    const words = handoff();
    expect(cancelInterruptEpoch(words, 1)).toBe(false);
    expect(cancelWord(words.buffer, 2)).toBe(0);
  });

  it('refuses a slot too short to name an operation', () => {
    expect(cancelInterruptEpoch({ ...handoff(), slot: new SharedArrayBuffer(4) }, 1)).toBe(false);
  });
});
