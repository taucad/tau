import { isGpuPresentedArtifact } from '@taucad/runtime/types';
import type { KnownArtifact } from '@taucad/runtime/types';
import type { Evaluation } from '@taucad/runtime/client';
import { canDrawFieldView } from '#lib/field-view-support.js';

/** What every view offer carries that a default choice reads. */
type ViewOffer = Pick<Extract<Evaluation, { success: true }>['views'][number], 'id' | 'mimeType'>;

const fieldMimeType: KnownArtifact['mimeType'] = 'model/vnd.tau.field+json';

/** The mesh and drawing media the workbench viewer presents. */
const meshMimeTypes: ReadonlySet<string> = new Set<KnownArtifact['mimeType']>(['model/gltf-binary', 'image/svg+xml']);

/**
 * Whether a view may open by default. A mesh or a drawing may. Of the GPU-presented kinds, a field may where the viewer
 * draws on WebGPU; any other (a BRep table) is reached by choice only, after the kernel's mesh view (D24 until gate
 * GH).
 */
const isDefaultCandidate = (view: ViewOffer, fieldDrawable: boolean): boolean =>
  isGpuPresentedArtifact(view) ? fieldDrawable && view.mimeType === fieldMimeType : meshMimeTypes.has(view.mimeType);

/**
 * The view a workbench pane shows when none is chosen: the first offered view whose media the viewer presents. A
 * field is presentable only where the viewer draws on WebGPU; elsewhere a field kernel's meshed `model` view (GLB)
 * is taken through the ordinary mesh path (blueprint WP-13). A build that offers none of those keeps its first view,
 * so the viewer names the media it cannot draw instead of showing nothing, but a GPU-presented kind held back from
 * the default (a BRep table) is never that view.
 *
 * @param views - The evaluation's offered views, in the kernel's order.
 * @param fieldDrawable - Whether the viewer can draw a field view: `canDrawFieldView()` by default.
 * @returns The default view, or `undefined` when nothing that may open by default is offered.
 */
export function defaultWorkbenchView<View extends ViewOffer>(
  views: readonly View[],
  fieldDrawable: boolean = canDrawFieldView(),
): View | undefined {
  return (
    views.find((view) => isDefaultCandidate(view, fieldDrawable)) ??
    views.find((view) => !isGpuPresentedArtifact(view) || view.mimeType === fieldMimeType)
  );
}
