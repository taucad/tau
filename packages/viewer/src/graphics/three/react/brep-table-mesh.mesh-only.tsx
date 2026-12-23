import type { BrepTableMeshProperties } from '#graphics/three/react/brep-table-mesh.jsx';

/**
 * Stands in for `brep-table-mesh.tsx` in a host that shows only the mesh view of a build (the agent plugin's
 * single-file page, charter D25 and W60): that page's build aliases this module in place of the real one, so the
 * table presenter, its WGSL and the table validator stay out of the page. `CadViewer` reads the flag and sends a
 * `brep-table` artifact to the Model view; this component is never mounted.
 *
 * @public
 */
// oxlint-disable-next-line typescript/no-inferrable-types -- widened: the mesh-only module's value is the other one.
export const hasBrepTablePresenter: boolean = false;

/**
 * Starts nothing: the host loads no table.
 *
 * @public
 */
export const warmBrepTables = (): void => {
  // No table, no worker.
};

/**
 * Draws nothing: the host has no table presenter.
 *
 * @param _props - The props of the real component, unused.
 * @returns Nothing.
 * @public
 */
export function BrepTableMesh(_props: BrepTableMeshProperties): React.ReactNode {
  return undefined;
}
