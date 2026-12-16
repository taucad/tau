import type { KnownArtifact } from '@taucad/runtime';
import type { Evaluation } from '@taucad/runtime/client';
import { canDrawFieldView } from '#lib/field-view-support.js';

/** What every view offer carries that a default choice reads. */
type ViewOffer = Pick<Extract<Evaluation, { success: true }>['views'][number], 'id' | 'mimeType'>;

const fieldMimeType: KnownArtifact['mimeType'] = 'model/vnd.tau.field+json';

/** The media the workbench viewer presents: GLB and SVG, and a field where the viewer draws on WebGPU. */
const workbenchMimeTypes: ReadonlySet<string> = new Set<KnownArtifact['mimeType']>([
  'model/gltf-binary',
  'image/svg+xml',
  fieldMimeType,
]);

/**
 * The view a workbench pane shows when none is chosen: the first offered view whose media the viewer presents. A
 * field is presentable only where the viewer draws on WebGPU; elsewhere a field kernel's meshed `model` view (GLB)
 * is taken through the ordinary mesh path (blueprint WP-13). A build that offers none of those keeps its first view,
 * so the viewer names the media it cannot draw instead of showing nothing.
 *
 * @param views - The evaluation's offered views, in the kernel's order.
 * @param fieldDrawable - Whether the viewer can draw a field view: `canDrawFieldView()` by default.
 * @returns The default view, or `undefined` when nothing is offered.
 */
export function defaultWorkbenchView<View extends ViewOffer>(
  views: readonly View[],
  fieldDrawable: boolean = canDrawFieldView(),
): View | undefined {
  return (
    views.find((view) => workbenchMimeTypes.has(view.mimeType) && (fieldDrawable || view.mimeType !== fieldMimeType)) ??
    views[0]
  );
}
