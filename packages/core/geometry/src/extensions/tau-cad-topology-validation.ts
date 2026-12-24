import { mechanismIntentIssues } from '#extensions/mechanism-intent-validation.js';
import { admitMechanism } from '@taucad/kinematics';
import type {
  TauCadTopologyComponent,
  TauCadTopologyPayload,
  TauCadTopologyPrimitiveRef,
} from '#extensions/tau-cad-topology.types.js';

/** Primitive mode and index bounds (the vertex count of a non-indexed primitive) used to validate topology references. @public */
export type TauCadTopologyPrimitiveBounds = { readonly mode: number; readonly indexCount: number };

/** Document bounds used to validate topology references without owning a parser. @public */
export type TauCadTopologyDocumentBounds = {
  readonly nodes: ReadonlyArray<{ readonly meshIndex?: number }>;
  readonly meshes: ReadonlyArray<readonly TauCadTopologyPrimitiveBounds[]>;
};

const referenceIssue = (
  reference: TauCadTopologyPrimitiveRef,
  bounds: TauCadTopologyDocumentBounds,
): string | undefined => {
  const node = bounds.nodes[reference.nodeIndex];
  const primitive = bounds.meshes[reference.meshIndex]?.[reference.primitiveIndex];
  if (!node || !primitive) {
    return `references missing node ${reference.nodeIndex}, mesh ${reference.meshIndex}, primitive ${reference.primitiveIndex}`;
  }
  return node.meshIndex === reference.meshIndex
    ? undefined
    : `references mesh ${reference.meshIndex} from node ${reference.nodeIndex}, which owns mesh ${String(node.meshIndex)}`;
};

// The mechanism must pass admission, and every link component must be a declared component id.
const mechanismIssues = (mechanism: unknown, identifiers: ReadonlySet<string>): string[] => {
  if (mechanism === undefined) {
    return [];
  }
  const outcome = admitMechanism(mechanism);
  if (outcome.status === 'invalid') {
    return outcome.issues.map((issue) => `mechanism${issue.path && ` ${issue.path}`}: ${issue.message}`);
  }
  return Object.entries(outcome.mechanism.links).flatMap(([linkId, { components }]) =>
    components
      .filter((id) => !identifiers.has(id))
      .map((id) => `mechanism link ${linkId} references missing component ${id}`),
  );
};

// How many units of an edge group one vertex takes: `xyz-scalars-v1` counts each coordinate.
const edgeSpanWidth = ({ sourceRefs }: TauCadTopologyComponent): number =>
  sourceRefs?.['edgeGroupUnit'] === 'xyz-scalars-v1' ? 3 : 1;

/**
 * Validate payload hierarchy, references and mechanism against one glTF document.
 *
 * @param payload - Canonical topology payload to inspect.
 * @param bounds - Parsed glTF node, mesh, primitive, and index bounds.
 * @returns Human-readable conformance issues; empty when valid.
 * @public
 */
export const validateTauCadTopology = (
  payload: TauCadTopologyPayload,
  bounds: TauCadTopologyDocumentBounds,
): readonly string[] => {
  const issues: string[] = [];
  const identifiers = new Set<string>();
  for (const component of payload.components) {
    if (identifiers.has(component.id)) {
      issues.push(`${component.id} is duplicated`);
    }
    identifiers.add(component.id);
    const references = component.primitiveRefs ?? [];
    for (const reference of references) {
      const issue = referenceIssue(reference, bounds);
      if (issue) {
        issues.push(`${component.id} ${issue}`);
      }
    }
    if (component.parentId && !payload.components.some(({ id }) => id === component.parentId)) {
      issues.push(`${component.id} references missing parent ${component.parentId}`);
    }
    for (const childId of component.childIds ?? []) {
      if (!payload.components.some(({ id }) => id === childId)) {
        issues.push(`${component.id} references missing child ${childId}`);
      }
    }
    for (const [groups, mode, label] of [
      [component.faceGroups ?? [], 4, 'face'],
      [component.edgeGroups ?? [], 1, 'edge'],
    ] as const) {
      if (groups.length === 0) {
        continue;
      }
      const primitiveBounds = references
        .map((reference) => bounds.meshes[reference.meshIndex]?.[reference.primitiveIndex])
        .find((primitive) => primitive?.mode === mode);
      if (!primitiveBounds) {
        issues.push(`${component.id} has ${label} groups without a matching primitive`);
        continue;
      }
      const limit = primitiveBounds.indexCount * (mode === 1 ? edgeSpanWidth(component) : 1);
      for (const group of groups) {
        if (group.start + group.count > limit) {
          issues.push(`${component.id} ${label} group exceeds its primitive index count`);
        }
      }
    }
  }
  return [...issues, ...mechanismIntentIssues(payload), ...mechanismIssues(payload.mechanism, identifiers)];
};
