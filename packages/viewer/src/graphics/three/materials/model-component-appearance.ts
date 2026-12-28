import { Color } from 'three';
import type { Material } from 'three';
import type { ModelInteractionUnitState } from '#machines/model-interaction.machine.js';
import { gltfEdgeHoverColor } from '#graphics/three/overlay-colors.constants.js';
import { refreshGltfSurfaceDepthBias } from '#graphics/three/materials/gltf-surface-depth-bias.js';

/**
 * Emphasis tint used where a component is represented by generated geometry that the overlay
 * cannot proxy (section caps via {@link mixModelEmphasisTint}). Live surfaces are never tinted
 * through their own material any more: `react/model-emphasis-overlay.tsx` draws a wash and a
 * silhouette that are independent of the material's properties (metalness, maps, vertex colours).
 */
export const modelHighlightAppearance = {
  color: gltfEdgeHoverColor,
  capTintMix: 0.7,
} as const;

/** Hover shades no surface, a section cap included: the outline and edges carry it. */
export const modelHoverAppearance = {
  color: modelHighlightAppearance.color,
  capTintMix: 0,
} as const;

export type ModelMaterialAppearanceSnapshot = Readonly<{
  opacity: number;
  transparent: boolean;
  depthWrite: boolean;
  alphaTest: number;
  color?: Color;
  emissive?: Color;
  emissiveIntensity?: number;
}>;

export type ModelComponentEmphasis = 'none' | 'hover' | 'selected' | 'focused';

type MaterialWithColor = Material & { color: Color };
type MaterialWithEmissive = Material & { emissive: Color };
type MaterialWithEmissiveIntensity = Material & { emissiveIntensity: number };

const materialAppearanceSnapshots = new WeakMap<Material, ModelMaterialAppearanceSnapshot>();
const hexColorSpace = 16_777_216;
const redChannelDivisor = 65_536;
const greenChannelDivisor = 256;
const channelSize = 256;
const defaultModelMaterialBaseTintHex = 0xdd_dd_dd;

function hasColor(material: Material): material is MaterialWithColor {
  return 'color' in material && material.color instanceof Color;
}

function hasEmissive(material: Material): material is MaterialWithEmissive {
  return 'emissive' in material && material.emissive instanceof Color;
}

function hasEmissiveIntensity(material: Material): material is MaterialWithEmissiveIntensity {
  return 'emissiveIntensity' in material && typeof material.emissiveIntensity === 'number';
}

function getAppearanceForEmphasis(
  emphasis: ModelComponentEmphasis,
): typeof modelHoverAppearance | typeof modelHighlightAppearance | undefined {
  if (emphasis === 'hover') {
    return modelHoverAppearance;
  }
  if (emphasis === 'selected' || emphasis === 'focused') {
    return modelHighlightAppearance;
  }
  return undefined;
}

export function captureModelMaterialAppearance(material: Material): ModelMaterialAppearanceSnapshot {
  return {
    opacity: material.opacity,
    transparent: material.transparent,
    depthWrite: material.depthWrite,
    alphaTest: material.alphaTest,
    ...(hasColor(material) ? { color: material.color.clone() } : {}),
    ...(hasEmissive(material) ? { emissive: material.emissive.clone() } : {}),
    ...(hasEmissiveIntensity(material) ? { emissiveIntensity: material.emissiveIntensity } : {}),
  };
}

export function getOrCaptureModelMaterialAppearance(
  material: Material,
  initialRenderState?: Pick<ModelMaterialAppearanceSnapshot, 'opacity' | 'transparent' | 'depthWrite'>,
): ModelMaterialAppearanceSnapshot {
  const snapshot = materialAppearanceSnapshots.get(material);
  if (snapshot) {
    return snapshot;
  }

  const nextSnapshot = { ...captureModelMaterialAppearance(material), ...initialRenderState };
  materialAppearanceSnapshots.set(material, nextSnapshot);
  return nextSnapshot;
}

export function getCapturedModelMaterialAppearance(material: Material): ModelMaterialAppearanceSnapshot | undefined {
  return materialAppearanceSnapshots.get(material);
}

export function updateCapturedModelMaterialBaseColor(
  material: Material,
  colorHex: number,
): ModelMaterialAppearanceSnapshot {
  const snapshot = materialAppearanceSnapshots.get(material) ?? captureModelMaterialAppearance(material);
  const nextSnapshot = {
    ...snapshot,
    color: new Color(colorHex),
  };
  materialAppearanceSnapshots.set(material, nextSnapshot);
  return nextSnapshot;
}

export function resolveModelMaterialBaseTintHex(
  material: Material,
  fallbackTintHex = defaultModelMaterialBaseTintHex,
): number {
  const snapshot = getCapturedModelMaterialAppearance(material);
  if (snapshot?.color) {
    return snapshot.color.getHex();
  }

  if (hasColor(material)) {
    return material.color.getHex();
  }

  return fallbackTintHex;
}

export function restoreModelMaterialAppearance(material: Material, snapshot: ModelMaterialAppearanceSnapshot): void {
  material.opacity = snapshot.opacity;
  material.transparent = snapshot.transparent;
  material.depthWrite = snapshot.depthWrite;
  material.alphaTest = snapshot.alphaTest;

  if (snapshot.color && hasColor(material)) {
    material.color.copy(snapshot.color);
  }

  if (snapshot.emissive && hasEmissive(material)) {
    material.emissive.copy(snapshot.emissive);
  }

  if (snapshot.emissiveIntensity !== undefined && hasEmissiveIntensity(material)) {
    material.emissiveIntensity = snapshot.emissiveIntensity;
  }
}

export function applyModelMaterialOpacityOverride(material: Material, opacity: number): void {
  material.opacity = opacity;
  if (opacity < 1) {
    material.transparent = true;
    material.depthWrite = false;
  }
}

/** Restore the captured look, then apply the component's dimming opacity (never emphasis). */
export function applyModelMaterialAppearance(
  material: Material,
  snapshot: ModelMaterialAppearanceSnapshot,
  opacity: number,
): void {
  const previousTransparent = material.transparent;
  const previousDepthWrite = material.depthWrite;
  restoreModelMaterialAppearance(material, snapshot);

  if (opacity < 1) {
    applyModelMaterialOpacityOverride(material, opacity);
    if (snapshot.alphaTest > 0) {
      // The cutoff is for the authored opacity: scaled with it, a fade shows what was there, holes left out.
      material.alphaTest = Math.min(1, opacity * (snapshot.alphaTest / snapshot.opacity));
    }
  }

  refreshGltfSurfaceDepthBias(material);

  // Hover/selection reapply this state to every surface; uniform-only changes do not
  // invalidate compiled programs. Transparency and depth writes change render state.
  if (material.transparent !== previousTransparent || material.depthWrite !== previousDepthWrite) {
    material.needsUpdate = true;
  }
}

function mixChannel(base: number, target: number, amount: number): number {
  return Math.round(base + (target - base) * amount);
}

function normalizeHexColor(hex: number): number {
  const integerHex = Math.trunc(hex);
  return ((integerHex % hexColorSpace) + hexColorSpace) % hexColorSpace;
}

function getHexChannel(hex: number, divisor: number): number {
  return Math.floor(hex / divisor) % channelSize;
}

/**
 * The colour a component's emphasis mixes a cap tint toward, and how far, for a cap whose tint is known only on the GPU
 * (a field's `material(p)`): the same mix {@link mixModelEmphasisTint} makes on the CPU.
 * @param emphasis - The component's emphasis.
 * @returns The sRGB hex colour and the share of it; a share of 0 without emphasis.
 */
export function resolveModelEmphasisTintMix(
  emphasis: ModelComponentEmphasis,
): Readonly<{ hex: number; amount: number }> {
  const appearance = getAppearanceForEmphasis(emphasis);
  return appearance ? { hex: appearance.color, amount: appearance.capTintMix } : { hex: 0, amount: 0 };
}

export function mixModelEmphasisTint(baseTintHex: number, emphasis: ModelComponentEmphasis): number {
  const appearance = getAppearanceForEmphasis(emphasis);
  if (!appearance) {
    return baseTintHex;
  }

  const base = normalizeHexColor(baseTintHex);
  const target = appearance.color;
  const amount = appearance.capTintMix;
  const red = mixChannel(getHexChannel(base, redChannelDivisor), getHexChannel(target, redChannelDivisor), amount);
  const green = mixChannel(
    getHexChannel(base, greenChannelDivisor),
    getHexChannel(target, greenChannelDivisor),
    amount,
  );
  const blue = mixChannel(getHexChannel(base, 1), getHexChannel(target, 1), amount);
  return red * redChannelDivisor + green * greenChannelDivisor + blue;
}

export function resolveModelComponentEmphasis(
  unitState: Pick<ModelInteractionUnitState, 'hoveredComponentId' | 'selectedComponentIds' | 'focusedComponentId'>,
  componentId: string,
): ModelComponentEmphasis {
  if (unitState.focusedComponentId === componentId) {
    return 'focused';
  }
  if (unitState.selectedComponentIds.includes(componentId)) {
    return 'selected';
  }
  if (unitState.hoveredComponentId === componentId) {
    return 'hover';
  }
  return 'none';
}
