import type { GeometryComponentCapabilities } from '@taucad/types';

const defaultMeshFormats = ['glb', 'stl'];
const defaultBrepFormats = ['step', 'stp', 'brep', 'dxf'];

/**
 * A component id no earlier component of the manifest has: a repeated one gets its occurrence as a suffix.
 *
 * @param componentId - The id the model names.
 * @param usedIds - How often each id was seen; this call counts.
 * @returns The id.
 */
export function dedupeComponentId(componentId: string, usedIds: Map<string, number>): string {
  const occurrence = usedIds.get(componentId) ?? 0;
  usedIds.set(componentId, occurrence + 1);
  if (occurrence === 0) {
    return componentId;
  }
  return `${componentId}#${occurrence + 1}`;
}

/**
 * What the viewer offers for a component of a kernel's model.
 *
 * @param hasPreciseTopology - Whether the component names faces and edges of a BRep.
 * @returns The capabilities.
 */
export function createCapabilities(hasPreciseTopology: boolean): GeometryComponentCapabilities {
  return {
    canHide: true,
    canIsolate: true,
    canFocus: true,
    canAdjustOpacity: true,
    hasDrawings: false,
    hasPreciseTopology,
    exports: [
      { fidelity: 'mesh', formats: defaultMeshFormats, available: true },
      {
        fidelity: 'brep',
        formats: defaultBrepFormats,
        available: hasPreciseTopology,
        ...(hasPreciseTopology ? {} : { reason: 'Precise topology is not available for this component.' }),
      },
    ],
  };
}
