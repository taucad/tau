/**
 * Pure lighting utilities extracted from the Lights component.
 *
 * These functions encapsulate the live renderer's per-frame camera-relative
 * lighting logic.
 */

import * as THREE from 'three';
import {
  evaluateViewerStudioRadiance,
  resolveViewerEnvironmentCards,
  viewerRenderProfile,
} from '@taucad/types/constants/viewer-render-profile';
import type { ViewerStudioEnvironment } from '@taucad/types/constants/viewer-render-profile';

/** Output buffer for camera world rotation — reused by every `applyLightingForCamera` call. */
const scratchCameraWorldQuaternionForLighting = new THREE.Quaternion();
const scratchCameraRight = new THREE.Vector3();
const scratchCameraUp = new THREE.Vector3();
const scratchCameraForward = new THREE.Vector3();

// ── Lighting constants ─────────────────────────────────────────────────────
// Values come from the viewer render profile, which headless captures also read.

const { lighting: profileLighting } = viewerRenderProfile;
/**
 * Low diffuse fill; metallic readability comes from the softbox environment.
 *
 * @public
 */
export const ambientBaseIntensity = profileLighting.ambientIntensity;

/**
 * Camera-relative diffuse key, calibrated with Neutral tone mapping at exposure 1.
 * @public
 */
export const headlampBaseIntensity = profileLighting.headlamp.intensity;

/**
 * Environment reflections supplement the directional key without washing out
 * the surface gradient. Projection changes preserve the same light energy.
 * @public
 */
export const environmentBaseIntensity = profileLighting.environmentIntensity;

/**
 * Explicit studio controls; material roughness and metalness remain authored properties. The environment is the
 * profile's softbox studio; `'white'` (a white furnace) and `'none'` (direct light only) are calibration references.
 *
 * @public
 */
export type StudioLightingSettings = {
  environment: 'softbox' | 'white' | 'none';
  ambientIntensity: number;
  headlampIntensity: number;
  environmentIntensity: number;
  exposure: number;
};

/**
 * Default studio lighting settings: the softbox environment with the base headlamp, ambient and environment
 * intensities.
 *
 * @public
 */
export const defaultStudioLighting: StudioLightingSettings = {
  environment: 'softbox',
  ambientIntensity: ambientBaseIntensity,
  headlampIntensity: headlampBaseIntensity,
  environmentIntensity: environmentBaseIntensity,
  exposure: viewerRenderProfile.exposure,
};

// ── Softbox environment bake ───────────────────────────────────────────────

/**
 * Bake an analytic studio environment into an equirectangular, half-float RGBA image in three's equirectangular
 * convention (`equirectUV`: column `c` at azimuth `φ = 2π ((c + ½) / width − ½)`, row `r` at latitude
 * `π ((r + ½) / height − ½)`, row 0 at the nadir, direction `(cos φ cos λ, sin λ, sin φ cos λ)`), ready for
 * `PMREMGenerator.fromEquirectangular`. Each texel is {@link evaluateViewerStudioRadiance} at its centre, so the viewer
 * draws the same function headless renderers evaluate.
 *
 * @param environment - The analytic environment.
 * @param width - Image width in pixels; twice the height keeps texels square in angle.
 * @param height - Image height in pixels.
 * @returns Half-float RGBA texels, `width × height × 4`.
 * @public
 */
export function bakeStudioEnvironmentEquirect(
  environment: ViewerStudioEnvironment,
  width: number,
  height: number,
): Uint16Array {
  const cards = resolveViewerEnvironmentCards(environment);
  const texels = new Uint16Array(width * height * 4);
  const one = THREE.DataUtils.toHalfFloat(1);
  const direction: [number, number, number] = [0, 0, 0];
  for (let row = 0; row < height; row++) {
    const latitude = ((row + 0.5) / height - 0.5) * Math.PI;
    const cosLatitude = Math.cos(latitude);
    direction[1] = Math.sin(latitude);
    for (let column = 0; column < width; column++) {
      const azimuth = ((column + 0.5) / width - 0.5) * Math.PI * 2;
      direction[0] = Math.cos(azimuth) * cosLatitude;
      direction[2] = Math.sin(azimuth) * cosLatitude;
      const radiance = THREE.DataUtils.toHalfFloat(evaluateViewerStudioRadiance(environment, direction, cards));
      const index = (row * width + column) * 4;
      texels[index] = radiance;
      texels[index + 1] = radiance;
      texels[index + 2] = radiance;
      texels[index + 3] = one;
    }
  }
  return texels;
}

// ── Dark-mode theme constants ──────────────────────────────────────────────

/**
 * Overall intensity multiplier applied to all lights in dark mode.
 *
 * @public
 */
export const darkModeIntensityScale = viewerRenderProfile.colorSchemes.dark.lightIntensityScale;

/**
 * Ambient floor boost in dark mode to prevent shadows from becoming unreadably dark.
 *
 * @public
 */
export const darkModeAmbientBoost = viewerRenderProfile.colorSchemes.dark.ambientBoost;

// ── Headlamp configuration ─────────────────────────────────────────────────

/**
 * Offsets of the camera-relative headlamp and its target, as multiples of the scene radius.
 *
 * @public
 */
export type HeadlampConfig = {
  /** Camera-right offset (multiplier of sceneRadius). */
  rightOffset: number;
  /** Camera-up offset (multiplier of sceneRadius). */
  upOffset: number;
  /** Target camera-right skew (multiplier of sceneRadius). */
  targetRightSkew: number;
  /** Target camera-up skew (multiplier of sceneRadius). */
  targetUpSkew: number;
};

/**
 * Default headlamp offset configuration matching the studio lighting rig.
 *
 * @public
 */
export const defaultHeadlampConfig: HeadlampConfig = {
  rightOffset: profileLighting.headlamp.rightOffset,
  upOffset: profileLighting.headlamp.upOffset,
  targetRightSkew: profileLighting.headlamp.targetRightSkew,
  targetUpSkew: profileLighting.headlamp.targetUpSkew,
};

// ── Combined config for applyLightingForCamera ─────────────────────────────

/**
 * The scene radius, up axis, base intensities, headlamp offsets and theme factors that drive camera-relative lighting.
 *
 * @public
 */
export type LightingConfig = {
  sceneRadius: number;
  upDirection: 'x' | 'y' | 'z';
  headlampIntensity: number;
  ambientIntensity: number;
  environmentIntensity: number;
  headlampConfig: HeadlampConfig;
  /** Theme-based overall intensity scale. */
  themeIntensityScale?: number;
  /** Theme-based ambient floor boost to prevent crushed shadows (1.0 for light, ~1.15 for dark). */
  themeAmbientBoost?: number;
  /** The renderer samples PMREM environments through three's WebGPU `PMREMNode`. */
  webGpuPmrem?: boolean;
};

// ── Pure functions ─────────────────────────────────────────────────────────

/**
 * Rotates the studio environment with the complete camera orientation.
 * Three.js samples through the inverse of this rotation, keeping reflection
 * directions fixed in view space through orbit, pole crossings and roll.
 *
 * @param cameraWorldQuaternion - Camera orientation in world space.
 * @param upDirection - Scene up axis, used only to choose the Euler representation.
 * @returns Environment orientation in world space.
 * @public
 */
export function computeEnvironmentRotation(
  cameraWorldQuaternion: THREE.Quaternion,
  upDirection: 'x' | 'y' | 'z',
): THREE.Euler {
  return writeEnvironmentRotation(cameraWorldQuaternion, upDirection, new THREE.Euler());
}

/** {@link computeEnvironmentRotation} into an existing Euler, so a lighting frame allocates nothing. */
function writeEnvironmentRotation(
  cameraWorldQuaternion: THREE.Quaternion,
  upDirection: 'x' | 'y' | 'z',
  target: THREE.Euler,
): THREE.Euler {
  const order: THREE.EulerOrder = upDirection === 'y' ? 'YXZ' : upDirection === 'z' ? 'ZXY' : 'XZY';
  return target.setFromQuaternion(cameraWorldQuaternion, order);
}

/**
 * Computes the world-space position and target for a camera-relative
 * directional headlamp.
 *
 * The headlamp is offset in camera-up and camera-right directions so the
 * default light direction is normalize([1, 1, 1]) in view space, independent
 * of camera distance, scene scale, orbit, and projection.
 *
 * @param root0 - The headlamp transform parameters
 * @param root0.cameraPosition - The camera's world position.
 * @param root0.cameraMatrixWorld - The camera's world matrix (used for basis vectors).
 * @param root0.sceneRadius - The bounding sphere radius of the scene.
 * @param root0.config - Offset multipliers for headlamp placement.
 * @returns The world-space position and target position for the headlamp.
 * @public
 */
export function computeHeadlampTransform({
  cameraPosition,
  cameraMatrixWorld,
  sceneRadius,
  config,
}: {
  cameraPosition: THREE.Vector3;
  cameraMatrixWorld: THREE.Matrix4;
  sceneRadius: number;
  config: HeadlampConfig;
}): { position: THREE.Vector3; targetPosition: THREE.Vector3 } {
  const position = new THREE.Vector3();
  const targetPosition = new THREE.Vector3();
  writeHeadlampTransform({ cameraPosition, cameraMatrixWorld, sceneRadius, config }, position, targetPosition);
  return { position, targetPosition };
}

/** {@link computeHeadlampTransform} into existing vectors, so a lighting frame allocates nothing. */
function writeHeadlampTransform(
  {
    cameraPosition,
    cameraMatrixWorld,
    sceneRadius,
    config,
  }: {
    cameraPosition: THREE.Vector3;
    cameraMatrixWorld: THREE.Matrix4;
    sceneRadius: number;
    config: HeadlampConfig;
  },
  position: THREE.Vector3,
  targetPosition: THREE.Vector3,
): void {
  // Camera basis vectors in world space:
  // - column 0: camera-right (+X local)
  // - column 1: camera-up (+Y local)
  const cameraRight = scratchCameraRight.setFromMatrixColumn(cameraMatrixWorld, 0).normalize();
  const cameraUp = scratchCameraUp.setFromMatrixColumn(cameraMatrixWorld, 1).normalize();

  // Position: camera + up offset + right offset
  position.copy(cameraPosition);
  position.addScaledVector(cameraUp, sceneRadius * config.upOffset);
  position.addScaledVector(cameraRight, sceneRadius * config.rightOffset);

  // Camera forward direction. Extract forward from the matrix column instead of calling getWorldDirection
  // so this function remains standalone (no camera method dependency).
  const cameraForward = scratchCameraForward.setFromMatrixColumn(cameraMatrixWorld, 2).normalize().negate();

  // Target: forward of camera with skew offsets
  targetPosition.copy(cameraPosition);
  targetPosition.addScaledVector(cameraForward, sceneRadius * profileLighting.headlamp.targetDistance);
  targetPosition.addScaledVector(cameraRight, -sceneRadius * config.targetRightSkew);
  targetPosition.addScaledVector(cameraUp, -sceneRadius * config.targetUpSkew);
}

// ── applyLightingForCamera options ──────────────────────────────────────────

/**
 * How much of the headlamp and the environment shines, 0 to 1, while the world-fixed key light carries the rest.
 *
 * @public
 */
export type StudioShare = Readonly<{ headlamp: number; environment: number }>;

const fullStudio: StudioShare = { headlamp: 1, environment: 1 };

/**
 * Options for {@link applyLightingForCamera}.
 *
 * @public
 */
export type ApplyLightingOptions = {
  /** The THREE.Scene to update. */
  scene: THREE.Scene;
  /** The camera whose orientation drives lighting. */
  camera: THREE.Camera;
  /** Optional directional light to position as headlamp. */
  headlamp: THREE.DirectionalLight | undefined;
  /** Optional ambient fill. */
  ambient: THREE.AmbientLight | undefined;
  /** Lighting configuration with base intensities and offsets. */
  config: LightingConfig;
  /** The studio's share while the world-fixed key light carries the rest; all of it by default. */
  studio?: StudioShare;
};

/**
 * Applies camera-relative lighting to a scene for the given camera.
 *
 * Keeps light directions fixed in view space and light energy independent of
 * projection. Theme adaptation changes only the configured intensity factors.
 * @public
 */
export function applyLightingForCamera({
  scene,
  camera,
  headlamp,
  ambient,
  config,
  studio = fullStudio,
}: ApplyLightingOptions): void {
  const themeScale = config.themeIntensityScale ?? 1;
  const themeAmbientBoost = config.themeAmbientBoost ?? 1;

  // Environment intensity
  scene.environmentIntensity = config.environmentIntensity * themeScale * studio.environment;

  // Camera-locked environment rotation
  camera.getWorldQuaternion(scratchCameraWorldQuaternionForLighting);
  if (config.webGpuPmrem) {
    // ponytail: three r184–r186 `PMREMNode` flips y before the rotation (R·F·d where WebGL's
    // layout needs F·R·d), so any rotation not about y lights the model from the wrong side.
    // Conjugating by that flip (F·R·F: negate x and z) cancels it. Drop this once three's
    // PMREMNode rotates first (upstream dev after #34585; not in 0.186.1).
    const q = scratchCameraWorldQuaternionForLighting;
    q.set(-q.x, q.y, -q.z, q.w);
  }
  writeEnvironmentRotation(scratchCameraWorldQuaternionForLighting, config.upDirection, scene.environmentRotation);

  if (ambient) {
    ambient.intensity = config.ambientIntensity * themeScale * themeAmbientBoost;
  }

  if (headlamp) {
    headlamp.intensity = config.headlampIntensity * themeScale * studio.headlamp;

    writeHeadlampTransform(
      {
        cameraPosition: camera.position,
        cameraMatrixWorld: camera.matrixWorld,
        sceneRadius: config.sceneRadius,
        config: config.headlampConfig,
      },
      headlamp.position,
      headlamp.target.position,
    );
    headlamp.target.updateMatrixWorld();
  }
}
