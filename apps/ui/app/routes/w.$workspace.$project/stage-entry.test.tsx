import { describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { mock } from 'vitest-mock-extended';
import type { DockviewActivePanelChangeEvent, DockviewApi, IDockviewPanel } from 'dockview-react';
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
  let active = activeId === undefined ? undefined : mock<IDockviewPanel>({ id: activeId });
  const listeners = new Set<(event: DockviewActivePanelChangeEvent) => void>();
  const api = mock<DockviewApi>({
    onDidActivePanelChange: (listener) => {
      listeners.add(listener);
      return {
        dispose: () => {
          listeners.delete(listener);
        },
      };
    },
    onDidLayoutChange: () => ({ dispose: () => undefined }),
  });
  Object.defineProperty(api, 'activePanel', { get: () => active });
  return {
    api,
    activate: (id) => {
      active = mock<IDockviewPanel>({ id });
      for (const listener of listeners) {
        listener({ panel: active, origin: 'api' });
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
