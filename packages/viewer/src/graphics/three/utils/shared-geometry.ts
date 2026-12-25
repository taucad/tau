import type { BufferGeometry } from 'three';

/** Scenes that hold a geometry beyond its first; absent for a geometry only one scene holds. */
const extraHolders = new WeakMap<BufferGeometry, number>();

/**
 * Record that one more scene holds `geometry`, so releasing it from another scene keeps its GPU buffers.
 *
 * @param geometry - The geometry a second scene adopts.
 */
export function holdGeometry(geometry: BufferGeometry): void {
  extraHolders.set(geometry, (extraHolders.get(geometry) ?? 0) + 1);
}

/**
 * Give up one scene's hold on `geometry`, and dispose it when that was the last one. A geometry no other scene ever
 * held is disposed at once.
 *
 * @param geometry - The geometry a scene stops using; release it once per scene.
 * @returns Whether it was disposed.
 */
export function releaseGeometry(geometry: BufferGeometry): boolean {
  const others = extraHolders.get(geometry) ?? 0;
  if (others === 0) {
    geometry.dispose();
    return true;
  }
  if (others === 1) {
    extraHolders.delete(geometry);
  } else {
    extraHolders.set(geometry, others - 1);
  }
  return false;
}
