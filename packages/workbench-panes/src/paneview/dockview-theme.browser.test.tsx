import '#styles/panes.browser.css';
import { cleanup, render } from '@testing-library/react';
import { DockviewReact } from 'dockview-react';
import type { DockviewApi, DockviewReadyEvent, IDockviewHeaderActionsProps } from 'dockview-react';
import { afterEach, describe, expect, it } from 'vitest';
import { cn } from '@taucad/ui/utils/cn';
import { dockviewStyleOverrides, tauDockviewTheme } from '#paneview/dockview-theme.js';

/*
 * A group's header actions rest hidden while it shows tabs and appear on hover or focus; a group with no tab (empty,
 * or showing its watermark) keeps them shown, since there is nothing else in its strip to reveal them from.
 */

afterEach(() => {
  cleanup();
});

function Panel(): React.JSX.Element {
  return <p>Panel content</p>;
}

function HeaderActions({ group }: IDockviewHeaderActionsProps): React.JSX.Element {
  return (
    <button type='button' className='dv-pane-action' data-group={group.id}>
      Action
    </button>
  );
}

async function renderDock(): Promise<DockviewApi> {
  let dockApi: DockviewApi | undefined;
  render(
    <div className={cn(tauDockviewTheme.className, dockviewStyleOverrides)} style={{ width: 800, height: 480 }}>
      <DockviewReact
        components={{ panel: Panel }}
        rightHeaderActionsComponent={HeaderActions}
        onReady={({ api }: DockviewReadyEvent) => {
          dockApi = api;
          api.addPanel({ id: 'tabbed', component: 'panel', title: 'Tabbed' });
          api.addGroup({ direction: 'right' });
        }}
      />
    </div>,
  );
  await expect.poll(() => document.querySelectorAll('.dv-pane-action').length).toBe(2);
  return dockApi!;
}

/** The resting opacity of a group's action: no pointer over it, nothing focused in it, the fade settled. */
const restingOpacity = async (group: string): Promise<string> => {
  const action = document.querySelector<HTMLElement>(`.dv-pane-action[data-group="${group}"]`)!;
  await Promise.all(action.getAnimations().map(async (animation) => animation.finished));
  return getComputedStyle(action).opacity;
};

describe('Dockview theme header actions', () => {
  it('rests a tabbed group action hidden and keeps an empty group action shown', async () => {
    const api = await renderDock();
    const [tabbed, empty] = api.groups;
    expect(tabbed!.element.querySelector('.dv-tab')).not.toBeNull();
    expect(empty!.element.querySelector('.dv-tab')).toBeNull();

    expect(await restingOpacity(tabbed!.id)).toBe('0');
    expect(await restingOpacity(empty!.id)).toBe('1');
  });

  it('hides an empty group action once a tab arrives in it', async () => {
    const api = await renderDock();
    const empty = api.groups[1]!;
    expect(await restingOpacity(empty.id)).toBe('1');

    api.addPanel({ id: 'arrived', component: 'panel', title: 'Arrived', position: { referenceGroup: empty } });
    await expect.poll(() => empty.element.querySelector('.dv-tab')).not.toBeNull();
    expect(await restingOpacity(empty.id)).toBe('0');
  });
});
