/**
 * Fills a large pack's GPU buffers in steps (BRep WGSL blueprint, W41b). Three creates a storage buffer mapped and copies
 * its whole array in at the first draw, and the presenter copies the pack before that: for a table of 40 MB either is
 * longer than a frame. Here the presenter's arrays and their buffers are made beforehand, a few megabytes a step, and
 * Three finds the buffers already there. The table on screen keeps its own buffers until the new ones take their place.
 */
import { StorageBufferAttribute } from 'three/webgpu';
import { brepHostCapacity, brepTableStepWords } from '#graphics/three/materials/brep-table-pack.js';
import type { BrepTablePack } from '#graphics/three/materials/brep-table-pack.js';

/** A pack over this many bytes is uploaded in steps; one under it with the draw that shows it, in about a millisecond. */
export const brepTableStepUploadBytes = 2 ** 21;

/** The part of a `GPUBuffer` this module uses; `lib.dom` baselines may predate the WebGPU types. */
type GpuBufferLike = Readonly<{ destroy: () => void }>;

/** What this module reaches of the renderer's backend: the device, and Three's record of an attribute (Three r184). */
export type BrepTableUploadBackend = Readonly<{
  device: Readonly<{
    createBuffer: (descriptor: Readonly<{ label: string; size: number; usage: number }>) => GpuBufferLike;
    queue: Readonly<{
      writeBuffer: (buffer: GpuBufferLike, offset: number, data: Uint32Array<ArrayBuffer>) => void;
    }>;
  }>;
  get: (attribute: StorageBufferAttribute) => { buffer?: GpuBufferLike };
}>;

/** A pack's two blocks as storage attributes whose buffers already hold them: a presenter takes them over. */
export type BrepTableUpload = Readonly<{
  words: StorageBufferAttribute;
  host: StorageBufferAttribute;
  /** Frees the buffers, drawn or not. */
  dispose: () => void;
}>;

/** The standard `GPUBufferUsage` values Three gives a storage attribute: STORAGE, VERTEX, COPY_SRC and COPY_DST. */
// oxlint-disable-next-line no-bitwise -- Usage flags.
const storageUsage = 0x80 | 0x20 | 0x04 | 0x08;

/** Whether a pack is large enough to upload in steps, and the backend is one that can. */
export const isUploadedInSteps = (
  pack: BrepTablePack,
  backend: Partial<BrepTableUploadBackend> | undefined,
): backend is BrepTableUploadBackend =>
  typeof backend?.get === 'function' &&
  backend.device !== undefined &&
  pack.words.byteLength + pack.host.byteLength > brepTableStepUploadBytes;

/**
 * Uploads a pack in steps of at most {@link brepTableStepWords}.
 *
 * @param pack - The pack.
 * @param backend - The backend of the renderer that will draw it.
 * @returns The attributes, after the steps. Steps that end early free what they made.
 */
export function* brepTableUploadSteps(
  pack: BrepTablePack,
  backend: BrepTableUploadBackend,
): Generator<void, BrepTableUpload, void> {
  const { device } = backend;
  const buffers: GpuBufferLike[] = [];
  const dispose = (): void => {
    for (const buffer of buffers) {
      buffer.destroy();
    }
  };
  function* fill(name: string, block: Uint32Array, capacity: number): Generator<void, StorageBufferAttribute, void> {
    // What is past the block stays 0 in both: a new buffer reads as zeros.
    const array = new Uint32Array(capacity);
    const buffer = device.createBuffer({ label: name, size: array.byteLength, usage: storageUsage });
    buffers.push(buffer);
    for (let start = 0; start < block.length; start += brepTableStepWords) {
      const part = array.subarray(start, Math.min(start + brepTableStepWords, block.length));
      part.set(block.subarray(start, start + part.length));
      device.queue.writeBuffer(buffer, start * 4, part);
      yield;
    }
    const attribute = new StorageBufferAttribute(array, 1);
    backend.get(attribute).buffer = buffer;
    return attribute;
  }
  let isDone = false;
  try {
    const words = yield* fill('tau_brep_words', pack.words.subarray(0, pack.wordCount), pack.words.length);
    const host = yield* fill('tau_brep_host', pack.host, brepHostCapacity(pack.host.length));
    isDone = true;
    return { words, host, dispose };
  } finally {
    if (!isDone) {
      dispose();
    }
  }
}
