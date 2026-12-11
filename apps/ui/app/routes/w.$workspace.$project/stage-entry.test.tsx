import { describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import type { DockviewApi } from 'dockview-react';
import { StageEntryProvider, useStageEntryPath } from '#routes/w.$workspace.$project/stage-entry.js';

vi.mock('#hooks/use-project.js', () => ({
  useProject: () => ({
    viewEntryPaths: new Map<string, string | undefined>([
      ['view-a', 'main.ts'],
      ['view-b', 'parts/lid.ts'],
    ]),
  }),
}));

/** A viewer dock stand-in whose active panel the test moves. */
function createViewerApi(activeId: string | undefined): { api: DockviewApi; activate: (id: string) => void } {
  let active = activeId;
  const listeners = new Set<() => void>();
  const api = {
    get activePanel() {
      return active === undefined ? undefined : { id: active };
    },
    onDidActivePanelChange: (listener: () => void) => {
      listeners.add(listener);
      return {
        dispose: () => {
          listeners.delete(listener);
        },
      };
    },
    onDidLayoutChange: () => ({ dispose: () => undefined }),
  } as unknown as DockviewApi;
  return {
    api,
    activate: (id) => {
      active = id;
      for (const listener of listeners) {
        listener();
      }
    },
  };
}

function Probe(): React.JSX.Element {
  return <p data-testid='stage-entry'>{useStageEntryPath() ?? 'none'}</p>;
}

describe('StageEntryProvider', () => {
  it('should name no model outside a stage', () => {
    render(<Probe />);

    expect(screen.getByTestId('stage-entry')).toHaveTextContent('none');
  });

  it('should follow the entry of the stage’s active view', () => {
    const viewer = createViewerApi('view-a');
    render(
      <StageEntryProvider viewerApi={viewer.api}>
        <Probe />
      </StageEntryProvider>,
    );
    expect(screen.getByTestId('stage-entry')).toHaveTextContent('main.ts');

    act(() => {
      viewer.activate('view-b');
    });

    expect(screen.getByTestId('stage-entry')).toHaveTextContent('parts/lid.ts');
  });
});
