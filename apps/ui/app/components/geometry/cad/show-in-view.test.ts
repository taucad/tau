import { describe, expect, it, vi } from 'vitest';
import { createActor } from 'xstate';
import { graphicsMachine } from '@taucad/viewer/machines/graphics.machine';
import { modelInteractionMachine } from '@taucad/viewer/machines/model-interaction.machine';
import type { ModelComponentActionTarget } from '@taucad/workbench-panes/component-menu/component-actions';
import { createShowInView } from '#components/geometry/cad/show-in-view.js';
import type { ShowInViewContext } from '#components/geometry/cad/show-in-view.js';

const unitId = 'file:board.tsx';
const componentId = 'component:u1';

/** Two panes of one file sharing a model interaction, as the project opens them, with their sends spied. */
const openPanes = () => {
  const modelInteraction = createActor(modelInteractionMachine, { input: {} }).start();
  const pane = () => {
    const actor = createActor(graphicsMachine, { input: { modelInteractionRef: modelInteraction } }).start();
    return {
      getSnapshot: () => actor.getSnapshot(),
      send: vi.fn((event: Parameters<typeof actor.send>[0]) => {
        actor.send(event);
      }),
    };
  };
  return { modelInteraction, model: pane(), pcb: pane() };
};

const views = [
  { id: 'pcb', title: 'PCB' },
  { id: 'model', title: '3D' },
  { id: 'schematic', title: 'Schematic' },
];

const contextOf = (
  panes: ReturnType<typeof openPanes>,
  patch: Partial<Pick<ShowInViewContext, 'viewRecords' | 'switchKernelView'>> = {},
): ShowInViewContext =>
  ({
    pane: 'pane:model',
    entryPath: 'board.tsx',
    evaluation: { success: true, views },
    shownKernelView: 'model',
    fieldDrawable: false,
    viewGraphics: new Map([
      ['pane:model', panes.model],
      ['pane:pcb', panes.pcb],
    ]),
    viewRecords: new Map([
      ['pane:model', { entryPath: 'board.tsx', selectedKernelView: 'model' }],
      ['pane:pcb', { entryPath: 'board.tsx' }],
    ]),
    switchKernelView: vi.fn(),
    ...patch,
  }) as unknown as ShowInViewContext;

const targetOf = (panes: ReturnType<typeof openPanes>): ModelComponentActionTarget =>
  ({ graphicsRef: panes.model, unitId, node: { id: componentId } }) as unknown as ModelComponentActionTarget;

describe('createShowInView', () => {
  it("should offer the file's other views by title", () => {
    const panes = openPanes();

    expect(createShowInView(contextOf(panes))?.views).toStrictEqual([
      { kernelView: 'pcb', title: 'PCB' },
      { kernelView: 'schematic', title: 'Schematic' },
    ]);
  });

  it('should offer nothing when the file declares no other view', () => {
    const panes = openPanes();
    const context = { ...contextOf(panes), evaluation: { success: true, views: [{ id: 'model', title: '3D' }] } };

    expect(createShowInView(context as unknown as ShowInViewContext)).toBeUndefined();
  });

  it('should select the part and frame it in the pane already showing the view', () => {
    const panes = openPanes();
    const context = contextOf(panes);

    createShowInView(context)?.show(targetOf(panes), { kernelView: 'pcb', title: 'PCB' });

    expect(panes.model.send).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'selectModelComponent', unitId, componentId }),
    );
    expect(panes.pcb.send).toHaveBeenCalledWith({ type: 'frameModelSelection', unitId });
    expect(context.switchKernelView).not.toHaveBeenCalled();
  });

  it('should switch this pane to a view no pane shows, framing once it is drawn', () => {
    const panes = openPanes();
    const context = contextOf(panes);

    createShowInView(context)?.show(targetOf(panes), { kernelView: 'schematic', title: 'Schematic' });

    expect(panes.model.send).toHaveBeenCalledWith({ type: 'frameModelSelection', unitId, afterArtifact: true });
    expect(context.switchKernelView).toHaveBeenCalledWith('schematic', context.evaluation);
  });
});
