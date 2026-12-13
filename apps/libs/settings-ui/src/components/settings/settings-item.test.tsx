import { fireEvent, render, screen } from '@testing-library/react';
import { Switch } from '@taucad/ui/components/switch';
import { describe, expect, it } from 'vitest';
import { createSettingsCatalogue } from '#components/settings/settings-catalogue.js';
import { SettingsGroup, SettingsRow, SettingsSectionsProvider } from '#components/settings/settings-item.js';

describe('SettingsRow', () => {
  it('should mark a registered setting as a search destination named by its catalogue label', () => {
    render(<SettingsRow settingId='theme' title='Theme' />);

    expect(screen.getByRole('region', { name: 'Theme' })).toHaveAttribute('id', 'settings-theme');
  });

  it('should render nothing for a setting the provided sections do not offer', () => {
    const sections = createSettingsCatalogue([]).filter(({ id }) => id !== 'billing');
    render(
      <SettingsSectionsProvider sections={sections}>
        <SettingsRow settingId='plan' title='Plan' />
        <SettingsRow settingId='theme' title='Theme' />
      </SettingsSectionsProvider>,
    );

    expect(screen.queryByRole('group', { name: 'Plan' })).not.toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'Theme' })).toBeInTheDocument();
  });

  it('should offer a flag setting only when the host provides its flag', () => {
    const { rerender } = render(<SettingsRow settingId='flag-gridSnap' title='Grid snap' />);
    expect(screen.queryByRole('group', { name: 'Grid snap' })).not.toBeInTheDocument();

    rerender(
      <SettingsSectionsProvider
        sections={createSettingsCatalogue([{ name: 'gridSnap', label: 'Grid snap', description: 'Snap to the grid' }])}
      >
        <SettingsRow settingId='flag-gridSnap' title='Grid snap' />
      </SettingsSectionsProvider>,
    );
    expect(screen.getByRole('region', { name: 'Grid snap' })).toBeInTheDocument();
  });
});

describe('SettingsRow htmlFor', () => {
  it('should make the title and description the control label, so either one toggles it', () => {
    render(
      <SettingsRow
        htmlFor='autosave'
        title='Autosave'
        description='Save every change as you type.'
        control={<Switch id='autosave' />}
      />,
    );

    const control = screen.getByRole('switch', { name: /Autosave/u });

    expect(control).not.toBeChecked();
    fireEvent.click(screen.getByText('Save every change as you type.'));
    expect(control).toBeChecked();
    fireEvent.click(screen.getByText('Autosave'));
    expect(control).not.toBeChecked();
    expect(screen.getByText('Autosave')).toHaveClass('cursor-action');
    expect(screen.getByText('Save every change as you type.')).toHaveClass('cursor-action');
  });

  it('should keep the text plain without htmlFor', () => {
    render(<SettingsRow title='Theme' description='How Tau looks.' />);

    expect(screen.getByText('Theme').closest('label')).toBeNull();
    expect(screen.getByText('How Tau looks.').closest('label')).toBeNull();
  });
});

describe('SettingsRow switch target', () => {
  it("should host its switch's row-wide target and lift the row's other controls above it, under a coarse pointer", () => {
    render(
      <SettingsRow
        title='Share usage'
        description={<a href='https://example.com/privacy'>Learn more</a>}
        info={<p>What is shared.</p>}
        control={<Switch aria-label='Share usage' />}
      />,
    );

    const line = screen.getByRole('switch', { name: 'Share usage' }).closest('[data-switch-row]');
    expect(line).not.toBeNull();
    expect(line).toHaveClass(
      'pointer-coarse:has-[[data-slot=switch]]:relative',
      // The line sets the lift; its links and buttons read it (app-styling-performance, S1).
      'pointer-coarse:has-[[data-slot=switch]]:[--settings-switch-row-position:relative]',
      'pointer-coarse:has-[[data-slot=switch]]:[--settings-switch-row-lift:10]',
      'pointer-coarse:[:where(&_a:not(.touch-target))]:[position:var(--settings-switch-row-position,static)]',
      'pointer-coarse:[:where(&_a,&_button:not([data-slot=switch]))]:[z-index:var(--settings-switch-row-lift,auto)]',
      // The row's own padding above and below joins the target, with nothing moved.
      'pointer-coarse:has-[[data-slot=switch]]:-my-3.5',
      'pointer-coarse:has-[[data-slot=switch]]:py-3.5',
    );
    expect(line).toContainElement(screen.getByRole('link', { name: 'Learn more' }));
    expect(line).toContainElement(screen.getByRole('button', { name: 'About share usage' }));
  });

  /*
   * The computed lift is a browser fact this jsdom suite cannot see (no Tailwind sheet, no `pointer: coarse`), so it
   * pins the class contract: a `has-*` variant stacked with a descendant variant compiles to a `:has()` followed by a
   * combinator, which restyles a large ancestor's whole subtree on every mutation under it (app-styling-performance,
   * S1 and I7).
   */
  it('should test for its switch only on the line itself, never to style a descendant', () => {
    render(<SettingsRow title='Share usage' control={<Switch aria-label='Share usage' />} />);

    const line = screen.getByRole('switch', { name: 'Share usage' }).closest('[data-switch-row]');
    const nonSubject = [...(line?.classList ?? [])].filter((name) => /has-\[.*\]:\[&[_>]|group-has-/u.test(name));
    expect(nonSubject).toEqual([]);
  });
});

describe('SettingsInfo', () => {
  it('should be a named, focusable button beside the group heading', () => {
    render(
      <SettingsGroup title='Storage' info='Where your projects are kept.'>
        <SettingsRow title='Browser storage' />
      </SettingsGroup>,
    );

    expect(screen.getByRole('button', { name: 'About storage' })).toHaveAttribute('type', 'button');
  });
});
