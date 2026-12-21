/**
 * The Tau viewer's render profile: every post-processing, lighting and edge value that decides how the interactive
 * viewer draws a model. The viewer reads these values, and every headless capture builds its image options from them,
 * so a capture follows the viewer by construction instead of by copied literals.
 *
 * Owner: `docs/research/nanoraster-viewer-parity-charter.md` (W5, invariant I3). Changing a value here changes the
 * viewer's pixels and every capture's bytes: bump the image transcoder version with it.
 */

/**
 * A viewer colour scheme.
 *
 * @public
 */
export type ViewerColorScheme = 'light' | 'dark';

/**
 * A Three.js tone-mapping operator the viewer can apply as its final display transform.
 *
 * @public
 */
export type ViewerToneMapping = 'aces' | 'neutral' | 'linear' | 'none';

/**
 * One studio light card in an analytic environment: a flat, rounded rectangle seen from the centre of the environment
 * sphere. Directions are in the environment's space (+X right, +Y up, +Z toward the viewer for `'view'`).
 *
 * @public
 */
export type ViewerEnvironmentCard = Readonly<{
  /** Direction of the card's centre; normalized on use, and a zero vector is rejected. */
  direction: readonly [x: number, y: number, z: number];
  /**
   * Angular width and height in degrees, each in `[0.1, 170]`, measured on the plane tangent at the card's centre
   * (gnomonic projection): half extents are `tan(size / 2)`.
   */
  size: readonly [widthDegrees: number, heightDegrees: number];
  /** Linear radiance the card adds over the surround and any overlapping card. */
  radiance: number;
  /** Corner radius as a fraction of the smaller half extent: 0 is a sharp rectangle, 1 a stadium. */
  roundness: number;
  /**
   * Width of the soft edge in degrees on the card's tangent plane, inside the outline; 0 is a hard edge. Measured at
   * the card centre's scale, so a feather far from the centre of a large card spans slightly fewer degrees of the sky.
   */
  featherDegrees: number;
  /**
   * Rotation of the card about its direction in degrees, counter-clockwise as seen from the subject looking at the
   * card; 0 keeps the card's height axis on the plane through its direction and +Y (−Z above the zenith, +Z below the
   * nadir, where that plane is undefined).
   */
  rollDegrees?: number;
}>;

/**
 * The radiance of an analytic environment away from its cards, graded by elevation with a smoothstep from the horizon
 * to the zenith above and to the nadir below.
 *
 * @public
 */
export type ViewerEnvironmentSurround = Readonly<{
  zenith: number;
  horizon: number;
  nadir: number;
}>;

/**
 * A studio environment described analytically, so every renderer evaluates the same radiance
 * ({@link evaluateViewerStudioRadiance}) instead of sharing a baked asset. Radiance is a scalar (grey).
 *
 * @public
 */
export type ViewerStudioEnvironment = Readonly<{
  /** `'view'` turns the environment with the camera, as the viewer's environments do. */
  space: 'view';
  surround: ViewerEnvironmentSurround;
  /** At most {@link viewerEnvironmentMaxCards} cards; they add over each other and the surround. */
  cards: readonly ViewerEnvironmentCard[];
}>;

/**
 * The most cards an analytic environment may hold.
 *
 * @public
 */
export const viewerEnvironmentMaxCards = 16;

/**
 * The viewer's render profile. Values are the production defaults; the viewer's settings may override some of them at
 * run time (for example the calibration route), captures never do.
 *
 * @public
 */
export const viewerRenderProfile = {
  /** Three r184 GTAO as the viewer runs it on its WebGPU and WebGL2 node backends. */
  ambientOcclusion: {
    /** Visibility exponent applied to the GTAO estimate. */
    intensity: 0.75,
    /**
     * Blend between full horizon rise (0) and three's step-index weight `2 / (j + 2)` (1). 0.5 is profile H2 of the AO
     * thickness run (Tau Brain `research/artifacts/viewer-visual-quality-blueprint/runs/2026-11-16-ao-thickness/report.md`,
     * § Halo target): with the smooth falloff it keeps a thin contact halo near Onshape's width.
     */
    distanceFalloff: 0.5,
    /**
     * Sampling radius, resolved by {@link resolveViewerAoWorldRadius}. `'model'` is a fraction of the model's size, so
     * the shading stays fixed to the geometry as the camera zooms, within a range of screen sizes that bounds its cost;
     * `'viewport'` is a fixed share of the viewport.
     */
    radius: 'model',
    /**
     * The `'model'` radius as a fraction of the model's bounding-sphere radius (half the diagonal of its axis-aligned
     * box). 0.04 matches the `'viewport'` radius at the default framing: the 22 viewer-parity fixtures span 0.038 to
     * 0.042 at their fitted cameras.
     */
    radiusModelFraction: 0.04,
    /**
     * Fraction of the CSS viewport diagonal used as the `'viewport'` radius, and the radius a capture takes when it
     * cannot know the model's size on screen (a fitted camera).
     */
    radiusViewportFraction: 0.01,
    /** Smallest radius on screen, in device pixels. */
    radiusMinimumDevicePixels: 4,
    /** Largest `'model'` radius on screen, as a fraction of the CSS viewport diagonal: four times the default. */
    radiusMaximumViewportFraction: 0.04,
    /**
     * Where a GTAO horizon sample stops counting, as a multiple of the world-space radius, by its 3D distance from the
     * pixel (XeGTAO's smooth falloff, replacing three's hard thickness slab, which cut flank shading off on a line).
     * Profile H2 of the AO thickness run (Tau Brain
     * `research/artifacts/viewer-visual-quality-blueprint/runs/2026-11-16-ao-thickness/report.md`, §§ Smooth falloff
     * and full resolution, Halo target).
     */
    falloffEndRatio: 22,
    /**
     * Fraction of the falloff end over which a sample's weight falls linearly from 1 to 0: weight 1 up to
     * `(1 - falloffRange) × falloffEndRatio` radii, 0 from `falloffEndRatio` radii. Profile H2 (same report).
     */
    falloffRange: 0.8,
    /** Denoise depth acceptance as a fraction of the world-space radius. */
    denoiseDepthTolerance: 0.1,
    /** GTAO samples per pixel. */
    samples: 16,
    /** AO estimate and denoise resolution as a fraction of the drawing buffer. */
    resolutionScale: 0.5,
  },
  /**
   * Emissive light sources (Tau Brain `research/viewer-emissive-scene-lighting.md`, C2 to C4). Emission is a surface
   * term in glTF, so a lit lamp only brightens its own faces; the viewer adds what a camera would see around it.
   */
  emission: {
    /**
     * A material is a light source when the peak channel of its emissive colour times its emissive strength reaches
     * this. The peak channel, not luminance, so saturated red and blue lamps count; dimmer emissive tints do not glow.
     */
    sourceThreshold: 0.6,
    /** Selective bloom of light sources only, added after the page background so the halo reaches over the page. */
    bloom: { strength: 0.8, radius: 0.4 },
    /**
     * Lights derived from light sources, so a lit lamp lights the rest of the model. One light per source material:
     * a point light of intensity `L·A/4` for a closed body, a hemispherical spot of `L·A` for a flat patch, where `L` is
     * the peak emissive radiance and `A` the world-space area. Neither casts shadows.
     */
    lights: {
      /** Presentation gain on `L·A`: the physical value is too faint to read beside the studio. */
      gain: 30,
      /** Most derived lights in a scene; the strongest are kept. */
      maxLights: 4,
      /**
       * Below this ratio of area-weighted normal length to area, a source is a closed body (point light); at or above
       * it, a flat patch (spot light facing its mean normal).
       */
      patchDirectionality: 0.35,
    },
  },
  /** Named presentations that override the studio for a purpose. */
  presentations: {
    /**
     * "Lights on": the studio dims so light from the model's own sources reads as real light. Absolute intensities
     * replacing `lighting.headlamp.intensity`, `lighting.environmentIntensity` and `lighting.ambientIntensity`.
     */
    lightsOn: {
      headlampIntensity: 0.35,
      environmentIntensity: 0.3,
      ambientIntensity: 0.03,
      /**
       * The light the derived emitter lights throw on the floor while ground shadows draw. Each light adds
       * `intensity × cos / d²` (a patch light only within its hemisphere); the floor adds
       * `strength × (1 − exp(−exposure × Σ))` (a weaker `strength` on the light scheme's pale floor, where a strong pool
       * would wash out the shadow), fading out from `0.25 ×` to `extent ×` the model's
       * diagonal from the footprint's centre, and as the view grazes the floor (`ground.grazingFade.light`).
       */
      floorPool: { exposure: 0.25, strength: { light: 0.12, dark: 0.35 }, extent: 1.2 },
    },
  },
  /** Final display transform. */
  toneMapping: 'neutral',
  /** Linear exposure applied before tone mapping. */
  exposure: 1,
  lighting: {
    /** Scene environment intensity. */
    environmentIntensity: 1,
    /** Flat ambient light intensity (Three.js units). */
    ambientIntensity: 0.1,
    /**
     * Camera-relative directional key. The light sits `rightOffset` and `upOffset` scene radii off the camera and aims
     * `targetDistance` radii ahead of it, skewed by the target offsets, so its view-space direction is fixed.
     */
    headlamp: {
      intensity: 1.5,
      rightOffset: 2,
      upOffset: 2,
      targetRightSkew: 0,
      targetUpSkew: 0,
      targetDistance: 2,
    },
    /**
     * The world-fixed key light: a soft light above the part, the only one that casts the part's shadows onto itself.
     * While it shines it replaces the headlamp, the environment drops to `environment` of its level, and `intensity` gives
     * an upward face back what that takes: open surfaces keep their exposure and a full shadow keeps about half of it,
     * before ambient occlusion. It needs the shadow bake, so it shines only while shadows are on and never on a software
     * rasterizer, where the studio stays at its full level. Tau Brain
     * `research/viewer-board-self-shadow-visibility-audit.md`.
     */
    key: {
      /** Where the light stands, in degrees about up from the floor's first axis: to the left of the default view. */
      azimuthDegrees: 190,
      elevationDegrees: 50,
      /** The light's half angle, which sets how fast penumbrae widen with height. */
      coneDegrees: 10,
      /** Directional intensity (Three.js units). */
      intensity: 5.8,
      /** The environment's share of its own level while the key shines. */
      environment: 0.55,
      /** Light samples, one atlas tile each, `tile` texels square, read `1 + taps` times each. */
      samples: 12,
      tile: { full: 1024, coarse: 512 },
      taps: { full: 4, coarse: 2 },
      /** A surface shades what lies between `bias` and `bias + soft` texels under it, ramping from none to all. */
      bias: 0.5,
      soft: 1,
      /** How far a vertical face reads off its own surface, in texels; an upward face reads where it is. */
      wallOffset: 1,
      /** The penumbra filter's radius, in spacings between neighbouring samples. */
      filter: 1,
    },
    /** Environment cubemap resolution in pixels, by device class. */
    environmentResolution: {
      default: 512,
      coarsePointer: 256,
      softwareRasterizer: 64,
    },
    /**
     * The reflection environment, the softbox studio, which every capture reproduces card for card: a graded surround
     * and seven feathered cards (key, left strip, right fill, top, two rims and a floor bounce) with no geometry, so
     * reflections show deliberate highlights and never a room's furniture. Tuned in the viewer lab (Tau Brain
     * `research/viewer-emissive-scene-lighting.md`, Finding R4 and C1): the key sits 35° right and 35° up so flat faces
     * near the view axis reflect the surround rather than the key.
     *
     * The surround is dark overhead (Tau Brain `research/tscircuit-pcb-render-audit.md`, D3, D8 and W3). Upward faces
     * seen from 25° to 45° above reflect the sky 50° to 90° up, so a bright zenith turned rough metal tops into flat
     * white plaster, indistinguishable from white plastic. Against the darker sky the cards read as the metal's
     * highlights, and side faces, which reflect the horizon, stay lighter than tops. The key is raised from 30 to 40 to
     * give back part of the diffuse light the zenith carried, without a reflection a flat board can see.
     *
     * The bounce sits straight below the subject, 38° across and 56° along the view axis, so it reaches no higher than
     * 62° below the view axis. A board seen from 35° to 55° below mirrors it and its underside is lit, which the nadir
     * alone left nearly black; polished curved metal seen from above mirrors nothing lower than about 60° below the
     * view axis at its silhouette, so it does not show the bounce and its lower half does not wash pale (Tau Brain
     * `research/artifacts/tscircuit-pcb-render-audit/runs/2026-12-16-progress/report.md`, § 1). The surround's horizon
     * and nadir stay at or below their former values for the same reason. No direction a flat board can mirror (the
     * plane through the view axis and view up) is brighter than before, so the board mask's glare (Tau Brain
     * `research/tscircuit-board-appearance-investigation.md`) does not return.
     */
    softbox: {
      space: 'view',
      surround: { zenith: 0.25, horizon: 0.45, nadir: 0.12 },
      cards: [
        { direction: [0.47, 0.574, 0.671], size: [20, 24], radiance: 40, roundness: 0.2, featherDegrees: 1.5 },
        { direction: [-0.824, 0.309, 0.476], size: [4, 40], radiance: 24, roundness: 1, featherDegrees: 1 },
        { direction: [0.925, 0.342, -0.163], size: [20, 30], radiance: 6, roundness: 0.2, featherDegrees: 2 },
        { direction: [0, 0.966, 0.259], size: [40, 30], radiance: 2.5, roundness: 0.2, featherDegrees: 4 },
        { direction: [-0.47, 0.342, -0.814], size: [3, 36], radiance: 10, roundness: 1, featherDegrees: 1 },
        { direction: [0.47, 0.342, -0.814], size: [3, 36], radiance: 10, roundness: 1, featherDegrees: 1 },
        { direction: [0, -1, 0], size: [38, 56], radiance: 2.85, roundness: 0.3, featherDegrees: 6 },
      ],
    } satisfies ViewerStudioEnvironment,
  },
  edges: {
    /** Characteristic-edge stroke width in CSS pixels. */
    lineWidthCssPixels: 1,
    /**
     * Characteristic-edge stroke width on a thumbnail card, in CSS pixels at the size the card is shown: the reviewed
     * card line weight (2 px on a 512 px card). Heavier than the viewer's own, so edges survive the downscale.
     */
    cardLineWidthCssPixels: 2,
  },
  /**
   * The backdrop the viewer draws behind the scene: a vertical screen-space gradient per colour scheme, top (`0`) to
   * bottom (`1`), in display sRGB, dithered by `ditherAmplitude` (in 8-bit steps) against banding. Drawn into the opaque
   * frame by the post-processing composition, so glass refracts it and captures show it. Tau Brain
   * `research/viewer-ground-shadow-blueprint.md` (Finding 5; dark ruling O6, "stage").
   */
  backdrop: {
    ditherAmplitude: 1,
    light: {
      stops: [
        { color: 0xfc_fc_fd, position: 0 },
        { color: 0xee_f0_f2, position: 1 },
      ],
    },
    dark: {
      stops: [
        { color: 0x19_19_1c, position: 0 },
        { color: 0x1d_1e_21, position: 0.3 },
        { color: 0x2b_2c_31, position: 0.78 },
        { color: 0x2f_30_35, position: 1 },
      ],
    },
  },
  /**
   * The soft ground shadow under the part: an overhead area light baked once per geometry into a floor texture (one
   * instanced draw of sheared projections, then a separable blur), a contact seam, and in the dark scheme a soft floor
   * light. Lengths are fractions of the part's bounding-box diagonal `D` or its footprint half-diagonal `F`; angles are in
   * degrees. Tau Brain `research/viewer-ground-shadow-blueprint.md` (algorithm specification; golden values in its
   * `data/golden.json`).
   */
  ground: {
    /** Where the floor is: at the world origin when the part rests on it or floats less than `floatTolerance × D` above. */
    floor: { groundedTolerance: 0.002, floatTolerance: 0.5 },
    /** The light cone: `atan(footprintFactor × F / height)`, between `minDegrees` and `maxDegrees`. */
    cone: { footprintFactor: 0.9, minDegrees: 12, maxDegrees: 32 },
    /** Light samples per bake: Fibonacci spiral over the cone, starting at `phase` radians. */
    samples: { full: 64, coarse: 48, phase: 0.37, goldenAngle: 2.39996 },
    /** A sample's fragments this far below the floor (× D) are discarded; coplanar faces cast fully ("seat"). */
    cutBelowFloor: 1e-4,
    area: {
      /** Bake texture size in texels. */
      resolution: 512,
      /** Quad half side: `F + height × tan(cone) + margin × F`, at most `maxHalf × F`. */
      margin: 0.3,
      maxHalf: 6,
      /** Blur step per tap, as a fraction of the quad side: `clamp(blurFactor × height × tan(cone) / sqrt(n) / side)`. */
      blurFactor: 0.6,
      blurMin: 0.003,
      blurMax: 0.012,
      /** Opacity falls with lift above the floor: `max(liftFloor, 1 / (1 + liftFactor × lift / F))`. */
      liftFactor: 1.5,
      liftFloor: 0.25,
    },
    contact: {
      /** Depth texture size in texels per tier. */
      resolution: { full: 512, coarse: 256 },
      /** Quad side as a multiple of F. */
      side: 3.6,
      /** The camera starts this far (× D) below the floor and sees `range × D` above it. */
      nearOffset: 0.004,
      range: 0.064,
      /** Blur extent as a fraction of the quad side, per tier. */
      blur: { full: 0.012, coarse: 0.015 },
      /** The seam fades out over a lift of `fadeLift × D`. */
      fadeLift: 0.06,
    },
    /** The 9-tap Gaussian kernel, centre last. */
    kernel: [0.051, 0.0918, 0.12245, 0.1531, 0.1633],
    /** Quads fade out from `edgeFade` of their half side to the edge, so the bake never shows a hard clip. */
    edgeFade: 0.85,
    /** The floor fades out between `+elevationFade` and `-elevationFade` degrees of camera elevation above it. */
    elevationFade: 4,
    /**
     * Each floor fragment fades in between these sines of the angle at which the eye sees it, so the far floor at a
     * grazing angle never shows a hard horizon: `shadow` for the area shadow and the seam, `light` for the wider floor
     * light.
     */
    grazingFade: { shadow: [0.03, 0.2], light: [0.08, 0.5] },
    /**
     * Ground occlusion on the part ("gao"): surfaces darken near the floor, `1 - strength × exp(-h / (falloff × D))`,
     * scaled by `mix(upward, 1, downward-facing)` and applied to indirect light.
     */
    occlusion: { strength: 0.3, falloff: 0.05, upward: 0.45 },
    colorSchemes: {
      light: { color: 0x1b_22_30, areaOpacity: 0.5, areaGamma: 1, contactOpacity: 0.55, floorLight: undefined },
      dark: {
        color: 0x00_00_00,
        areaOpacity: 0.9,
        areaGamma: 0.75,
        contactOpacity: 0.95,
        /**
         * A soft light on the floor around the footprint: `opacity × exp(-(d / sigma)²)`, d the distance outside the
         * footprint's rounded rectangle, `sigma = falloff × max(F, minFalloff × D)`, drawn out to `extent × sigma`.
         */
        floorLight: { color: 0xe6_ea_f5, opacity: 0.12, falloff: 1.8, minFalloff: 0.3, extent: 3.3 },
      },
    },
  },
  /** Per-scheme factors. Dark mode raises the ambient floor while preserving the key and reflections. */
  colorSchemes: {
    light: {
      /** Overall multiplier on every light. */
      lightIntensityScale: 1,
      /** Multiplier on the ambient floor. */
      ambientBoost: 1,
      /** Characteristic-edge tint, sRGB hex: black reads over matcap-lit surfaces on light backgrounds. */
      edgeColor: 0x00_00_00,
    },
    dark: {
      lightIntensityScale: 1,
      ambientBoost: 1.15,
      /** Neutral grey `oklch(0.62 0 0deg)`: readable on dimmed faces, below near-white glare against `#171717`. */
      edgeColor: 0x86_86_86,
    },
  },
} as const;

/**
 * The viewer's render profile as a type, for code that reads a profile it is given rather than the module's.
 *
 * @public
 */
export type ViewerRenderProfile = typeof viewerRenderProfile;

/**
 * Resolve a screen-space AO sampling radius in CSS pixels: a fixed radius, or for `'viewport'` the configured fraction
 * of the viewport diagonal with a minimum of a few device pixels.
 *
 * @param radius - A CSS-pixel radius or `'viewport'`.
 * @param viewport - The viewport size in CSS pixels and its device pixel ratio.
 * @param ambientOcclusion - The profile's AO section; the viewer's by default.
 * @returns The radius in CSS pixels.
 * @public
 */
export const resolveViewerAoRadiusCssPixels = (
  radius: number | 'viewport',
  viewport: { readonly width: number; readonly height: number; readonly dpr: number },
  ambientOcclusion: Pick<
    ViewerRenderProfile['ambientOcclusion'],
    'radiusViewportFraction' | 'radiusMinimumDevicePixels'
  > = viewerRenderProfile.ambientOcclusion,
): number => {
  const { radiusViewportFraction, radiusMinimumDevicePixels } = ambientOcclusion;
  // Onshape's half-size AO target uses max(1% of its diagonal, 2 texels).
  // Converting back to full-resolution CSS pixels gives this four-device-pixel floor.
  return radius === 'viewport'
    ? Math.max(
        Math.hypot(viewport.width, viewport.height) * radiusViewportFraction,
        radiusMinimumDevicePixels / viewport.dpr,
      )
    : radius;
};

/**
 * Where an AO radius is resolved: the model's size, the world length one CSS pixel spans at the camera target, and the
 * viewport. Every renderer resolves the same frame, so they agree on the world radius.
 *
 * @public
 */
export type ViewerAoRadiusFrame = Readonly<{
  /** The model's bounding-sphere radius in world units: half the diagonal of its axis-aligned box. */
  modelRadius: number;
  /**
   * World units per CSS pixel at the camera target: `2 tan(fov / 2) d / (zoom h)` for a perspective camera at distance
   * `d` from its target, `span / (zoom h)` for an orthographic one, `h` the viewport height in CSS pixels.
   */
  worldPerCssPixel: number;
  /** The viewport size in CSS pixels and its device pixel ratio. */
  viewport: Readonly<{ width: number; height: number; dpr: number }>;
}>;

/**
 * Resolve the viewer's AO sampling radius in world units. A `'model'` radius is `radiusModelFraction` of the model's
 * bounding-sphere radius, fixed to the geometry, held on screen between `radiusMinimumDevicePixels` and
 * `radiusMaximumViewportFraction` of the viewport diagonal; a `'viewport'` or CSS-pixel radius is a fixed screen size,
 * converted at the camera target.
 *
 * @param radius - `'model'`, `'viewport'` or a CSS-pixel radius.
 * @param frame - The model's size, the world length of a CSS pixel at the target, and the viewport.
 * @param ambientOcclusion - The profile's AO section; the viewer's by default.
 * @returns The radius in world units.
 * @public
 *
 * @example <caption>A model of radius 1 m filling a 768×576 viewport</caption>
 * ```typescript
 * import { resolveViewerAoWorldRadius } from '@taucad/types/constants/viewer-render-profile';
 *
 * resolveViewerAoWorldRadius('model', {
 *   modelRadius: 1,
 *   worldPerCssPixel: 0.004,
 *   viewport: { width: 768, height: 576, dpr: 1 },
 * });
 * // 0.04: 10 CSS pixels, inside [4, 38.4]
 * ```
 */
export const resolveViewerAoWorldRadius = (
  radius: number | 'viewport' | 'model',
  { modelRadius, worldPerCssPixel, viewport }: ViewerAoRadiusFrame,
  ambientOcclusion: Pick<
    ViewerRenderProfile['ambientOcclusion'],
    'radiusModelFraction' | 'radiusViewportFraction' | 'radiusMinimumDevicePixels' | 'radiusMaximumViewportFraction'
  > = viewerRenderProfile.ambientOcclusion,
): number => {
  if (radius !== 'model') {
    return resolveViewerAoRadiusCssPixels(radius, viewport, ambientOcclusion) * worldPerCssPixel;
  }
  const smallest = (ambientOcclusion.radiusMinimumDevicePixels / viewport.dpr) * worldPerCssPixel;
  const largest =
    Math.hypot(viewport.width, viewport.height) * ambientOcclusion.radiusMaximumViewportFraction * worldPerCssPixel;
  return Math.max(smallest, Math.min(largest, ambientOcclusion.radiusModelFraction * modelRadius));
};

const smoothstep01 = (t: number): number => t * t * (3 - 2 * t);
const clamp01 = (value: number): number => Math.min(1, Math.max(0, value));
const degreesToRadians = Math.PI / 180;

/** A card's frame, resolved once per environment. */
type ResolvedEnvironmentCard = Readonly<{
  centre: readonly [number, number, number];
  right: readonly [number, number, number];
  up: readonly [number, number, number];
  halfWidth: number;
  halfHeight: number;
  corner: number;
  feather: number;
  radiance: number;
  /** Cosine of the angle from the centre beyond which the card contributes nothing. */
  cosineReach: number;
}>;

const normalize3 = (v: readonly [number, number, number]): [number, number, number] => {
  const length = Math.hypot(v[0], v[1], v[2]);
  return [v[0] / length, v[1] / length, v[2] / length];
};

const cross3 = (
  a: readonly [number, number, number],
  b: readonly [number, number, number],
): [number, number, number] => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/** Card sizes outside this range are rejected, in degrees. */
const cardSizeRange = [0.1, 170] as const;

/**
 * Resolve an environment's cards to their planar frames. Up is +Y projected onto the card plane (−Z for a card at the
 * zenith, +Z at the nadir), right is `up × centre`, then both turn by the card's roll.
 *
 * @param environment - The analytic environment.
 * @returns One resolved frame per card, in order.
 * @throws RangeError when the environment has too many cards, a card's direction is zero or its size is out of range.
 * @public
 */
export const resolveViewerEnvironmentCards = (
  environment: ViewerStudioEnvironment,
): readonly ResolvedEnvironmentCard[] => {
  if (environment.cards.length > viewerEnvironmentMaxCards) {
    throw new RangeError(`An environment holds at most ${viewerEnvironmentMaxCards} cards.`);
  }
  return environment.cards.map((card) => {
    const length = Math.hypot(card.direction[0], card.direction[1], card.direction[2]);
    if (length === 0) {
      throw new RangeError('An environment card needs a non-zero direction.');
    }
    if (card.size.some((degrees) => degrees < cardSizeRange[0] || degrees > cardSizeRange[1])) {
      throw new RangeError(
        `An environment card's size must lie in [${cardSizeRange[0]}, ${cardSizeRange[1]}] degrees.`,
      );
    }
    const centre: [number, number, number] = [
      card.direction[0] / length,
      card.direction[1] / length,
      card.direction[2] / length,
    ];
    const projectedUp: [number, number, number] = [
      -centre[1] * centre[0],
      1 - centre[1] * centre[1],
      -centre[1] * centre[2],
    ];
    const baseUp =
      Math.hypot(...projectedUp) < 1e-6 ? ([0, 0, centre[1] > 0 ? -1 : 1] as const) : normalize3(projectedUp);
    const baseRight = cross3(baseUp, centre);
    // Counter-clockwise as seen from the subject, who looks along +centre: a positive turn about −centre.
    const roll = (card.rollDegrees ?? 0) * degreesToRadians;
    const cosine = Math.cos(roll);
    const sine = Math.sin(roll);
    const axis: [number, number, number] = [-centre[0], -centre[1], -centre[2]];
    const turn = (v: readonly [number, number, number]): [number, number, number] => {
      const w = cross3(axis, v);
      return [v[0] * cosine + w[0] * sine, v[1] * cosine + w[1] * sine, v[2] * cosine + w[2] * sine];
    };
    const halfWidth = Math.tan((card.size[0] / 2) * degreesToRadians);
    const halfHeight = Math.tan((card.size[1] / 2) * degreesToRadians);
    return {
      centre,
      right: turn(baseRight),
      up: turn(baseUp),
      halfWidth,
      halfHeight,
      corner: card.roundness * Math.min(halfWidth, halfHeight),
      feather: card.featherDegrees * degreesToRadians,
      radiance: card.radiance,
      cosineReach: Math.cos(Math.atan(Math.hypot(halfWidth, halfHeight))),
    };
  });
};

/**
 * Linear radiance of an analytic studio environment in one direction: the graded surround plus every card whose
 * rounded-rectangle outline contains the direction's projection onto the card plane, faded over its feather. Cards
 * add over each other and the surround. Every
 * renderer that draws the environment evaluates this function, so they agree by construction.
 *
 * @param environment - The analytic environment.
 * @param direction - A unit direction in the environment's frame (+Y up).
 * @param cards - The environment's resolved cards, from {@link resolveViewerEnvironmentCards}; pass them when
 *   evaluating many directions.
 * @returns Linear radiance.
 * @public
 *
 * @example <caption>Radiance straight up</caption>
 * ```typescript
 * import { evaluateViewerStudioRadiance, viewerRenderProfile } from '@taucad/types/constants/viewer-render-profile';
 *
 * evaluateViewerStudioRadiance(viewerRenderProfile.lighting.softbox, [0, 1, 0]);
 * ```
 */
export const evaluateViewerStudioRadiance = (
  environment: ViewerStudioEnvironment,
  direction: readonly [x: number, y: number, z: number],
  cards: readonly ResolvedEnvironmentCard[] = resolveViewerEnvironmentCards(environment),
): number => {
  const { zenith, horizon, nadir } = environment.surround;
  const [x, y, z] = direction;
  let radiance =
    y >= 0 ? horizon + (zenith - horizon) * smoothstep01(y) : horizon + (nadir - horizon) * smoothstep01(-y);
  for (const card of cards) {
    const facing = x * card.centre[0] + y * card.centre[1] + z * card.centre[2];
    if (facing < card.cosineReach) {
      continue;
    }
    // Gnomonic projection onto the card's tangent plane, relative to its centre.
    const px = x / facing - card.centre[0];
    const py = y / facing - card.centre[1];
    const pz = z / facing - card.centre[2];
    const u = Math.abs(px * card.right[0] + py * card.right[1] + pz * card.right[2]) - card.halfWidth + card.corner;
    const v = Math.abs(px * card.up[0] + py * card.up[1] + pz * card.up[2]) - card.halfHeight + card.corner;
    const distance = Math.hypot(Math.max(u, 0), Math.max(v, 0)) + Math.min(Math.max(u, v), 0) - card.corner;
    const coverage =
      card.feather > 0 ? 1 - smoothstep01(clamp01((distance + card.feather) / card.feather)) : distance <= 0 ? 1 : 0;
    radiance += card.radiance * coverage;
  }
  return radiance;
};
