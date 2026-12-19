/* oxlint-disable no-barrel-files/no-barrel-files -- the package root is the one public entry point. */
export { admitElectrical } from '#admission.js';
export { createElectricalHitIndex } from '#hit-test.js';
export type { ElectricalHit, ElectricalHitIndex, ElectricalHitIndexOptions, ElectricalHitQuery } from '#hit-test.js';
export { isDurableElectricalId } from '#identity.js';
export { serializeElectrical } from '#serialize.js';
export { electricalSvgAttributes, electricalSvgMajorVersion, electricalSvgMetadataType } from '#svg.js';
export { validateTauElectrical } from '#validation.js';
export {
  electricalBoardIdSchema,
  electricalComponentIdSchema,
  electricalLayerIdSchema,
  electricalMarkerIdSchema,
  electricalNetIdSchema,
  electricalPadIdSchema,
  electricalPourIdSchema,
  electricalTraceIdSchema,
  electricalViaIdSchema,
} from '#types.js';
export type {
  AdmitElectricalOutcome,
  ElectricalBoard,
  ElectricalBoardBinding,
  ElectricalBoardId,
  ElectricalComponent,
  ElectricalComponentId,
  ElectricalComponentSide,
  ElectricalIssue,
  ElectricalIssueCode,
  ElectricalLayer,
  ElectricalLayerId,
  ElectricalLayerKind,
  ElectricalLimits,
  ElectricalMarker,
  ElectricalMarkerId,
  ElectricalMarkerSeverity,
  ElectricalNet,
  ElectricalNetId,
  ElectricalObjectId,
  ElectricalPad,
  ElectricalPadId,
  ElectricalPoint,
  ElectricalPolyline,
  ElectricalPour,
  ElectricalPourId,
  ElectricalShape,
  ElectricalSide,
  ElectricalTrace,
  ElectricalTraceId,
  ElectricalVia,
  ElectricalViaId,
  TauElectricalCarrier,
  TauElectricalPayload,
} from '#types.js';
