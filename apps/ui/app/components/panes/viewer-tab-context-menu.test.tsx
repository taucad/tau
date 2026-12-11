// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';
import type { DockviewApi, DockviewGroupPanel, DockviewPanelApi, IDockviewPanel } from 'dockview-react';
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from '@taucad/ui/components/context-menu';
import { DropdownMenu, DropdownMenuContent } from '@taucad/ui/components/dropdown-menu';
import {
  useViewerTabActions,
  ViewerTabContextMenu,
  viewerViewActionItems,
} from '#components/panes/viewer-tab-context-menu.js';

const actions = vi.hoisted(() => ({ send: vi.fn(), openPanel: vi.fn() }));
vi.mock('@xstate/react', () => ({ useSelector: () => 'project' }));
vi.mock('#hooks/use-project.js', () => ({
  useProject: () => ({ editorRef: { send: actions.send }, projectRef: {} }),
}));
vi.mock('#hooks/use-native-file-manager.js', () => ({
  useRevealInFileManager: () => undefined,
  NativeFileManagerIcon: () => null,
}));
vi.mock('#routes/w.$workspace.$project/project-workspace-context.js', () => ({
  useProjectWorkspace: () => ({ openPanel: actions.openPanel }),
}));

afterEach(() => {
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

const createGroup = (ids: readonly string[] = ['left', 'selected', 'right']) => {
  const panels: IDockviewPanel[] = [];
  const group = mock<DockviewGroupPanel>();
  Object.defineProperty(group, 'panels', { get: () => panels });
  const apis = ids.map((id) => {
    const api = mock<DockviewPanelApi>();
    Object.defineProperties(api, { id: { value: id }, group: { value: group } });
    api.close.mockImplementation(() => {
      const index = panels.findIndex((panel) => panel.id === id);
      if (index !== -1) {
        panels.splice(index, 1);
      }
    });
    const panel = mock<IDockviewPanel>({ id });
    Object.defineProperty(panel, 'api', { value: api });
    panels.push(panel);
    return api;
  });
  return { panels, apis };
};

/** The desktop strip's menu, opened as a right-click opens it. */
const desktopMenu = (api: DockviewPanelApi) => (
  <ContextMenu>
    <ContextMenuTrigger>Tab</ContextMenuTrigger>
    <ContextMenuContent>
      <ViewerTabContextMenu api={api} params={{ entryPath: 'models/main.ts' }} />
    </ContextMenuContent>
  </ContextMenu>
);

/** The phone's view actions page, from the same actions. */
function PhonePage({
  api,
  containerApi,
  onNavigate,
}: {
  readonly api: DockviewPanelApi;
  readonly containerApi?: Pick<DockviewApi, 'panels'>;
  readonly onNavigate?: (surface: 'editor' | 'files') => void;
}): React.JSX.Element {
  const actions = useViewerTabActions({ api, params: { entryPath: 'models/main.ts' }, containerApi, onNavigate });
  return (
    <DropdownMenu open>
      <DropdownMenuContent>{viewerViewActionItems(actions)}</DropdownMenuContent>
    </DropdownMenu>
  );
}

const openDesktopMenu = (api: DockviewPanelApi) => {
  const view = render(desktopMenu(api));
  fireEvent.contextMenu(screen.getByText('Tab'));
  return view;
};

describe('desktop viewer tab menu', () => {
  it.each([
    ['Close', ['left', 'right']],
    ['Close Others', ['selected']],
    ['Close to the Right', ['left', 'selected']],
    ['Close to the Left', ['selected', 'right']],
    ['Close All', []],
  ] as const)('should apply %s only within the selected viewer group', (label, remaining) => {
    const group = createGroup();
    const otherGroup = createGroup();
    openDesktopMenu(group.apis[1]!);
    fireEvent.click(screen.getByRole('menuitem', { name: label }));
    expect(group.panels.map((panel) => panel.id)).toEqual(remaining);
    expect(otherGroup.apis.every((api) => api.close.mock.calls.length === 0)).toBe(true);
  });

  it('should keep its split actions', () => {
    const group = createGroup();
    openDesktopMenu(group.apis[1]!);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Split Right' }));
    expect(group.apis[1]!.moveTo).toHaveBeenCalledWith({ group: group.apis[1]!.group, position: 'right' });
  });

  it('should reveal the view file in the workspace Files pane', () => {
    vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation((callback) => {
      callback(0);
      return 1;
    });
    const group = createGroup();
    openDesktopMenu(group.apis[1]!);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Reveal in File Tree' }));
    expect(actions.openPanel).toHaveBeenCalledWith('files');
    expect(actions.send).toHaveBeenCalledWith({ type: 'revealFileInTree', path: 'models/main.ts' });
  });
});

describe('phone view actions page', () => {
  it('should offer the file’s actions, then closing, with no split or strip-order closes', () => {
    const group = createGroup();
    render(<PhonePage api={group.apis[1]!} />);
    expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual([
      'Open in Editor',
      'Reveal in Files',
      'Copy path',
      'Close view',
      'Close other views',
    ]);
  });

  it('should close the view, or every other view of the dock in any group', () => {
    const group = createGroup();
    const otherGroup = createGroup(['split-a', 'split-b']);
    const containerApi = { panels: [...group.panels, ...otherGroup.panels] };
    for (const panel of containerApi.panels) {
      Object.defineProperty(panel, 'params', { value: { viewId: panel.id } });
    }
    render(<PhonePage api={group.apis[1]!} containerApi={containerApi} />);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Close other views' }));
    expect(group.panels.map((panel) => panel.id)).toEqual(['selected']);
    expect(otherGroup.panels).toEqual([]);
  });

  it('should disable Close other views when the view is the only one, launchers aside', () => {
    const group = createGroup();
    const containerApi = { panels: group.panels };
    Object.defineProperty(group.panels[1]!, 'params', { value: { viewId: 'selected' } });
    render(<PhonePage api={group.apis[1]!} containerApi={containerApi} />);
    expect(screen.getByRole('menuitem', { name: 'Close other views' })).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Close view' }));
    expect(group.panels.map((panel) => panel.id)).toEqual(['left', 'right']);
  });

  it('should open the view file in the Editor and reveal it in Files through the page’s navigation', () => {
    vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation((callback) => {
      callback(0);
      return 1;
    });
    const group = createGroup();
    const onNavigate = vi.fn();
    render(<PhonePage api={group.apis[1]!} onNavigate={onNavigate} />);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Open in Editor' }));
    expect(actions.send).toHaveBeenCalledWith({ type: 'openFile', path: 'models/main.ts', source: 'user' });
    expect(onNavigate).toHaveBeenLastCalledWith('editor');
  });

  it('should navigate to Files before revealing the view file', () => {
    vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation((callback) => {
      callback(0);
      return 1;
    });
    const group = createGroup();
    const onNavigate = vi.fn();
    render(<PhonePage api={group.apis[1]!} onNavigate={onNavigate} />);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Reveal in Files' }));
    expect(onNavigate).toHaveBeenCalledWith('files');
    expect(actions.openPanel).not.toHaveBeenCalled();
    expect(actions.send).toHaveBeenCalledWith({ type: 'revealFileInTree', path: 'models/main.ts' });
  });
});
