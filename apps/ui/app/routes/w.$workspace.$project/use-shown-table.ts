import { useState } from 'react';
import { useSelector } from '@xstate/react';
import type { Evaluation, Rendering } from '@taucad/runtime';
import { useOptionalGraphicsSelector } from '@taucad/viewer/hooks/use-graphics';
import { selectCanvasBackend } from '@taucad/viewer/machines/canvas.machine';

/**
 * The evaluation whose BRep table is on a pane's screen, for its unit: a parameter drag gives the kernel its next sample
 * once every pane that shows a table has the last one's. While the next table is on its way the answer is still the one
 * on screen. There is none once the pane changes view, its view fails, or its viewer refuses the table or draws nothing.
 *
 * @param pane - The rendering the pane shows. `view` is the view it asks for now, and `isFailed` says that this view
 *   failed for the current build.
 * @returns The evaluation, or `undefined` for a pane no drag waits for.
 */
export function useShownTable({
  rendering,
  view,
  isFailed,
}: Readonly<{ rendering: Rendering | undefined; view: string | undefined; isFailed: boolean }>):
  | Evaluation['id']
  | undefined {
  const settledKey = useOptionalGraphicsSelector((state) => state.context.brepTablePresentedKey, undefined);
  const isDrawn = useOptionalGraphicsSelector((state) => state.context.brepTablePresentedModel !== undefined, false);
  const canvasRef = useOptionalGraphicsSelector((state) => state.context.canvas?.ref, undefined);
  const isCanvasDrawing = useSelector(canvasRef, (snapshot) => selectCanvasBackend(snapshot) !== undefined);
  const [last, setLast] = useState<Evaluation['id'] | undefined>(undefined);
  let shown: Evaluation['id'] | undefined;
  if (
    rendering?.success === true &&
    rendering.artifact.mimeType === 'model/vnd.tau.brep-table' &&
    rendering.view === view &&
    !isFailed &&
    isCanvasDrawing
  ) {
    const drawn = isDrawn ? rendering.evaluationId : undefined;
    shown = settledKey === rendering.hash ? drawn : last;
  }
  if (shown !== last) {
    setLast(shown);
  }
  return shown;
}
