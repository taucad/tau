export { combineAnchors } from '#anchors.js';
export type { AnchoredWords, TableAnchor } from '#anchors.js';
export { applyOutputs } from '#apply.js';
export type { AppliedOutputs, ApplyOutputsInput, OutputValues, WordRange } from '#apply.js';
export { artifactIssueCodes } from '#artifact.js';
export type {
  AnchorsArtifact,
  ArtifactChecked,
  ArtifactIssueCode,
  ArtifactOutput,
  ArtifactProducer,
  ArtifactSolve,
  ParametricArtifact,
  ParametricInput,
  ParametricIssueCode,
  TableArtifact,
  TracedArtifact,
  WritableSection,
} from '#artifact.js';
export { readParametricArtifact } from '#artifact-read.js';
export { writeParametricArtifact, writeParametricArtifactSteps } from '#artifact-write.js';
export { compareOutputs } from '#compare.js';
export type { CompareOptions, DrawnOutputs, OutputComparison } from '#compare.js';
export {
  brepTableKind,
  brepTableMediaType,
  curveType,
  faceFlag,
  faceKind,
  faceTableFormat,
  faceTableLimits,
  faceTableMagic,
  none,
  parametricFormat,
  parametricLimits,
  programSections,
} from '#constants.js';
export type { CurveType, FaceKind, PartSection, ProgramSection, SectionElement, SectionName } from '#constants.js';
export { readContainer } from '#container.js';
export type { Container } from '#container.js';
export { recomputeDerived } from '#derived.js';
export { createDrawnCheck } from '#drawn-check.js';
export type { DrawnCheck, DrawnFinding } from '#drawn-check.js';
export { unsoundSlots } from '#drawn-slots.js';
export type { DrawnProgram, UnsoundSlots } from '#drawn-slots.js';
export { mechanismReference } from '#header.js';
export type { Box3, FaceTableHeader, PartCounts, SectionEntry, TableMechanism } from '#header.js';
export { buildFaceHierarchy, buildHierarchy, buildInstanceHierarchy, instanceTransform } from '#hierarchy.js';
export type { Hierarchy, HierarchyOptions } from '#hierarchy.js';
export { identityTransform } from '#input.js';
export type {
  BooleanTreeInput,
  FaceTableInput,
  FaceTablePartInput,
  InstanceInput,
  MaterialInput,
  OrdinalIds,
  PartShadows,
  Transform,
} from '#input.js';
export { crossSurface, intersectRay } from '#intersect.js';
export type { IntersectOptions, RayHit, SurfaceCrossing } from '#intersect.js';
export { hostTableIssueCodes, sortIssues, tableIssueCodes, toRead } from '#issues.js';
export type { ContractIssue, Read, TableIssue, TableIssueCode } from '#issues.js';
export { normalizeFrames } from '#normalize.js';
export { structurePreimage, structureSignature } from '#signature.js';
export type { Frame, PartWords } from '#records.js';
export { evaluateSurface, readSurface } from '#surface.js';
export type { BezierPatch, Surface, Vector3 } from '#surface.js';
export { partWordsOf } from '#table.js';
export type { FaceTable } from '#table.js';
export { readFaceTable, readFaceTableBody, validateFaceTable } from '#validate.js';
export type { ValidateOptions } from '#validate.js';
export { transformBox, writeFaceTable } from '#writer.js';
