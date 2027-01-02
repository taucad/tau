import { admitMechanism } from '@taucad/kinematics';
import type { Mechanism } from '@taucad/kinematics';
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
  let occurrence = (usedIds.get(componentId) ?? 0) + 1;
  let unique = occurrence === 1 ? componentId : `${componentId}#${occurrence}`;
  // The model can name a component `plate#2` itself.
  while (occurrence > 1 && usedIds.has(unique)) {
    occurrence += 1;
    unique = `${componentId}#${occurrence}`;
  }
  usedIds.set(componentId, occurrence);
  if (unique !== componentId) {
    usedIds.set(unique, 1);
  }
  return unique;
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

/**
 * Re-admit a mechanism a model carries: the file is untrusted input, so a mechanism the viewer cannot use, because
 * admission rejects it or a link names a component the model does not declare, is dropped with a warning rather than
 * failing the manifest.
 *
 * @param mechanism - The mechanism as the file has it, if it has one.
 * @param componentIds - The components the model declares.
 * @param source - What carries it, for the warning.
 * @returns The mechanism, or `undefined`.
 */
export function admitComponentMechanism(
  mechanism: unknown,
  componentIds: ReadonlySet<string>,
  source: string,
): Mechanism | undefined {
  if (mechanism === undefined) {
    return undefined;
  }

  const outcome = admitMechanism(mechanism);
  if (outcome.status === 'invalid') {
    const [issue] = outcome.issues;
    console.warn(`Ignoring the ${source} mechanism: ${issue?.path} ${issue?.message}`, outcome.issues);
    return undefined;
  }

  const undeclared = Object.values(outcome.mechanism.links)
    .flatMap((link) => link.components)
    .filter((id) => !componentIds.has(id));
  if (undeclared.length > 0) {
    console.warn(`Ignoring the ${source} mechanism: its links name undeclared components ${undeclared.join(', ')}`);
    return undefined;
  }

  return outcome.mechanism;
}
