/**
 * The ground under a part, as pure numbers: where the floor is, how wide the soft shadow's light cone opens, how large
 * its floor quads are, how far it blurs and how much it fades when the part lifts off the floor. Everything here
 * follows `viewerRenderProfile.ground` and Tau Brain `research/viewer-ground-shadow-blueprint.md` (algorithm
 * specification, golden values in its `data/golden.json`), so the viewer and nanoraster read one rule.
 *
 * @module
 */

import { viewerRenderProfile } from '@taucad/types/constants/viewer-render-profile';

const { ground } = viewerRenderProfile;
const { key } = viewerRenderProfile.lighting;
const radians = (degrees: number): number => (degrees * Math.PI) / 180;

/**
 * Where the key light stands: its offset across the floor (`across`, `along`) per unit of height.
 *
 * @public
 */
export const keyLightDirection = [
  Math.cos(radians(key.azimuthDegrees)) / Math.tan(radians(key.elevationDegrees)),
  Math.sin(radians(key.azimuthDegrees)) / Math.tan(radians(key.elevationDegrees)),
] as const;

/** How far across the floor the key's shadow falls, per unit of height: its steepest sample's. */
const keyLightReach = Math.tan(radians(90 - key.elevationDegrees + key.coneDegrees));

/** A world axis the viewer can treat as up. @public */
export type GroundUpAxis = 'x' | 'y' | 'z';

/** How much work a canvas spends on the ground: `full` on a hardware GPU with a fine pointer, `coarse` otherwise. @public */
export type GroundShadowTier = 'full' | 'coarse';

type Vector = readonly [x: number, y: number, z: number];

/**
 * A right-handed floor basis: `across` × `along` = `up`. The bake's texture `u` runs along `across` and `v` along
 * `along`.
 *
 * @public
 */
export type GroundBasis = Readonly<{ across: Vector; along: Vector; up: Vector }>;

const bases: Record<GroundUpAxis, GroundBasis> = {
  z: { across: [1, 0, 0], along: [0, 1, 0], up: [0, 0, 1] },
  y: { across: [0, 0, 1], along: [1, 0, 0], up: [0, 1, 0] },
  x: { across: [0, 1, 0], along: [0, 0, 1], up: [1, 0, 0] },
};

/**
 * The floor basis for a world up axis, matching the grid's plane for that axis.
 *
 * @param up - The world up axis.
 * @returns The basis.
 * @public
 */
export const groundBasis = (up: GroundUpAxis): GroundBasis => bases[up];

const dot = (a: Vector, b: Vector): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/**
 * Everything the bake and the composite need about one part on its floor, in the world's own units.
 *
 * @public
 */
export type GroundFrame = Readonly<{
  /** The floor's level along `up`. */
  floor: number;
  /** The footprint's centre in (`across`, `along`). */
  center: readonly [across: number, along: number];
  /** The footprint's half extents in (`across`, `along`). */
  halfExtents: readonly [across: number, along: number];
  /** The bounding-box diagonal, `D`. */
  diagonal: number;
  /** The footprint half-diagonal, `F`. */
  footprint: number;
  /** The part's top above the floor. */
  height: number;
  /** The gap between the floor and the part's lowest point. */
  lift: number;
  /** The light cone's half angle, in degrees. */
  coneDegrees: number;
  /** The area quad's side. */
  areaSide: number;
  /** The contact quad's side. */
  contactSide: number;
  /** The area blur's step per tap, as a fraction of the area quad's side. */
  blurStep: number;
  /** The area shadow's opacity factor for the lift. */
  areaFade: number;
  /** The contact seam's opacity factor for the lift; below 0.01 the seam is not drawn. */
  contactFade: number;
  /** Light samples in the bake. */
  samples: number;
  /** Whether the key light shares the floor's shadow with the overhead light. */
  hasKey: boolean;
  /** The contact depth texture's size in texels. */
  contactResolution: number;
  /** The contact blur extent as a fraction of the contact quad's side. */
  contactBlur: number;
}>;

/**
 * Axis-aligned bounds in world units.
 *
 * @public
 */
export type GroundBounds = Readonly<{ min: Vector; max: Vector }>;

/** The extent of bounds along the basis' axes, in `across`, `along`, `up` order. */
const projectBounds = (bounds: GroundBounds, basis: GroundBasis): Readonly<{ low: Vector; high: Vector }> => {
  const low: [number, number, number] = [Infinity, Infinity, Infinity];
  const high: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (let corner = 0; corner < 8; corner++) {
    const point: Vector = [
      corner % 2 === 1 ? bounds.max[0] : bounds.min[0],
      Math.floor(corner / 2) % 2 === 1 ? bounds.max[1] : bounds.min[1],
      corner >= 4 ? bounds.max[2] : bounds.min[2],
    ];
    const projected = [dot(point, basis.across), dot(point, basis.along), dot(point, basis.up)] as const;
    for (let axis = 0; axis < 3; axis++) {
      low[axis] = Math.min(low[axis]!, projected[axis]!);
      high[axis] = Math.max(high[axis]!, projected[axis]!);
    }
  }
  return { low, high };
};

/** The part of a {@link GroundFrame} the key light's atlas is fitted to. @public */
export type KeyExtent = Pick<GroundFrame, 'center' | 'halfExtents' | 'height'>;

/**
 * What the key light's atlas must hold: the frame, widened to bounds the frame was not measured from. A field's frame
 * comes from a coarse sample of it, which stops short of its outline and its peaks.
 *
 * @param frame - The part's ground frame.
 * @param basis - The floor basis.
 * @param bounds - World bounds to include.
 * @returns The extent.
 * @public
 */
export const widenKeyExtent = (frame: GroundFrame, basis: GroundBasis, bounds: readonly GroundBounds[]): KeyExtent => {
  const low = frame.center.map((center, axis) => center - frame.halfExtents[axis]!);
  const high = frame.center.map((center, axis) => center + frame.halfExtents[axis]!);
  let { height } = frame;
  for (const each of bounds) {
    const projected = projectBounds(each, basis);
    for (const axis of [0, 1]) {
      low[axis] = Math.min(low[axis]!, projected.low[axis]!);
      high[axis] = Math.max(high[axis]!, projected.high[axis]!);
    }
    height = Math.max(height, projected.high[2] - frame.floor);
  }
  return {
    center: [(low[0]! + high[0]!) / 2, (low[1]! + high[1]!) / 2],
    halfExtents: [(high[0]! - low[0]!) / 2, (high[1]! - low[1]!) / 2],
    height,
  };
};

const smoothstep = (edge0: number, edge1: number, value: number): number => {
  const t = Math.min(1, Math.max(0, (value - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
};

/**
 * The cone half angle for a footprint and height: wide for flat parts, narrower for tall ones, never below the floor
 * that keeps a tall thin part's shadow visible.
 *
 * @param footprint - The footprint half-diagonal, `F`.
 * @param sizeUp - The part's extent along up.
 * @returns Degrees.
 * @public
 */
export const groundConeDegrees = (footprint: number, sizeUp: number): number => {
  const { footprintFactor, minDegrees, maxDegrees } = ground.cone;
  const natural = (Math.atan((footprintFactor * footprint) / Math.max(sizeUp, 1e-3)) * 180) / Math.PI;
  return Math.min(maxDegrees, Math.max(minDegrees, natural));
};

/**
 * Resolve the ground frame of a part.
 *
 * @param options - The part's world bounds, the floor basis, the world origin's level along up (the floor when the
 *   part rests on or floats near it), the tier and whether the key light shines on the part.
 * @returns The frame, or `undefined` for empty or degenerate bounds.
 * @public
 */
export const resolveGroundFrame = ({
  bounds,
  basis,
  originLevel,
  tier,
  hasKey = false,
}: Readonly<{
  bounds: GroundBounds;
  basis: GroundBasis;
  originLevel: number;
  tier: GroundShadowTier;
  hasKey?: boolean;
}>): GroundFrame | undefined => {
  const { low, high } = projectBounds(bounds, basis);
  const size = [high[0] - low[0], high[1] - low[1], high[2] - low[2]] as const;
  if (!size.every((value) => Number.isFinite(value) && value >= 0)) {
    return undefined;
  }
  const diagonal = Math.hypot(...size);
  const footprint = Math.hypot(size[0], size[1]) / 2;
  if (diagonal <= 0 || footprint <= 0) {
    return undefined;
  }

  const bottom = low[2] - originLevel;
  const { groundedTolerance, floatTolerance } = ground.floor;
  const restsOnOrigin =
    Math.abs(bottom) <= groundedTolerance * diagonal || (bottom > 0 && bottom <= floatTolerance * diagonal);
  const floor = restsOnOrigin ? originLevel : low[2];
  const height = Math.max(1e-3, high[2] - floor);
  const lift = Math.max(0, low[2] - floor);
  const coneDegrees = groundConeDegrees(footprint, size[2]);
  const tanCone = Math.tan((coneDegrees * Math.PI) / 180);
  const { margin, maxHalf, blurFactor, blurMin, blurMax, liftFactor, liftFloor } = ground.area;
  // The key's shadow slides across the floor by its reach, so the quad widens to hold it.
  const reach = hasKey ? Math.max(tanCone, keyLightReach) : tanCone;
  const areaSide = 2 * Math.min(footprint + height * reach + margin * footprint, maxHalf * footprint);
  const samples = ground.samples[tier];
  const blurStep = Math.min(
    blurMax,
    Math.max(blurMin, (blurFactor * Math.max(0, high[2] - floor) * tanCone) / Math.sqrt(samples) / areaSide),
  );
  const { contact } = ground;

  return {
    floor,
    center: [(low[0] + high[0]) / 2, (low[1] + high[1]) / 2],
    halfExtents: [size[0] / 2, size[1] / 2],
    diagonal,
    footprint,
    height,
    lift,
    coneDegrees,
    areaSide,
    contactSide: contact.side * footprint,
    blurStep,
    areaFade: lift > 0 ? Math.max(liftFloor, 1 / (1 + (liftFactor * lift) / footprint)) : 1,
    contactFade: 1 - smoothstep(0, contact.fadeLift * diagonal, lift),
    samples,
    hasKey,
    contactResolution: contact.resolution[tier],
    contactBlur: contact.blur[tier],
  };
};

/**
 * The light samples of a bake: for each, its shear (the light direction's offset across the floor per unit of height)
 * and its depth layer, which lets each texel count a sample once however many faces cover it.
 *
 * With the key light on, every other sample is the key's, so the floor and the part are shaded by the same lights.
 *
 * @param samples - The sample count.
 * @param coneDegrees - The cone half angle.
 * @param hasKey - Whether the key light shines on the part.
 * @returns `[shearAcross, shearAlong, layer]` per sample.
 * @public
 */
export const groundSamples = (samples: number, coneDegrees: number, hasKey = false): Float32Array => {
  const { phase, goldenAngle } = ground.samples;
  const cosCone = Math.cos((coneDegrees * Math.PI) / 180);
  const out = new Float32Array(samples * 3);
  for (let index = 0; index < samples; index++) {
    const t = (index + 0.5) / samples;
    const cz = 1 - t * (1 - cosCone);
    const sz = Math.sqrt(1 - cz * cz);
    const angle = phase + index * goldenAngle;
    out[index * 3] = (-sz * Math.sin(angle)) / cz;
    out[index * 3 + 1] = (sz * Math.cos(angle)) / cz;
    out[index * 3 + 2] = 1 - (index + 1) / (samples + 1);
  }
  if (hasKey) {
    for (const [index, [across, along]] of keyLightShears(Math.floor(samples / 2)).entries()) {
      out[index * 6 + 3] = across;
      out[index * 6 + 4] = along;
    }
  }
  return out;
};

/**
 * Light samples over the key's cone: a Fibonacci spiral about its direction.
 *
 * @param samples - The sample count.
 * @returns `[shearAcross, shearAlong]` per sample.
 * @public
 */
export const keyLightShears = (samples: number): ReadonlyArray<readonly [across: number, along: number]> => {
  const { phase, goldenAngle } = ground.samples;
  const azimuth = radians(key.azimuthDegrees);
  const tilt = radians(90 - key.elevationDegrees);
  const cosCone = Math.cos(radians(key.coneDegrees));
  return Array.from({ length: samples }, (_, index) => {
    const cz = 1 - ((index + 0.5) / samples) * (1 - cosCone);
    const sz = Math.sqrt(1 - cz * cz);
    const angle = phase + index * goldenAngle;
    // About the zenith, then tilted towards the horizon and turned to the key's azimuth.
    const x = sz * Math.cos(angle) * Math.cos(tilt) + cz * Math.sin(tilt);
    const y = sz * Math.sin(angle);
    const z = cz * Math.cos(tilt) - sz * Math.cos(angle) * Math.sin(tilt);
    return [
      (x * Math.cos(azimuth) - y * Math.sin(azimuth)) / z,
      (x * Math.sin(azimuth) + y * Math.cos(azimuth)) / z,
    ] as const;
  });
};

/**
 * The fade of the floor with camera elevation above it, so nothing on the floor pops when the camera crosses it.
 *
 * @param sine - The sine of the camera's elevation above the floor plane (positive above).
 * @returns 0 below `-elevationFade` degrees, 1 above `+elevationFade` degrees.
 * @public
 */
export const groundElevationFade = (sine: number): number => {
  const degrees = (Math.asin(Math.min(1, Math.max(-1, sine))) * 180) / Math.PI;
  return smoothstep(-ground.elevationFade, ground.elevationFade, degrees);
};
