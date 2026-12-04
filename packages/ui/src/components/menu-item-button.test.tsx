import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { MenuItemButton } from '#components/menu-item-button.js';
import { menuItemVariants } from '#components/menu.variants.js';
import { cn } from '#utils/cn.js';

describe('MenuItemButton', () => {
  it('should render the row the hand-built picker buttons pasted', () => {
    render(<MenuItemButton>STEP</MenuItemButton>);

    const button = screen.getByRole('button', { name: 'STEP' });

    expect(button).toHaveAttribute('type', 'button');
    expect(button).toHaveAttribute('data-slot', 'menu-item-button');
    for (const name of cn(menuItemVariants({ highlight: 'selected' }), 'h-auto w-full').split(' ')) {
      expect(button).toHaveClass(name);
    }
  });

  it('should draw the shared focus outline the menu row hides', () => {
    render(<MenuItemButton>STEP</MenuItemButton>);

    expect(screen.getByRole('button', { name: 'STEP' })).toHaveClass('focus-visible:focus-outline');
  });

  it('should expose the menu item variants', () => {
    render(
      <MenuItemButton variant='destructive' inset highlight='focus'>
        Delete
      </MenuItemButton>,
    );

    const button = screen.getByRole('button', { name: 'Delete' });

    expect(button).toHaveClass('text-menu-destructive-foreground', 'pl-8', 'focus:bg-menu-highlight-destructive');
    expect(button).not.toHaveClass('data-[selected=true]:bg-menu-highlight');
  });

  it('should let a site size its own row', () => {
    render(
      <MenuItemButton data-selected className='h-7 px-2 text-sm'>
        bracket.ts
      </MenuItemButton>,
    );

    const button = screen.getByRole('button', { name: 'bracket.ts' });

    expect(button).toHaveAttribute('data-selected', 'true');
    expect(button).toHaveClass('h-7', 'px-2', 'text-sm');
    expect(button).not.toHaveClass('h-auto', 'px-3', 'text-[13px]');
  });
});
