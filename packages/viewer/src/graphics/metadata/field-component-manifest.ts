import type { FieldPart } from '@taucad/field-core';
import type { GeometryComponentCapabilities, GeometryComponentManifest, GeometryComponentNode } from '@taucad/types';

const partCapabilities: GeometryComponentCapabilities = {
  canHide: true,
  canIsolate: false,
  canFocus: false,
  canAdjustOpacity: false,
  hasDrawings: false,
  hasPreciseTopology: false,
  exports: [],
};

const rootCapabilities: GeometryComponentCapabilities = { ...partCapabilities, canHide: false };

/**
 * The component manifest of a field: one model with its one part (contract v0 carries a single part). The part can
 * be selected, hovered and hidden; a field has no isolation, focus framing, opacity or export of its own yet.
 *
 * @param part - The field's part.
 * @param options - The source file and artifact key the unit is named by.
 * @returns The manifest.
 * @public
 */
export function createFieldComponentManifest(
  part: FieldPart,
  options: Readonly<{ sourceFile?: string; geometryHash?: string }> = {},
): GeometryComponentManifest {
  const rootId = part.id === 'root' ? 'model' : 'root';
  const root: GeometryComponentNode = {
    id: rootId,
    name: 'Model',
    kind: 'model',
    selector: 'root',
    childIds: [part.id],
    depth: 0,
    path: ['Model'],
    meshNodeIndices: [],
    primitiveIndices: [],
    materialIndices: [],
    capabilities: rootCapabilities,
  };
  const node: GeometryComponentNode = {
    id: part.id,
    name: part.name,
    kind: 'part',
    selector: part.id,
    parentId: rootId,
    childIds: [],
    depth: 1,
    path: ['Model', part.name],
    meshNodeIndices: [],
    primitiveIndices: [],
    materialIndices: [],
    capabilities: partCapabilities,
    ...(options.sourceFile === undefined
      ? {}
      : {
          reference: {
            scheme: 'tau-cad',
            filePath: options.sourceFile,
            componentId: part.id,
            selector: part.id,
            ...(options.geometryHash === undefined ? {} : { geometryHash: options.geometryHash }),
            label: part.name,
            kind: 'part',
          },
        }),
  };
  return {
    schemaVersion: 1,
    ...(options.sourceFile === undefined ? {} : { sourceFile: options.sourceFile }),
    ...(options.geometryHash === undefined ? {} : { geometryHash: options.geometryHash }),
    rootId,
    nodeOrder: [rootId, part.id],
    nodesById: { [rootId]: root, [part.id]: node },
    capabilities: rootCapabilities,
  };
}
