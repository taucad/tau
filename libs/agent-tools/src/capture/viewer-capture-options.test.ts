import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import { viewerRenderProfile } from '@taucad/types/constants/viewer-render-profile';
import type { ViewerEnvironmentCard, ViewerRenderProfile } from '@taucad/types/constants/viewer-render-profile';

import {
  buildViewerCaptureImageOptions,
  resolveViewerCapturePixelRatio,
  viewerCaptureReferenceViewport,
} from '#capture/viewer-capture-options.js';
import type { ViewerCaptureAoFrame } from '#capture/viewer-capture-options.js';

/** A model of radius 1 seen from `distance`: framed (2), far enough for the AO floor (400), close enough for its cap. */
const aoFrameAt = (distance: number): ViewerCaptureAoFrame => ({
  modelRadius: 1,
  camera: {
    position: [0, -distance, 0],
    target: [0, 0, 0],
    projection: { kind: 'perspective', verticalFieldOfView: 45, zoom: 1 },
  },
});

/** The profile's softbox studio as nanoraster's analytic environment, card for card, at an intensity. */
const softboxEnvironment = (intensity: number): unknown => {
  const { surround, cards, space } = viewerRenderProfile.lighting.softbox;
  return {
    surround: { zenith: surround.zenith, horizon: surround.horizon, nadir: surround.nadir },
    cards: cards.map((card: ViewerEnvironmentCard) => ({
      direction: [...card.direction],
      size: [...card.size],
      radiance: card.radiance,
      roundness: card.roundness,
      featherDegrees: card.featherDegrees,
      rollDegrees: card.rollDegrees ?? 0,
    })),
    intensity,
    space,
  };
};

describe('buildViewerCaptureImageOptions', () => {
  it('should reproduce the dark-scheme viewer at the 768×576 reference frame', () => {
    expect(buildViewerCaptureImageOptions({ width: 768, height: 576, colorScheme: 'dark' })).toStrictEqual({
      lineWidth: 1,
      lineColor: '#868686',
      ao: {
        radiusPixels: 960 * 0.01,
        intensity: 0.75,
        distanceFalloff: 0.5,
        falloffEndRatio: 22,
        falloffRange: 0.8,
        denoiseDepthTolerance: 0.1,
        samples: 16,
        resolutionScale: 0.5,
      },
      toneMapping: 'neutral',
      lighting: {
        // `defaultHeadlampConfig`: 1.5, two radii right and up of the camera, aimed two radii ahead.
        headlamp: { intensity: 1.5, rightOffset: 2, upOffset: 2 },
        lights: [],
        // Three.js ambient 0.1 with the dark boost 1.15, over π for nanoraster's direct diffuse multiplier.
        ambient: (0.1 * 1 * 1.15) / Math.PI,
        // The viewer's softbox studio at intensity 1, card for card.
        environment: softboxEnvironment(1),
        space: 'view',
        exposure: 1,
      },
      emitters: { threshold: 0.6, lights: { gain: 30, maxLights: 4, patchDirectionality: 0.35 } },
      bloom: { strength: 0.8, radius: 0.4 },
      // The Shadows setting is on by default: the dark scheme's ground, without the "lights on" pool.
      ground: {
        color: '#000000',
        shadow: { opacity: 0.9, gamma: 0.75 },
        contact: { opacity: 0.95 },
        light: { color: '#e6eaf5', opacity: 0.12, falloff: 1.8, minFalloff: 0.3, extent: 3.3 },
        occlusion: { strength: 0.3, falloff: 0.05, upward: 0.45 },
        pool: false,
        grounded: 0.002,
        floating: 0.5,
        horizonFade: 4,
      },
      background: {
        kind: 'linear',
        angle: 180,
        stops: [
          { offset: 0, color: '#19191c' },
          { offset: 0.3, color: '#1d1e21' },
          { offset: 0.78, color: '#2b2c31' },
          { offset: 1, color: '#2f3035' },
        ],
      },
    });
  });

  it("should draw the light scheme's tinted shadow and pale backdrop without a floor light", () => {
    const light = buildViewerCaptureImageOptions({ width: 768, height: 576, colorScheme: 'light' });
    expect(light.ground).toStrictEqual({
      color: '#1b2230',
      shadow: { opacity: 0.5, gamma: 1 },
      contact: { opacity: 0.55 },
      light: false,
      occlusion: { strength: 0.3, falloff: 0.05, upward: 0.45 },
      pool: false,
      grounded: 0.002,
      floating: 0.5,
      horizonFade: 4,
    });
    expect(light.background).toStrictEqual({
      kind: 'linear',
      angle: 180,
      stops: [
        { offset: 0, color: '#fcfcfd' },
        { offset: 1, color: '#eef0f2' },
      ],
    });
  });

  it('should draw no ground with the Shadows setting off and no background for a transparent card', () => {
    const plain = buildViewerCaptureImageOptions({
      width: 768,
      height: 576,
      colorScheme: 'dark',
      shadows: false,
      backdrop: false,
    });
    expect(plain.ground).toBe(false);
    expect(plain).not.toHaveProperty('background');
  });

  it('should dim the studio and pool the derived lights on the floor under "lights on"', () => {
    const { lightsOn } = viewerRenderProfile.presentations;
    for (const colorScheme of ['light', 'dark'] as const) {
      const scheme = viewerRenderProfile.colorSchemes[colorScheme];
      const lit = buildViewerCaptureImageOptions({ width: 768, height: 576, colorScheme, lightsOn: true });
      expect(lit.lighting.headlamp.intensity).toBe(lightsOn.headlampIntensity * scheme.lightIntensityScale);
      expect(lit.lighting.environment).toStrictEqual(
        softboxEnvironment(lightsOn.environmentIntensity * scheme.lightIntensityScale),
      );
      expect(lit.lighting.ambient).toBe(
        (lightsOn.ambientIntensity * scheme.lightIntensityScale * scheme.ambientBoost) / Math.PI,
      );
      expect(lit.ground && lit.ground.pool).toStrictEqual({
        exposure: 0.25,
        strength: colorScheme === 'light' ? 0.12 : 0.35,
        extent: 1.2,
      });
      // The viewer derives lights from light sources in every presentation, so captures always send them.
      expect(lit.emitters).toStrictEqual(
        buildViewerCaptureImageOptions({ width: 768, height: 576, colorScheme }).emitters,
      );
      // The pool belongs to the ground: no Shadows, no pool.
      expect(
        buildViewerCaptureImageOptions({ width: 768, height: 576, colorScheme, lightsOn: true, shadows: false }).ground,
      ).toBe(false);
    }
  });

  it('should send the softbox studio card for card', () => {
    const { environment } = buildViewerCaptureImageOptions({ width: 768, height: 576, colorScheme: 'dark' }).lighting;
    const { softbox } = viewerRenderProfile.lighting;
    expect(environment).toStrictEqual({
      surround: softbox.surround,
      cards: softbox.cards.map((card) => ({ rollDegrees: 0, ...card })),
      intensity: viewerRenderProfile.lighting.environmentIntensity,
      space: 'view',
    });
  });

  it('should scale edges and the AO radius with the capture as a denser display would', () => {
    const thumbnail = buildViewerCaptureImageOptions({ width: 1536, height: 1152, colorScheme: 'dark' });
    expect(thumbnail.lineWidth).toBe(2);
    expect(thumbnail.ao.radiusPixels).toBeCloseTo(19.2, 12);
  });

  it('should draw card edges at the card line weight for the width the card is shown at', () => {
    const card = buildViewerCaptureImageOptions({ width: 1536, height: 1152, colorScheme: 'dark', displayWidth: 512 });
    const featured = buildViewerCaptureImageOptions({
      width: 1536,
      height: 1152,
      colorScheme: 'dark',
      displayWidth: 1024,
    });
    const viewer = buildViewerCaptureImageOptions({ width: 1536, height: 1152, colorScheme: 'dark' });

    expect(card.lineWidth).toBe(6);
    expect(featured.lineWidth).toBe(3);
    expect({ ...card, lineWidth: viewer.lineWidth }).toStrictEqual(viewer);
  });

  it('should keep the AO radius at four output pixels or more on a small capture', () => {
    expect(buildViewerCaptureImageOptions({ width: 192, height: 144, colorScheme: 'dark' }).ao.radiusPixels).toBe(4);
  });

  it('should send the model-relative AO radius in output pixels at the camera target of a fixed camera', () => {
    // A model of radius 1 at distance 2 through a 45° camera: one output pixel spans 2 tan(22.5°) 2 / 576 at the
    // target, and the radius is 4% of the model, 0.04 world units.
    const worldPerPixel = (2 * Math.tan(Math.PI / 8) * 2) / 576;
    const framed = buildViewerCaptureImageOptions({
      width: 768,
      height: 576,
      colorScheme: 'dark',
      aoFrame: aoFrameAt(2),
    });
    expect(framed.ao.radiusPixels).toBeCloseTo(0.04 / worldPerPixel, 9);
  });

  it('should hold the model-relative AO radius on screen between its floor and its cap', () => {
    const radiusAt = (distance: number, width = 768, height = 576): number =>
      buildViewerCaptureImageOptions({ width, height, colorScheme: 'dark', aoFrame: aoFrameAt(distance) }).ao
        .radiusPixels;
    expect(radiusAt(400)).toBeCloseTo(4, 9);
    expect(radiusAt(0.05)).toBeCloseTo(960 * 0.04, 9);
    expect(radiusAt(0.05, 1536, 1152)).toBeCloseTo(1920 * 0.04, 9);
  });

  it('should take the viewport radius for a camera nanoraster frames itself', () => {
    expect(buildViewerCaptureImageOptions({ width: 768, height: 576, colorScheme: 'dark' }).ao.radiusPixels).toBe(9.6);
  });

  it('should draw black edges and no ambient boost in the light scheme', () => {
    const light = buildViewerCaptureImageOptions({ width: 768, height: 576, colorScheme: 'light' });
    expect(light.lineColor).toBe('#000000');
    expect(light.lighting.ambient).toBe(0.1 / Math.PI);
  });

  it('should send the viewer environment intensity and headlamp of each scheme explicitly', () => {
    for (const colorScheme of ['light', 'dark'] as const) {
      const { lighting } = buildViewerCaptureImageOptions({ width: 768, height: 576, colorScheme });
      const scale = viewerRenderProfile.colorSchemes[colorScheme].lightIntensityScale;
      expect(lighting.environment).toStrictEqual(
        softboxEnvironment(viewerRenderProfile.lighting.environmentIntensity * scale),
      );
      expect(lighting.headlamp.intensity).toBe(viewerRenderProfile.lighting.headlamp.intensity * scale);
    }
  });

  it("should keep the headlamp's view direction when mapping it onto nanoraster's two-radius aim", () => {
    const { headlamp } = viewerRenderProfile.lighting;
    const { lighting } = buildViewerCaptureImageOptions({ width: 768, height: 576, colorScheme: 'dark' });
    const viewer = [
      headlamp.rightOffset + headlamp.targetRightSkew,
      headlamp.upOffset + headlamp.targetUpSkew,
      headlamp.targetDistance,
    ];
    const nanoraster = [lighting.headlamp.rightOffset, lighting.headlamp.upOffset, 2];
    const unit = (vector: readonly number[]) => vector.map((axis) => axis / Math.hypot(...vector));
    expect(unit(nanoraster)).toStrictEqual(unit(viewer));
  });

  it('should return fresh objects so a caller can serialize or edit its options', () => {
    const first = buildViewerCaptureImageOptions({ width: 768, height: 576, colorScheme: 'dark' });
    const second = buildViewerCaptureImageOptions({ width: 768, height: 576, colorScheme: 'dark' });
    expect(first.lighting.lights).not.toBe(second.lighting.lights);
    expect(first.lighting.headlamp).not.toBe(second.lighting.headlamp);
    expect(first.lighting.environment).not.toBe(second.lighting.environment);
  });
});

/** A profile value the capture does not read, why, and the value nanoraster fixes in its place when it fixes one. */
type ViewerOnlyLeaf = Readonly<{ reason: string; nanoraster?: unknown }>;

const coarseTier = 'the viewer’s coarse render tier; nanoraster renders the full tier';
const groundPort =
  'a ground algorithm constant nanoraster’s port fixes (ground.rs, ground_bake.rs, scene_output.wgsl, golden fixture)';

const selfShadowGap =
  'the viewer’s overhead self-shadow on the model; nanoraster has no counterpart yet, so captures show the model unshadowed';

/**
 * Every profile value no capture reads. A value nanoraster fixes rather than takes as an option names that value, and
 * the test holds the two equal, so a profile change that nanoraster would not follow fails here.
 */
const viewerOnlyLeaves: Readonly<Record<string, ViewerOnlyLeaf>> = {
  'lighting.environmentResolution.default': {
    reason: 'the viewer’s cubemap size per device class; nanoraster prefilters its environment at a fixed size',
  },
  'lighting.environmentResolution.coarsePointer': { reason: 'the viewer’s cubemap size on a coarse-pointer device' },
  'lighting.environmentResolution.softwareRasterizer': { reason: 'the viewer’s cubemap size on a software GPU' },
  'backdrop.ditherAmplitude': {
    reason: 'nanoraster dithers every gradient by one fixed 8-bit step, (noise − ½) / 255',
    nanoraster: 1,
  },
  'ground.cone.footprintFactor': { reason: groundPort, nanoraster: 0.9 },
  'ground.cone.minDegrees': { reason: groundPort, nanoraster: 12 },
  'ground.cone.maxDegrees': { reason: groundPort, nanoraster: 32 },
  'ground.samples.full': { reason: groundPort, nanoraster: 64 },
  'ground.samples.coarse': { reason: coarseTier },
  'ground.samples.phase': { reason: groundPort, nanoraster: 0.37 },
  'ground.samples.goldenAngle': { reason: groundPort, nanoraster: 2.39996 },
  'ground.cutBelowFloor': { reason: groundPort, nanoraster: 1e-4 },
  'ground.area.resolution': { reason: groundPort, nanoraster: 512 },
  'ground.area.margin': { reason: groundPort, nanoraster: 0.3 },
  'ground.area.maxHalf': { reason: groundPort, nanoraster: 6 },
  'ground.area.blurFactor': { reason: groundPort, nanoraster: 0.6 },
  'ground.area.blurMin': { reason: groundPort, nanoraster: 0.003 },
  'ground.area.blurMax': { reason: groundPort, nanoraster: 0.012 },
  'ground.area.liftFactor': { reason: groundPort, nanoraster: 1.5 },
  'ground.area.liftFloor': { reason: groundPort, nanoraster: 0.25 },
  'ground.contact.resolution.full': { reason: groundPort, nanoraster: 512 },
  'ground.contact.resolution.coarse': { reason: coarseTier },
  'ground.contact.side': { reason: groundPort, nanoraster: 3.6 },
  'ground.contact.nearOffset': { reason: groundPort, nanoraster: 0.004 },
  'ground.contact.range': { reason: groundPort, nanoraster: 0.064 },
  'ground.contact.blur.full': { reason: groundPort, nanoraster: 0.012 },
  'ground.contact.blur.coarse': { reason: coarseTier },
  'ground.contact.fadeLift': { reason: groundPort, nanoraster: 0.06 },
  'ground.kernel.0': { reason: groundPort, nanoraster: 0.051 },
  'ground.kernel.1': { reason: groundPort, nanoraster: 0.0918 },
  'ground.kernel.2': { reason: groundPort, nanoraster: 0.12245 },
  'ground.kernel.3': { reason: groundPort, nanoraster: 0.1531 },
  'ground.kernel.4': { reason: groundPort, nanoraster: 0.1633 },
  'ground.edgeFade': { reason: groundPort, nanoraster: 0.85 },
  'ground.grazingFade.shadow.0': { reason: groundPort, nanoraster: 0.03 },
  'ground.grazingFade.shadow.1': { reason: groundPort, nanoraster: 0.2 },
  'ground.grazingFade.light.0': { reason: groundPort, nanoraster: 0.08 },
  'ground.grazingFade.light.1': { reason: groundPort, nanoraster: 0.5 },
  'ground.selfShadow.samples': { reason: selfShadowGap },
  'ground.selfShadow.tile.full': { reason: selfShadowGap },
  'ground.selfShadow.tile.coarse': { reason: selfShadowGap },
  'ground.selfShadow.bias': { reason: selfShadowGap },
  'ground.selfShadow.soft': { reason: selfShadowGap },
  'ground.selfShadow.normalOffset': { reason: selfShadowGap },
  'ground.selfShadow.wallOffset': { reason: selfShadowGap },
  'ground.selfShadow.filter': { reason: selfShadowGap },
  'ground.selfShadow.coneDegrees': { reason: selfShadowGap },
  'ground.selfShadow.strength.light.indirect': { reason: selfShadowGap },
  'ground.selfShadow.strength.light.direct': { reason: selfShadowGap },
  'ground.selfShadow.strength.dark.indirect': { reason: selfShadowGap },
  'ground.selfShadow.strength.dark.direct': { reason: selfShadowGap },
};

type Leaf = Readonly<{ path: string; value: unknown }>;

/** Every leaf of a profile: each primitive or `undefined`, by its dotted path (array indices included). */
const profileLeaves = (value: unknown, path = ''): Leaf[] =>
  value !== null && typeof value === 'object'
    ? Object.entries(value).flatMap(([key, child]) => profileLeaves(child, path === '' ? key : `${path}.${key}`))
    : [{ path, value }];

const setLeaf = (root: unknown, path: string, value: unknown): void => {
  const keys = path.split('.');
  let parent = root as Record<string, unknown>;
  for (const key of keys.slice(0, -1)) {
    parent = parent[key] as Record<string, unknown>;
  }
  parent[keys.at(-1)!] = value;
};

/** A different value of the same leaf: a scaled number, an unknown name, an object where nothing was. */
const perturb = (value: unknown): unknown =>
  typeof value === 'number' ? (value === 0 ? 0.5 : value * 1.25) : typeof value === 'string' ? `${value}?` : {};

/** Every presentation a capture can ask for. */
const presentationInputs = ['light', 'dark'].flatMap((colorScheme) =>
  [true, false].flatMap((shadows) =>
    [true, false].flatMap((lightsOn) =>
      [undefined, 512].flatMap((displayWidth) =>
        [
          [768, 576],
          [192, 144],
        ].map(([width, height]) => ({
          width: width!,
          height: height!,
          colorScheme: colorScheme as 'light' | 'dark',
          shadows,
          lightsOn,
          ...(displayWidth === undefined ? {} : { displayWidth }),
        })),
      ),
    ),
  ),
);
/** Each presentation with a camera nanoraster frames itself and with fixed cameras at each distance of {@link aoFrameAt}. */
const captureInputs = presentationInputs.flatMap((input) =>
  [undefined, 2, 400, 0.05].map((distance) =>
    distance === undefined ? input : { ...input, aoFrame: aoFrameAt(distance) },
  ),
);

const build = (input: (typeof captureInputs)[number], profile: ViewerRenderProfile): unknown => {
  try {
    return buildViewerCaptureImageOptions(input, profile);
  } catch (error) {
    return { threw: String(error) };
  }
};

/** Whether some capture changes when the leaf changes: the builder reads it. */
const isRead = (path: string, value: unknown): boolean => {
  const changed = structuredClone(viewerRenderProfile);
  setLeaf(changed, path, perturb(value));
  return captureInputs.some((input) => !isDeepStrictEqual(build(input, viewerRenderProfile), build(input, changed)));
};

describe('viewer render profile coverage', () => {
  const leaves = profileLeaves(viewerRenderProfile);

  it.each(leaves)('should map $path into captures or list it as viewer-only with a reason', ({ path, value }) => {
    const viewerOnly = viewerOnlyLeaves[path];
    if (viewerOnly === undefined) {
      expect(isRead(path, value), `${path} is neither mapped nor listed as viewer-only`).toBe(true);
      return;
    }
    expect(viewerOnly.reason.length).toBeGreaterThan(0);
    expect(isRead(path, value), `${path} is listed as viewer-only but captures read it`).toBe(false);
    if ('nanoraster' in viewerOnly) {
      expect(value, `${path} differs from the value nanoraster fixes`).toBe(viewerOnly.nanoraster);
    }
  });

  it('should list only profile values as viewer-only', () => {
    const paths = new Set(leaves.map(({ path }) => path));
    expect(Object.keys(viewerOnlyLeaves).filter((path) => !paths.has(path))).toStrictEqual([]);
  });
});

describe('resolveViewerCapturePixelRatio', () => {
  it('should be 1 at the reference frame and grow with the diagonal', () => {
    expect(resolveViewerCapturePixelRatio(viewerCaptureReferenceViewport)).toBe(1);
    expect(resolveViewerCapturePixelRatio({ width: 2400, height: 1350 })).toBeCloseTo(Math.hypot(2400, 1350) / 960, 12);
  });
});
