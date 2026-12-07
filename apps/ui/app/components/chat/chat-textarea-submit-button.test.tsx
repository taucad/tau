// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@taucad/ui/components/tooltip';
import { ChatTextareaSubmitButton } from '#components/chat/chat-textarea-submit-button.js';

const renderButton = (properties: {
  readonly status?: string;
  readonly canStop?: boolean;
  readonly canResume?: boolean;
  readonly hasDraft?: boolean;
  readonly isDictating?: boolean;
  readonly followUpMode?: 'steer' | 'queue';
  readonly refusal?: string;
  readonly describedBy?: string;
  readonly onSubmit?: () => void;
  readonly onCancel?: () => void;
}) =>
  render(
    <TooltipProvider>
      <p id='reason'>Claude Test can&apos;t read images.</p>
      <ChatTextareaSubmitButton
        status={properties.status ?? 'ready'}
        canStop={properties.canStop}
        canResume={properties.canResume}
        hasDraft={properties.hasDraft}
        isDictating={properties.isDictating}
        followUpMode={properties.followUpMode}
        isSubmitting={false}
        refusal={properties.refusal}
        describedBy={properties.describedBy}
        formattedCancelKeyCombination='Ctrl+Backspace'
        onSubmit={properties.onSubmit ?? vi.fn()}
        onCancel={properties.onCancel ?? vi.fn()}
      />
    </TooltipProvider>,
  );

describe('ChatTextareaSubmitButton', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('should visibly name the resume action and activate it with the keyboard', async () => {
    const onSubmit = vi.fn();
    renderButton({ status: 'error', canResume: true, onSubmit });

    const resume = screen.getByRole('button', { name: 'Resume' });
    expect(resume).toHaveTextContent('Resume');
    expect(resume).toHaveAttribute('aria-keyshortcuts', 'Enter');
    expect(screen.queryByRole('button', { name: 'Send' })).not.toBeInTheDocument();
    await userEvent.tab();
    expect(resume).toHaveFocus();
    await userEvent.keyboard('{Enter}');
    expect(onSubmit).toHaveBeenCalledOnce();
  });

  it('should offer Stop for a run paused on an approval, whose SDK status reads ready', async () => {
    const onCancel = vi.fn();
    const onSubmit = vi.fn();
    renderButton({ status: 'ready', canStop: true, onCancel, onSubmit });

    expect(screen.queryByRole('button', { name: 'Send' })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Stop' }));
    expect(onCancel).toHaveBeenCalledOnce();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('should keep the single Stop while a turn runs and the draft is empty', () => {
    renderButton({ status: 'streaming', hasDraft: false, followUpMode: 'queue' });

    expect(screen.getByRole('button', { name: 'Stop' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Queue' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Steer' })).not.toBeInTheDocument();
  });

  it('should offer Steer beside Stop while a turn runs with a draft and Queue follow-ups is off', async () => {
    const onSubmit = vi.fn();
    const onCancel = vi.fn();
    renderButton({ status: 'streaming', hasDraft: true, followUpMode: 'steer', onSubmit, onCancel });

    const steer = screen.getByRole('button', { name: 'Steer' });
    expect(steer).toHaveTextContent('Steer');
    expect(steer).toHaveAttribute('data-follow-up', 'steer');
    await userEvent.click(steer);
    expect(onSubmit).toHaveBeenCalledOnce();
    await userEvent.click(screen.getByRole('button', { name: 'Stop' }));
    expect(onCancel).toHaveBeenCalledOnce();
  });

  it('should offer Queue while a turn runs with a draft and Queue follow-ups is on', async () => {
    const onSubmit = vi.fn();
    renderButton({ status: 'ready', canStop: true, hasDraft: true, followUpMode: 'queue', onSubmit });

    const queue = screen.getByRole('button', { name: 'Queue' });
    expect(queue).toHaveTextContent('Queue');
    expect(screen.getByRole('button', { name: 'Stop' })).toBeInTheDocument();
    await userEvent.click(queue);
    expect(onSubmit).toHaveBeenCalledOnce();
  });

  it('should offer the follow-up alone while dictating, never a second Stop', () => {
    renderButton({ status: 'streaming', isDictating: true, followUpMode: 'queue' });

    expect(screen.getByRole('button', { name: 'Queue' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Stop' })).not.toBeInTheDocument();
  });

  it('should be named Send and send when nothing refuses it (F1)', async () => {
    const onSubmit = vi.fn();
    renderButton({ onSubmit });

    const send = screen.getByRole('button', { name: 'Send' });
    expect(send).toHaveAttribute('aria-disabled', 'false');
    expect(send).not.toHaveAttribute('aria-describedby');
    await userEvent.click(send);
    expect(onSubmit).toHaveBeenCalledOnce();
  });

  it('should stay focusable while it refuses, described by the reason, and refuse to send (F14, S14)', async () => {
    const onSubmit = vi.fn();
    renderButton({ refusal: "Claude Test can't read images.", describedBy: 'reason', onSubmit });

    const send = screen.getByRole('button', { name: 'Send' });
    expect(send).toBeEnabled();
    expect(send).toHaveAttribute('aria-disabled', 'true');
    expect(send).toHaveAccessibleDescription("Claude Test can't read images.");
    await userEvent.tab();
    expect(send).toHaveFocus();
    await userEvent.click(send);
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it.each([
    { status: 'submitted', platform: 'MacIntel', shortcut: 'Shift+Meta+Backspace' },
    { status: 'streaming', platform: 'MacIntel', shortcut: 'Shift+Meta+Backspace' },
    { status: 'streaming', platform: 'Win32', shortcut: 'Control+Shift+Backspace' },
  ])(
    'should be named Stop, with the shortcut $platform presses, while $status (F1)',
    async ({ status, platform, shortcut }) => {
      vi.spyOn(navigator, 'platform', 'get').mockReturnValue(platform);
      const onCancel = vi.fn();
      renderButton({ status, canResume: true, onCancel });

      const stop = screen.getByRole('button', { name: 'Stop' });
      expect(screen.queryByRole('button', { name: 'Resume' })).not.toBeInTheDocument();
      expect(stop).toHaveAttribute('aria-keyshortcuts', shortcut);
      await userEvent.click(stop);
      expect(onCancel).toHaveBeenCalledOnce();
    },
  );
});
