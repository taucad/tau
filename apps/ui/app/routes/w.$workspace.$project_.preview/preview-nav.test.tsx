// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { Tabs } from '@taucad/ui/components/tabs';
import { PreviewNav } from '#routes/w.$workspace.$project_.preview/preview-nav.js';

describe('mobile preview navigation', () => {
  it('draws the floating capsule inset from the screen edges, not a full-width band', () => {
    render(
      <Tabs value='model'>
        <PreviewNav />
      </Tabs>,
    );

    const classes = screen.getByRole('tablist').className.split(/\s+/u);
    expect(classes).toEqual(expect.arrayContaining(['rounded-full', 'border', 'mx-5', 'mb-(--nav-gap)', 'w-auto']));
    expect(classes).not.toContain('w-full');
  });

  it('fills the selected tab with no border and draws full-height pills with 11px labels', () => {
    render(
      <Tabs value='files'>
        <PreviewNav />
      </Tabs>,
    );

    const selected = screen.getByRole('tab', { selected: true });
    // Each tab draws its own fill, so the shared indicator is hidden.
    expect(selected.querySelector('[data-slot=tabs-active-indicator]')).toHaveClass('hidden');
    const classes = selected.className.split(/\s+/u);
    expect(classes).toEqual(
      expect.arrayContaining([
        '[&:is([aria-current=page],[data-state=active])]:bg-accent',
        'h-full',
        'touch-target',
        'text-[11px]',
      ]),
    );
    expect(classes).not.toContain('data-[state=active]:border-border');
    expect(classes.some((name) => name.includes('text-[10px]'))).toBe(false);
  });
});
