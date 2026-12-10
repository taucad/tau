// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import {
  MobileWorkbenchNavigation,
  MobileWorkbenchNavigationFrame,
  mobileWorkbenchNavigationHeight,
  mobileWorkbenchNavigationHiddenHeight,
} from '#components/mobile-workbench-navigation.js';

const destinationNames = ['Chat', 'Parameters', 'Model', 'All'] as const;

describe('MobileWorkbenchNavigation', () => {
  it('marks the active destination with aria-current and fills it without a border', () => {
    render(<MobileWorkbenchNavigation active='parameters' onSelect={vi.fn()} />);

    const active = screen.getByRole('button', { name: 'Parameters' });
    expect(active).toHaveAttribute('aria-current', 'page');
    for (const name of destinationNames.filter((candidate) => candidate !== 'Parameters')) {
      expect(screen.getByRole('button', { name })).not.toHaveAttribute('aria-current');
    }
    const classes = active.className.split(/\s+/u);
    /* The fill keys on aria-current; a border only where a fill cannot carry an edge (Black, High contrast). */
    expect(classes).toContain('[&:is([aria-current=page],[data-state=active])]:bg-accent');
    expect(classes.filter((name) => /(?:^|:)border(?:-border|$)/u.test(name) && !name.includes('edge-needed'))).toEqual(
      [],
    );
    expect(classes).toEqual(expect.arrayContaining(['h-full', 'touch-target', 'shape-round', 'text-[11px]']));
  });

  it('chooses a destination', async () => {
    const onSelect = vi.fn();
    render(<MobileWorkbenchNavigation active='model' onSelect={onSelect} />);

    await userEvent.click(screen.getByRole('button', { name: 'Chat' }));
    expect(onSelect).toHaveBeenCalledWith('chat');
  });

  it('is shown by default and hidden from view and the accessibility tree when a drawer covers it', () => {
    const { rerender } = render(<MobileWorkbenchNavigation active='model' onSelect={vi.fn()} />);
    const nav = screen.getByRole('navigation', { name: 'Workbench' });
    expect(nav).toBeVisible();
    expect(nav).toHaveAttribute('data-state', 'shown');
    // The slot the root's analytics banner keys on to stand above the bar.
    expect(nav).toHaveAttribute('data-slot', 'workbench-tab-bar');

    rerender(<MobileWorkbenchNavigation isHidden active='chat' onSelect={vi.fn()} />);
    expect(screen.queryByRole('navigation', { name: 'Workbench' })).toBeNull();
    expect(nav).toHaveAttribute('hidden');
    expect(nav).toHaveAttribute('data-state', 'hidden');

    rerender(<MobileWorkbenchNavigation active='model' onSelect={vi.fn()} />);
    expect(screen.getByRole('navigation', { name: 'Workbench' })).toBeVisible();
  });

  it('exposes All as the trigger of its sheet when told whether the sheet is open', () => {
    const { rerender } = render(<MobileWorkbenchNavigation active='model' onSelect={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'All' })).not.toHaveAttribute('aria-haspopup');

    rerender(<MobileWorkbenchNavigation active='model' isAllOpen={false} onSelect={vi.fn()} />);
    const all = screen.getByRole('button', { name: 'All' });
    expect(all).toHaveAttribute('aria-haspopup', 'dialog');
    expect(all).toHaveAttribute('aria-expanded', 'false');

    rerender(<MobileWorkbenchNavigation active='all' isAllOpen onSelect={vi.fn()} />);
    expect(all).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('button', { name: 'Chat' })).not.toHaveAttribute('aria-haspopup');
  });

  it('keeps a cue as the description, never in the name', () => {
    render(
      <MobileWorkbenchNavigation
        active='model'
        cues={{ chat: { tone: 'attention', description: 'A decision is waiting' } }}
        onSelect={vi.fn()}
      />,
    );

    expect(screen.getByRole('button', { name: 'Chat' })).toHaveAccessibleDescription('A decision is waiting');
  });
});

describe('the nav height contract', () => {
  it('is 48px above the safe area, and the safe area alone while hidden', () => {
    expect(mobileWorkbenchNavigationHeight).toContain('[--nav-height:calc(var(--spacing)*12)]');
    // The capsule floats above the home indicator: the offset is the bar and the gap beneath it.
    expect(mobileWorkbenchNavigationHeight).toContain('[--nav-offset:calc(var(--nav-height)_+_var(--nav-gap))]');
    expect(mobileWorkbenchNavigationHiddenHeight).toContain('[--nav-height:0px]');
    expect(mobileWorkbenchNavigationHiddenHeight).toContain('[--nav-offset:env(safe-area-inset-bottom)]');
  });
});

describe('MobileWorkbenchNavigationFrame', () => {
  it('draws the same items as the nav, the frame hint selecting one with a fill and no border', () => {
    const { container } = render(<MobileWorkbenchNavigationFrame />);

    const chat = container.querySelector('[data-destination="chat"]')!;
    expect(chat.className).toContain('[:root[data-frame-tab=chat]_&]:bg-accent');
    expect(chat.className).not.toContain('border-border');
    expect(chat).toHaveClass('h-full', 'shape-round');
  });
});
