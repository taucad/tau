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
      'h-(--field-height)',
      '[--field-height:--spacing(8)]',
      'max-md:[--field-height:var(--control-size)]',
      'rounded-field',
      'bg-(--field-fill)',
      'border',
      'px-3',
      'aria-invalid:border-feature',
    );
  });

  it('should take one corner at every width, and the capsule only as a search (Rule 3)', () => {
    render(<Input aria-label='Model name' />);

    expect(screen.getByRole('textbox', { name: 'Model name' }).className).not.toMatch(/shape-round/);
  });

  it('should take the dense 28px height, and keep the one 36px phone height in a chrome slot', () => {
    render(<Input aria-label='Model name' fieldSize='dense' controlSize='chrome' />);

    expect(screen.getByRole('textbox', { name: 'Model name' })).toHaveClass(
      '[--field-height:--spacing(7)]',
      'max-md:[--field-height:var(--control-size)]',
    );
  });

  it('should let a site height replace the scale', () => {
    render(<Input aria-label='Model name' className='h-6' />);

    expect(screen.getByRole('textbox', { name: 'Model name' }).className).not.toMatch(/h-\(--field-height\)/);
  });
});
