import type { GeometryComponentManifest, GeometryComponentNode } from '@taucad/types';
import { instanceTransform, transformBox } from '@taucad/brep-table-core';
import type { FaceTable } from '@taucad/brep-table-core';
import { transformMechanism } from '@taucad/kinematics';
import type { Mechanism, TransformMechanismInput } from '@taucad/kinematics';
import {
  admitComponentMechanism,
  createCapabilities,
  dedupeComponentId,
} from '#graphics/metadata/component-manifest.utils.js';
import { drawnInstancesOf } from '#graphics/three/materials/brep-table-pack.js';

const rootId = 'root';

const capabilities = createCapabilities(true);

/**
 * The components of a face table: its manifest, and the component each drawn instance is.
 *
 * @public
 */
export type BrepTableComponents = Readonly<{
  manifest: GeometryComponentManifest;
  /** The component of a drawn instance, by its index in the table; hidden and operand instances have none. */
  componentIds: ReadonlyMap<number, string>;
  /** The mechanism of `manifest`, by what the table names it: a later table of the same one keeps the object. */
  mechanism?: Readonly<{ ref: string; value: Mechanism }>;
}>;

/** Table space to glTF space, as the column-major matrix `transformMechanism` takes. */
const tableToGltf: NonNullable<TransformMechanismInput['matrix']> = [1, 0, 0, 0, 0, 0, -1, 0, 0, 1, 0, 0, 0, 0, 0, 1];

/**
 * The mechanism a table carries, in glTF space as the same build's glTF has it, so the joints keep their coordinates in a
 * change of view. A table that only names one (`ref` with no `value`) has none to play.
 */
const mechanismOf = (
  { header }: FaceTable,
  componentIds: ReadonlySet<string>,
  previous: BrepTableComponents['mechanism'],
): BrepTableComponents['mechanism'] => {
  const { ref, value } = header.mechanism ?? {};
  const mechanism = admitComponentMechanism(value, componentIds, 'table');
  if (ref === undefined || mechanism === undefined) {
    return undefined;
  }
  if (previous?.ref === ref) {
    return previous;
  }
  const outcome = transformMechanism({
    mechanism,
    units: { length: 'm', angle: mechanism.units.angle },
    matrix: tableToGltf,
  });
  return outcome.status === 'invalid' ? undefined : { ref, value: outcome.mechanism };
};

/** An instance's box in glTF space, metres and +y up: table millimetres `(x, y, z)` are `(x, z, -y) / 1000` there. */
const gltfBoundsOf = (table: FaceTable, instance: number, part: number): GeometryComponentNode['bounds'] => {
  const [x0, y0, z0, x1, y1, z1] = transformBox(table.header.parts[part]!.bounds, instanceTransform(table, instance));
  const min: [number, number, number] = [x0 / 1000, z0 / 1000, -y1 / 1000];
  const max: [number, number, number] = [x1 / 1000, z1 / 1000, -y0 / 1000];
  return {
    min,
    max,
    center: [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2],
    radius: Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]) / 2,
  };
};

/**
 * The component manifest of a face table, with the ids the same build's glTF has (blueprint A16): a component selected in
 * one view is the component of the other, and nothing that reads the manifest knows which view is on screen.
 *
 * @param table - A validated table.
 * @param options - The source file and artifact key the unit is named by, and the mechanism of the table before this one:
 *   the same one stays the same object, so a clip that plays goes on.
 * @returns The manifest and each drawn instance's component.
 * @public
 */
export const createBrepTableComponents = (
  table: FaceTable,
  options: Readonly<{
    sourceFile?: string;
    geometryHash?: string;
    mechanism?: BrepTableComponents['mechanism'];
  }> = {},
): BrepTableComponents => {
  const { parts, instances } = table.header;
  const usedIds = new Map<string, number>([[rootId, 1]]);
  const componentIds = new Map<number, string>();
  const nodes: GeometryComponentNode[] = [];
  for (const { instance, part } of drawnInstancesOf(table)) {
    const { componentId, selector, name: partName } = parts[part]!;
    const name = instances[instance]!.name ?? partName;
    const id = dedupeComponentId(instances[instance]!.componentId ?? componentId, usedIds);
    componentIds.set(instance, id);
    nodes.push({
      id,
      name,
      kind: 'part',
      selector,
      parentId: rootId,
      childIds: [],
      depth: 1,
      path: ['Model', name],
      meshNodeIndices: [],
      primitiveIndices: [],
      materialIndices: [],
      bounds: gltfBoundsOf(table, instance, part),
      capabilities,
      ...(options.sourceFile === undefined
        ? {}
        : {
            reference: {
              scheme: 'tau-cad',
              filePath: options.sourceFile,
              componentId: id,
              selector,
              ...(options.geometryHash === undefined ? {} : { geometryHash: options.geometryHash }),
              label: name,
              kind: 'part',
            },
          }),
    });
  }
  const root: GeometryComponentNode = {
    id: rootId,
    name: 'Model',
    kind: 'model',
    selector: 'root',
    childIds: nodes.map(({ id }) => id),
    depth: 0,
    path: ['Model'],
    meshNodeIndices: [],
    primitiveIndices: [],
    materialIndices: [],
    capabilities,
  };
  const mechanism = mechanismOf(table, new Set(componentIds.values()), options.mechanism);
  return {
    manifest: {
      schemaVersion: 1,
      ...(options.sourceFile === undefined ? {} : { sourceFile: options.sourceFile }),
      ...(options.geometryHash === undefined ? {} : { geometryHash: options.geometryHash }),
      rootId,
      nodeOrder: [rootId, ...nodes.map(({ id }) => id)],
      nodesById: Object.fromEntries([root, ...nodes].map((node) => [node.id, node])),
      capabilities,
      ...(mechanism === undefined ? {} : { mechanism: mechanism.value }),
    },
    componentIds,
    ...(mechanism === undefined ? {} : { mechanism }),
  };
};
