/**
 * Tau glTF extension carrying CAD component and topology metadata.
 *
 * The extension is optional for mesh-only consumers. Tau uses it when present
 * to map rendered meshes back to CAD components, BRep face/edge ids, and
 * component-level capabilities.
 *
 * @public
 */
export const tauCadTopologyExtension = 'TAU_cad_topology';

/**
 * Tau glTF extension carrying a board's electrical document (`TAU_electrical` version 1): nets, pads, copper, layers
 * and check markers, joined to `TAU_cad_topology` components by id. The payload sits in a bufferView with the bytes the
 * PCB SVG's metadata block carries; each board's frame is bound to a node. Never required: any glTF reader loads the
 * model without it.
 *
 * @public
 */
export const tauElectricalExtension = 'TAU_electrical';

/**
 * Zoo/KittyCAD glTF extension carrying source BREP topology.
 *
 * Tau preserves this provider-authored extension and translates it into
 * `TAU_cad_topology` for render-time component interaction.
 *
 * @public
 */
export const kittyCadBoundaryRepresentationExtension = 'KITTYCAD_boundary_representation';
