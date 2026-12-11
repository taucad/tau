import { describe, expect, it } from 'vitest';
import {
  evaluateViewerStudioRadiance,
  resolveViewerAoRadiusCssPixels,
  viewerRenderProfile,
} from '#constants/viewer-render-profile.constants.js';
import type { ViewerStudioEnvironment } from '#constants/viewer-render-profile.constants.js';

describe('viewerRenderProfile', () => {
  it('should hold the GTAO controls the viewer runs', () => {
    expect(viewerRenderProfile.ambientOcclusion).toStrictEqual({
      intensity: 0.75,
      distanceFalloff: 0.5,
      radiusCssPixels: 'viewport',
      radiusViewportFraction: 0.01,
      radiusMinimumDevicePixels: 4,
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

  it('should light with the room environment, a camera-relative headlamp and a low ambient fill', () => {
    const { studio, softbox: _softbox, ...lighting } = viewerRenderProfile.lighting;
    expect(lighting).toStrictEqual({
      environment: 'room',
      environmentIntensity: 1,
      ambientIntensity: 0.1,
      headlamp: { intensity: 1.5, rightOffset: 2, upOffset: 2, targetRightSkew: 0, targetUpSkew: 0, targetDistance: 2 },
      environmentResolution: { default: 512, coarsePointer: 256, softwareRasterizer: 64 },
    });
    expect(studio).toStrictEqual({
      keyIntensity: 64,
      keySize: 1.2,
      keyPosition: [1, 1, 1],
      fillIntensity: 1,
      backgroundIntensity: 0,
      fills: [
        { intensity: 1.2, position: [-3, 1, 0.5], rotation: [Math.PI / 8, Math.PI / 3, 0], size: 4 },
        { intensity: 0.25, position: [0, 3, 0], rotation: [Math.PI / 2, 0, 0], size: 3 },
        { intensity: 1.5, position: [2, -3, 0], rotation: [-Math.PI / 2, 0, 0], size: 6 },
        { intensity: 8, position: [2, -3, 4], size: 2 },
      ],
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

  it('should ship a six-card softbox whose key is its brightest direction', () => {
    const { softbox } = viewerRenderProfile.lighting;
    expect(softbox.cards).toHaveLength(6);
    // Brightest direction is the key card's centre.
    expect(evaluateViewerStudioRadiance(softbox, [0.47, 0.574, 0.671])).toBeGreaterThan(30);
  });
});
