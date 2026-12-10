import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { Tabs, TabsList, TabsTrigger } from '#components/tabs.js';

describe('TabsTrigger', () => {
  it('slots an active indicator into an asChild trigger', () => {
    render(
      <Tabs defaultValue='general'>
        <TabsList>
          <TabsTrigger asChild value='general'>
            <a href='/settings'>General</a>
          </TabsTrigger>
        </TabsList>
      </Tabs>,
    );

    const trigger = screen.getByRole('tab', { name: 'General' });
    expect(trigger).toHaveAttribute('href', '/settings');
    expect(trigger).toHaveClass('hover:bg-accent/60');
    expect(trigger.querySelector('[data-slot="tabs-active-indicator"]')).toBeInTheDocument();
  });
});

describe('TabsList surface', () => {
  const renderTabs = (surface?: 'chrome' | 'content') =>
    render(
      <Tabs defaultValue='one'>
        <TabsList surface={surface}>
          <TabsTrigger value='one'>One</TabsTrigger>
          <TabsTrigger value='two'>Two</TabsTrigger>
        </TabsList>
      </Tabs>,
    );

  it('should keep the shipped classes without a surface', () => {
    renderTabs();

    expect(screen.getByRole('tablist').className).not.toMatch(/max-md:/u);
    const trigger = screen.getByRole('tab', { name: 'One' });
    expect(trigger.className).not.toMatch(/max-md:|touch-target/u);
    expect(trigger.querySelector('[data-slot="tabs-active-indicator"]')?.className).not.toMatch(/max-md:/u);
  });

  it('should draw a 36px capsule track of capsule tabs, the selected one filled, with a surface', () => {
    renderTabs('chrome');

    const list = screen.getByRole('tablist');
    expect(list).toHaveClass('max-md:h-(--control-size)', 'max-md:shape-round');
    expect(list).not.toHaveClass('max-md:h-(--chrome-size)');
    const trigger = screen.getByRole('tab', { name: 'One' });
    expect(trigger).toHaveClass('max-md:shape-round', 'touch-target');
    expect(trigger.querySelector('[data-slot="tabs-active-indicator"]')).toHaveClass(
      'max-md:bg-accent',
      'max-md:shape-round',
    );
  });
});
