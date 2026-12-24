// @vitest-environment jsdom
// oxlint-disable-next-line import/no-unassigned-import -- registers DOM matchers for this test module
import '@testing-library/jest-dom/vitest';
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { SidebarProvider } from '@taucad/ui/components/sidebar';
import { SettingsDialog } from '#components/settings/settings-dialog.js';
import { availableSettingsSections, searchSettings, settingsSections } from '#components/settings/settings-registry.js';
import { SettingsRow } from '@taucad/settings-ui/components/settings/settings-item';

vi.mock('#flags/use-feature.js', () => ({
  useFeature: () => false,
  useFeatureState: () => 'off',
}));
vi.mock('#components/settings/settings-content.js', () => ({
  SettingsContent: ({ section }: { readonly section: string }) => <div>Mounted {section} section</div>,
}));
vi.mock('@taucad/ui/components/keyboard', () => ({ useKeybinding: vi.fn(), useHasKeyboardProvider: () => false }));

const { scrollTo, scrollIntoView } = HTMLElement.prototype;

function Surface({ url }: { readonly url: string }): React.JSX.Element {
  return (
    <MemoryRouter initialEntries={[url]}>
      <SidebarProvider>
        <SettingsDialog />
      </SidebarProvider>
    </MemoryRouter>
  );
}

const mounted = async (): Promise<void> => {
  await act(async () => {
    await vi.dynamicImportSettled();
  });
};

describe('Settings → Viewer (V1)', () => {
  beforeAll(() => {
    HTMLElement.prototype.scrollTo = vi.fn();
    HTMLElement.prototype.scrollIntoView = vi.fn();
  });
  afterAll(() => {
    HTMLElement.prototype.scrollTo = scrollTo;
    HTMLElement.prototype.scrollIntoView = scrollIntoView;
  });

  it('is the first entry of the Workspace group, before Workbench and Compute', () => {
    const workspace = settingsSections.filter(({ group }) => group === 'Workspace').map(({ id }) => id);
    expect(workspace.slice(0, 3)).toEqual(['viewer', 'workbench', 'compute']);
  });

  it('opens Viewer from ?settings=viewer with every runtime flag off', async () => {
    render(<Surface url='/?settings=viewer' />);
    await mounted();
    expect(await screen.findByText('Mounted viewer section')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Viewer' })).toBeInTheDocument();
  });

  it('finds the section in search with every runtime flag off', async () => {
    expect(availableSettingsSections(() => false).some(({ id }) => id === 'viewer')).toBe(true);
    const found = searchSettings('grid unit');
    expect(found.map(({ section }) => section.id)).toEqual(['viewer']);
    expect(found[0]?.entries.map(({ id }) => id)).toEqual(['viewer-grid-unit']);

    const user = userEvent.setup();
    render(<Surface url='/?settings=general' />);
    await user.type(screen.getByRole('searchbox', { name: 'Search settings' }), 'orthographic');
    expect(screen.getByRole('status')).toHaveTextContent('1 setting found');
    expect(screen.getByRole('button', { name: 'Projection' })).toBeInTheDocument();
  });
});

describe('SettingsRow at 320 px (V12)', () => {
  it('lets a 16 rem control wrap under its label and shrink to the row', () => {
    render(
      <SettingsRow
        title='Mouse controls'
        description='Which buttons orbit, pan and zoom'
        control={<button type='button' className='w-64 max-w-full' aria-label='Mouse controls' />}
      />,
    );
    const group = screen.getByRole('group', { name: 'Mouse controls' });
    const line = group.firstElementChild!;
    const [text, control] = [...line.children];
    // The test DOM has no layout: the classes are the contract that wraps the control and keeps the page from scrolling.
    expect(line).toHaveClass('flex-wrap');
    expect(text).toHaveClass('min-w-0', 'flex-1', 'basis-48');
    expect(control).toHaveClass('min-w-0', 'max-w-full');
    expect(control).not.toHaveClass('shrink-0');
  });
});
