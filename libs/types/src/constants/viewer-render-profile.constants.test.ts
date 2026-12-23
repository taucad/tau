import { describe, expect, it } from 'vitest';
import {
  evaluateViewerStudioRadiance,
  resolveViewerAoRadiusCssPixels,
  resolveViewerAoWorldRadius,
  viewerRenderProfile,
} from '#constants/viewer-render-profile.constants.js';
import type { ViewerStudioEnvironment } from '#constants/viewer-render-profile.constants.js';

describe('viewerRenderProfile', () => {
  it('should hold the GTAO controls the viewer runs', () => {
    expect(viewerRenderProfile.ambientOcclusion).toStrictEqual({
      intensity: 0.75,
      distanceFalloff: 0.5,
      radius: 'model',
      radiusModelFraction: 0.04,
      radiusViewportFraction: 0.01,
      radiusMinimumDevicePixels: 4,
      radiusMaximumViewportFraction: 0.04,
      falloffEndRatio: 22,
      falloffRange: 0.8,
      denoiseDepthTolerance: 0.1,
      samples: 16,
      resolutionScale: 0.5,
    });
  });

  it('should tone-map with Neutral at exposure 1', () => {
    expect(viewerRenderProfile.toneMapping).toBe('neutral');
    expect(viewerRenderProfile.exposure).toBe(1);
  });

  it('should light with the softbox studio, a camera-relative headlamp and a low ambient fill', () => {
    const { softbox: _softbox, key: _key, ...lighting } = viewerRenderProfile.lighting;
    expect(lighting).toStrictEqual({
      environmentIntensity: 1,
      ambientIntensity: 0.1,
      headlamp: { intensity: 1.5, rightOffset: 2, upOffset: 2, targetRightSkew: 0, targetUpSkew: 0, targetDistance: 2 },
      environmentResolution: { default: 512, coarsePointer: 256, softwareRasterizer: 64 },
    });
  });

  it('should cast the soft shadows with a raised key that takes over part of the environment', () => {
    expect(viewerRenderProfile.lighting.key).toStrictEqual({
      azimuthDegrees: 165,
      elevationDegrees: 50,
      coneDegrees: 10,
      intensity: 5.8,
      environment: 0.55,
      samples: 12,
      tile: { full: 1024, coarse: 512 },
      taps: { full: 4, coarse: 2 },
      bias: 0.5,
      soft: 1,
      wallOffset: 1,
      filter: 1,
    });
  });

  it('should draw one-CSS-pixel edges, black in light mode and grey in dark mode', () => {
    expect(viewerRenderProfile.edges.lineWidthCssPixels).toBe(1);
    expect(viewerRenderProfile.edges.cardLineWidthCssPixels).toBe(2);
    expect(viewerRenderProfile.colorSchemes).toStrictEqual({
      light: { lightIntensityScale: 1, ambientBoost: 1, edgeColor: 0x00_00_00 },
      dark: { lightIntensityScale: 1, ambientBoost: 1.15, edgeColor: 0x86_86_86 },
    });
  });
});

describe('resolveViewerAoRadiusCssPixels', () => {
  it('should return a fixed radius unchanged', () => {
    expect(resolveViewerAoRadiusCssPixels(7, { width: 768, height: 576, dpr: 2 })).toBe(7);
  });

  it('should use one percent of the viewport diagonal for the viewport radius', () => {
    expect(resolveViewerAoRadiusCssPixels('viewport', { width: 768, height: 576, dpr: 1 })).toBeCloseTo(9.6, 12);
  });

  it('should keep the viewport radius at four device pixels or more when the viewport is small', () => {
    expect(resolveViewerAoRadiusCssPixels('viewport', { width: 160, height: 120, dpr: 2 })).toBe(2);
  });
});

describe('resolveViewerAoWorldRadius', () => {
  const viewport = { width: 768, height: 576, dpr: 1 } as const;

  it('should take a fraction of the model radius, whatever the zoom, while it stays in its screen range', () => {
    // 1 m model: 0.04 m, which is 10 px at 0.004 m/px and 20 px at 0.002 m/px (twice as close).
    for (const worldPerCssPixel of [0.004, 0.002]) {
      expect(resolveViewerAoWorldRadius('model', { modelRadius: 1, worldPerCssPixel, viewport })).toBeCloseTo(0.04, 12);
    }
  });

  it('should hold the model radius at four device pixels or more when the model is small on screen', () => {
    const frame = { modelRadius: 1, worldPerCssPixel: 0.1, viewport: { ...viewport, dpr: 2 } };
    expect(resolveViewerAoWorldRadius('model', frame)).toBeCloseTo((4 / 2) * 0.1, 12);
  });

  it('should hold the model radius at 4% of the viewport diagonal or less up close', () => {
    expect(resolveViewerAoWorldRadius('model', { modelRadius: 1, worldPerCssPixel: 0.0001, viewport })).toBeCloseTo(
      960 * 0.04 * 0.0001,
      12,
    );
  });

  it('should convert a screen-space radius at the camera target', () => {
    const frame = { modelRadius: 1, worldPerCssPixel: 0.004, viewport };
    expect(resolveViewerAoWorldRadius('viewport', frame)).toBeCloseTo(9.6 * 0.004, 12);
    expect(resolveViewerAoWorldRadius(12, frame)).toBeCloseTo(12 * 0.004, 12);
  });
});

describe('evaluateViewerStudioRadiance', () => {
  const card = { direction: [0, 0, 1], size: [20, 20], radiance: 10, roundness: 0, featherDegrees: 2 } as const;
  const environment: ViewerStudioEnvironment = {
    space: 'view',
    surround: { zenith: 1, horizon: 0.3, nadir: 0.1 },
    cards: [card],
  };
  const towards = (azimuthDegrees: number): [number, number, number] => {
    const angle = (azimuthDegrees * Math.PI) / 180;
    return [Math.sin(angle), 0, Math.cos(angle)];
  };

  it('should grade the surround from nadir through horizon to zenith', () => {
    const surroundOnly: ViewerStudioEnvironment = { ...environment, cards: [] };
    expect(evaluateViewerStudioRadiance(surroundOnly, [0, 1, 0])).toBeCloseTo(1);
    expect(evaluateViewerStudioRadiance(surroundOnly, [1, 0, 0])).toBeCloseTo(0.3);
    expect(evaluateViewerStudioRadiance(surroundOnly, [0, -1, 0])).toBeCloseTo(0.1);
    expect(evaluateViewerStudioRadiance(surroundOnly, [Math.SQRT1_2, Math.SQRT1_2, 0])).toBeGreaterThan(0.3);
  });

  it('should add the full card radiance inside the card and nothing outside it', () => {
    expect(evaluateViewerStudioRadiance(environment, [0, 0, 1])).toBeCloseTo(10.3);
    expect(evaluateViewerStudioRadiance(environment, towards(15))).toBeCloseTo(0.3);
    expect(evaluateViewerStudioRadiance(environment, [0, 0, -1])).toBeCloseTo(0.3);
  });

  it('should fade the card over its feather, inside the edge', () => {
    // The edge sits at 10°; the feather runs from 8° (full) to 10° (none).
    expect(evaluateViewerStudioRadiance(environment, towards(7.5))).toBeCloseTo(10.3);
    const middle = evaluateViewerStudioRadiance(environment, towards(9));
    expect(middle).toBeGreaterThan(2);
    expect(middle).toBeLessThan(9);
    expect(evaluateViewerStudioRadiance(environment, towards(10.2))).toBeCloseTo(0.3);
  });

  it('should round the corners of a card with roundness', () => {
    // Just inside the sharp card's corner, outside a stadium's rounded corner.
    const corner: [number, number, number] = [0.165, 0.165, 1];
    const length = Math.hypot(...corner);
    const direction: [number, number, number] = [corner[0] / length, corner[1] / length, corner[2] / length];
    const sharp = evaluateViewerStudioRadiance(
      { ...environment, cards: [{ ...card, featherDegrees: 0.5 }] },
      direction,
    );
    const round = evaluateViewerStudioRadiance(
      { ...environment, cards: [{ ...card, roundness: 1, featherDegrees: 0.5 }] },
      direction,
    );
    const surround = evaluateViewerStudioRadiance({ ...environment, cards: [] }, direction);
    expect(sharp - surround).toBeCloseTo(10);
    expect(round - surround).toBeCloseTo(0);
  });

  it('should draw a hard edge when the feather is zero', () => {
    const hard: ViewerStudioEnvironment = { ...environment, cards: [{ ...card, featherDegrees: 0 }] };
    expect(evaluateViewerStudioRadiance(hard, towards(9.9))).toBeCloseTo(10.3);
    expect(evaluateViewerStudioRadiance(hard, towards(10.1))).toBeCloseTo(0.3);
  });

  it('should turn a card counter-clockwise by its roll', () => {
    const tall = { ...card, size: [10, 40], featherDegrees: 0.5 } as const;
    const sideways = towards(15);
    expect(evaluateViewerStudioRadiance({ ...environment, cards: [tall] }, sideways)).toBeCloseTo(0.3);
    expect(
      evaluateViewerStudioRadiance({ ...environment, cards: [{ ...tall, rollDegrees: 90 }] }, sideways),
    ).toBeCloseTo(10.3);
  });

  it('should place a card at the zenith without an undefined frame', () => {
    const zenithCard = { ...card, direction: [0, 1, 0] } as const;
    const radiance = evaluateViewerStudioRadiance({ ...environment, cards: [zenithCard] }, [0, 1, 0]);
    expect(radiance).toBeCloseTo(11);
  });

  it('should reject a zero direction, an out-of-range size and too many cards', () => {
    expect(() =>
      evaluateViewerStudioRadiance({ ...environment, cards: [{ ...card, direction: [0, 0, 0] }] }, [0, 1, 0]),
    ).toThrow(RangeError);
    expect(() =>
      evaluateViewerStudioRadiance({ ...environment, cards: [{ ...card, size: [0, 10] }] }, [0, 1, 0]),
    ).toThrow(RangeError);
    expect(() =>
      evaluateViewerStudioRadiance({ ...environment, cards: Array.from({ length: 17 }, () => card) }, [0, 1, 0]),
    ).toThrow(RangeError);
  });

  it('should ship a seven-card softbox whose key is its brightest direction', () => {
    const { softbox } = viewerRenderProfile.lighting;
    expect(softbox.cards).toHaveLength(7);
    // Brightest direction is the key card's centre.
    expect(evaluateViewerStudioRadiance(softbox, [0.47, 0.574, 0.671])).toBeGreaterThan(40);
  });

  /** A unit direction at an elevation above the horizon and an azimuth from the view axis (+Z) toward +X, in degrees. */
  const at = (elevation: number, azimuth = 0): [number, number, number] => {
    const up = (elevation * Math.PI) / 180;
    const around = (azimuth * Math.PI) / 180;
    return [Math.cos(up) * Math.sin(around), Math.sin(up), Math.cos(up) * Math.cos(around)];
  };

  it('should keep the sky that upward faces mirror darker than white, so rough metal tops read as metal', () => {
    const { softbox } = viewerRenderProfile.lighting;
    // Seen from 25° to 45° above, a top face mirrors the sky 50° to 90° up, behind the subject.
    for (let elevation = 50; elevation <= 90; elevation += 5) {
      expect(evaluateViewerStudioRadiance(softbox, at(elevation, 180))).toBeLessThanOrEqual(0.4);
    }
  });

  it('should fill a board underside seen from below with a bounce under the subject', () => {
    const { softbox } = viewerRenderProfile.lighting;
    // A board seen from 35° to 55° below mirrors the floor 70° to 90° down, in front of it or behind it.
    for (let elevation = -70; elevation >= -90; elevation -= 5) {
      for (const azimuth of [0, 180]) {
        expect(evaluateViewerStudioRadiance(softbox, at(elevation, azimuth))).toBeGreaterThan(2.5);
      }
    }
  });

  it('should keep the bounce out of what polished metal seen from above mirrors', () => {
    const { softbox } = viewerRenderProfile.lighting;
    // Seen from 30° above, a convex mirror's silhouette reflects 60° below the view axis; nothing it can mirror below
    // the horizon may be brighter than the horizon, or a polished copper dome washes pale underneath.
    for (let elevation = -60; elevation <= 0; elevation += 5) {
      for (const azimuth of [-90, -45, 0, 45, 90, 180]) {
        expect(evaluateViewerStudioRadiance(softbox, at(elevation, azimuth))).toBeLessThanOrEqual(
          softbox.surround.horizon,
        );
      }
    }
  });

  it('should keep every direction a flat board can mirror below the brightest the board mask reflected before', () => {
    const { softbox } = viewerRenderProfile.lighting;
    // An upright camera sees a flat board's normal in the plane of the view axis and view up, so its mirror
    // direction stays in that plane. Before the dark sky its brightest point was the top card over a 1.2 zenith (3.7);
    // holding it at 3.1 keeps the board mask's glare from returning.
    for (let elevation = -90; elevation <= 90; elevation += 1) {
      for (const azimuth of [0, 180]) {
        expect(evaluateViewerStudioRadiance(softbox, at(elevation, azimuth))).toBeLessThanOrEqual(3.1);
      }
    }
  });
});
