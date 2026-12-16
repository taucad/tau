import { DoubleSide } from 'three';
import type { Material } from 'three';
import { MeshBasicNodeMaterial } from 'three/webgpu';
import type { Node } from 'three/webgpu';
import {
  abs,
  attribute,
  clamp,
  Fn as tslFunction,
  fwidth,
  max,
  min,
  mix,
  mod,
  mul,
  smoothstep,
  uniform,
  vec2,
  vec3,
} from 'three/tsl';
import { resolveStripedAppearance } from '#graphics/three/materials/striped-material-resolve-appearance.js';
import type { StripedMaterialProperties } from '#graphics/three/materials/striped-material.types.js';

type StripeUniforms = Readonly<{ frequency: { value: number }; width: { value: number } }>;

const stripeUniformsByMaterial = new WeakMap<Material, StripeUniforms>();

/** Per-pixel base and stripe colours (linear) in place of the per-vertex ones, for a cap whose tint varies across it. */
export type StripedCapColorNodes = Readonly<{ base: Node<'vec3'>; stripe: Node<'vec3'> }>;

/**
 * The WebGPU section-cap material, mirroring `striped-material.ts`: per-vertex colours over plane-space stripes, or
 * `colors` per pixel when given (a field's cap, tinted by its `material(p)`).
 */
export function createVertexColoredStripedNodeMaterial(
  properties?: StripedMaterialProperties,
  colors?: StripedCapColorNodes,
): MeshBasicNodeMaterial {
  const { stripeFrequency, stripeWidth } = resolveStripedAppearance(properties);

  const uStripeFrequency = uniform(stripeFrequency);
  const uStripeWidth = uniform(stripeWidth);

  const material = new MeshBasicNodeMaterial({ name: 'TauSectionCap', side: DoubleSide });

  material.colorNode = tslFunction(() => {
    const surfacePlane = vec2(attribute<'vec2'>('aPlaneUv', 'vec2')).toVar('surfaceXY');
    const baseColor = vec3(colors?.base ?? attribute<'vec3'>('aCapBaseColor', 'vec3')).toVar('capBaseColor');
    const stripeColor = vec3(colors?.stripe ?? attribute<'vec3'>('aCapStripeColor', 'vec3')).toVar('capStripeColor');
    const stripeAxis = vec2(attribute<'vec2'>('aCapStripeAxis', 'vec2')).toVar('capStripeAxis');

    const patternCoordinate = mul(surfacePlane.x, stripeAxis.x)
      .add(mul(surfacePlane.y, stripeAxis.y))
      .toVar('patternCoordinate');

    // Lines a constant width in device pixels, centred on multiples of the model-space spacing and box-filtered over
    // one pixel; where the spacing nears a few pixels the lines fade to their average coverage instead of aliasing.
    const pixel = max(fwidth(patternCoordinate), 1e-6).toVar('pixel');
    const halfSpacing = mul(uStripeFrequency, 0.5).toVar('halfSpacing');
    const lineDistance = abs(mod(patternCoordinate.add(halfSpacing), uStripeFrequency).sub(halfSpacing))
      .div(pixel)
      .toVar('lineDistance');
    const lineCoverage = clamp(mul(uStripeWidth, 0.5).add(0.5).sub(lineDistance), 0, 1).mul(min(uStripeWidth, 1));
    const periodPixels = uStripeFrequency.div(pixel).toVar('periodPixels');
    const lineMask = mix(min(uStripeWidth.div(periodPixels), 1), lineCoverage, smoothstep(2, 4, periodPixels));
    return vec3(mix(baseColor, stripeColor, lineMask));
  })();

  stripeUniformsByMaterial.set(material, { frequency: uStripeFrequency, width: uStripeWidth });
  return material;
}

/** Writes new stripes into a node cap material's uniforms; its pipeline stays as it is. */
export function setVertexColoredStripedNodeMaterialStripes(
  material: Material,
  stripes: Readonly<{ stripeFrequency: number; stripeWidth: number }>,
): void {
  const uniforms = stripeUniformsByMaterial.get(material);
  if (!uniforms) {
    throw new Error('Not a section-cap node material.');
  }
  uniforms.frequency.value = stripes.stripeFrequency;
  uniforms.width.value = stripes.stripeWidth;
}
