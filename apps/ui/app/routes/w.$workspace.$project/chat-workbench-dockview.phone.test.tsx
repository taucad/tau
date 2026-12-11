/**
 * A phone's Editor projects the workbench dock to one file (Mobile UI Policy, Rule 6a) without touching the saved
 * desktop layout: the record a phone session would write after the projection is byte-equal to the one before it.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { DockviewApi, IContentRenderer, SerializedDockview } from 'dockview-react';
import { DockviewComponent, Orientation } from 'dockview-react';
import { fromDockview } from '#workbench-records/converters.js';
import {
  exitPhoneProjection,
  projectWorkbenchForPhone,
  seedFreshWorkbench,
} from '#routes/w.$workspace.$project/chat-workbench-dockview.js';

const fileParameters = (path: string, filesOpen: boolean) => ({
  filePath: path,
  paneId: `file-${path}`,
  filesOpen,
});

/* A desktop split: the main file and Parameters on the left (Parameters shown), two files on the right. */
const desktopSplit = {
  activeGroup: 'left',
  grid: {
    root: {
      type: 'branch',
      data: [
        {
          type: 'leaf',
          data: { id: 'left', views: ['file-main.ts', 'parameters'], activeView: 'parameters' },
          size: 700,
        },
        {
          type: 'leaf',
          data: { id: 'right', views: ['file-lib/a.ts', 'file-lib/b.ts'], activeView: 'file-lib/b.ts' },
          size: 500,
        },
      ],
      size: 1200,
    },
    height: 800,
    width: 1200,
    orientation: Orientation.VERTICAL,
  },
  panels: {
    'file-main.ts': {
      id: 'file-main.ts',
      contentComponent: 'editor',
      title: 'main.ts',
      params: fileParameters('main.ts', true),
    },
    parameters: { id: 'parameters', contentComponent: 'parameters', title: 'Parameters' },
    'file-lib/a.ts': {
      id: 'file-lib/a.ts',
      contentComponent: 'editor',
      title: 'a.ts',
      params: fileParameters('lib/a.ts', false),
    },
    'file-lib/b.ts': {
      id: 'file-lib/b.ts',
      contentComponent: 'editor',
      title: 'b.ts',
      params: fileParameters('lib/b.ts', true),
    },
  },
} satisfies SerializedDockview;

const containers: HTMLElement[] = [];

const createDock = (): DockviewApi => {
  const container = document.createElement('div');
  document.body.append(container);
  containers.push(container);
  const dockview = new DockviewComponent(container, {
    createComponent: (): IContentRenderer => ({ element: document.createElement('div'), init: () => undefined }),
  });
  dockview.layout(1200, 800);
  return dockview.api;
};

/* What the workbench adapter writes to the record (`dockOperationsFor(...).shownNode`). */
const savedNode = (api: DockviewApi): string => JSON.stringify(fromDockview('workbench', api.toJSON()));

afterEach(() => {
  for (const container of containers.splice(0)) {
    container.remove();
  }
});

describe('projectWorkbenchForPhone', () => {
  it('shows one file group by maximizing it and leaves the saved layout byte-equal', () => {
    const api = createDock();
    api.fromJSON(desktopSplit);
    api.getPanel('file-lib/b.ts')?.api.setActive();
    const before = savedNode(api);

    const shown = projectWorkbenchForPhone(api, undefined);
    api.layout(390, 420);

    expect(shown?.id).toBe('file-lib/b.ts');
    expect(api.hasMaximizedGroup()).toBe(true);
    expect(shown?.group.api.isMaximized()).toBe(true);
    // A phone width scales the grid as any resize does; the projection adds nothing to what the record keeps.
    api.layout(1200, 800);
    expect(savedNode(api)).toBe(before);
    exitPhoneProjection(api);
    expect(api.hasMaximizedGroup()).toBe(false);
    expect(savedNode(api)).toBe(before);
  });

  it('keeps every file pane’s Files sidecar state as desktop left it', () => {
    const api = createDock();
    api.fromJSON(desktopSplit);
    api.getPanel('file-lib/b.ts')?.api.setActive();

    projectWorkbenchForPhone(api, undefined);

    expect(api.panels.map((panel): [string, unknown] => [panel.id, panel.params?.['filesOpen']])).toEqual([
      ['file-main.ts', true],
      ['parameters', undefined],
      ['file-lib/a.ts', false],
      ['file-lib/b.ts', true],
    ]);
  });

  it('shows a file, not a utility, when the dock’s active tab is Parameters', () => {
    const api = createDock();
    api.fromJSON(desktopSplit);
    api.getPanel('parameters')?.api.setActive();

    const shown = projectWorkbenchForPhone(api, api.getPanel('file-lib/a.ts'));

    // The editor's most recent file wins over a file another group happens to show.
    expect(shown?.id).toBe('file-lib/a.ts');
    expect(api.activePanel?.id).toBe('file-lib/a.ts');
    expect(shown?.group.api.isMaximized()).toBe(true);
  });

  it('switches groups when a file in another group is activated', () => {
    const api = createDock();
    api.fromJSON(desktopSplit);
    api.getPanel('file-lib/b.ts')?.api.setActive();
    const before = savedNode(api);
    projectWorkbenchForPhone(api, undefined);

    api.getPanel('file-main.ts')?.api.setActive();
    const shown = projectWorkbenchForPhone(api, undefined);

    expect(shown?.id).toBe('file-main.ts');
    expect(shown?.group.api.isMaximized()).toBe(true);
    // Activating main.ts is a person's switch: its group now shows it rather than Parameters.
    expect(savedNode(api)).not.toBe(before);
  });

  it('returns nothing and changes nothing for a dock with no file', () => {
    const api = createDock();
    api.addPanel({ id: 'parameters', component: 'parameters', title: 'Parameters' });

    expect(projectWorkbenchForPhone(api, undefined)).toBeUndefined();
    expect(api.hasMaximizedGroup()).toBe(false);
  });
});

describe('seedFreshWorkbench on a phone', () => {
  it('seeds no launcher in a phone’s Editor', () => {
    const api = createDock();
    seedFreshWorkbench({ api, profile: 'editor', isPhone: true });
    expect(api.panels).toEqual([]);
  });

  it('still seeds the desktop launcher', () => {
    const api = createDock();
    seedFreshWorkbench({ api, profile: 'editor' });
    expect(api.panels.map((panel) => panel.api.title)).toEqual(['New tab']);
  });
});
