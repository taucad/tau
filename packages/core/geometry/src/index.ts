// GlTF extension contract
export { allExtensions } from '#gltf.extensions.js';
export {
  KittyCadBoundaryRepresentation,
  KittyCadBrepNode,
  KittyCadBrepRoot,
  registerTauGltfExtensions,
  TauCadTopology,
  TauCadTopologyRoot,
  TauElectrical,
  TauElectricalRoot,
} from '#extensions/index.js';
export type { TauElectricalBinding } from '#extensions/index.js';
export type {
  TauCadTopologyComponent,
  TauCadTopologyEdgeGroup,
  TauCadTopologyExport,
  TauCadTopologyFaceGroup,
  TauCadTopologyPayload,
  TauCadTopologyPrimitiveRef,
} from '#extensions/tau-cad-topology.types.js';
export { validateTauCadTopology } from '#extensions/tau-cad-topology-validation.js';
export type {
  TauCadTopologyDocumentBounds,
  TauCadTopologyPrimitiveBounds,
} from '#extensions/tau-cad-topology-validation.js';

// GlTF IO + document transforms
export { createNodeIo } from '#gltf.utils.js';
export { readGltfSceneBounds } from '#gltf-scene-bounds.js';
export type { ReadGltfSceneBoundsOptions } from '#gltf-scene-bounds.js';
export {
  createCoordinateTransform,
  createReverseCoordinateTransform,
  createScalingTransform,
} from '#gltf.transforms.js';

// Serialized-bytes pipeline
export { detectEdges } from '#utils/edge-detection.js';
export type { EdgeDetectionResult } from '#utils/edge-detection.js';
export { embedGltfResources } from '#utils/gltf-embed.js';
export { normalizeGltfGeometryNames } from '#utils/gltf-geometry-name-normalizer.js';
export { transformGltfExportBytes } from '#utils/gltf-export-transform.js';
export { readMechanismExport, toMechanismKernelIssue } from '#utils/mechanism-export.js';
export type {
  ReadMechanismExportInput,
  ReadMechanismExportOutcome,
  ToMechanismKernelIssueInput,
} from '#utils/mechanism-export.js';

// Import staging
export { createImportFileInventory } from '#import-file-inventory.js';
export type { ImportFileInventory } from '#import-file-inventory.js';
export { ImportLoader } from '#import-loader.js';
export type { ImportFile } from '#import-loader.js';
export type { FileResolver } from '#file-resolver.types.js';

// GLB writing
export {
  createEmptyGlb,
  createEmptyGltf,
  createEmptyGltfGeometry,
  writeGlb,
  writeGltfJson,
} from '#utils/glb-writer.js';
export type { GlbInput, GlbManifoldTopology, GlbMaterial, GlbNode, GlbPrimitive } from '#utils/glb-writer.js';
export type { GlbImage, GlbResources } from '#utils/glb-material.js';
export { validateGlbMaterial, validateGlbResources } from '#utils/glb-material.js';
export {
  isClosedTriangleMesh,
  markClosedGlbMeshesSingleSided,
  markClosedMeshesSingleSided,
} from '#utils/closed-mesh.js';
export type { TriangleMeshPart } from '#utils/closed-mesh.js';

// Names
export {
  formatComponentId,
  formatNamedComponentId,
  formatNodeSelector,
  formatPrimitiveSelector,
  uniqueComponentId,
} from '#utils/component-names.js';
export { formatShapeName, isLegacyGeneratedShapeName, resolveShapeName, uniqueShapeName } from '#utils/shape-names.js';

export { createCreasedMesh } from '#utils/creased-mesh.js';
export { createMeshGlb } from '#utils/mesh-glb.js';
export type { MeshGlbOptions, MeshPiece, MillimetreMesh } from '#utils/mesh-glb.js';
export type { CreasedMesh } from '#utils/creased-mesh.js';

// Materials
export { engineeringMaterial, engineeringMaterials } from '#utils/engineering-materials.js';
export type { EngineeringMaterial, MaterialLook, MaterialPicture } from '#utils/engineering-materials.js';

// Color
export { linearToSrgb, srgbHexToLinearTuple, srgbToLinear, srgbTupleToLinear } from '#utils/color-space.js';

// Coordinate/unit transforms
export {
  compactTriangleIndices,
  transformNormalArray,
  transformVectorArrayChecked,
  transformVertexArray,
} from '#geometry-transform.utils.js';
export type {
  GeometryOutputTransformOptions,
  OutputCoordinateSystem,
  OutputLengthUnit,
} from '#geometry-transform.utils.js';

export type {
  JointInterface,
  JointEndpoint,
  MechanismConnection,
  MechanismIntent,
  MechanismDiagnostic,
} from '#extensions/mechanism-intent.types.js';
