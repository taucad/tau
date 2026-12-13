/**
 * The viewer's backdrop: the vertical gradient drawn behind the scene, shared by the post-processing composition (which
 * paints it into the opaque frame) and the ground composite (which blends the floor over it in display space).
 *
 * The page-background provider publishes the active gradient on the scene; both readers sample it in their shaders
 * through {@link createBackdropNode}, so the floor always blends over the colour that is actually on screen.
 *
 * @module
 */

import { Vector3, Vector4 } from 'three';
import type { Color, Scene } from 'three';
import type { Node } from 'three/webgpu';
import { float, fract, dot, mix, screenCoordinate, uniform, vec2 } from 'three/tsl';
import { viewerRenderProfile } from '@taucad/types/constants/viewer-render-profile';
import type { ViewerColorScheme } from '@taucad/types/constants/viewer-render-profile';

/** Stops of the gradient, top to bottom. Always four, so the shader has a fixed shape. */
const stopCount = 4;

/**
 * The backdrop as the shaders read it: four display-sRGB stops and their positions, or a flat colour when the gradient
 * is off (high contrast, or a page that paints its own colour).
 *
 * @public
 */
export type ViewerBackdrop = Readonly<{
  /** Display sRGB colours, `0..1`, top to bottom. */
  stops: ReadonlyArray<readonly [number, number, number]>;
  /** Positions, `0` (top) to `1` (bottom), ascending. */
  positions: readonly number[];
  /** The dither amplitude in 8-bit steps. */
  dither: number;
}>;

const backdropKey = 'tauViewerBackdrop';

/**
 * A hex colour's display sRGB channels, `0..1`, without colour management.
 *
 * @param hex - The colour, `0xRRGGBB`.
 * @returns The red, green and blue channels.
 * @public
 */
export const toDisplay = (hex: number): [number, number, number] => [
  (Math.floor(hex / 65_536) % 256) / 255,
  (Math.floor(hex / 256) % 256) / 255,
  (hex % 256) / 255,
];

/**
 * The profile's gradient for a colour scheme, padded to four stops.
 *
 * @param scheme - The viewer's colour scheme.
 * @returns The backdrop.
 * @public
 */
export const profileBackdrop = (scheme: ViewerColorScheme): ViewerBackdrop => {
  const { stops } = viewerRenderProfile.backdrop[scheme];
  const padded = Array.from({ length: stopCount }, (_, index) => stops[Math.min(index, stops.length - 1)]!);
  return {
    stops: padded.map(({ color }) => toDisplay(color)),
    positions: padded.map(({ position }) => position),
    dither: viewerRenderProfile.backdrop.ditherAmplitude,
  };
};

/**
 * A flat backdrop in one colour, given in the linear working space.
 *
 * @param color - The colour.
 * @returns The backdrop.
 * @public
 */
export const flatBackdrop = (color: Color): ViewerBackdrop => {
  const display = color.clone().convertLinearToSRGB();
  const stop = [display.r, display.g, display.b] as const;
  return { stops: Array.from({ length: stopCount }, () => stop), positions: [0, 1, 1, 1], dither: 0 };
};

/**
 * Publish the backdrop a scene is drawn over.
 *
 * @param scene - The root scene.
 * @param backdrop - The backdrop, or `undefined` for none (the page colour alone).
 * @returns Whether it changed.
 * @public
 */
export const setSceneBackdrop = (scene: Scene, backdrop: ViewerBackdrop | undefined): boolean => {
  const current = scene.userData[backdropKey] as ViewerBackdrop | undefined;
  if (JSON.stringify(current) === JSON.stringify(backdrop)) {
    return false;
  }
  scene.userData[backdropKey] = backdrop;
  return true;
};

/**
 * The backdrop a scene is drawn over.
 *
 * @param scene - The root scene.
 * @returns The backdrop, or `undefined`.
 * @public
 */
export const getSceneBackdrop = (scene: Scene): ViewerBackdrop | undefined =>
  scene.userData[backdropKey] as ViewerBackdrop | undefined;

/**
 * Interleaved gradient noise in `[0, 1)` at the fragment's pixel.
 *
 * @internal
 * @returns The noise.
 */
export const pixelNoise = (): Node<'float'> =>
  /* oxlint-disable-next-line @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access -- TSL fluent builder is typed loosely in @types/three. */
  fract(float(52.9829189).mul(fract(dot(screenCoordinate.xy, vec2(0.06711056, 0.00583715)))));

/**
 * Uniforms and a node that evaluate the scene's backdrop in display sRGB at a screen position.
 *
 * @internal
 * @param scene - The root scene whose backdrop is read each render.
 * @returns `active` (1 while a backdrop is published) and `color(uv)`, the dithered display-sRGB colour at screen uv
 *   (`0,0` top left).
 */
export const createBackdropNode = (
  scene: Scene,
): { active: Node<'float'>; color: (uv: Node<'vec2'>) => Node<'vec3'> } => {
  /* oxlint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument -- TSL fluent builder is typed loosely in @types/three. */
  const stops = Array.from({ length: stopCount }, (_, index) =>
    // Display values go to the shader as plain vectors, so nothing colour-manages them.
    uniform(new Vector3()).onRenderUpdate(() => {
      const stop = getSceneBackdrop(scene)?.stops[index];
      return stop ? new Vector3(stop[0], stop[1], stop[2]) : new Vector3();
    }),
  );
  const positions = uniform(new Vector4()).onRenderUpdate(() => {
    const value = getSceneBackdrop(scene)?.positions ?? [0, 1, 1, 1];
    return new Vector4(value[0], value[1], value[2], value[3]);
  });
  const dither = uniform(0).onRenderUpdate(() => getSceneBackdrop(scene)?.dither ?? 0);
  const active = uniform(0).onRenderUpdate(() => (getSceneBackdrop(scene) ? 1 : 0));
  const color = (uv: Node<'vec2'>): Node<'vec3'> => {
    const { y } = uv;
    // Each span blends its two stops; a zero-length span is a step.
    const span = (start: Node<'float'>, end: Node<'float'>): Node<'float'> =>
      y.sub(start).div(end.sub(start).max(1e-6)).clamp();
    let value: Node<'vec3'> = stops[0]!;
    value = mix(value, stops[1]!, span(positions.x, positions.y));
    value = mix(value, stops[2]!, span(positions.y, positions.z));
    value = mix(value, stops[3]!, span(positions.z, positions.w));
    return value.add(pixelNoise().sub(0.5).mul(dither).div(255));
  };
  return { active, color };
  /* oxlint-enable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument */
};
