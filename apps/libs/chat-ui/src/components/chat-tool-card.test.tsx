// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import type { ChatToolCardVariant } from '#components/chat-tool-card.js';
import { ChatToolCard, ChatToolCardContent, ChatToolCardHeader } from '#components/chat-tool-card.js';

function Row({ variant, onDownload }: { readonly variant: ChatToolCardVariant; readonly onDownload?: () => void }) {
  return (
    <ChatToolCard variant={variant}>
      <ChatToolCardHeader
        actions={
          <button type='button' onClick={onDownload}>
            Download
          </button>
        }
      >
        Exported model
      </ChatToolCardHeader>
      <ChatToolCardContent>Body</ChatToolCardContent>
    </ChatToolCard>
  );
}

describe('ChatToolCardHeader actions', () => {
  it.each<ChatToolCardVariant>(['minimal', 'card'])(
    'renders %s actions as a sibling after the trigger, and pressing one leaves the row closed',
    async (variant) => {
      const user = userEvent.setup();
      let downloads = 0;
      render(
        <Row
          variant={variant}
          onDownload={() => {
            downloads += 1;
          }}
        />,
      );

      const trigger = screen.getByRole('button', { name: /exported model/i });
      const download = screen.getByRole('button', { name: 'Download' });
      expect(trigger).not.toContainElement(download);
      expect(trigger.nextElementSibling).toHaveAttribute('data-slot', 'tool-card-actions');
      expect(trigger.nextElementSibling).toContainElement(download);
      expect(trigger).toHaveAttribute('aria-expanded', 'false');

      await user.click(download);

      expect(downloads).toBe(1);
      expect(trigger).toHaveAttribute('aria-expanded', 'false');

      await user.click(trigger);

      expect(trigger).toHaveAttribute('aria-expanded', 'true');

      await user.click(download);

      expect(trigger).toHaveAttribute('aria-expanded', 'true');
    },
  );

  it('keeps the header markup unchanged when no actions are given', () => {
    const { container } = render(
      <ChatToolCard variant='minimal'>
        <ChatToolCardHeader>Exported model</ChatToolCardHeader>
      </ChatToolCard>,
    );

    expect(container.querySelector('[data-slot="tool-card-actions"]')).toBeNull();
    expect(screen.getByRole('button', { name: /exported model/i }).parentElement).toHaveAttribute(
      'data-variant',
      'minimal',
    );
  });
});
