// @vitest-environment jsdom
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { Drawer } from '@taucad/ui/components/drawer';
import { TooltipProvider } from '@taucad/ui/components/tooltip';
import { PreviewPhoneTopBar } from '#routes/w.$workspace.$project_.preview/preview-phone-top-bar.js';

const settings = vi.hoisted(() => ({ open: false }));

vi.mock('#components/ui/sidebar.js', () => ({
  SidebarTrigger: ({ className }: { readonly className?: string }) => (
    <button type='button' aria-label='Open sidebar' className={className} />
  ),
}));
vi.mock('#routes/w.$workspace.$project_.preview/project-settings-dialog.js', () => ({
  ProjectSettingsDialog: ({ controlled }: { readonly controlled?: { readonly open: boolean } }) => {
    settings.open = controlled?.open ?? false;
    return controlled?.open ? <div role='dialog' aria-label='Project Settings' /> : null;
  },
}));

const renderBar = (onDownloadSource = vi.fn()): ReturnType<typeof render> =>
  render(
    <MemoryRouter>
      <TooltipProvider>
        <Drawer>
          <PreviewPhoneTopBar projectName='Bracket' editorUrl='/w/home/bracket' onDownloadSource={onDownloadSource} />
        </Drawer>
      </TooltipProvider>
    </MemoryRouter>,
  );

describe('PreviewPhoneTopBar (HDR-12, D11)', () => {
  it('draws Back to the project, the Preview title centred, the Workbench and one More menu (Rule 6)', () => {
    renderBar();
    const bar = screen.getByRole('banner');
    const headerBar = bar.querySelector('[data-slot="header-bar"]');
    expect(headerBar).toHaveClass('h-13', 'pb-2');
    const start = within(bar).getByRole('link', { name: 'Back to Bracket' });
    expect(start).toHaveAttribute('href', '/w/home/bracket');
    expect(start.closest('[data-slot="header-bar-start"]')).not.toBeNull();
    // Back names the project, never the page it is on: no self-link.
    expect(within(bar).queryByRole('link', { name: /preview/iu })).toBeNull();
    const title = within(bar).getByRole('heading', { level: 1 });
    expect(title).toHaveTextContent('Bracket Preview');
    expect(title.closest('[data-slot="header-bar-title"]')).not.toBeNull();
    // Workbench and More at the end, chrome circles at phone width; Export lives once, in the Workbench (I4).
    const buttons = within(bar).getAllByRole('button');
    expect(buttons.map((button) => button.getAttribute('aria-label'))).toEqual(['Workbench', 'More preview actions']);
    for (const button of buttons) {
      expect(button.closest('[data-slot="header-bar-end"]')).not.toBeNull();
      expect(button).toHaveClass('max-md:size-(--chrome-size)', 'max-md:shape-round');
    }
    expect(within(bar).queryByRole('button', { name: 'Export' })).toBeNull();
  });

  it('keeps Download source and Project settings in More; the crumb alone goes to the editor (I4)', async () => {
    const user = userEvent.setup();
    const onDownloadSource = vi.fn();
    renderBar(onDownloadSource);
    await user.click(screen.getByRole('button', { name: 'More preview actions' }));
    const menu = await screen.findByRole('menu');
    expect(
      within(menu)
        .getAllByRole('menuitem')
        .map((item) => item.textContent),
    ).toEqual(['Download source', 'Project settings']);
    expect(
      screen.getAllByRole('link', { hidden: true }).filter((link) => link.getAttribute('href') === '/w/home/bracket'),
    ).toHaveLength(1);

    await user.click(within(menu).getByRole('menuitem', { name: 'Download source' }));
    expect(onDownloadSource).toHaveBeenCalledOnce();

    await user.click(screen.getByRole('button', { name: 'More preview actions' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Project settings' }));
    await waitFor(() => {
      expect(screen.getByRole('dialog', { name: 'Project Settings' })).toBeInTheDocument();
    });
    expect(settings.open).toBe(true);
  });

  it.each([
    { pointer: 'fine', shows: true },
    { pointer: 'coarse', shows: false },
  ])('opens the Workbench tooltip on focus only on a $pointer pointer that can hover', async ({ pointer, shows }) => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === '(pointer: coarse)' && pointer === 'coarse',
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
    try {
      renderBar();
      // Focus as the closing drawer or menu hands it back.
      act(() => {
        screen.getByRole('button', { name: 'Workbench' }).focus();
      });
      await (shows
        ? expect(screen.findByRole('tooltip')).resolves.toHaveTextContent('Workbench')
        : waitFor(() => {
            expect(screen.queryByRole('tooltip')).toBeNull();
          }));
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
