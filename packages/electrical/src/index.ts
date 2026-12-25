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
} from '#electrical-ids.js';
export type {
  AdmitElectricalOutcome,
  ElectricalBoard,
  ElectricalBoardBinding,
  ElectricalComponent,
  ElectricalComponentSide,
  ElectricalIssue,
  ElectricalIssueCode,
  ElectricalLayer,
  ElectricalLayerKind,
  ElectricalLimits,
  ElectricalMarker,
  ElectricalMarkerSeverity,
  ElectricalNet,
  ElectricalPad,
  ElectricalPoint,
  ElectricalPolyline,
  ElectricalPour,
  ElectricalShape,
  ElectricalSide,
  ElectricalTrace,
  ElectricalVia,
  TauElectricalCarrier,
  TauElectricalPayload,
} from '#types.js';
export type {
  ElectricalBoardId,
  ElectricalComponentId,
  ElectricalLayerId,
  ElectricalMarkerId,
  ElectricalNetId,
  ElectricalObjectId,
  ElectricalPadId,
  ElectricalPourId,
  ElectricalTraceId,
  ElectricalViaId,
} from '#electrical-ids.js';
