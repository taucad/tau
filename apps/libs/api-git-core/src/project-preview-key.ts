/*
 * A catalog preview's place and size (DC1). Apart from its writer
 * (`project-preview-store.ts`) so tau-api, which only reads it, reaches no
 * write under `repos/`.
 */

import type { ProjectRepositoryId } from '#project-repository-id.js';
import type { UserId } from '@taucad/types/user-id';

/**
 * A catalog image is bounded separately from optional generated exports. The preview is the project's NanoRaster
 * thumbnail as written (1536 × 1152 WebP at quality 0.95, twice the largest card slot); the 116 example thumbnails
 * measure 50 KiB at the median and 213 KiB at the largest, so 1 MiB leaves headroom for busy models.
 */
export const projectPreviewMaximumBytes = 1024 * 1024;

/** A catalog preview's largest width: the project thumbnail's. */
export const projectPreviewMaximumWidth = 1536;

/** A catalog preview's largest height: the project thumbnail's. */
export const projectPreviewMaximumHeight = 1152;

/**
 * @param input - The project's owner and id.
 * @returns The preview's key in the private `tenants` namespace.
 */
export const projectPreviewKey = (input: {
  readonly ownerId: UserId;
  readonly projectId: ProjectRepositoryId;
}): string => `${input.ownerId}/repos/${input.projectId}/catalog-preview.webp`;

/**
 * Injection token for the preview writer: tau-storage's in tau-api (DC1). Here, not beside the writer in
 * `project-preview-store.ts`, so binding it reaches no write.
 */
export const previewWriterKey = Symbol('PreviewWriter');
