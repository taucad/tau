// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { use, useEffect, useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { mobileDrawerOpenSnapPoint, mobileDrawerSnapPoints } from '@taucad/ui-core/constants/editor.constants';
import { PreviewWorkbenchLayout } from '#components/share/preview-workbench-layout.js';

const device = vi.hoisted(() => ({ isMobile: true }));
/** The viewer dock's code, still on its way while set. */
const dockCode = vi.hoisted(() => ({ pending: undefined as Promise<void> | undefined }));
vi.mock('@taucad/ui/hooks/use-mobile', () => ({
  useIsMobile: () => device.isMobile,
}));

vi.mock('#routes/w.$workspace.$project/project-workspace-provider.js', () => ({
  ProjectWorkspaceProvider: ({ children }: { readonly children: React.JSX.Element }): React.JSX.Element => children,
}));

vi.mock('#routes/w.$workspace.$project/chat-viewer-dockview.js', () => ({
  ViewerDockview({ onFileActionsChange }: { readonly onFileActionsChange?: (actions: unknown) => void }) {
    if (dockCode.pending !== undefined) {
      use(dockCode.pending);
    }
    useEffect(() => {
      onFileActionsChange?.({});
    }, [onFileActionsChange]);
    return <div>Model stage</div>;
  },
  ViewerFrame: () => <div>Viewer frame</div>,
}));

vi.mock('#routes/w.$workspace.$project/chat-workbench-dockview.js', () => ({
  WorkbenchDockview: () => <div data-resize-owner>Workbench panes</div>,
}));

vi.mock('#routes/w.$workspace.$project/chat-parameters.js', () => ({
  ChatParameters: () => <div>Parameters body</div>,
}));

vi.mock('#flags/use-feature.js', () => ({ useFeature: () => false }));

/* The shown surface as the editor record holds it, kept in React state here: the shell reads only the contract. */
vi.mock('#routes/w.$workspace.$project/use-chat-interface-state.js', () => ({
  useChatInterfaceState: () => {
    const [activeTab, setActiveTab] = useState('viewer');
    return {
      activeTab,
      drawerOpen: activeTab !== 'viewer',
      snapPoints: mobileDrawerSnapPoints,
      activeSnapPoint: mobileDrawerOpenSnapPoint,
      handleTabChange: (value: string) => {
        setActiveTab(value);
      },
      handleDrawerChange: (open: boolean) => {
        if (!open) {
          setActiveTab('viewer');
        }
      },
      handleSnapChange: () => undefined,
    };
  },
}));

const renderLayout = (): void => {
  render(<PreviewWorkbenchLayout renderTopbar={(trigger) => <header>{trigger}</header>} />);
};

describe('PreviewWorkbenchLayout on a phone (Mobile UI Policy, Rule 14)', () => {
  it('should mount the phone shell: Model, Parameters and All on the bar, with no Workbench button or chat', () => {
    device.isMobile = true;
    renderLayout();
    const navigation = screen.getByRole('navigation', { name: 'Workbench' });
    expect(
      within(navigation)
        .getAllByRole('button')
        .map((button) => button.textContent),
    ).toEqual(['Model', 'Parameters', 'All']);
    expect(within(navigation).getByRole('button', { name: 'Model' })).toHaveAttribute('aria-current', 'page');
    expect(screen.queryByRole('button', { name: 'Workbench' })).toBeNull();
    expect(screen.queryByText('Workbench panes')).toBeNull();
  });

  it('should open Parameters as a docked drawer that leaves the model lit and reachable', async () => {
    device.isMobile = true;
    const user = userEvent.setup();
    renderLayout();
    await user.click(screen.getByRole('button', { name: 'Parameters' }));
    expect(await screen.findByText('Parameters body')).toBeInTheDocument();
    const sheet = screen.getByRole('dialog', { name: 'Project workbench' });
    // A docked workbench drawer is non-modal: no scrim, and the stage above it stays in the tree.
    expect(sheet).not.toHaveAttribute('aria-modal', 'true');
    expect(screen.getByText('Model stage').closest('[inert]')).toBeNull();
  });

  it('should list the shared surfaces in All', async () => {
    device.isMobile = true;
    const user = userEvent.setup();
    renderLayout();
    await user.click(screen.getByRole('button', { name: 'All' }));
    const all = await screen.findByRole('dialog', { name: 'All surfaces' });
    await waitFor(() => {
      expect(
        within(all)
          .getAllByRole('button')
          .map((button) => button.textContent)
          .filter((label) => label !== ''),
      ).toEqual(['Model tree', 'Motion', 'Files', 'Export', 'Details']);
    });
    expect(within(all).queryByRole('heading', { name: 'Views' })).toBeNull();
  });

  it('should keep the desktop split from md up, with no phone bar', () => {
    device.isMobile = false;
    renderLayout();
    expect(screen.queryByRole('navigation', { name: 'Workbench' })).toBeNull();
    expect(screen.getByText('Workbench panes')).toBeInTheDocument();
    expect(screen.getByText('Model stage')).toBeInTheDocument();
    expect(screen.queryByText('Viewer frame'), 'the ready dock draws its own').toBeNull();
  });

  it.each([true, false])(
    'should keep the viewer’s frame, which says the open, while the dock’s code is on its way (phone: %s)',
    (isMobile) => {
      device.isMobile = isMobile;
      dockCode.pending = Promise.withResolvers<void>().promise;
      try {
        renderLayout();
        expect(screen.getByText('Viewer frame')).toBeInTheDocument();
        expect(document.querySelector('svg[role=status]'), 'no bare spinner').toBeNull();
      } finally {
        dockCode.pending = undefined;
      }
    },
  );
});
