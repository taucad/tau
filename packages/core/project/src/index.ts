export {
  convertLegacyProjectManifestBytes,
  mainEntryPath,
  parseProjectManifestBytes,
  projectManifestMaxBytes,
  projectManifestSchema,
  projectManifestSchemaUrl,
  projectRelativePathSchema,
  projectToManifest,
  serializeProjectManifest,
} from '#project-manifest.js';
export { projectIdSchema } from '#project-id-schema.js';
export type { ProjectId } from '#project-id-schema.js';
export type {
  LegacyProjectManifestConversionResult,
  ProjectManifest,
  ProjectManifestParseIssue,
  ProjectManifestParseResult,
} from '#project-manifest.js';
