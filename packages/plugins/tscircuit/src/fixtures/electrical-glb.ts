/**
 * Reads a board GLB's part and electrical metadata the way a third-party reader would: glTF-Transform with Tau's
 * extensions registered, the electrical document admitted from its bytes, and both payloads validated against the
 * file's own nodes, meshes and component ids (electronics viewer charter W2).
 */

import { admitElectrical, validateTauElectrical } from '@taucad/electrical';
import type { ElectricalBoardBinding, TauElectricalPayload } from '@taucad/electrical';
import { createNodeIo, validateTauCadTopology } from '@taucad/geometry-core';
import type { TauCadTopologyPayload, TauCadTopologyRoot, TauElectricalRoot } from '@taucad/geometry-core';
import { tauCadTopologyExtension, tauElectricalExtension } from '@taucad/runtime/types';

/** What a board GLB says about itself. */
export type ElectricalGlb = {
  readonly topology: TauCadTopologyPayload | undefined;
  readonly electrical: TauElectricalPayload | undefined;
  /** The electrical document's text, as the bufferView holds it. */
  readonly text: string | undefined;
  /** Every problem `validateTauCadTopology`, admission and `validateTauElectrical` find. */
  readonly issues: readonly string[];
  /** `tauElectricalRole/tauElectricalSide` of each primitive of the board component, in order. */
  readonly boardRoles: readonly string[];
};

/**
 * Read and check a GLB's metadata.
 *
 * @param glb - The final GLB bytes.
 * @returns The payloads and every issue found.
 */
export const readElectricalGlb = async (glb: Uint8Array<ArrayBuffer>): Promise<ElectricalGlb> => {
  const io = await createNodeIo();
  const document = await io.readBinary(glb);
  const root = document.getRoot();
  const nodes = root.listNodes();
  const meshes = root.listMeshes();
  const topology = root.getExtension<TauCadTopologyRoot>(tauCadTopologyExtension)?.getPayload() as
    | TauCadTopologyPayload
    | undefined;
  const issues: string[] = topology
    ? [
        ...validateTauCadTopology(topology, {
          nodes: nodes.map((node) => {
            const mesh = node.getMesh();
            return mesh ? { meshIndex: meshes.indexOf(mesh) } : {};
          }),
          meshes: meshes.map((mesh) =>
            mesh.listPrimitives().map((primitive) => ({
              mode: primitive.getMode(),
              indexCount: (primitive.getIndices() ?? primitive.getAttribute('POSITION'))?.getCount() ?? 0,
            })),
          ),
        }),
      ]
    : [`${tauCadTopologyExtension} is missing`];
  const electricalRoot = root.getExtension<TauElectricalRoot>(tauElectricalExtension);
  const text = electricalRoot ? new TextDecoder().decode(electricalRoot.getPayload()) : undefined;
  let electrical: TauElectricalPayload | undefined;
  if (electricalRoot && text !== undefined) {
    const outcome = admitElectrical(text);
    if (outcome.status === 'admitted') {
      electrical = outcome.payload;
      const boards: Record<string, ElectricalBoardBinding> = Object.fromEntries(
        electricalRoot
          .listBindings()
          .map(({ board, node, matrix }) => [board, { node: nodes.indexOf(node), matrix: [...matrix] }]),
      );
      issues.push(
        ...outcome.warnings.map(({ code, path }) => `${code} at ${path}`),
        ...validateTauElectrical(electrical, {
          componentIds: topology?.components.map(({ id }) => id) ?? [],
          nodeCount: nodes.length,
          boards,
        }).map(({ code, path }) => `${code} at ${path}`),
      );
    } else {
      issues.push(...outcome.issues.map(({ code, path }) => `${code} at ${path}`));
    }
  }
  const board = topology?.components.find(({ id }) => id === 'component:board');
  const boardRoles = (board?.primitiveRefs ?? []).flatMap(({ meshIndex, primitiveIndex }) => {
    const extras = meshes[meshIndex]?.listPrimitives()[primitiveIndex]?.getExtras() ?? {};
    const role: unknown = extras['tauElectricalRole'];
    const side: unknown = extras['tauElectricalSide'];
    return typeof role === 'string' ? [typeof side === 'string' ? `${role}/${side}` : role] : [];
  });
  return { topology, electrical, text, issues, boardRoles };
};
