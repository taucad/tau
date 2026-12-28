// @vitest-environment jsdom
/**
 * A phone never writes the saved arrangement (Mobile UI Policy, Rule 14): a dock shown a desktop record at a phone's
 * width, projected to one group, reports the record's own node; a change to what it holds keeps the desktop sizes.
 */
import { workbenchViewIdSchema } from '@taucad/workbench';
import { afterEach, describe, expect, it } from 'vitest';
import type { DockviewApi, IContentRenderer } from 'dockview-react';
import { DockviewComponent } from 'dockview-react';
import type { ViewerNode, ViewerTab, WorkbenchLaneNode, WorkbenchLaneTab } from '@taucad/workbench';
import { fromDockview, toDockview } from '#workbench-records/converters.js';
import { exitDockPhoneProjection, projectDockForPhone } from '#components/panes/dockview.js';
import { keepPhoneArrangement } from '#components/panes/phone-arrangement.js';
import { exampleId } from '@taucad/ids/testing';
import { editorPaneIdSchema } from '@taucad/ui-core/types/editor-pane-id';

const containers: HTMLElement[] = [];

afterEach(() => {
  for (const container of containers.splice(0)) {
    container.remove();
  }
});

const createDock = (width: number, height: number): DockviewApi => {
  const container = document.createElement('div');
  document.body.append(container);
  containers.push(container);
  const dockview = new DockviewComponent(container, {
    createComponent: (): IContentRenderer => ({ element: document.createElement('div'), init: () => undefined }),
  });
  dockview.layout(width, height);
  return dockview.api;
};

/* The desktop's viewer as a seeded layout writes it: two views side by side, with no sizes. */
const desktopViewer: ViewerNode = {
  kind: 'split',
  direction: 'row',
  children: [
    { kind: 'group', tabs: [{ kind: 'view', view: workbenchViewIdSchema.parse('main') }] },
    { kind: 'group', tabs: [{ kind: 'view', view: workbenchViewIdSchema.parse('second') }] },
  ],
};

/* The desktop's workbench, as a seeded layout writes it: no sizes, a file whose Files sidecar was never written. */
const desktopWorkbench: WorkbenchLaneNode = {
  kind: 'split',
  direction: 'row',
  children: [
    {
      kind: 'group',
      tabs: [
        { kind: 'pane', pane: 'parameters' },
        { kind: 'pane', pane: 'model' },
      ],
      active: 0,
    },
    { kind: 'group', tabs: [{ kind: 'file', path: 'models/main.ts' }] },
  ],
};

/** A phone shows the record: Dockview lays it out at 390 px, and the projection shows one group. */
const showOnPhone = <L extends 'viewer' | 'workbench'>(
  lane: L,
  node: L extends 'viewer' ? ViewerNode : WorkbenchLaneNode,
): DockviewApi => {
  const api = createDock(390, 420);
  api.fromJSON(
    toDockview(lane, node, {
      dimensions: { width: 390, height: 420 },
      files: { 'models/main.ts': { paneId: exampleId(editorPaneIdSchema, 'file-main') } },
    }),
  );
  projectDockForPhone(api);
  api.layout(390, 420);
  return api;
};

describe('keepPhoneArrangement', () => {
  it('reports the record’s own node for a phone that only looked', () => {
    const arrangement = keepPhoneArrangement<ViewerTab>('views', true);
    arrangement.shown(desktopViewer);
    const api = showOnPhone('viewer', desktopViewer);

    const serialized = fromDockview('viewer', api.toJSON());
    // What the dock would write without the keeper: a size on every group, from the phone's grid.
    expect(serialized).not.toEqual(desktopViewer);
    expect(JSON.stringify(arrangement.report(serialized))).toBe(JSON.stringify(desktopViewer));
  });

  it('keeps a file tab’s Files sidecar as the record left it when the phone’s file pane wrote one', () => {
    const arrangement = keepPhoneArrangement<WorkbenchLaneTab>('none', true);
    arrangement.shown(desktopWorkbench);
    const api = showOnPhone('workbench', desktopWorkbench);
    const file = api.panels.find((panel) => panel.params?.['filePath'] === 'models/main.ts');
    file?.api.setActive();
    file?.api.updateParameters({ filesOpen: true });

    expect(JSON.stringify(arrangement.report(fromDockview('workbench', api.toJSON())))).toBe(
      JSON.stringify(desktopWorkbench),
    );
  });

  it('writes a view the phone closed, keeping the desktop sizes of what stays', () => {
    const three: ViewerNode = {
      kind: 'split',
      direction: 'row',
      children: [
        {
          kind: 'group',
          size: 0.6,
          tabs: [
            { kind: 'view', view: workbenchViewIdSchema.parse('main') },
            { kind: 'view', view: workbenchViewIdSchema.parse('third') },
          ],
        },
        { kind: 'group', size: 0.4, tabs: [{ kind: 'view', view: workbenchViewIdSchema.parse('second') }] },
      ],
    };
    const arrangement = keepPhoneArrangement<ViewerTab>('views', true);
    arrangement.shown(three);
    const api = showOnPhone('viewer', three);
    api.getPanel('third')?.api.close();

    expect(arrangement.report(fromDockview('viewer', api.toJSON()))).toEqual({
      kind: 'split',
      direction: 'row',
      children: [
        { kind: 'group', size: 0.6, tabs: [{ kind: 'view', view: 'main' }] },
        { kind: 'group', size: 0.4, tabs: [{ kind: 'view', view: 'second' }] },
      ],
    });
  });

  it('reports the record’s node for an Editor whose dock shows only the main file it opened', () => {
    const arrangement = keepPhoneArrangement<WorkbenchLaneTab>('none', true);
    arrangement.shown(desktopWorkbench);
    const opened: WorkbenchLaneNode = {
      kind: 'group',
      tabs: [{ kind: 'file', path: 'models/other.ts', filesOpen: true }],
    };

    expect(arrangement.report(opened)).toBe(desktopWorkbench);
  });

  it('passes every report unchanged on a wider screen, and before a record was shown', () => {
    const arrangement = keepPhoneArrangement<ViewerTab>('views', true);
    const fresh: ViewerNode = { kind: 'group', tabs: [{ kind: 'view', view: workbenchViewIdSchema.parse('main') }] };
    expect(arrangement.report(fresh)).toBe(fresh);
    arrangement.shown(desktopViewer);
    arrangement.setPhone(false);
    const resized: ViewerNode = { ...desktopViewer, children: desktopViewer.children.map((child) => ({ ...child })) };
    expect(arrangement.report(resized)).toBe(resized);
  });
});

describe('projectDockForPhone', () => {
  const launcherAndViews = (): DockviewApi => {
    const api = createDock(1200, 800);
    api.addPanel({ id: 'main', component: 'viewer', params: { viewId: 'main' } });
    api.addPanel({ id: 'second', component: 'viewer', params: { viewId: 'second' }, position: { direction: 'right' } });
    api.addPanel({
      id: 'launcher',
      component: 'newTab',
      params: { mode: 'launcher' },
      position: { direction: 'within', referenceGroup: api.getPanel('second')!.group },
    });
    return api;
  };
  const isView = (panel: { readonly params?: Readonly<Record<string, unknown>> }): boolean =>
    typeof panel.params?.['viewId'] === 'string';

  it('shows only the active group of a desktop split, and every group again once wider', () => {
    const api = launcherAndViews();
    api.getPanel('main')?.api.setActive();

    expect(projectDockForPhone(api, isView, ['main'])?.id).toBe('main');
    expect(api.getPanel('main')?.group.api.isMaximized()).toBe(true);
    expect(api.groups.filter((group) => group.api.isVisible)).toHaveLength(1);

    exitDockPhoneProjection(api);
    expect(api.hasMaximizedGroup()).toBe(false);
    expect(api.groups.filter((group) => group.api.isVisible)).toHaveLength(2);
  });

  it('shows the most recent view, in its own group, when the active panel is a launcher', () => {
    const api = launcherAndViews();
    api.getPanel('launcher')?.api.setActive();

    const shown = projectDockForPhone(api, isView, ['launcher', 'main', 'second']);

    expect(shown?.id).toBe('main');
    expect(api.activePanel?.id).toBe('main');
    expect(shown?.group.api.isMaximized()).toBe(true);
  });

  it('shows the active group’s empty state when the dock holds no view', () => {
    const api = createDock(1200, 800);
    api.addPanel({ id: 'launcher', component: 'newTab', params: { mode: 'launcher' } });
    api.addGroup({ direction: 'right' });

    expect(projectDockForPhone(api, isView, [])).toBeUndefined();
    expect(api.hasMaximizedGroup()).toBe(true);
    expect(api.groups.filter((group) => group.api.isVisible)).toHaveLength(1);
  });

  it('follows a view activated in another group', () => {
    const api = launcherAndViews();
    api.getPanel('main')?.api.setActive();
    projectDockForPhone(api, isView, ['main']);

    api.getPanel('second')?.api.setActive();
    projectDockForPhone(api, isView, ['second', 'main']);

    expect(api.getPanel('second')?.group.api.isMaximized()).toBe(true);
    expect(api.getPanel('main')?.group.api.isMaximized()).toBe(false);
  });
});
