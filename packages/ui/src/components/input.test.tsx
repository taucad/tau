import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { Input } from '#components/input.js';

describe('Input inline variant', () => {
  it('should draw no field chrome and take its row height', () => {
    render(<Input variant='inline' aria-label='File name' />);

    const field = screen.getByRole('textbox', { name: 'File name' });

    expect(field).toHaveClass('h-full', 'border-0', 'bg-transparent', 'p-0', 'shadow-none', 'rounded-none');
    expect(field).not.toHaveClass('h-8', 'border', 'bg-background', 'px-3', 'shadow-xs', 'rounded-md');
  });

  it('should keep the 16 px coarse-pointer text size and the focus outline', () => {
    render(<Input variant='inline' aria-label='File name' />);

    expect(screen.getByRole('textbox', { name: 'File name' })).toHaveClass(
      'pointer-coarse:text-base',
      'focus-visible:focus-outline',
    );
  });

  it('should let a row that draws its own focus outline turn the field one off', () => {
    render(<Input variant='inline' aria-label='File name' className='focus-visible:outline-none' />);

    expect(screen.getByRole('textbox', { name: 'File name' })).toHaveClass('focus-visible:outline-none');
  });

  it('should keep the bordered field by default', () => {
    render(<Input aria-label='Model name' />);

    expect(screen.getByRole('textbox', { name: 'Model name' })).toHaveClass(
      'h-8',
      'border',
      'px-3',
      'aria-invalid:border-feature',
    );
  });
});
