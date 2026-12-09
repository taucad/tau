// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import type { ChatToolCardVariant } from '#components/chat-tool-card.js';
import {
  ChatToolCard,
  ChatToolCardContent,
  ChatToolCardHeader,
  ChatToolRowAction,
} from '#components/chat-tool-card.js';
import { ChatActivityGroup, ChatActivityRow } from '#components/chat-activity-group.js';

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

  it('stands a minimal header alone in its row box when no actions are given', () => {
    const { container } = render(
      <ChatToolCard variant='minimal'>
        <ChatToolCardHeader>Exported model</ChatToolCardHeader>
      </ChatToolCard>,
    );

    expect(container.querySelector('[data-slot="tool-card-actions"]')).toBeNull();
    const row = screen.getByRole('button', { name: /exported model/i }).parentElement;
    expect(row).toHaveAttribute('data-slot', 'chat-row');
    expect(row).toHaveClass('h-6', 'pointer-coarse:h-8');
    expect(row?.parentElement).toHaveAttribute('data-variant', 'minimal');
  });

  it('makes the box that holds a minimal trigger and its actions the row, of a fixed height', () => {
    render(<Row variant='minimal' />);

    const row = screen.getByRole('button', { name: /exported model/i }).parentElement;
    expect(row).toHaveAttribute('data-slot', 'chat-row');
    expect(row).toHaveClass('h-6', 'pointer-coarse:h-8');
    expect(row).not.toHaveClass('min-h-6');
    expect(row).toContainElement(screen.getByRole('button', { name: 'Download' }));
  });

  it('draws no block margin on a card of either variant', () => {
    const { container } = render(
      <>
        <Row variant='minimal' />
        <Row variant='card' />
      </>,
    );

    for (const card of container.querySelectorAll('[data-variant]')) {
      expect(card.getAttribute('class') ?? '').not.toMatch(/(?:^|\s)-?m[ytb]-/u);
    }
  });
});

function ActionRow({ kind }: { readonly kind?: 'label' | 'icon' }): React.JSX.Element {
  return (
    <ChatToolCard variant='minimal'>
      <ChatToolCardHeader
        actions={
          <ChatToolRowAction {...(kind === undefined ? {} : { kind })} aria-label='Download model.stl'>
            Download
          </ChatToolRowAction>
        }
      >
        Exported model.stl
      </ChatToolCardHeader>
    </ChatToolCard>
  );
}

describe('ChatToolRowAction', () => {
  it.each([
    [undefined, 'xs'],
    ['label', 'xs'],
    ['icon', 'icon-xs'],
  ] as const)('draws kind %s at the size table’s 24 px row size %s', (kind, size) => {
    render(<ActionRow {...(kind === undefined ? {} : { kind })} />);

    const control = screen.getByRole('button', { name: 'Download model.stl' });
    expect(control).toHaveAttribute('data-row-action');
    expect(control).toHaveAttribute('data-size', size);
    expect(control).toHaveAttribute('type', 'button');
    expect(control.getAttribute('class') ?? '').not.toMatch(/(?:^|\s)(?:min-)?h-(?!6\b)/u);
  });

  it('is outlined on a row of its own', () => {
    render(<ActionRow />);

    expect(screen.getByRole('button', { name: 'Download model.stl' })).toHaveAttribute('data-variant', 'outline');
  });

  it('is ghost inside an activity container, where a border would meet the cell’s hairline', async () => {
    const user = userEvent.setup();
    render(
      <ChatActivityGroup summary='Exported models' isSettled>
        <ChatActivityRow>
          <ActionRow />
        </ChatActivityRow>
      </ChatActivityGroup>,
    );

    await user.click(screen.getByRole('button', { name: 'Exported models' }));

    expect(screen.getByRole('button', { name: 'Download model.stl' })).toHaveAttribute('data-variant', 'ghost');
  });

  it('takes no size, variant or class from its caller', () => {
    // @ts-expect-error -- the row box owns the control's size.
    expect(<ChatToolRowAction size='sm'>Download</ChatToolRowAction>).toBeDefined();
    // @ts-expect-error -- a class could make the control taller than its row.
    expect(<ChatToolRowAction className='h-8'>Download</ChatToolRowAction>).toBeDefined();
    // @ts-expect-error -- where the row stands chooses the look.
    expect(<ChatToolRowAction variant='default'>Download</ChatToolRowAction>).toBeDefined();
  });
});
