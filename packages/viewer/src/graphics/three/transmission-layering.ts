import { Box3, Matrix4, Vector3 } from 'three';
import type { BufferGeometry, Camera, FramebufferTexture, Material, Object3D, Scene } from 'three';
import { ViewportTextureNode } from 'three/webgpu';
import type { WebGPURenderer } from 'three/webgpu';
import { viewportOpaqueMipTexture } from 'three/tsl';

/**
 * Refresh budget per render. Past it the rearmost layers refract a stale copy, as every layer does upstream.
 * Each refresh is one full colour copy plus its mip chain (Finding 10 of docs/research/viewer-transmission-backdrop.md).
 */
export const maxTransmissionRefreshes = 12;

/** Screen rectangles remembered since the last copy; an overflow folds into the last slot (conservative). */
const dirtyCapacity = 32;

/**
 * Refraction samples beyond a lens's own silhouette (offset along the refracted ray, wider for rough mips).
 * Grow each rectangle by this share of its half-extent so a neighbour's sample footprint counts as overlap.
 */
const refractionMargin = 0.5;

/** Per-render counters, kept for tests and the perf harness. */
export type TransmissionLayeringStats = {
  /** Transmissive draws in the last render. */
  draws: number;
  /** Extra backdrop copies made in the last render. */
  refreshes: number;
  /** Refreshes the render needed: draws that overlapped a draw made since the last (made or skipped) refresh. */
  needed: number;
  /** Needed refreshes left out, the rearmost first, to keep within the budget. */
  capped: number;
};

/** Draw hook that lets each transmissive surface refract the transmissive surfaces drawn behind it. */
export type TransmissionLayering = {
  /** Call immediately before `renderer.renderObject`, from the render-object function. */
  // oxlint-disable-next-line max-params -- Mirrors Three's draw callback; an options object would allocate per draw.
  beforeDraw: (object: Object3D, scene: Scene, camera: Camera, material: Material, backSide: boolean) => void;
  readonly stats: Readonly<TransmissionLayeringStats>;
};

/** The layering hook each viewport renderer installed, for diagnostics and tests. */
export const transmissionLayerings = new WeakMap<WebGPURenderer, TransmissionLayering>();

type TransmissiveMaterial = Material & { transmission?: number };

const corner = new Vector3();
const bounds = new Box3();
const clip = new Matrix4();

/**
 * Three r184 copies the opaque frame once, at the first transmissive draw of a render, and every lens refracts that
 * copy: a lens behind another lens is absent from it. Before each later transmissive draw whose (padded) screen
 * rectangle overlaps a transmissive draw made since the last copy, this refreshes that same shared copy, so the
 * front lens refracts the lenses already drawn behind it (the list is sorted back to front). Draws that overlap
 * nothing cost one rectangle test; a scene without transmission costs one property read per draw.
 * @param renderer - Node renderer whose draws are hooked.
 * @param maxRefreshes - Copy budget per render.
 * @returns The draw hook.
 */
export function createTransmissionLayering(
  renderer: WebGPURenderer,
  maxRefreshes = maxTransmissionRefreshes,
): TransmissionLayering {
  const shared = viewportOpaqueMipTexture();
  if (!(shared instanceof ViewportTextureNode)) {
    throw new TypeError('Unsupported Three viewport-copy ownership');
  }
  const dirty = new Float32Array(dirtyCapacity * 4);
  const rect = new Float32Array(4);
  const stats: TransmissionLayeringStats = { draws: 0, refreshes: 0, needed: 0, capped: 0 };
  let renderId = -1;
  // Needed refreshes to leave out this render: last render's surplus over the budget. Views redraw at a settled
  // camera, so the budget converges on the frontmost layers, the largest on screen, within one frame.
  let skip = 0;
  let dirtyCount = 0;

  const overlapsDirty = (): boolean => {
    for (let index = 0; index < dirtyCount * 4; index += 4) {
      if (
        rect[0]! < dirty[index + 2]! &&
        dirty[index]! < rect[2]! &&
        rect[1]! < dirty[index + 3]! &&
        dirty[index + 1]! < rect[3]!
      ) {
        return true;
      }
    }
    return false;
  };

  const markDirty = (): void => {
    if (dirtyCount < dirtyCapacity) {
      dirty.set(rect, dirtyCount * 4);
      dirtyCount += 1;
      return;
    }
    const last = (dirtyCapacity - 1) * 4;
    dirty[last] = Math.min(dirty[last]!, rect[0]!);
    dirty[last + 1] = Math.min(dirty[last + 1]!, rect[1]!);
    dirty[last + 2] = Math.max(dirty[last + 2]!, rect[2]!);
    dirty[last + 3] = Math.max(dirty[last + 3]!, rect[3]!);
  };

  const refresh = (): void => {
    const reference = renderer.getRenderTarget() ?? renderer.getCanvasTarget();
    const texture = shared.getTextureForReference(reference) as FramebufferTexture;
    // Three sized this copy at the render's first transmissive draw; a full-frame copy keeps it in place
    // (a partial copy lands at the texture origin on both backends).
    const { generateMipmaps } = texture;
    texture.generateMipmaps = true;
    renderer.copyFramebufferToTexture(texture);
    texture.generateMipmaps = generateMipmaps;
  };

  return {
    stats,
    // oxlint-disable-next-line max-params -- Mirrors Three's draw callback; an options object would allocate per draw.
    beforeDraw(object, scene, camera, material, backSide) {
      // A double-sided back pass refracts its own back-side copy; overrides draw no transmission.
      if (!((material as TransmissiveMaterial).transmission! > 0) || backSide || scene.overrideMaterial) {
        return;
      }
      const { calls } = renderer.info;
      if (calls !== renderId) {
        renderId = calls;
        skip = Math.max(0, stats.needed - maxRefreshes);
        dirtyCount = 0;
        stats.draws = 0;
        stats.refreshes = 0;
        stats.needed = 0;
        stats.capped = 0;
      }
      stats.draws += 1;
      screenRect(object, camera, rect);
      if (dirtyCount > 0 && overlapsDirty()) {
        stats.needed += 1;
        if (stats.needed > skip && stats.refreshes < maxRefreshes) {
          refresh();
          stats.refreshes += 1;
        } else {
          stats.capped += 1;
        }
        // A skipped refresh still starts a new layer: the next copy captures everything drawn before it.
        dirtyCount = 0;
      }
      // The first draw records only: Three's own copy runs inside it.
      markDirty();
    },
  };
}

/**
 * Padded normalised-device rectangle of an object's world bounds; the whole screen when it is unbounded or
 * crosses the camera plane.
 * @param object - Drawn object.
 * @param camera - Render camera.
 * @param out - `[minX, minY, maxX, maxY]` in NDC.
 */
export function screenRect(object: Object3D, camera: Camera, out: Float32Array): void {
  out[0] = -1;
  out[1] = -1;
  out[2] = 1;
  out[3] = 1;
  const { geometry } = object as Object3D & { geometry?: BufferGeometry };
  const instanced = object as { isInstancedMesh?: boolean; isBatchedMesh?: boolean };
  if (!geometry || instanced.isInstancedMesh === true || instanced.isBatchedMesh === true) {
    return;
  }
  if (!geometry.boundingBox) {
    geometry.computeBoundingBox();
  }
  if (!geometry.boundingBox || geometry.boundingBox.isEmpty()) {
    return;
  }
  bounds.copy(geometry.boundingBox);
  clip.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).multiply(object.matrixWorld);
  const m = clip.elements;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let index = 0; index < 8; index += 1) {
    corner.set(
      index % 2 === 1 ? bounds.max.x : bounds.min.x,
      Math.floor(index / 2) % 2 === 1 ? bounds.max.y : bounds.min.y,
      index >= 4 ? bounds.max.z : bounds.min.z,
    );
    const w = m[3] * corner.x + m[7] * corner.y + m[11] * corner.z + m[15];
    if (!(w > 1e-6)) {
      return;
    }
    const x = (m[0] * corner.x + m[4] * corner.y + m[8] * corner.z + m[12]) / w;
    const y = (m[1] * corner.x + m[5] * corner.y + m[9] * corner.z + m[13]) / w;
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  }
  const padX = ((maxX - minX) / 2) * refractionMargin;
  const padY = ((maxY - minY) / 2) * refractionMargin;
  out[0] = minX - padX;
  out[1] = minY - padY;
  out[2] = maxX + padX;
  out[3] = maxY + padY;
}
