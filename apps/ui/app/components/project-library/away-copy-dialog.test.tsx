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
});
