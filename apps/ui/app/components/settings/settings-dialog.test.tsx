import type * as DeploymentModeModule from '#cloud/deployment-mode.js';
// @vitest-environment jsdom

// oxlint-disable-next-line import/no-unassigned-import -- registers DOM matchers for this test module
import '@testing-library/jest-dom/vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { SidebarProvider } from '@taucad/ui/components/sidebar';
import { ResponsiveSurfaceProvider } from '@taucad/ui/hooks/use-mobile';
import { phoneMediaQuery } from '@taucad/ui/utils/phone-viewport';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@taucad/ui/components/dropdown-menu';
import { SettingsDialog, SettingsSurface } from '#components/settings/settings-dialog.js';
import { useSettingsDialog } from '#hooks/use-settings-dialog.js';

/* A funded deployment (adaptive app deployment mode W12): the one build shows these surfaces from the API's answer. */
vi.mock('#cloud/use-deployment-mode.js', () => ({
  useDeploymentMode: () => ({ state: 'funded', basis: 'confirmed', environment: 'development' }),
  useRetryDeploymentMode: () => () => undefined,
}));
vi.mock('#cloud/settings-billing.js', async () => import('#cloud/settings-billing.funded.js'));
vi.mock('#cloud/deployment-mode.js', async () => ({
  ...(await vi.importActual<typeof DeploymentModeModule>('#cloud/deployment-mode.js')),
  initialDeploymentMode: { state: 'funded', basis: 'confirmed', environment: 'development' },
}));

const loadGeneralSettings = vi.hoisted(() => vi.fn());
const renderSecuritySettings = vi.hoisted(() => vi.fn(() => <div>Mounted security settings</div>));
const deferredBillingState = vi.hoisted(() => ({ showTarget: false }));
const { scrollTo } = HTMLElement.prototype;
const { scrollIntoView } = HTMLElement.prototype;

vi.mock('#components/auth/settings/account/account-settings.js', () => ({
  AccountSettings: () => <div>Mounted account settings</div>,
}));
vi.mock('#components/auth/settings/security/security-settings.js', () => ({
  SecuritySettings: renderSecuritySettings,
}));
vi.mock('#components/auth/api-key/api-keys.js', () => ({ ApiKeys: () => <div>Mounted API keys</div> }));
vi.mock('@taucad/billing-ui/components/settings/billing-settings', () => ({
  BillingSettings: () => (
    <div>
      Mounted billing
      {deferredBillingState.showTarget ? (
        <section id='settings-credit-balance' aria-label='Purchased credits' tabIndex={-1} />
      ) : null}
    </div>
  ),
}));
vi.mock('#components/settings/filesystem-settings.js', () => ({
  FileSystemSettings: () => <div>Mounted filesystem</div>,
}));
vi.mock('#components/settings/github-repository-settings.js', () => ({
  GithubRepositorySettings: () => <div>Mounted repositories</div>,
}));
vi.mock('#components/browser/browser-settings.js', () => ({
  BrowserSettingsPanel: () => <div>Mounted browser settings</div>,
}));
vi.mock('#components/settings/machines-settings.js', () => ({
  MachinesSettings: () => <div>Mounted machines</div>,
}));
vi.mock('#components/settings/general-settings.js', () => {
  loadGeneralSettings();
  return {
    GeneralSettings: () => (
      <div>
        Mounted general settings
        <section id='settings-theme' aria-label='Theme' tabIndex={-1}>
          Theme setting
        </section>
      </div>
    ),
  };
});
vi.mock('#components/settings/experimental-settings.js', () => ({
  ExperimentalSettings: () => <div>Mounted experimental</div>,
}));
vi.mock('#components/settings/model-settings.js', async () => {
  const { useState } = await import('react');
  const { ComboBoxResponsive } = await import('@taucad/ui/components/combobox-responsive');
  /** A section picker, as Settings' pickers are: on a phone it pushes a page in place of a drawer (OP93). */
  function ModelSettings(): React.JSX.Element {
    const [model, setModel] = useState('fast');
    return (
      <div>
        Mounted models
        <ComboBoxResponsive
          title='Default model'
          description='The model new chats start with.'
          groups={[
            {
              key: 'models',
              rows: [
                { value: 'fast', title: 'Fast' },
                { value: 'deep', title: 'Deep' },
              ],
            },
          ]}
          value={model}
          onSelect={setModel}
        >
          <button type='button'>Default model: {model}</button>
        </ComboBoxResponsive>
      </div>
    );
  }
  return { ModelSettings };
});
vi.mock('#components/settings/agent-settings.js', () => ({
  AgentSettings: () => (
    <div>
      Mounted agents
      <section id='settings-filesystem-context' aria-label='Filesystem' tabIndex={-1} />
    </div>
  ),
}));
vi.mock('#components/settings/remote-compute-settings.js', () => ({
  RemoteComputeSettings: () => <div>Mounted remote compute</div>,
}));
vi.mock('#components/settings/compute-reuse-settings.js', () => ({
  ComputeReuseSettings: () => <div>Mounted compute reuse</div>,
}));
vi.mock('#components/settings/settings-auth-gate.js', () => ({
  SettingsAuthGate: ({ children }: { readonly children: React.JSX.Element }): React.JSX.Element => children,
}));
vi.mock('@taucad/ui/components/keyboard', () => ({ useKeybinding: vi.fn(), useHasKeyboardProvider: () => false }));

function SettingsOpener(): React.JSX.Element {
  const { open } = useSettingsDialog();
  return (
    <button
      type='button'
      onClick={() => {
        open();
      }}
    >
      Open settings
    </button>
  );
}

/** Opens settings the way the user menu does: from an item that unmounts with its menu. */
function SettingsMenu(): React.JSX.Element {
  const { open } = useSettingsDialog();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger>Account</DropdownMenuTrigger>
      <DropdownMenuContent>
        <DropdownMenuItem
          onSelect={() => {
            open('general');
          }}
        >
          Settings
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function SettingsTestSurface({ url = '/home/project?settings=general' }: { readonly url?: string }): React.JSX.Element {
  return (
    <MemoryRouter initialEntries={[url]}>
      <SidebarProvider>
        <SettingsOpener />
        <SettingsMenu />
        <SettingsDialog />
      </SidebarProvider>
    </MemoryRouter>
  );
}

/** Report a phone viewport (`useIsMobile`'s query). */
function emulatePhone(): void {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query === phoneMediaQuery,
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
}

describe('SettingsDialog', () => {
  beforeAll(async () => {
    HTMLElement.prototype.scrollTo = vi.fn();
    HTMLElement.prototype.scrollIntoView = vi.fn();
    /* The dialog loads its sections with a dynamic import. Cold, that import transforms the whole section tree and can
       outlast a `findBy` query's 1 s timeout in whichever test runs first (shuffled burn-in, seed 241159251), so it is
       loaded once here, outside every test's timing. */
    await import('#components/settings/settings-content.js');
  });

  beforeEach(() => {
    renderSecuritySettings.mockClear();
    deferredBillingState.showTarget = false;
  });

  afterAll(() => {
    HTMLElement.prototype.scrollTo = scrollTo;
    HTMLElement.prototype.scrollIntoView = scrollIntoView;
  });

  it('should not load settings panels while the dialog is closed', () => {
    render(<SettingsTestSurface url='/home/project' />);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(loadGeneralSettings).not.toHaveBeenCalled();
  });

  it('should mount Security only after its tab is selected', async () => {
    render(<SettingsTestSurface />);
    await act(async () => {
      await vi.dynamicImportSettled();
    });

    expect(await screen.findByText('Mounted general settings')).toBeInTheDocument();
    expect(screen.queryByText('Mounted security settings')).not.toBeInTheDocument();
    expect(renderSecuritySettings).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole('button', { name: 'Security' }));

    expect(await screen.findByText('Mounted security settings')).toBeInTheDocument();
    expect(renderSecuritySettings).toHaveBeenCalledOnce();
  });

  it('should close settings when Close settings is selected', async () => {
    render(<SettingsTestSurface />);

    await userEvent.click(screen.getByRole('button', { name: 'Close settings' }));

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('should find and focus a setting selected from search results', async () => {
    const user = userEvent.setup();
    render(<SettingsTestSurface />);

    await user.type(screen.getByRole('searchbox', { name: 'Search settings' }), 'theme');
    await user.click(screen.getByRole('button', { name: 'Theme' }));

    await waitFor(() => {
      expect(screen.getByRole('region', { name: 'Theme' })).toHaveFocus();
    });
    expect(screen.getByRole('searchbox', { name: 'Search settings' })).toHaveValue('theme');
  });

  it('should open the first ranked setting when search is submitted', async () => {
    const user = userEvent.setup();
    render(<SettingsTestSurface />);

    await user.type(screen.getByRole('searchbox', { name: 'Search settings' }), 'filesystem{Enter}');

    expect(await screen.findByText('Mounted agents')).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByRole('region', { name: 'Filesystem' })).toHaveFocus();
    });
  });

  it('should focus a setting that mounts after its section opens', async () => {
    const user = userEvent.setup();
    const view = render(<SettingsTestSurface />);

    await user.type(screen.getByRole('searchbox', { name: 'Search settings' }), 'credit balance');
    await user.click(screen.getByRole('button', { name: 'Purchased credits' }));
    await waitFor(() => {
      expect(screen.getByRole('region', { name: 'Billing settings' })).toHaveFocus();
    });

    deferredBillingState.showTarget = true;
    view.rerender(<SettingsTestSurface />);

    await waitFor(() => {
      expect(screen.getByRole('region', { name: 'Purchased credits' })).toHaveFocus();
    });
  });

  it('should reveal the setting a deep link names once its section has loaded', async () => {
    const url = '/home/project?settings=billing&setting=credit-balance';
    const view = render(<SettingsTestSurface url={url} />);

    expect(await screen.findByText('Mounted billing')).toBeInTheDocument();
    deferredBillingState.showTarget = true;
    view.rerender(<SettingsTestSurface url={url} />);

    await waitFor(() => {
      expect(screen.getByRole('region', { name: 'Purchased credits' })).toHaveFocus();
    });
  });

  it('should show an empty state and restore navigation when search is cleared', async () => {
    const user = userEvent.setup();
    render(<SettingsTestSurface />);
    const searchbox = screen.getByRole('searchbox', { name: 'Search settings' });

    await user.type(searchbox, 'no such setting');

    expect(screen.getByText('No settings found')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Clear search' }));

    expect(searchbox).toHaveValue('');
    expect(screen.getByRole('button', { name: 'General' })).toBeInTheDocument();
    expect(screen.queryByText('No settings found')).not.toBeInTheDocument();
  });

  it('should return focus to the opener when settings close', async () => {
    const user = userEvent.setup();
    render(<SettingsTestSurface url='/home/project' />);
    const opener = screen.getByRole('button', { name: 'Open settings' });

    await user.click(opener);
    await user.click(screen.getByRole('button', { name: 'Close settings' }));

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await waitFor(() => {
      expect(opener).toHaveFocus();
    });
  });

  it('should return focus to the menu trigger when settings opened from a menu item close', async () => {
    const user = userEvent.setup();
    render(<SettingsTestSurface url='/home/project' />);
    const trigger = screen.getByRole('button', { name: 'Account' });

    trigger.focus();
    await user.keyboard('{Enter}');
    await user.click(await screen.findByRole('menuitem', { name: 'Settings' }));

    expect(await screen.findByRole('dialog', { name: 'Settings' })).toBeInTheDocument();
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Close settings' }));

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await waitFor(() => {
      expect(trigger).toHaveFocus();
    });
  });

  it('should show the desktop navigation and section together without a back control', () => {
    render(<SettingsTestSurface />);

    expect(screen.getByRole('navigation', { name: 'Settings navigation' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'General settings' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'General' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Close settings' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Back to Settings' })).not.toBeInTheDocument();
  });

  it('should publish no viewport variables from the desktop dialog', async () => {
    onTestFinished(() => {
      vi.unstubAllGlobals();
    });
    vi.stubGlobal('visualViewport', Object.assign(new EventTarget(), { height: 400, offsetTop: 300, scale: 1 }));
    render(<SettingsTestSurface />);
    const dialog = await screen.findByRole('dialog');

    expect(dialog.style.getPropertyValue('--visual-viewport-height')).toBe('');
    expect(document.documentElement.style.getPropertyValue('--visual-viewport-height')).toBe('');
  });

  it('should keep the open section mounted when the viewport crosses the phone breakpoint', () => {
    const surface = (isMobile: boolean): React.JSX.Element => (
      <MemoryRouter initialEntries={['/settings/security']}>
        <SidebarProvider>
          <ResponsiveSurfaceProvider isMobile={isMobile} container={undefined}>
            <SettingsSurface isEmbedded activeSection='security' openSection={vi.fn()} close={vi.fn()} />
          </ResponsiveSurfaceProvider>
        </SidebarProvider>
      </MemoryRouter>
    );
    const { rerender } = render(surface(false));
    const section = screen.getByRole('region', { name: 'Security settings' });

    rerender(surface(true));

    expect(screen.getByRole('button', { name: 'Back to Settings' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Security settings' })).toBe(section);

    rerender(surface(false));

    expect(screen.getByRole('region', { name: 'Security settings' })).toBe(section);
  });

  describe('on a phone', () => {
    beforeEach(() => {
      emulatePhone();
    });

    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it('should publish the visual viewport on the full-screen sheet, never on the document (Rule 5)', async () => {
      vi.stubGlobal('visualViewport', Object.assign(new EventTarget(), { height: 400, offsetTop: 300, scale: 1 }));
      render(<SettingsTestSurface />);
      const sheet = await screen.findByRole('dialog');

      expect(sheet.style.getPropertyValue('--visual-viewport-height')).toBe('400px');
      expect(sheet.style.getPropertyValue('--visual-viewport-top')).toBe('300px');
      expect(document.documentElement.style.getPropertyValue('--visual-viewport-height')).toBe('');
    });

    it('should push a picker as a page of the section, never a drawer, and drop it on a section change (OP93)', async () => {
      const user = userEvent.setup();
      const surface = (section: 'models' | 'security'): React.JSX.Element => (
        <MemoryRouter initialEntries={[`/settings/${section}`]}>
          <SidebarProvider>
            <ResponsiveSurfaceProvider isMobile container={undefined}>
              <SettingsSurface isEmbedded activeSection={section} openSection={vi.fn()} close={vi.fn()} />
            </ResponsiveSurfaceProvider>
          </SidebarProvider>
        </MemoryRouter>
      );
      const { rerender } = render(surface('models'));
      await user.click(await screen.findByRole('button', { name: 'Default model: fast' }));
      const page = await screen.findByRole('region', { name: 'Default model' });
      expect(document.querySelector('[data-slot=drawer-content]')).toBeNull();
      expect(screen.getByRole('button', { name: 'Back' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Close' })).toBeInTheDocument();
      // The section and its header give way to the page: the host marks itself pushed, which hides them.
      expect(screen.getByRole('region', { name: 'Models settings' }).parentElement).toHaveAttribute('data-pushed');

      await user.click(screen.getByRole('option', { name: 'Deep' }));
      expect(page).toBeInTheDocument();

      await user.click(screen.getByRole('button', { name: 'Back' }));
      await waitFor(() => {
        expect(screen.getByRole('button', { name: 'Default model: deep' })).toHaveFocus();
      });

      await user.click(screen.getByRole('button', { name: 'Default model: deep' }));
      await screen.findByRole('region', { name: 'Default model' });
      rerender(surface('security'));
      expect(screen.queryByRole('region', { name: 'Default model' })).not.toBeInTheDocument();
    });

    it('should render the embedded section list outside a dialog', () => {
      render(
        <MemoryRouter initialEntries={['/settings']}>
          <SidebarProvider>
            <SettingsSurface isEmbedded activeSection='general' openSection={vi.fn()} close={vi.fn()} />
          </SidebarProvider>
        </MemoryRouter>,
      );

      expect(screen.getByRole('heading', { level: 2, name: 'Settings' })).toBeInTheDocument();
      expect(screen.getByRole('navigation', { name: 'Settings navigation' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Close settings' })).toBeInTheDocument();
    });

    it('should open on the section list and step into a section and back to its row', async () => {
      const user = userEvent.setup();
      render(<SettingsTestSurface url='/home/project' />);
      const opener = screen.getByRole('button', { name: 'Open settings' });

      await user.click(opener);

      const navigation = screen.getByRole('navigation', { name: 'Settings navigation' });
      expect(screen.getByRole('heading', { name: 'Settings' })).toBeInTheDocument();
      // No always-on field: the header's magnifier is the first control (OP92).
      expect(screen.queryByRole('searchbox', { name: 'Search settings' })).not.toBeInTheDocument();
      await waitFor(() => {
        expect(screen.getByRole('button', { name: 'Search settings' })).toHaveFocus();
      });
      expect(screen.queryByRole('region', { name: 'General settings' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Back to Settings' })).not.toBeInTheDocument();
      for (const group of ['Personal', 'Workspace', 'Advanced']) {
        expect(screen.getByText(group)).toBeInTheDocument();
      }

      await user.click(screen.getByRole('button', { name: 'Security' }));

      expect(await screen.findByText('Mounted security settings')).toBeInTheDocument();
      expect(screen.getByRole('heading', { level: 2, name: 'Security' })).toBeInTheDocument();
      expect(navigation).not.toBeInTheDocument();

      await user.click(screen.getByRole('button', { name: 'Back to Settings' }));

      expect(screen.queryByText('Mounted security settings')).not.toBeInTheDocument();
      await waitFor(() => {
        expect(screen.getByRole('button', { name: 'Security' })).toHaveFocus();
      });

      await user.click(screen.getByRole('button', { name: 'Close settings' }));

      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      await waitFor(() => {
        expect(opener).toHaveFocus();
      });
    });

    it('should draw the phone list as a menu drawer: Close at the start and each group a card of drawer rows', async () => {
      const user = userEvent.setup();
      render(<SettingsTestSurface url='/home/project' />);
      await user.click(screen.getByRole('button', { name: 'Open settings' }));

      const close = screen.getByRole('button', { name: 'Close settings' });
      expect(close.closest('[data-slot=header-bar-start]')).not.toBeNull();
      expect(
        screen.getByRole('button', { name: 'Search settings' }).closest('[data-slot=header-bar-end]'),
      ).not.toBeNull();
      const personal = screen.getByRole('group', { name: 'Personal' });
      const card = personal.querySelector('[data-slot=settings-list-group]');
      expect(card).toHaveClass('bg-(--drawer-card)', 'drawer-row-dividers');
      expect(card).not.toHaveClass('border', 'bg-card');
      /* A drawer row lights only while pressed or keyboard-focused, so a row handed focus back is never lit (Rule 5). */
      const general = screen.getByRole('button', { name: 'General' });
      expect(general).toHaveAttribute('data-drawer-row');
      expect(general.parentElement).toBe(card);
    });

    it('should return from a section to the list with Escape and close from the list', async () => {
      const user = userEvent.setup();
      render(<SettingsTestSurface url='/home/project' />);
      const opener = screen.getByRole('button', { name: 'Open settings' });
      await user.click(opener);

      await user.click(screen.getByRole('button', { name: 'Agents' }));
      expect(await screen.findByText('Mounted agents')).toBeInTheDocument();

      await user.keyboard('{Escape}');

      expect(screen.getByRole('dialog', { name: 'Settings' })).toBeInTheDocument();
      expect(screen.queryByText('Mounted agents')).not.toBeInTheDocument();
      await waitFor(() => {
        expect(screen.getByRole('button', { name: 'Agents' })).toHaveFocus();
      });

      await user.keyboard('{Escape}');

      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      await waitFor(() => {
        expect(opener).toHaveFocus();
      });
    });

    it('should find a setting from the header search, open it, and return to the result', async () => {
      const user = userEvent.setup();
      render(<SettingsTestSurface />);
      await user.click(screen.getByRole('button', { name: 'Search settings' }));
      const searchbox = screen.getByRole('searchbox', { name: 'Search settings' });
      expect(searchbox).toHaveFocus();

      await user.type(searchbox, 'theme');
      await user.click(screen.getByRole('button', { name: 'Theme' }));

      await waitFor(() => {
        expect(screen.getByRole('region', { name: 'Theme' })).toHaveFocus();
      });
      expect(screen.getByRole('heading', { level: 2, name: 'General' })).toBeInTheDocument();
      expect(screen.queryByRole('searchbox', { name: 'Search settings' })).not.toBeInTheDocument();

      await user.click(screen.getByRole('button', { name: 'Back to Settings' }));

      expect(screen.getByRole('searchbox', { name: 'Search settings' })).toHaveValue('theme');
      await waitFor(() => {
        expect(screen.getByRole('button', { name: 'Theme' })).toHaveFocus();
      });
    });

    it('should list the results as one grouped card per section, with no tree, under a muted label (Rule 5)', async () => {
      const user = userEvent.setup();
      render(<SettingsTestSurface />);
      await user.click(screen.getByRole('button', { name: 'Search settings' }));
      await user.type(screen.getByRole('searchbox', { name: 'Search settings' }), 'theme');

      const group = screen.getByRole('group', { name: 'General' });
      const card = group.querySelector('[data-slot=settings-result-group]');
      expect(card).toHaveAttribute('data-slot', 'settings-result-group');
      expect(card).toContainElement(screen.getByRole('button', { name: 'Theme' }));
      expect(screen.getByRole('button', { name: 'Theme' })).toHaveAttribute('data-drawer-row');
      expect(screen.getByRole('button', { name: 'Theme' })).toHaveClass('min-h-touch-row');
      expect(document.querySelector('[data-sidebar=menu-sub]')).toBeNull();
    });

    it('should close the header search with its X and return focus to the magnifier (OP92)', async () => {
      const user = userEvent.setup();
      render(<SettingsTestSurface />);
      await user.click(screen.getByRole('button', { name: 'Search settings' }));
      await user.type(screen.getByRole('searchbox', { name: 'Search settings' }), 'theme');

      await user.click(screen.getByRole('button', { name: 'Close search' }));

      expect(screen.queryByRole('searchbox', { name: 'Search settings' })).not.toBeInTheDocument();
      await waitFor(() => {
        expect(screen.getByRole('button', { name: 'Search settings' })).toHaveFocus();
      });
      expect(screen.getByRole('button', { name: 'Security' })).toBeInTheDocument();
    });

    it('should name the option a search matched under its row (OP94)', async () => {
      const user = userEvent.setup();
      render(<SettingsTestSurface />);
      await user.click(screen.getByRole('button', { name: 'Search settings' }));
      await user.type(screen.getByRole('searchbox', { name: 'Search settings' }), 'high contrast');

      expect(screen.getByRole('button', { name: 'Theme › High contrast' })).toBeInTheDocument();
    });

    it('should land a link to a section on its detail with a way back to the list', async () => {
      const user = userEvent.setup();
      render(<SettingsTestSurface url='/home/project?settings=agents&setting=filesystem-context' />);

      expect(screen.getByRole('heading', { level: 2, name: 'Agents' })).toBeInTheDocument();
      await waitFor(() => {
        expect(screen.getByRole('region', { name: 'Filesystem' })).toHaveFocus();
      });

      await user.click(screen.getByRole('button', { name: 'Back to Settings' }));

      await waitFor(() => {
        expect(screen.getByRole('button', { name: 'Agents' })).toHaveFocus();
      });
    });

    it('should show the detail when the dialog is opened to a section', async () => {
      render(<SettingsTestSurface url='/home/project?settings=models' />);

      expect(await screen.findByText('Mounted models')).toBeInTheDocument();
      expect(screen.getByRole('heading', { level: 2, name: 'Models' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Back to Settings' })).toBeInTheDocument();
      expect(screen.queryByRole('navigation', { name: 'Settings navigation' })).not.toBeInTheDocument();
    });
  });

  it('should render embedded outside a dialog and keep search-clearing Escape from the host', async () => {
    const user = userEvent.setup();
    const onHostKeyDown = vi.fn();
    render(
      <MemoryRouter initialEntries={['/home/project']}>
        <SidebarProvider>
          {/* oxlint-disable-next-line jsx-a11y/no-static-element-interactions -- stands in for the embedding host's key handling. */}
          <div
            onKeyDown={(event) => {
              onHostKeyDown(event.key);
            }}
          >
            <SettingsSurface isEmbedded activeSection='general' openSection={vi.fn()} close={vi.fn()} />
          </div>
        </SidebarProvider>
      </MemoryRouter>,
    );
    const searchbox = screen.getByRole('searchbox', { name: 'Search settings' });

    expect(screen.getByRole('heading', { name: 'Settings' })).toBeInTheDocument();

    await user.type(searchbox, 'theme');
    onHostKeyDown.mockClear();
    await user.keyboard('{Escape}');

    expect(searchbox).toHaveValue('');
    expect(onHostKeyDown).not.toHaveBeenCalled();

    await user.keyboard('{Escape}');

    expect(onHostKeyDown).toHaveBeenCalledWith('Escape');
  });
});
