import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { SidebarMenuButton, SidebarProvider } from '#components/sidebar.js';

describe('SidebarMenuButton disclosure size', () => {
  it("should draw a compact muted disclosure on the nav labels' edge that is a 36px row on a phone", () => {
    render(
      <SidebarProvider>
        <SidebarMenuButton size='disclosure'>Show more chats</SidebarMenuButton>
      </SidebarProvider>,
    );

    const disclosure = screen.getByRole('button', { name: 'Show more chats' });
    expect(disclosure).toHaveAttribute('data-size', 'disclosure');
    expect(disclosure).toHaveClass(
      'h-auto',
      'min-h-6',
      'w-fit',
      'px-2',
      'py-1',
      'text-xs',
      'text-muted-foreground',
      '[&>svg]:size-3',
      'in-data-[slot=sidebar]:max-md:h-9',
      'in-data-[slot=sidebar]:max-md:w-full',
      'ml-5.5',
      'md:pointer-coarse:ml-7',
      'md:pointer-coarse:pl-2',
      'in-data-[slot=sidebar]:max-md:ml-0',
      'in-data-[slot=sidebar]:max-md:pl-9.5',
      'touch-target',
    );
    expect(disclosure).not.toHaveClass('h-7', 'text-sm', 'w-full', 'px-1.5', 'py-2', '[&>svg]:size-4');
  });
});
