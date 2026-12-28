import type { ProjectManifest } from '@taucad/project-core';
import type { WorkingCopyId } from '@taucad/project-core/project-id';

/**
 * Runtime view of one project on this device: its manifest, and the key of the working copy it was read from. The project's
 * own id is not here: `tau.json` holds none, and two copies of one project have different keys. Never serialized directly.
 *
 * @public
 */
export type Project = ProjectManifest & { readonly id: WorkingCopyId };

/** @public */
export type File = {
  content: Uint8Array<ArrayBuffer>;
  // Could add metadata in the future
  lastModified?: number;
  size?: number;
};
