import replicadModelRaw from '#generated/replicad/model.bundled.json?raw';
import geospecRaw from '#generated/geospec/geospec.bundled.json?raw';
import paramsRaw from '#generated/params/params.bundled.json?raw';
import kinematicsRaw from '#generated/kinematics/kinematics.bundled.json?raw';
import type { BundledTypesPackageMap } from '#bundled-types.types.js';

const parseAuthoringTypesMap = (raw: string): BundledTypesPackageMap => JSON.parse(raw) as BundledTypesPackageMap;

/** GeoSpec authoring declarations for the TypeScript service and VM-authored project files. @public */
export const geospecTypes: BundledTypesPackageMap = parseAuthoringTypesMap(geospecRaw);

/** Mechanism authoring declarations (`@taucad/kinematics` types and `@taucad/spatial`). @public */
export const kinematicsTypes: BundledTypesPackageMap = parseAuthoringTypesMap(kinematicsRaw);

/** What a model says of its parameters (`@taucad/params`). @public */
export const paramsTypes: BundledTypesPackageMap = parseAuthoringTypesMap(paramsRaw);

/** All authoring type maps, ready for `/node_modules` mounting. @public */
export const authoringTypeMaps: readonly BundledTypesPackageMap[] = [
  geospecTypes,
  kinematicsTypes,
  paramsTypes,
  parseAuthoringTypesMap(replicadModelRaw),
];
