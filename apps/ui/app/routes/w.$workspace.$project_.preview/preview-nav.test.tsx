// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { Tabs } from '@taucad/ui/components/tabs';
import { PreviewNav } from '#routes/w.$workspace.$project_.preview/preview-nav.js';

describe('mobile preview navigation', () => {
  it('draws a flat bar with one top hairline instead of a partial rounded frame', () => {
    render(
      <Tabs value='model'>
        <PreviewNav />
      </Tabs>,
    );

    const classes = screen.getByRole('tablist').className.split(/\s+/u);
    expect(classes).toEqual(expect.arrayContaining(['border-t', 'border-x-0', 'border-b-0', 'rounded-none']));
    expect(classes.filter((name) => name.startsWith('rounded-t') || name.startsWith('rounded-b'))).toEqual([]);
  });

  it('fills the selected tab with no border and draws 36px tabs with 12px labels', () => {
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
        'h-(--control-size)',
        'touch-target',
        'text-xs',
      ]),
    );
    expect(classes).not.toContain('data-[state=active]:border-border');
    expect(classes.some((name) => name.includes('text-[10px]'))).toBe(false);
  });
});
