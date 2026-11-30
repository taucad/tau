import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ButtonBase, buttonBaseClass } from '#components/button-base.js';

describe('ButtonBase', () => {
  it('should be a native button that never submits a form by default', () => {
    const onSubmit = vi.fn((event: { preventDefault: () => void }) => {
      event.preventDefault();
    });
    render(
      <form onSubmit={onSubmit}>
        <ButtonBase>Bracket</ButtonBase>
      </form>,
    );

    const button = screen.getByRole('button', { name: 'Bracket' });
    fireEvent.click(button);

    expect(button).toHaveAttribute('type', 'button');
    expect(button).toHaveAttribute('data-slot', 'button-base');
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('should keep an explicit type', () => {
    render(<ButtonBase type='submit'>Save</ButtonBase>);

    expect(screen.getByRole('button', { name: 'Save' })).toHaveAttribute('type', 'submit');
  });

  it('should own the focus outline and disabled state and nothing visual', () => {
    render(
      <ButtonBase disabled className='flex items-center gap-2'>
        Bracket
      </ButtonBase>,
    );

    const button = screen.getByRole('button', { name: 'Bracket' });

    expect(button).toBeDisabled();
    expect(button).toHaveClass(
      'outline-none',
      'focus-visible:focus-outline',
      'disabled:pointer-events-none',
      'disabled:opacity-50',
      'flex',
      'items-center',
      'gap-2',
    );
    for (const visual of ['p-', 'px-', 'py-', 'h-', 'rounded', 'bg-', 'text-', 'font-', 'cursor-']) {
      expect(
        buttonBaseClass.split(' ').some((name) => name.startsWith(visual)),
        visual,
      ).toBe(false);
    }
  });

  it('should merge its behaviour onto a slotted child', () => {
    render(
      <ButtonBase asChild className='rounded-xl'>
        <a href='/projects/bracket'>Open bracket</a>
      </ButtonBase>,
    );

    const link = screen.getByRole('link', { name: 'Open bracket' });

    expect(link).toHaveAttribute('data-slot', 'button-base');
    expect(link).not.toHaveAttribute('type');
    expect(link).toHaveClass('focus-visible:focus-outline', 'rounded-xl');
  });

  it('should let the caller name its own slot', () => {
    render(<ButtonBase data-slot='chat-title-button'>Chat</ButtonBase>);

    expect(screen.getByRole('button', { name: 'Chat' })).toHaveAttribute('data-slot', 'chat-title-button');
  });
});
