/**
 * The workbench's field pictures (Tau Brain `research/wgsl-kernel-gpu-render-output-blueprint.md`, WP-12). A field
 * draws through the image service's `field` edges; when the service estimates it too costly to march (`cost`), the
 * picture comes from the kernel's meshed `model` view, the GLB its mesher writes.
 */

import type { Evaluation, Rendering, RuntimeDocument } from '@taucad/runtime';
import { asKnownArtifact } from '@taucad/runtime/types';
import { HeadlessImageError } from '#services/headless-image.service.js';

/** A WGSL field's media type. */
export const fieldMimeType = 'model/vnd.tau.field+json';

/** Whether an image service error refuses a field as too costly to march, so its mesh draws the picture. */
export const isFieldCostRefusal = (error: unknown): boolean =>
  error instanceof HeadlessImageError && error.code === 'cost';

/**
 * Render the field kernel's meshed `model` view on the open document and return its GLB.
 *
 * @param document - The CAD unit's open document.
 * @param evaluation - Its committed evaluation, which lists the views.
 * @param options - `fieldRendering`, the refused field picture, whose evaluation the mesh must be of too,
 *   and `signal`, which cancels the rendering.
 * @returns The GLB bytes and the rendering hash.
 */
export const renderFieldMeshView = async (
  document: Pick<RuntimeDocument, 'view'> | undefined,
  evaluation: Evaluation | undefined,
  { fieldRendering, signal }: Readonly<{ fieldRendering: Pick<Rendering, 'evaluationId'>; signal?: AbortSignal }>,
): Promise<Readonly<{ content: Uint8Array<ArrayBuffer>; hash: string }>> => {
  const offer = evaluation?.success
    ? evaluation.views.find((view) => view.mimeType === 'model/gltf-binary')
    : undefined;
  if (!document || !evaluation || !offer) {
    throw new Error('This field is too costly to draw as a field, and its model offers no mesh to draw instead.');
  }
  /* A held or selected field from an older evaluation has no mesh in the document's current one. */
  if (evaluation.id !== fieldRendering.evaluationId) {
    throw new DOMException('The field mesh was superseded by a newer evaluation.', 'AbortError');
  }
  const view = document.view(offer.id);
  try {
    const projected = await view.rendering(signal === undefined ? {} : { signal });
    if (projected.superseded) {
      throw new DOMException('The field mesh was superseded.', 'AbortError');
    }
    const { rendering } = projected;
    /* The view follows the document's latest evaluation; a mesh of a newer one is not this field's picture. */
    if (rendering.evaluationId !== evaluation.id) {
      throw new DOMException('The field mesh was superseded by a newer evaluation.', 'AbortError');
    }
    if (!rendering.success) {
      throw new Error(rendering.issues.map((issue) => issue.message).join('; ') || 'The field mesh failed.');
    }
    const artifact = asKnownArtifact(rendering.artifact);
    if (artifact?.mimeType !== 'model/gltf-binary') {
      throw new Error(`The field's model view gave ${rendering.artifact.mimeType}, not a GLB.`);
    }
    return { content: artifact.content, hash: rendering.hash };
  } finally {
    view.close();
  }
};
