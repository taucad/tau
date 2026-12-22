import type { ActorRefFrom } from 'xstate';
import type { Evaluation } from '@taucad/runtime';
import type { WorkbenchView } from '@taucad/workbench';
import type { graphicsMachine } from '@taucad/viewer/machines/graphics.machine';
import { getModelInteractionUnitState } from '@taucad/viewer/machines/model-interaction.machine';
import type {
  ModelComponentActionTarget,
  ModelComponentShowInView,
} from '@taucad/workbench-panes/component-menu/component-actions';
import { defaultWorkbenchView } from '#lib/workbench-view.js';

type GraphicsRef = ActorRefFrom<typeof graphicsMachine>;
type SuccessfulEvaluation = Extract<Evaluation, { success: true }>;

/**
 * Where "Show in ‹view›" runs: the pane the menu was opened in, the file's evaluation and the project's other panes.
 */
export type ShowInViewContext = Readonly<{
  /** The pane the menu was opened in, by its view record's key in `viewGraphics` and `viewRecords`. */
  pane: string;
  entryPath: string;
  /** The file's evaluation; one that failed or has not run offers no views. */
  evaluation: Evaluation | undefined;
  /** The kernel view this pane shows. */
  shownKernelView: string | undefined;
  /** Whether this browser can draw a field view, which decides the view a pane shows when its record selects none. */
  fieldDrawable: boolean;
  /** Every pane's graphics and record, by view record id. */
  viewGraphics: ReadonlyMap<string, GraphicsRef>;
  viewRecords: ReadonlyMap<string, WorkbenchView>;
  /** Switches this pane to a kernel view of the evaluation (`undefined`: the default one). */
  switchKernelView: (kernelView: string | undefined, evaluation: SuccessfulEvaluation) => void;
}>;

/**
 * The host's "Show in ‹view›" for a pane (electronics viewer charter W7): the file's other declared views by title.
 * Showing one selects the part, and frames the selection in a pane already showing that view, or else switches this
 * pane to it and frames the selection once the view is drawn. Selection is per file (D12), so the other view already
 * holds it; the verb only brings it into sight.
 *
 * @param context - The pane, the evaluation and the project's panes.
 * @returns The verb, or `undefined` when the file declares no other view.
 */
export function createShowInView(context: ShowInViewContext): ModelComponentShowInView | undefined {
  const { evaluation, shownKernelView, fieldDrawable } = context;
  if (!evaluation?.success) {
    return undefined;
  }
  const views = evaluation.views
    .filter((view) => view.id !== shownKernelView)
    .map((view) => ({ kernelView: view.id, title: view.title }));
  if (views.length === 0) {
    return undefined;
  }
  const defaultKernelView = defaultWorkbenchView(evaluation.views, fieldDrawable)?.id;
  return {
    views,
    show: (target, view) => {
      showSelectionInView({ ...context, evaluation, defaultKernelView }, { target, kernelView: view.kernelView });
    },
  };
}

/**
 * Shows the part's selection in a kernel view of its file.
 *
 * @param context - The pane, the evaluation and the project's panes.
 * @param request - The part the menu acts on and the view to show it in.
 */
function showSelectionInView(
  context: ShowInViewContext & Readonly<{ evaluation: SuccessfulEvaluation; defaultKernelView: string | undefined }>,
  { target, kernelView }: Readonly<{ target: ModelComponentActionTarget; kernelView: string }>,
): void {
  const { graphicsRef, unitId, node } = target;
  const interaction = graphicsRef.getSnapshot().context.modelInteractionRef.getSnapshot().context;
  if (!getModelInteractionUnitState(interaction, unitId).selectedComponentIds.includes(node.id)) {
    graphicsRef.send({ type: 'selectModelComponent', unitId, componentId: node.id, source: 'viewer' });
  }
  for (const [otherPane, graphics] of context.viewGraphics) {
    const record = context.viewRecords.get(otherPane);
    if (
      otherPane !== context.pane &&
      record?.entryPath === context.entryPath &&
      (record.selectedKernelView ?? context.defaultKernelView) === kernelView
    ) {
      graphics.send({ type: 'frameModelSelection', unitId });
      return;
    }
  }
  // No pane shows the view: this one switches to it, and frames the selection in the view's first drawing.
  graphicsRef.send({ type: 'frameModelSelection', unitId, afterArtifact: true });
  context.switchKernelView(kernelView === context.defaultKernelView ? undefined : kernelView, context.evaluation);
}
