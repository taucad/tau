// Types
export type * from '#types/api.types.js';
export type * from '#types/cad.types.js';
export type * from '#types/code.types.js';
export type * from '#types/constant.types.js';
export type * from '#types/file.types.js';
export type * from '#types/filesystem.types.js';
export type * from '#types/fs-utils.types.js';
export type * from '#types/graphics.types.js';
export type * from '#types/geometry-component.types.js';
export type * from '#types/id.types.js';
export type * from '#types/json-value.types.js';
export type * from '#types/logger.types.js';
export type * from '#types/mime-types.types.js';
export type * from '#types/project.types.js';
export type * from '#types/publication.types.js';
export type * from '#types/schema.types.js';
export {
  checkProjectManifestReplacement,
  convertLegacyProjectManifestBytes,
  describeProjectManifestIssue,
  migratedWorkingCopyId,
  parseProjectManifestBytes,
  projectIdSchema,
  projectManifestMaxBytes,
  projectManifestSchema,
  projectManifestSchemaUrl,
  projectRelativePathSchema,
  projectToManifest,
  readProjectManifestBytes,
  serializeProjectManifest,
} from '#schemas/project-manifest.schema.js';
export type {
  ProjectId,
  ProjectManifest,
  ProjectManifestParseIssue,
  ProjectManifestParseResult,
  ProjectManifestReadResult,
  WorkingCopyId,
} from '#schemas/project-manifest.schema.js';
export {
  parseWorkspaceMarker,
  serializeWorkspaceMarker,
  workspaceMarkerPath,
  workspaceMarkerSchema,
  workspaceMarkerSchemaUrl,
} from '#schemas/workspace-marker.schema.js';
export type { WorkspaceMarker } from '#schemas/workspace-marker.schema.js';
/* The workspace id kind, declared in the shared core the marker's schema reads it from (branded ids ID5). */
export { workspaceIdSchema } from '@taucad/project-core/workspace-id';
export type { WorkspaceId } from '@taucad/project-core/workspace-id';
export {
  fileParameterEntrySchema,
  getActiveGroupValues,
  parameterEntryPath,
  parametersDirectory,
} from '#schemas/file-parameter-entry.schema.js';
export type { FileParameterEntry, ParameterGroup } from '#schemas/file-parameter-entry.schema.js';

export type * from '#types/machine-settings.types.js';
