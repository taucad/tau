import type { Color, Material } from 'three';

/** Visual-only props that callers may mutate on a long-lived infinite-grid material via {@link InfiniteGridMaterialHandle.applyVisualOverrides}. */
export type InfiniteGridVisualOverrides = {
  readonly smallSize?: number;
  readonly largeSize?: number;
  readonly color?: Color;
  readonly lineOpacity?: number;
  readonly gridDistance?: number;
  readonly planeOffset?: number;
  readonly smallPhase?: readonly [number, number];
  readonly largePhase?: readonly [number, number];
  /** View target's render-local tangent pair on the grid plane; the proxy and its fade centre on it. */
  readonly gridCenter?: readonly [number, number];
  /**
   * The opaque page colour drawn behind the viewer, in the linear working colour space; `undefined` for a transparent
   * canvas. Over it, a grid drawn into a linear frame blends to the colour an sRGB-space composite would give.
   */
  readonly pageColor?: Color | undefined;
};

/**
 * Long-lived infinite grid material bundle (WebGL `ShaderMaterial` or WebGPU `MeshBasicNodeMaterial`).
 *
 * @public
 */
export type InfiniteGridMaterialHandle = Readonly<{
  material: Material;
  applyVisualOverrides: (overrides: InfiniteGridVisualOverrides) => void;
}>;

/**
 * Shared configuration for infinite grid shaders (legacy GLSL + WebGPU TSL).
 *
 * @public
 */
export type InfiniteGridMaterialProperties = {
  readonly smallSize?: number;
  readonly smallThickness?: number;
  readonly largeSize?: number;
  readonly largeThickness?: number;
  readonly color?: Color;
  readonly axes?: 'xyz' | 'xzy' | 'zyx';
  readonly lineOpacity?: number;
  readonly gridDistance?: number;
  readonly fadeStart?: number;
  readonly fadeEnd?: number;
  readonly planeOffset?: number;
  readonly smallPhase?: readonly [number, number];
  readonly largePhase?: readonly [number, number];
  readonly alphaThreshold?: number;
  /**
   * Initial render-local tangent pair the proxy and its fade centre on; defaults to the origin. The grid does not
   * follow the camera: update it through {@link InfiniteGridMaterialHandle.applyVisualOverrides} as the view moves.
   */
  readonly gridCenter?: readonly [number, number];
  /**
   * The opaque page colour drawn behind the viewer, in the linear working colour space; `undefined` for a transparent
   * canvas. Over it, a grid drawn into a linear frame blends to the colour an sRGB-space composite would give.
   */
  readonly pageColor?: Color | undefined;
};
