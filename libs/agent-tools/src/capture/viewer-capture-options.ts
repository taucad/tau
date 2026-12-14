/**
 * The viewer's look as image export options: every headless capture (thumbnails, the agent `screenshot`, the editor's
 * capture, example thumbnails) builds its edge, ambient-occlusion, tone-mapping, lighting, emitter, ground and backdrop
 * options here, from the viewer render profile the viewer itself reads. Each value is passed explicitly; none is left
 * to the renderer's defaults.
 *
 * @module
 */

import {
  resolveViewerAoRadiusCssPixels,
  resolveViewerAoWorldRadius,
  viewerRenderProfile,
} from '@taucad/types/constants/viewer-render-profile';
import type {
  ViewerColorScheme,
  ViewerEnvironmentCard,
  ViewerRenderProfile,
  ViewerToneMapping,
} from '@taucad/types/constants/viewer-render-profile';

/**
 * The viewer frame a capture reproduces, in CSS pixels: the parity reference frame. A capture of another size draws
 * that frame at a proportionally higher device pixel ratio, as the viewer does on a denser display.
 *
 * @public
 */
export const viewerCaptureReferenceViewport = { width: 768, height: 576 } as const;

/**
 * The one isometric framing every card surface shares: the card thumbnail (the app's generator and the examples'
 * script), the single-image capture, and the first frame of a card's live preview, whose viewer stage defaults and
 * card field of view must equal it (`project-card.test.tsx` in the app holds them together). It lives beside the look
 * options, which every thumbnail already loads, so taking it adds no module to a page. Bounds framing runs
 * `frameCameraBounds` from `@taucad/camera`, the function the viewer's camera frames with, so equal inputs give equal
 * framing. The direction is the isometric preset's (`cameraPresetOrientations`), from the subject toward the camera.
 *
 * @returns A fresh camera, so a caller may hand it to an export that takes mutable vectors.
 * @public
 */
export const createIsometricCaptureCamera = (): {
  framing: 'bounds';
  direction: [number, number, number];
  up: [number, number, number];
  margin: number;
  projection: { kind: 'perspective'; verticalFieldOfView: number };
} => ({
  framing: 'bounds',
  direction: [0.6123724357, -0.6123724357, 0.5],
  up: [0, 0, 1],
  margin: 0.1,
  projection: { kind: 'perspective', verticalFieldOfView: 45 },
});
/**
 * A fixed capture camera, as far as the AO radius needs it: Tau's camera state (`CameraState`) in the units of the
 * model's radius.
 *
 * @public
 */
export type ViewerCaptureAoCamera = Readonly<{
  position: readonly [number, number, number];
  target: readonly [number, number, number];
  projection:
    | Readonly<{ kind: 'perspective'; verticalFieldOfView: number; zoom: number }>
    | Readonly<{ kind: 'orthographic'; verticalSpan: number; zoom: number }>;
}>;

/**
 * What a model-relative AO radius is resolved against: the model's bounding-sphere radius (half the diagonal of its
 * axis-aligned box, as the viewer measures it) and the fixed camera the capture renders through.
 *
 * @public
 */
export type ViewerCaptureAoFrame = Readonly<{
  /** The model's bounding-sphere radius, in the camera's units. */
  modelRadius: number;
  /** The fixed camera of the capture. */
  camera: ViewerCaptureAoCamera;
}>;

/** Inputs of {@link buildViewerCaptureImageOptions}. @public */
export type ViewerCaptureImageOptionsInput = Readonly<{
  /** Output width in pixels. */
  width: number;
  /** Output height in pixels. */
  height: number;
  /** The viewer colour scheme to reproduce. Captures use `'dark'`, the parity reference. */
  colorScheme: ViewerColorScheme;
  /**
   * Width in CSS pixels the image is shown at, for a thumbnail card. When set, edges take the card line weight
   * (`edges.cardLineWidthCssPixels`) at `width / displayWidth` output pixels per CSS pixel instead of the viewer's.
   */
  displayWidth?: number;
  /** The viewer's Shadows setting: the ground under the part. On by default, as in the viewer. */
  shadows?: boolean;
  /** The viewer's "lights on" presentation (`presentations.lightsOn`). Off by default, as in the viewer. */
  lightsOn?: boolean;
  /**
   * Draw the scheme's backdrop gradient as the image background, as the viewer draws it behind the scene. On by
   * default; `false` leaves the background out, for a transparent image shown over its own page (a card).
   */
  backdrop?: boolean;
  /**
   * The model and fixed camera, for the viewer's model-relative AO radius (`ambientOcclusion.radius: 'model'`). The
   * radius is resolved exactly as the viewer resolves it and sent in output pixels at the camera target, where
   * nanoraster converts it back. Without it (a fitted or bounds-framed camera, which nanoraster frames itself) the
   * capture takes the `'viewport'` radius, which equals the model radius at the default framing.
   */
  aoFrame?: ViewerCaptureAoFrame;
}>;

/** An sRGB colour, `#RRGGBB`. @public */
export type ViewerCaptureColor = `#${string}`;

/** The viewer's backdrop as a nanoraster linear gradient. @public */
export type ViewerCaptureBackdrop = {
  kind: 'linear';
  /** CSS gradient angle in degrees: 180 runs top to bottom, as the viewer's backdrop does. */
  angle: number;
  /** Two or more stops, top to bottom. */
  stops: [ViewerCaptureBackdropStop, ViewerCaptureBackdropStop, ...ViewerCaptureBackdropStop[]];
};

/** One stop of {@link ViewerCaptureBackdrop}. @public */
export type ViewerCaptureBackdropStop = { offset: number; color: ViewerCaptureColor };

/** The viewer's softbox studio as nanoraster's analytic environment. @public */
export type ViewerCaptureEnvironment = {
  surround: { zenith: number; horizon: number; nadir: number };
  cards: Array<{
    direction: [number, number, number];
    size: [number, number];
    radiance: number;
    roundness: number;
    featherDegrees: number;
    rollDegrees: number;
  }>;
  intensity: number;
  space: 'view';
};

/** The viewer's ground under the part, as nanoraster's `ground`. @public */
export type ViewerCaptureGround = {
  /** Shadow and contact seam colour. */
  color: ViewerCaptureColor;
  shadow: { opacity: number; gamma: number };
  contact: { opacity: number };
  /** The floor light around the footprint: the dark scheme's; the light scheme has none. */
  light: false | { color: ViewerCaptureColor; opacity: number; falloff: number; minFalloff: number; extent: number };
  occlusion: { strength: number; falloff: number; upward: number };
  /** The "lights on" pool of light on the floor; none otherwise. */
  pool: false | { exposure: number; strength: number; extent: number };
  grounded: number;
  floating: number;
  horizonFade: number;
};

/** The look-defining image export options of a capture. @public */
export type ViewerCaptureImageOptions = {
  /** Edge width in output pixels: the viewer's CSS-pixel width at the capture's pixel ratio, or a card's. */
  lineWidth: number;
  /** The colour scheme's edge colour, sRGB `#RRGGBB`. */
  lineColor: ViewerCaptureColor;
  ao: {
    radiusPixels: number;
    intensity: number;
    distanceFalloff: number;
    falloffEndRatio: number;
    falloffRange: number;
    denoiseDepthTolerance: number;
    samples: number;
    resolutionScale: number;
  };
  toneMapping: ViewerToneMapping;
  lighting: {
    /** The viewer's camera-relative headlamp. */
    headlamp: { intensity: number; rightOffset: number; upOffset: number };
    /** Directional lights beside the headlamp: none. Lights derived from light sources come from `emitters`. */
    lights: Array<{ direction: [number, number, number]; color: [number, number, number] }>;
    ambient: number;
    /** The viewer's environment at its intensity. */
    environment: ViewerCaptureEnvironment;
    space: 'view';
    exposure: number;
  };
  /** What counts as a light source, and the point and spot lights the viewer derives from light sources. */
  emitters: { threshold: number; lights: { gain: number; maxLights: number; patchDirectionality: number } };
  /** The viewer's selective bloom of light sources. */
  bloom: { strength: number; radius: number };
  /** The ground under the part; `false` with the Shadows setting off. */
  ground: false | ViewerCaptureGround;
  /** The scheme's backdrop; absent when the input turns it off. */
  background?: ViewerCaptureBackdrop;
};

/** The renderer aims its headlamp this many scene radii ahead of the camera: view direction `[right, up, 2]`. */
const nanorasterHeadlampAimRadii = 2;

/** The viewer's backdrop runs from the top of the frame (`position` 0) to its bottom: CSS `linear-gradient` 180°. */
const backdropAngleDegrees = 180;

const toSrgbHex = (color: number): ViewerCaptureColor => `#${color.toString(16).padStart(6, '0')}`;

/**
 * The viewer's softbox studio as nanoraster's analytic environment at an intensity, card for card. Captures never send
 * nanoraster's `'studio'` preset, which follows nanoraster's own idea of the viewer's default.
 */
const toCaptureEnvironment = (
  { surround, cards, space }: ViewerRenderProfile['lighting']['softbox'],
  intensity: number,
): ViewerCaptureEnvironment => ({
  surround: { zenith: surround.zenith, horizon: surround.horizon, nadir: surround.nadir },
  cards: cards.map((card: ViewerEnvironmentCard) => ({
    direction: [card.direction[0], card.direction[1], card.direction[2]],
    size: [card.size[0], card.size[1]],
    radiance: card.radiance,
    roundness: card.roundness,
    featherDegrees: card.featherDegrees,
    rollDegrees: card.rollDegrees ?? 0,
  })),
  intensity,
  space,
});

/** A scheme's backdrop stops as gradient stops, `position` 0 at the top. */
const toCaptureBackdropStops = (
  stops: ViewerRenderProfile['backdrop'][ViewerColorScheme]['stops'],
): ViewerCaptureBackdrop['stops'] => {
  const [first, second, ...rest] = stops.map(({ color, position }) => ({ offset: position, color: toSrgbHex(color) }));
  if (first === undefined || second === undefined) {
    throw new RangeError('A viewer backdrop needs at least two stops');
  }
  return [first, second, ...rest];
};

/**
 * The viewer's ground for a colour scheme, as `GroundShadow` draws it: the scheme's shadow, seam and floor light, the
 * ground occlusion, and under "lights on" the floor pool at the scheme's strength.
 */
const toCaptureGround = (
  profile: ViewerRenderProfile,
  colorScheme: ViewerColorScheme,
  lightsOn: boolean,
): ViewerCaptureGround => {
  const { ground } = profile;
  const tint: ViewerRenderProfile['ground']['colorSchemes'][ViewerColorScheme] = ground.colorSchemes[colorScheme];
  const { floorLight } = tint;
  const { floorPool } = profile.presentations.lightsOn;
  return {
    color: toSrgbHex(tint.color),
    shadow: { opacity: tint.areaOpacity, gamma: tint.areaGamma },
    contact: { opacity: tint.contactOpacity },
    light: floorLight
      ? {
          color: toSrgbHex(floorLight.color),
          opacity: floorLight.opacity,
          falloff: floorLight.falloff,
          minFalloff: floorLight.minFalloff,
          extent: floorLight.extent,
        }
      : false,
    occlusion: {
      strength: ground.occlusion.strength,
      falloff: ground.occlusion.falloff,
      upward: ground.occlusion.upward,
    },
    pool: lightsOn
      ? { exposure: floorPool.exposure, strength: floorPool.strength[colorScheme], extent: floorPool.extent }
      : false,
    grounded: ground.floor.groundedTolerance,
    floating: ground.floor.floatTolerance,
    horizonFade: ground.elevationFade,
  };
};

/** The `ao.radiusPixels` range nanoraster accepts. */
const nanorasterAoRadiusPixelsRange = [1, 128] as const;

/**
 * World units one output pixel spans at the camera target, as nanoraster converts `ao.radiusPixels`:
 * `2 tan(fov / 2) d / (zoom h)` in perspective, `span / (zoom h)` in orthographic.
 */
const worldPerOutputPixel = ({ position, target, projection }: ViewerCaptureAoCamera, height: number): number => {
  if (projection.kind === 'orthographic') {
    return projection.verticalSpan / (projection.zoom * height);
  }
  const distance = Math.hypot(position[0] - target[0], position[1] - target[1], position[2] - target[2]);
  const halfTangent = Math.tan((projection.verticalFieldOfView * Math.PI) / 360);
  return (2 * halfTangent * distance) / (projection.zoom * height);
};

/** The AO radius in output pixels: the profile's radius resolved as the viewer resolves it, in nanoraster's range. */
const resolveCaptureAoRadiusPixels = (
  ambientOcclusion: ViewerRenderProfile['ambientOcclusion'],
  size: Readonly<{ width: number; height: number; pixelRatio: number }>,
  aoFrame: ViewerCaptureAoFrame | undefined,
): number => {
  const { width, height, pixelRatio } = size;
  const viewport = { width: width / pixelRatio, height: height / pixelRatio, dpr: pixelRatio };
  let pixels: number;
  if (aoFrame === undefined) {
    // A camera nanoraster frames itself: the viewport radius, which the model radius equals at the default framing.
    pixels = resolveViewerAoRadiusCssPixels('viewport', viewport, ambientOcclusion) * pixelRatio;
  } else {
    const worldPerPixel = worldPerOutputPixel(aoFrame.camera, height);
    const world = resolveViewerAoWorldRadius(
      ambientOcclusion.radius,
      { modelRadius: aoFrame.modelRadius, worldPerCssPixel: worldPerPixel * pixelRatio, viewport },
      ambientOcclusion,
    );
    pixels = world / worldPerPixel;
  }
  return Math.min(nanorasterAoRadiusPixelsRange[1], Math.max(nanorasterAoRadiusPixelsRange[0], pixels));
};

/**
 * Device pixels per CSS pixel of a capture: its diagonal over the reference frame's diagonal.
 *
 * @param size - Output size in pixels.
 * @returns The capture's pixel ratio; 1 at 768×576, 2 at 1536×1152.
 * @public
 */
export const resolveViewerCapturePixelRatio = (size: Readonly<{ width: number; height: number }>): number =>
  Math.hypot(size.width, size.height) /
  Math.hypot(viewerCaptureReferenceViewport.width, viewerCaptureReferenceViewport.height);

/**
 * Image export options that reproduce the viewer for one output size, colour scheme and presentation: its edges,
 * ambient occlusion, tone mapping, lighting, light sources and their glow, the ground under the part and the backdrop.
 * Every value is read from the render profile; the completeness test (`viewer-capture-options.test.ts`) fails on a
 * profile value this neither reads nor lists as viewer-only.
 *
 * Lighting maps the viewer's Three.js rig onto nanoraster's, every value explicit: the headlamp keeps its intensity
 * and its view direction (its offset from its target, rescaled to nanoraster's fixed two-radius aim); no other
 * directional light; the ambient intensity is divided by π (nanoraster multiplies the diffuse colour directly,
 * Three.js through the Lambert BRDF); the softbox studio at the viewer's environment intensity. "Lights on"
 * replaces the three intensities with the presentation's and pools the derived lights on the floor, as the viewer
 * does. The viewer derives lights from light sources in every presentation, so captures always send them.
 *
 * @param input - Output size, colour scheme and presentation.
 * @param profile - The render profile; the viewer's. Tests pass a changed copy to prove every value is read.
 * @returns Options to spread into a raster image export.
 * @public
 *
 * @example <caption>A dark-scheme thumbnail at 1536×1152</caption>
 * ```typescript
 * import { buildViewerCaptureImageOptions } from '@taucad/agent-tools/capture';
 *
 * const look = buildViewerCaptureImageOptions({ width: 1536, height: 1152, colorScheme: 'dark' });
 * // look.lineWidth === 2, look.lineColor === '#868686'
 * ```
 *
 * @example <caption>A 1536 px card thumbnail shown at 512 px over its own page</caption>
 * ```typescript
 * import { buildViewerCaptureImageOptions } from '@taucad/agent-tools/capture';
 *
 * const card = buildViewerCaptureImageOptions({
 *   width: 1536,
 *   height: 1536,
 *   colorScheme: 'dark',
 *   displayWidth: 512,
 *   backdrop: false,
 * });
 * // card.lineWidth === 6, card.background === undefined
 * ```
 */
export const buildViewerCaptureImageOptions = (
  {
    width,
    height,
    colorScheme,
    displayWidth,
    shadows = true,
    lightsOn = false,
    backdrop = true,
    aoFrame,
  }: ViewerCaptureImageOptionsInput,
  profile: ViewerRenderProfile = viewerRenderProfile,
): ViewerCaptureImageOptions => {
  const { ambientOcclusion, lighting, edges, toneMapping, exposure, emission } = profile;
  const scheme = profile.colorSchemes[colorScheme];
  const pixelRatio = resolveViewerCapturePixelRatio({ width, height });
  const { headlamp } = lighting;
  const presentation = lightsOn
    ? profile.presentations.lightsOn
    : {
        headlampIntensity: headlamp.intensity,
        environmentIntensity: lighting.environmentIntensity,
        ambientIntensity: lighting.ambientIntensity,
      };
  // The viewer aims its headlamp `targetDistance` radii ahead, skewed; nanoraster at a fixed two radii. Scaling the
  // offsets keeps the view direction [right + rightSkew, up + upSkew, targetDistance] (view space: +x right, +y up,
  // +z toward the viewer).
  const aim = nanorasterHeadlampAimRadii / headlamp.targetDistance;
  return {
    lineWidth:
      displayWidth === undefined
        ? edges.lineWidthCssPixels * pixelRatio
        : edges.cardLineWidthCssPixels * (width / displayWidth),
    lineColor: toSrgbHex(scheme.edgeColor),
    ao: {
      radiusPixels: resolveCaptureAoRadiusPixels(ambientOcclusion, { width, height, pixelRatio }, aoFrame),
      intensity: ambientOcclusion.intensity,
      distanceFalloff: ambientOcclusion.distanceFalloff,
      falloffEndRatio: ambientOcclusion.falloffEndRatio,
      falloffRange: ambientOcclusion.falloffRange,
      denoiseDepthTolerance: ambientOcclusion.denoiseDepthTolerance,
      samples: ambientOcclusion.samples,
      resolutionScale: ambientOcclusion.resolutionScale,
    },
    toneMapping,
    lighting: {
      headlamp: {
        intensity: presentation.headlampIntensity * scheme.lightIntensityScale,
        rightOffset: (headlamp.rightOffset + headlamp.targetRightSkew) * aim,
        upOffset: (headlamp.upOffset + headlamp.targetUpSkew) * aim,
      },
      lights: [],
      ambient: (presentation.ambientIntensity * scheme.lightIntensityScale * scheme.ambientBoost) / Math.PI,
      environment: toCaptureEnvironment(
        lighting.softbox,
        presentation.environmentIntensity * scheme.lightIntensityScale,
      ),
      space: 'view',
      exposure,
    },
    emitters: {
      threshold: emission.sourceThreshold,
      lights: {
        gain: emission.lights.gain,
        maxLights: emission.lights.maxLights,
        patchDirectionality: emission.lights.patchDirectionality,
      },
    },
    bloom: { strength: emission.bloom.strength, radius: emission.bloom.radius },
    ground: shadows ? toCaptureGround(profile, colorScheme, lightsOn) : false,
    ...(backdrop
      ? {
          background: {
            kind: 'linear',
            angle: backdropAngleDegrees,
            stops: toCaptureBackdropStops(profile.backdrop[colorScheme].stops),
          },
        }
      : {}),
  };
};
