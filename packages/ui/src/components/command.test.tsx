/* @vitest-environment jsdom */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Command, CommandInput, CommandItem, CommandList } from '#components/command.js';

const pointerState = vi.hoisted(() => ({ isCoarse: true }));

vi.mock('#hooks/use-coarse-pointer.js', () => ({
  useIsCoarsePointer: (): boolean => pointerState.isCoarse,
}));

beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn();
});

function List(): React.JSX.Element {
  return (
    <Command label='Search'>
      <CommandInput placeholder='Search' />
      <CommandList>
        <CommandItem value='alpha'>Alpha</CommandItem>
        <CommandItem value='beta'>Beta</CommandItem>
      </CommandList>
    </Command>
  );
}

const selectedRows = (): string[] =>
  [...document.querySelectorAll('[cmdk-item][data-selected="true"]')].map((row) => row.textContent);

describe('Command highlight under a coarse pointer', () => {
  beforeEach(() => {
    pointerState.isCoarse = true;
  });

  it('opens with no row highlighted', async () => {
    render(<List />);
    await screen.findByText('Beta');
    await new Promise((resolve) => {
      setTimeout(resolve, 50);
    });
    expect(selectedRows()).toEqual([]);
  });

  it('highlights the first row on the first arrow key, then moves', async () => {
    const user = userEvent.setup();
    render(<List />);
    await user.click(screen.getByPlaceholderText('Search'));
    await user.keyboard('{ArrowDown}');
    await waitFor(() => {
      expect(selectedRows()).toEqual(['Alpha']);
    });
    await user.keyboard('{ArrowDown}');
    await waitFor(() => {
      expect(selectedRows()).toEqual(['Beta']);
    });
  });

  it('highlights the best match once a search is typed', async () => {
    const user = userEvent.setup();
    render(<List />);
    await user.type(screen.getByPlaceholderText('Search'), 'bet');
    await waitFor(() => {
      expect(selectedRows()).toEqual(['Beta']);
    });
  });

  it('keeps cmdk highlighting the first row under a fine pointer', async () => {
    pointerState.isCoarse = false;
    render(<List />);
    await waitFor(() => {
      expect(selectedRows()).toEqual(['Alpha']);
    });
  });
});
