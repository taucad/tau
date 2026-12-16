import type { KnownArtifact } from '@taucad/runtime';
import type { Evaluation } from '@taucad/runtime/client';

/** What every view offer carries that a default choice reads. */
type ViewOffer = Pick<Extract<Evaluation, { success: true }>['views'][number], 'id' | 'mimeType'>;

/** The media the workbench viewer presents: GLB and SVG, and a field on WebGPU (a stated condition elsewhere). */
const workbenchMimeTypes: ReadonlySet<string> = new Set<KnownArtifact['mimeType']>([
  'model/gltf-binary',
  'image/svg+xml',
  'model/vnd.tau.field+json',
]);

/**
 * The view a workbench pane shows when none is chosen: the first offered view whose media the viewer presents. A
 * build that offers none of those keeps its first view, so the viewer names the media it cannot draw instead of
 * showing nothing.
 *
 * @param views - The evaluation's offered views, in the kernel's order.
 * @returns The default view, or `undefined` when nothing is offered.
 */
export function defaultWorkbenchView<View extends ViewOffer>(views: readonly View[]): View | undefined {
  return views.find((view) => workbenchMimeTypes.has(view.mimeType)) ?? views[0];
}
