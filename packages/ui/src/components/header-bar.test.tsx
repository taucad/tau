import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { Button } from '#components/button.js';
import { HeaderBar } from '#components/header-bar.js';

describe('HeaderBar', () => {
  it('should lay out the start controls, the title and the end controls in that order', () => {
    const { container } = render(
      <HeaderBar
        start={
          <Button variant='outline' size='icon' aria-label='Back'>
            <svg aria-hidden />
          </Button>
        }
        end={
          <Button variant='outline' size='icon' aria-label='Close'>
            <svg aria-hidden />
          </Button>
        }
      >
        Select model
      </HeaderBar>,
    );

    const bar = container.querySelector('[data-slot=header-bar]')!;
    expect([...bar.children].map((slot) => (slot as HTMLElement).dataset['slot'])).toEqual([
      'header-bar-start',
      'header-bar-title',
      'header-bar-end',
    ]);
    expect(bar.querySelector('[data-slot=header-bar-title]')).toHaveTextContent('Select model');
  });

  it('should truncate a long title in a block inside the title slot', () => {
    const { container } = render(<HeaderBar>A model name far too long for one phone header</HeaderBar>);

    const title = container.querySelector('[data-slot=header-bar-title] > span');
    expect(title).toHaveClass('block', 'min-w-0', 'truncate');
    expect(title).toHaveTextContent('A model name far too long for one phone header');
  });

  it('should give its controls the chrome surface and size, with 8px between them', () => {
    const { container } = render(
      <HeaderBar
        end={
          <>
            <Button variant='ghost' size='icon' aria-label='Search'>
              <svg aria-hidden />
            </Button>
            <Button variant='ghost' size='icon' aria-label='Close'>
              <svg aria-hidden />
            </Button>
          </>
        }
      />,
    );

    expect(container.querySelector('[data-slot=header-bar-end]')).toHaveClass('touch-gap-2');
    expect(screen.getByRole('button', { name: 'Close' })).toHaveClass(
      'max-md:size-(--chrome-size)',
      'max-md:shape-round',
      'max-md:bg-(--chrome-fill)',
    );
  });

  it('should let a control opt out of the chrome surface', () => {
    render(
      <HeaderBar
        start={
          <Button variant='ghost' size='sm' surface='none'>
            Edit
          </Button>
        }
      />,
    );

    expect(screen.getByRole('button', { name: 'Edit' }).className).not.toMatch(/max-md:(?:h-|size-|shape-round)/);
  });
});
