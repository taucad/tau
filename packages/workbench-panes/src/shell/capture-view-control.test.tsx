import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@taucad/ui/components/tooltip';
import { CaptureViewControl } from '#shell/capture-view-control.jsx';

vi.mock('@taucad/viewer/hooks/use-graphics', () => ({
  useGraphicsSelector: (selector: (state: { context: { artifact?: unknown } }) => unknown) =>
    selector({ context: { artifact: {} } }),
}));

const renderControl = (onCapture: () => Promise<boolean>) => {
  render(
    <TooltipProvider>
      <CaptureViewControl onCapture={onCapture} label='Capture view to chat' doneLabel='Added to chat' />
    </TooltipProvider>,
  );
  return screen.getByRole('button', { name: 'Capture view to chat' });
};

describe('CaptureViewControl', () => {
  it('should spin and ignore repeat clicks while the capture is in flight', async () => {
    const user = userEvent.setup();
    let settle: (landed: boolean) => void = () => undefined;
    const onCapture = vi.fn(
      async () =>
        new Promise<boolean>((resolve) => {
          settle = resolve;
        }),
    );
    const button = renderControl(onCapture);

    await user.click(button);
    expect(button).toHaveAttribute('aria-busy', 'true');
    expect(button).toHaveAttribute('aria-disabled', 'true');

    await user.click(button);
    expect(onCapture).toHaveBeenCalledTimes(1);

    settle(true);
    await waitFor(() => {
      expect(button).toHaveAttribute('aria-busy', 'false');
    });
    expect(button).toHaveAttribute('aria-disabled', 'false');
  });

  it('should stop spinning when the capture fails', async () => {
    const user = userEvent.setup();
    const button = renderControl(vi.fn(async () => false));

    await user.click(button);

    await waitFor(() => {
      expect(button).toHaveAttribute('aria-busy', 'false');
    });
  });
});
