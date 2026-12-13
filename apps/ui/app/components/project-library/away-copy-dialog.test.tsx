// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { useAwayCopyPrompt } from '#components/project-library/away-copy-dialog.js';
import type { AskAwayCopy } from '#hooks/use-open-cloud-project.js';

let ask: AskAwayCopy | undefined;

function Harness(): React.JSX.Element {
  const prompt = useAwayCopyPrompt();
  ask = prompt.ask;
  return prompt.dialog;
}

const open = async (unsyncedAtClose: boolean) => {
  render(<Harness />);
  let answer: ReturnType<AskAwayCopy> | undefined;
  act(() => {
    answer = ask?.({ name: 'Twin Shaft', copies: [{ place: 'Drive/twin-shaft', unsyncedAtClose }] });
  });
  await screen.findByRole('alertdialog');
  /* Wrapped: an async function returning the promise would wait for its answer. */
  return { answer: answer! };
};

describe('useAwayCopyPrompt', () => {
  afterEach(() => {
    cleanup();
    ask = undefined;
  });

  it('should say where the copy is and answer Reconnect, its default', async () => {
    const { answer } = await open(false);

    expect(screen.getByRole('alertdialog')).toHaveTextContent('Drive/twin-shaft');
    expect(screen.getByRole('alertdialog')).not.toHaveTextContent('backed up');
    /* UX policy rule 13: the place is the cloud, never "Tau Cloud". */
    expect(screen.getByRole('alertdialog')).toHaveTextContent('download another copy from the cloud.');
    expect(screen.getByRole('button', { name: 'Reconnect' })).toHaveFocus();
    await userEvent.click(screen.getByRole('button', { name: 'Reconnect' }));
    await expect(answer).resolves.toBe('reconnect');
  });

  it('should warn of changes that are not backed up and answer Download another copy', async () => {
    const { answer } = await open(true);

    expect(screen.getByRole('alertdialog')).toHaveTextContent('may hold changes that aren’t backed up');
    await userEvent.click(screen.getByRole('button', { name: 'Download another copy' }));
    await expect(answer).resolves.toBe('download');
  });

  it('should answer nothing when dismissed', async () => {
    const { answer } = await open(false);

    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await expect(answer).resolves.toBeUndefined();
  });

  /* Re-review N2: a copy that holds an invalid project cannot be reconnected; the prompt says where it is, offers the
   * library first and another copy only when asked. */
  it('should say where an unreadable copy is, default to the library and answer Download another copy', async () => {
    render(<Harness />);
    let answer: ReturnType<AskAwayCopy> | undefined;
    act(() => {
      answer = ask?.({
        name: 'Twin Shaft',
        copies: [{ place: 'Home/twin-shaft', unsyncedAtClose: false }],
        reason: 'unreadable',
      });
    });
    const dialog = await screen.findByRole('alertdialog');

    expect(dialog).toHaveTextContent('Home/twin-shaft');
    expect(dialog).not.toHaveTextContent('isn’t connected');
    expect(dialog).toHaveTextContent('download another copy from the cloud.');
    expect(screen.queryByRole('button', { name: 'Reconnect' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Show in library' })).toHaveFocus();
    await userEvent.click(screen.getByRole('button', { name: 'Download another copy' }));
    await expect(answer!).resolves.toBe('download');
  });
});
