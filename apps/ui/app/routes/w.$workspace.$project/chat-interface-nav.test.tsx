// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { createStaticDataSource } from '@taucad/workbench-panes/files/file-selector';
import type { DockviewApi, DockviewGroupPanel, DockviewPanelApi, IDockviewPanel } from 'dockview-react';
import { mock } from 'vitest-mock-extended';
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';
import { ChatInterfaceNav, chatTabs } from '#routes/w.$workspace.$project/chat-interface-nav.js';
import type { MobilePanelId } from '@taucad/ui-core/constants/editor.constants';
import type * as XstateReact from '@xstate/react';

vi.mock('@taucad/ui/hooks/use-mobile', () => ({ useIsMobile: () => true }));

const project = vi.hoisted(() => ({ send: vi.fn(), openPanel: vi.fn() }));
vi.mock('@xstate/react', async (importOriginal) => ({
  ...(await importOriginal<typeof XstateReact>()),
  useSelector: () => 'project',
}));
vi.mock('#hooks/use-project.js', () => ({
  useProject: () => ({ editorRef: { send: project.send }, projectRef: {} }),
}));
vi.mock('#hooks/use-native-file-manager.js', () => ({
  useRevealInFileManager: () => undefined,
  NativeFileManagerIcon: () => null,
}));
vi.mock('#routes/w.$workspace.$project/project-workspace-context.js', () => ({
  useProjectWorkspace: () => ({ openPanel: project.openPanel }),
}));

const flags = vi.hoisted(() => ({ machines: false, tauDebug: false }));
vi.mock('#flags/use-feature.js', () => ({
  useFeature: (flag: 'machines' | 'tauDebug') => flags[flag],
}));

describe('mobile workbench navigation', () => {
  it('restores the model and keeps Files reachable through All', () => {
    const onTabChange = vi.fn<(id: MobilePanelId) => void>();
    render(<ChatInterfaceNav activeTab='chat' onTabChange={onTabChange} />);
    const navigation = screen.getByRole('navigation', { name: 'Workbench' });
    expect(within(navigation).queryByRole('button', { name: 'Files' })).not.toBeInTheDocument();
    fireEvent.click(within(navigation).getByRole('button', { name: 'Model' }));
    expect(onTabChange).toHaveBeenLastCalledWith('viewer');
    fireEvent.click(within(navigation).getByRole('button', { name: 'All' }));
    fireEvent.click(screen.getByRole('button', { name: 'Files' }));
    expect(onTabChange).toHaveBeenLastCalledWith('files');
  });
});

describe('mobile secondary surfaces', () => {
  it('keeps Share available', () => {
    expect(chatTabs.find(({ id }) => id === 'share')?.label).toBe('Share');
  });
  it('keeps revision history available under its workbench title', () => {
    expect(chatTabs.find(({ id }) => id === 'revisions')?.label).toBe('History');
  });
});

/** The nav as the shell drives it: the selected surface comes back as activeTab. */
function ControlledNav({ initial = 'chat' }: { readonly initial?: MobilePanelId }): React.JSX.Element {
  const [activeTab, setActiveTab] = useState<MobilePanelId>(initial);
  return (
    <>
      <ChatInterfaceNav activeTab={activeTab} onTabChange={setActiveTab} />
      <output aria-label='Active surface'>{activeTab}</output>
    </>
  );
}

describe('All surfaces', () => {
  it('should list only the secondary surfaces, by their workbench titles, grouped as the desktop launcher', () => {
    flags.machines = true;
    flags.tauDebug = true;
    render(<ControlledNav />);
    fireEvent.click(within(screen.getByRole('navigation', { name: 'Workbench' })).getByRole('button', { name: 'All' }));

    const sheet = screen.getByRole('dialog', { name: 'All surfaces' });
    const groups = Object.fromEntries(
      within(sheet)
        .getAllByRole('region')
        .map((group) => [
          group.getAttribute('aria-label') ?? within(group).getByRole('heading').textContent,
          within(group)
            .getAllByRole('button')
            .map((button) => button.textContent),
        ]),
    );
    expect(groups).toEqual({
      Design: ['Model tree', 'Kinematics', 'Print'],
      Activity: ['History', 'Agents'],
      Project: ['Files', 'Editor', 'Export', 'Share', 'Details'],
      Diagnostics: ['Telemetry', 'Console'],
    });
    for (const primary of ['Chat', 'Parameters', 'Model']) {
      expect(within(sheet).queryByRole('button', { name: primary })).not.toBeInTheDocument();
    }
  });

  it.each([
    [undefined, ['History', 'Agents']],
    ['desktop', ['Browser', 'History', 'Agents']],
  ] as const)(
    'should list Browser only in the desktop app and Jobs nowhere (TAU_TARGET=%s)',
    (buildTarget, activity) => {
      vi.stubEnv('TAU_TARGET', buildTarget);
      onTestFinished(() => {
        vi.unstubAllEnvs();
      });
      render(<ControlledNav />);
      fireEvent.click(
        within(screen.getByRole('navigation', { name: 'Workbench' })).getByRole('button', { name: 'All' }),
      );

      const group = within(screen.getByRole('dialog', { name: 'All surfaces' })).getByRole('region', {
        name: 'Activity',
      });
      expect(
        within(group)
          .getAllByRole('button')
          .map((button) => button.textContent),
      ).toEqual(activity);
    },
  );

  it('should hide Print without Machines and the diagnostics without debug mode, as the desktop launcher does', () => {
    flags.machines = false;
    flags.tauDebug = false;
    render(<ControlledNav />);
    fireEvent.click(within(screen.getByRole('navigation', { name: 'Workbench' })).getByRole('button', { name: 'All' }));

    const sheet = screen.getByRole('dialog', { name: 'All surfaces' });
    expect(within(sheet).getByRole('button', { name: 'Model tree' })).toBeInTheDocument();
    for (const gated of ['Print', 'Telemetry', 'Console']) {
      expect(within(sheet).queryByRole('button', { name: gated })).not.toBeInTheDocument();
    }
    expect(within(sheet).queryByRole('heading', { name: 'Diagnostics' })).not.toBeInTheDocument();
  });

  it('should open All docked with no scrim dimming the page (OP50, OP51)', async () => {
    render(<ControlledNav />);
    fireEvent.click(within(screen.getByRole('navigation', { name: 'Workbench' })).getByRole('button', { name: 'All' }));

    const sheet = await screen.findByRole('dialog', { name: 'All surfaces' });
    expect(sheet).toHaveAttribute('data-placement', 'docked');
    const overlay = document.querySelector('[data-slot=drawer-overlay]');
    expect(overlay).toHaveClass('bg-transparent');
    expect(overlay).not.toHaveClass('bg-black/50');
  });

  it('should move focus into All as it opens, so a keyboard user is inside the modal sheet', async () => {
    render(<ControlledNav />);
    const all = within(screen.getByRole('navigation', { name: 'Workbench' })).getByRole('button', { name: 'All' });
    all.focus();
    fireEvent.click(all);

    const sheet = await screen.findByRole('dialog', { name: 'All surfaces' });
    await waitFor(() => {
      expect(sheet).toContainElement(document.activeElement as HTMLElement);
    });
  });

  it('should return focus to All when All is dismissed with Escape', async () => {
    render(<ControlledNav />);
    const all = within(screen.getByRole('navigation', { name: 'Workbench' })).getByRole('button', { name: 'All' });
    all.focus();
    fireEvent.click(all);
    const sheet = await screen.findByRole('dialog', { name: 'All surfaces' });

    fireEvent.keyDown(sheet, { key: 'Escape' });

    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'All surfaces' })).not.toBeInTheDocument();
    });
    await waitFor(() => {
      expect(document.activeElement).toBe(all);
    });
  });

  it('should mark the selected surface in the nav and in All, and close All once a surface is chosen', async () => {
    render(<ControlledNav />);
    const navigation = screen.getByRole('navigation', { name: 'Workbench' });
    fireEvent.click(within(navigation).getByRole('button', { name: 'All' }));
    fireEvent.click(
      within(screen.getByRole('dialog', { name: 'All surfaces' })).getByRole('button', { name: 'History' }),
    );

    expect(screen.getByRole('status', { name: 'Active surface' })).toHaveTextContent('revisions');
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'All surfaces' })).not.toBeInTheDocument();
    });
    // A secondary surface is reached through All, so All carries the selection in the nav.
    expect(within(navigation).getByRole('button', { name: 'All' })).toHaveAttribute('aria-current', 'page');
    expect(within(navigation).getByRole('button', { name: 'Chat' })).not.toHaveAttribute('aria-current');

    fireEvent.click(within(navigation).getByRole('button', { name: 'All' }));
    const sheet = screen.getByRole('dialog', { name: 'All surfaces' });
    expect(within(sheet).getByRole('button', { name: 'History' })).toHaveAttribute('aria-current', 'page');
    expect(within(sheet).getByRole('button', { name: 'Files' })).not.toHaveAttribute('aria-current');
  });

  it('should open All from a host control and return focus to it when dismissed (the switcher capsule, OP15)', async () => {
    function HostedNav(): React.JSX.Element {
      const [isAllOpen, setIsAllOpen] = useState(false);
      return (
        <>
          <button
            type='button'
            onClick={() => {
              setIsAllOpen(true);
            }}
          >
            Files
          </button>
          <ChatInterfaceNav
            activeTab='files'
            isAllOpen={isAllOpen}
            onAllOpenChange={setIsAllOpen}
            onTabChange={vi.fn()}
          />
        </>
      );
    }
    render(<HostedNav />);
    const capsule = screen.getByRole('button', { name: 'Files' });
    capsule.focus();
    fireEvent.click(capsule);
    const sheet = await screen.findByRole('dialog', { name: 'All surfaces' });

    fireEvent.keyDown(sheet, { key: 'Escape' });

    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'All surfaces' })).not.toBeInTheDocument();
    });
    await waitFor(() => {
      expect(document.activeElement).toBe(capsule);
    });
  });

  it('should lay the sheet out in columns of at least 8rem, so a title is not clipped at 320px', () => {
    render(<ControlledNav />);
    fireEvent.click(within(screen.getByRole('navigation', { name: 'Workbench' })).getByRole('button', { name: 'All' }));

    for (const name of ['Files', 'Model tree', 'History']) {
      const grid = within(screen.getByRole('dialog', { name: 'All surfaces' })).getByRole('button', {
        name,
      }).parentElement!;
      expect(grid).toHaveClass('grid-cols-[repeat(auto-fill,minmax(8rem,1fr))]');
      expect(grid).not.toHaveClass('grid-cols-3');
    }
    const sheet = screen.getByRole('dialog', { name: 'All surfaces' });
    for (const button of within(sheet).getAllByRole('button')) {
      // The touch size: 44px rows (`controlSize='chrome'`) and a 44px close action, past the 40px floor for primary
      // targets (I3).
      expect(button.className).toMatch(/(?:^|\s)(?:(?:h|size)-11|max-md:(?:h|size)-\(--chrome-size\))(?:\s|$)/u);
    }
    expect(within(sheet).getByRole('button', { name: 'Close' })).toHaveClass('size-11', 'rounded-full!');
  });

  it('should draw each group as its header then its pills, with no group card, the pills on the card ground (OP87)', async () => {
    render(<ControlledNav />);
    const navigation = screen.getByRole('navigation', { name: 'Workbench' });
    fireEvent.click(within(navigation).getByRole('button', { name: 'All' }));
    fireEvent.click(
      within(screen.getByRole('dialog', { name: 'All surfaces' })).getByRole('button', { name: 'History' }),
    );
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'All surfaces' })).not.toBeInTheDocument();
    });
    fireEvent.click(within(navigation).getByRole('button', { name: 'All' }));
    const sheet = screen.getByRole('dialog', { name: 'All surfaces' });

    expect(sheet.querySelector('[data-slot=drawer-group]')).toBeNull();
    for (const grid of sheet.querySelectorAll<HTMLElement>('[data-slot=all-surfaces-grid]')) {
      /* The header is followed directly by its grid, which pads its pills' reach. */
      expect(grid.previousElementSibling?.tagName).toBe('H3');
      expect(grid).toHaveClass('py-1');
    }
    const current = within(sheet).getByRole('button', { name: 'History' });
    expect(current).toHaveAttribute('aria-current', 'page');
    expect(current.className).not.toContain('bg-(--drawer-card)');
    for (const name of ['Files', 'Model tree', 'Details']) {
      expect(within(sheet).getByRole('button', { name })).toHaveClass('bg-(--drawer-card)');
    }
  });
});

describe('mobile navigation height', () => {
  it('should draw full-height destinations with 44px targets in the 48px floating capsule, above the home indicator (OP14)', () => {
    render(<ChatInterfaceNav activeTab='chat' onTabChange={vi.fn()} />);
    const navigation = screen.getByRole('navigation', { name: 'Workbench' });

    // The 48px --nav-height capsule floats --nav-gap above the screen bottom, inset from the sides.
    expect(navigation).toHaveClass(
      '[--nav-height:calc(var(--spacing)*12)]',
      'h-(--nav-height)',
      'mb-(--nav-gap)',
      'mx-5',
      'rounded-full',
    );
    for (const button of within(navigation).getAllByRole('button')) {
      expect(button).toHaveClass('h-full', 'touch-target');
    }
  });
});

// The floating capsule's edge, and the selected destination filled rather than framed (Rule 4).
describe('mobile navigation frame', () => {
  it('should render a bordered floating capsule and fill the active destination with no border', () => {
    render(<ChatInterfaceNav activeTab='chat' onTabChange={vi.fn()} />);
    const navigation = screen.getByRole('navigation', { name: 'Workbench' });
    expect(navigation).toHaveClass('rounded-full', 'border');
    const selected = within(navigation).getByRole('button', { name: 'Chat' });
    expect(selected).toHaveAttribute('aria-current', 'page');
    expect(selected).toHaveClass('[&:is([aria-current=page],[data-state=active])]:bg-accent', 'border-0');
    expect(selected).not.toHaveClass('border-border');
    expect(selected.querySelector('[data-slot=tabs-active-indicator]')).toBeNull();
  });
});

describe('Chat cue (I5)', () => {
  it('should mark Chat while a decision waits there and another surface has the sheet, keeping its name', () => {
    const { rerender } = render(
      <ChatInterfaceNav
        activeTab='parameters'
        chatCue={{ tone: 'attention', description: 'A chat needs you' }}
        onTabChange={vi.fn()}
      />,
    );
    const chat = within(screen.getByRole('navigation', { name: 'Workbench' })).getByRole('button', { name: 'Chat' });
    expect(chat).toHaveAccessibleName('Chat');
    expect(chat).toHaveAccessibleDescription('A chat needs you');
    expect(chat.querySelector('[data-slot=destination-cue]')).toHaveAttribute('data-tone', 'attention');

    // On the chat itself the decision is in view; the nav says nothing more (I4).
    rerender(
      <ChatInterfaceNav
        activeTab='chat'
        chatCue={{ tone: 'attention', description: 'A chat needs you' }}
        onTabChange={vi.fn()}
      />,
    );
    const shown = within(screen.getByRole('navigation', { name: 'Workbench' })).getByRole('button', { name: 'Chat' });
    expect(shown).not.toHaveAccessibleDescription();
    expect(shown.querySelector('[data-slot=destination-cue]')).toBeNull();
  });
});

it('selects existing same-file views and releases the previous viewer subscriptions', async () => {
  const frontApi = mock<DockviewPanelApi>({ setActive: vi.fn() });
  const rightApi = mock<DockviewPanelApi>({ setActive: vi.fn() });
  const group = mock<DockviewGroupPanel>({ panels: [] });
  Object.defineProperties(frontApi, { title: { value: 'main.ts' }, group: { value: group } });
  Object.defineProperties(rightApi, { title: { value: 'main.ts' }, group: { value: group } });
  const front = mock<IDockviewPanel>({ id: 'front' });
  const right = mock<IDockviewPanel>({ id: 'right' });
  Object.defineProperties(front, {
    api: { value: frontApi },
    params: { value: { viewId: 'front', entryPath: 'main.ts' } },
  });
  Object.defineProperties(right, {
    api: { value: rightApi },
    params: { value: { viewId: 'right', entryPath: 'main.ts' } },
  });
  const api = mock<DockviewApi>();
  const dispose = vi.fn();
  for (const event of [
    'onDidAddPanel',
    'onDidRemovePanel',
    'onDidActivePanelChange',
    'onDidLayoutFromJSON',
    'onDidLayoutChange',
  ] as const) {
    Object.defineProperty(api, event, { value: () => ({ dispose }) });
  }
  Object.defineProperties(api, { panels: { value: [front, right] }, activePanel: { value: front } });
  const onTabChange = vi.fn();
  const view = render(
    <ChatInterfaceNav
      activeTab='viewer'
      onTabChange={onTabChange}
      viewerApi={api}
      viewerNames={
        new Map([
          ['front', 'Front inspection'],
          ['right', 'Right inspection'],
        ])
      }
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: 'All' }));
  const choices = within(screen.getByRole('region', { name: 'Views' }));
  expect(choices.getByRole('button', { name: 'Front inspection · main.ts' })).toHaveAttribute('aria-current', 'page');
  fireEvent.click(choices.getByRole('button', { name: 'Right inspection · main.ts' }));
  expect(rightApi.setActive).toHaveBeenCalledOnce();
  expect(frontApi.setActive).not.toHaveBeenCalled();
  expect(onTabChange).toHaveBeenLastCalledWith('viewer');
  await waitFor(() => {
    expect(screen.queryByRole('dialog', { name: 'All surfaces' })).not.toBeInTheDocument();
  });
  await waitFor(() => {
    expect(screen.getByRole('button', { name: 'Model' })).toHaveFocus();
  });
  view.rerender(<ChatInterfaceNav activeTab='viewer' onTabChange={onTabChange} />);
  expect(dispose).toHaveBeenCalledTimes(5);
  fireEvent.click(screen.getByRole('button', { name: 'All' }));
  expect(screen.queryByRole('region', { name: 'Views' })).not.toBeInTheDocument();
});

it.each([0, 1])('keeps the real file picker available with %i viewer panels', async (count) => {
  const panelApi = mock<DockviewPanelApi>();
  Object.defineProperties(panelApi, {
    title: { value: 'main.ts' },
    group: { value: mock<DockviewGroupPanel>({ panels: [] }) },
  });
  const panel = mock<IDockviewPanel>({ id: 'existing' });
  Object.defineProperties(panel, {
    api: { value: panelApi },
    params: { value: { viewId: 'existing', entryPath: 'main.ts' } },
  });
  const api = mock<DockviewApi>();
  for (const event of [
    'onDidAddPanel',
    'onDidRemovePanel',
    'onDidActivePanelChange',
    'onDidLayoutFromJSON',
    'onDidLayoutChange',
  ] as const) {
    Object.defineProperty(api, event, { value: () => ({ dispose: vi.fn() }) });
  }
  Object.defineProperty(api, 'panels', { value: count === 0 ? [] : [panel] });
  const openFile = vi.fn();
  const onTabChange = vi.fn();
  render(
    <ChatInterfaceNav
      activeTab='viewer'
      viewerApi={api}
      onTabChange={onTabChange}
      fileActions={{ openFile, dataSource: createStaticDataSource([{ path: 'main.ts' }]) }}
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: 'All' }));
  fireEvent.click(screen.getByRole('button', { name: 'Open file' }));
  /* The picker is a page pushed in the All sheet, never a second drawer (Mobile UI Policy, Rule 5). */
  const picker = await screen.findByRole('region', { name: 'Open File' });
  expect(document.querySelectorAll('[data-slot=drawer-content]')).toHaveLength(1);
  fireEvent.click(await within(picker).findByRole('option', { name: 'main.ts' }));
  expect(openFile).toHaveBeenCalledExactlyOnceWith('main.ts');
  expect(onTabChange).toHaveBeenLastCalledWith('viewer');
  await waitFor(() => {
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
  await waitFor(() => {
    expect(screen.getByRole('button', { name: 'Model' })).toHaveFocus();
  });
});

/** A dock of views split over two groups, and a launcher a phone never lists. */
const createSplitViewer = () => {
  const groups = [mock<DockviewGroupPanel>(), mock<DockviewGroupPanel>()];
  const panels: IDockviewPanel[] = [];
  const add = (id: string, group: DockviewGroupPanel, params: Record<string, unknown>): IDockviewPanel => {
    const panelApi = mock<DockviewPanelApi>();
    const panel = mock<IDockviewPanel>({ id });
    Object.defineProperties(panelApi, {
      id: { value: id },
      title: { value: typeof params['entryPath'] === 'string' ? params['entryPath'].split('/').pop() : 'Viewer' },
      group: { value: group },
    });
    panelApi.close.mockImplementation(() => {
      panels.splice(
        panels.findIndex((candidate) => candidate.id === id),
        1,
      );
    });
    Object.defineProperties(panel, { api: { value: panelApi }, params: { value: params }, group: { value: group } });
    panels.push(panel);
    return panel;
  };
  add('main', groups[0]!, { viewId: 'main', entryPath: 'models/main.ts' });
  add('launcher', groups[0]!, { mode: 'launcher' });
  add('strainer', groups[1]!, { viewId: 'strainer', entryPath: 'models/strainer.js' });
  for (const group of groups) {
    Object.defineProperty(group, 'panels', { get: () => panels.filter((panel) => panel.group === group) });
  }
  const api = mock<DockviewApi>();
  for (const event of [
    'onDidAddPanel',
    'onDidRemovePanel',
    'onDidActivePanelChange',
    'onDidLayoutFromJSON',
    'onDidLayoutChange',
  ] as const) {
    Object.defineProperty(api, event, { value: () => ({ dispose: vi.fn() }) });
  }
  Object.defineProperties(api, {
    panels: { get: () => [...panels] },
    activePanel: { get: () => panels[0] },
  });
  api.getPanel.mockImplementation((id) => panels.find((panel) => panel.id === id));
  return { api, panels };
};

describe('a view’s actions page (Mobile UI Policy, Rule 14)', () => {
  /* The jsdom document has no scrolling; All keeps a focused action in its scrollport. */
  beforeAll(() => {
    Element.prototype.scrollIntoView = vi.fn();
  });
  afterAll(() => {
    Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
  });
  const openActions = async (name: string) => {
    fireEvent.click(screen.getByRole('button', { name: 'All' }));
    fireEvent.click(screen.getByRole('button', { name: `More actions for ${name}` }));
    return screen.findByRole('group', { name: name.split(' · ').pop() });
  };

  it('lists views only, never a launcher', () => {
    const { api } = createSplitViewer();
    render(<ChatInterfaceNav activeTab='viewer' viewerApi={api} onTabChange={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'All' }));
    const views = within(screen.getByRole('region', { name: 'Views' }));
    expect(views.getAllByRole('button', { name: /^More actions for / }).map((button) => button.ariaLabel)).toEqual([
      'More actions for main.ts',
      'More actions for strainer.js',
    ]);
  });

  it('is titled with the file name and holds two cards without split or strip-order actions', async () => {
    const { api } = createSplitViewer();
    render(<ChatInterfaceNav activeTab='viewer' viewerApi={api} onTabChange={vi.fn()} />);
    const page = await openActions('main.ts');

    const cards = [...page.querySelectorAll('[data-slot=dropdown-menu-drawer-card]')].map((card) =>
      within(card as HTMLElement)
        .getAllByRole('button')
        .map((row) => row.textContent),
    );
    expect(cards).toEqual([
      ['Open in Editor', 'Reveal in Files', 'Copy path'],
      ['Close view', 'Close other views'],
    ]);
    for (const absent of [/split/iu, /to the (left|right)/iu, /close all/iu, /tab/iu]) {
      expect(within(page).queryByRole('button', { name: absent })).not.toBeInTheDocument();
    }
  });

  it('closes the other views in every group, keeping launchers', async () => {
    const { api, panels } = createSplitViewer();
    render(<ChatInterfaceNav activeTab='viewer' viewerApi={api} onTabChange={vi.fn()} />);
    const page = await openActions('main.ts');
    fireEvent.click(within(page).getByRole('button', { name: 'Close other views' }));
    expect(panels.map((panel) => panel.id)).toEqual(['main', 'launcher']);
  });

  it('opens the view’s file in the Editor', async () => {
    const { api } = createSplitViewer();
    const onTabChange = vi.fn();
    render(<ChatInterfaceNav activeTab='viewer' viewerApi={api} onTabChange={onTabChange} />);
    const page = await openActions('strainer.js');
    fireEvent.click(within(page).getByRole('button', { name: 'Open in Editor' }));
    expect(project.send).toHaveBeenCalledWith({ type: 'openFile', path: 'models/strainer.js', source: 'user' });
    expect(onTabChange).toHaveBeenLastCalledWith('editor');
  });
});
