// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import {
  ChatActivityGroup,
  ChatActivityLineContent,
  ChatActivityRow,
  useActivityRow,
} from '#components/chat-activity-group.js';
import {
  ChatToolCard,
  ChatToolCardContent,
  ChatToolCardHeader,
  ChatToolCardTitle,
} from '#components/chat-tool-card.js';

const renderGroup = (options: { readonly summary?: string; readonly rows?: number } = {}) =>
  render(
    <ChatActivityGroup summary={options.summary ?? 'Read files, ran commands'}>
      {Array.from({ length: options.rows ?? 2 }, (_, index) => (
        <ChatActivityRow key={index}>
          <div data-testid={`row-${String(index)}`}>Row {index}</div>
        </ChatActivityRow>
      ))}
    </ChatActivityGroup>,
  );

function SettledProbe(): React.JSX.Element {
  return <span data-testid='settled'>{String(useActivityRow()?.isSettled)}</span>;
}

describe('ChatActivityGroup', () => {
  it('names a single row with a summary line too, so every group has one shape', async () => {
    const user = userEvent.setup();
    renderGroup({ summary: 'Ran commands', rows: 1 });
    const trigger = screen.getByRole('button', { name: 'Ran commands' });

    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByTestId('row-0')).not.toBeInTheDocument();

    await user.click(trigger);
    const details = screen.getByRole('region', { name: 'Ran commands details' });
    expect(details).toHaveClass('rounded-lg', 'border');
    expect(details.querySelectorAll('[data-slot="activity-row"]')).toHaveLength(1);
  });

  it('is text-first at rest: no glyph before the words, the chevron straight after them', () => {
    renderGroup();
    const trigger = screen.getByRole('button', { name: 'Read files, ran commands' });
    const children = [...trigger.children];

    expect(trigger).toHaveClass('items-center', 'gap-1.5', 'text-sm', 'font-normal');
    expect(trigger).not.toHaveAttribute('aria-busy');
    expect(children[0]).toHaveAttribute('data-slot', 'activity-line-label');
    expect(children[1]).toHaveClass('lucide-chevron-right');
    expect(children[1]).not.toHaveClass('opacity-0');
  });

  it('counts failed steps after its words and before the chevron, in a segment that never truncates', async () => {
    const user = userEvent.setup();
    render(
      <ChatActivityGroup summary='Ran commands' failures={3} trailing={<span data-testid='thumbs' />}>
        <ChatActivityRow>one</ChatActivityRow>
      </ChatActivityGroup>,
    );
    const trigger = screen.getByRole('button', { name: 'Ran commands · 3 failed' });
    const slots = [...trigger.children].map((child) =>
      child instanceof HTMLElement ? child.dataset['slot'] : child.tagName.toLowerCase(),
    );

    expect(slots).toEqual(['activity-line-label', 'activity-line-failures', 'svg', 'activity-line-trailing']);
    expect(trigger.querySelector('[data-slot="activity-line-label"]')?.textContent).toBe('Ran commands');
    expect(trigger.querySelector('[data-slot="activity-line-failures"]')).toHaveClass('shrink-0', 'whitespace-pre');
    await user.click(trigger);
    expect(screen.getByRole('region', { name: 'Ran commands · 3 failed details' })).toBeInTheDocument();
  });

  it('keeps its name unchanged when no step failed', () => {
    const { container } = render(
      <ChatActivityGroup summary='Read files' failures={0}>
        <ChatActivityRow>one</ChatActivityRow>
      </ChatActivityGroup>,
    );

    expect(screen.getByRole('button', { name: 'Read files' })).toBeInTheDocument();
    expect(container.querySelector('[data-slot="activity-line-failures"]')).toBeNull();
  });

  it('leaves the count to the live line’s own words while the turn runs', () => {
    const { container } = render(
      <ChatActivityGroup summary='Ran commands' failures={2} label='Running commands' leading={<span />}>
        <ChatActivityRow>one</ChatActivityRow>
      </ChatActivityGroup>,
    );

    expect(screen.getByRole('button', { name: 'Running commands' })).toBeInTheDocument();
    expect(container.querySelector('[data-slot="activity-line-failures"]')).toBeNull();
  });

  it('as the live line, hangs its spinner in the gutter before the row, then reads present-tense words, time and the chevron', () => {
    render(
      <ChatActivityGroup
        summary='Reading files'
        label='Reading files'
        leading={<span data-testid='spinner' />}
        meta={<span data-testid='elapsed'>1m 4s</span>}
      >
        <ChatActivityRow>one</ChatActivityRow>
      </ChatActivityGroup>,
    );
    const trigger = screen.getByRole('button', { name: 'Reading files 1m 4s' });
    const slots = [...trigger.children].map((child) =>
      child instanceof HTMLElement ? (child.dataset['testid'] ?? child.dataset['slot']) : child.tagName.toLowerCase(),
    );

    expect(trigger).toHaveAttribute('aria-busy', 'true');
    expect(trigger).toHaveClass('aria-busy:hover:text-muted-foreground');
    expect(slots).toEqual(['activity-line-label', 'elapsed', 'svg']);
    /* Outside the trigger, which clips what it holds, and out of the row's flow: the words never move for it. */
    const marker = screen.getByTestId('spinner').parentElement;
    expect(marker).toHaveAttribute('data-slot', 'activity-marker');
    expect(marker).toHaveClass('absolute', 'end-full');
    expect(marker?.parentElement).toHaveAttribute('data-slot', 'chat-row');
    expect(marker?.parentElement).toHaveClass('relative');
  });

  it('holds a preview at the far edge, after the chevron', () => {
    render(
      <ChatActivityGroup summary='Captured images' trailing={<span data-testid='thumbs' />}>
        <ChatActivityRow>one</ChatActivityRow>
      </ChatActivityGroup>,
    );
    const trailing = screen.getByTestId('thumbs').parentElement;

    expect(trailing).toHaveAttribute('data-slot', 'activity-line-trailing');
    expect(trailing).toHaveClass('ml-auto');
    expect(trailing?.previousElementSibling).toHaveClass('lucide-chevron-right');
  });

  it('stays as the reader left it through live label updates and completion', async () => {
    const user = userEvent.setup();
    const { rerender } = render(
      <ChatActivityGroup summary='Read files' label='Reading files' leading={<span />}>
        <ChatActivityRow key='a'>one</ChatActivityRow>
      </ChatActivityGroup>,
    );
    await user.click(screen.getByRole('button', { name: 'Reading files' }));
    rerender(
      <ChatActivityGroup summary='Read files, ran commands' label='Running commands' leading={<span />}>
        <ChatActivityRow key='a'>one</ChatActivityRow>
        <ChatActivityRow key='b'>two</ChatActivityRow>
      </ChatActivityGroup>,
    );
    expect(screen.getByRole('button', { name: 'Running commands' })).toHaveAttribute('aria-expanded', 'true');

    rerender(
      <ChatActivityGroup summary='Read files, ran commands' isSettled>
        <ChatActivityRow key='a'>one</ChatActivityRow>
        <ChatActivityRow key='b'>two</ChatActivityRow>
      </ChatActivityGroup>,
    );
    const settled = screen.getByRole('button', { name: 'Read files, ran commands' });
    expect(settled).toHaveAttribute('aria-expanded', 'true');
    expect(settled).not.toHaveAttribute('aria-busy');
  });

  it('supports keyboard disclosure through the native trigger', async () => {
    const user = userEvent.setup();
    renderGroup();
    const trigger = screen.getByRole('button', { name: 'Read files, ran commands' });
    trigger.focus();

    await user.keyboard('{Enter}');
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    await user.keyboard(' ');
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
  });

  it('reports an opened group to the host', async () => {
    const user = userEvent.setup();
    const onOpen = vi.fn();
    render(
      <ChatActivityGroup summary='Ran tests' onOpen={onOpen}>
        <ChatActivityRow>one</ChatActivityRow>
      </ChatActivityGroup>,
    );
    expect(onOpen).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Ran tests' }));
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it('tells its rows when the turn has ended', async () => {
    const user = userEvent.setup();
    render(
      <ChatActivityGroup isSettled summary='Ran commands'>
        <ChatActivityRow>
          <SettledProbe />
        </ChatActivityRow>
      </ChatActivityGroup>,
    );
    await user.click(screen.getByRole('button', { name: 'Ran commands' }));
    expect(screen.getByTestId('settled')).toHaveTextContent('true');
  });
});

describe('ChatActivityLineContent', () => {
  it('draws no chevron for a line that holds nothing', () => {
    const { container } = render(
      <div>
        <ChatActivityLineContent label='Planning next moves' isCollapsible={false} />
      </div>,
    );
    expect(container.querySelector('.lucide-chevron-right')).toBeNull();
    expect(screen.getByText('Planning next moves')).toHaveAttribute('data-slot', 'activity-line-label');
  });
});

describe('ChatToolCard inside an activity group', () => {
  const card = (properties: Partial<React.ComponentProps<typeof ChatToolCard>> = {}): React.JSX.Element => (
    <ChatToolCard variant='minimal' {...properties}>
      <ChatToolCardHeader>
        <ChatToolCardTitle>Ran pnpm test</ChatToolCardTitle>
      </ChatToolCardHeader>
      <ChatToolCardContent>
        <p>exit 1</p>
      </ChatToolCardContent>
    </ChatToolCard>
  );

  it('never opens itself, whatever default the card asks for', async () => {
    const user = userEvent.setup();
    render(
      <ChatActivityGroup summary='Commands failed'>
        <ChatActivityRow>{card({ status: 'error', isDefaultOpen: true })}</ChatActivityRow>
      </ChatActivityGroup>,
    );
    await user.click(screen.getByRole('button', { name: 'Commands failed' }));

    expect(screen.getByRole('button', { name: 'Ran pnpm test' })).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('exit 1')).not.toBeInTheDocument();
  });

  it('keeps its own default outside a group', () => {
    render(card({ status: 'error', isDefaultOpen: true }));
    expect(screen.getByText('exit 1')).toBeInTheDocument();
  });

  it('draws no shimmer for a call a settled turn left running', async () => {
    const user = userEvent.setup();
    const { container, rerender } = render(
      <ChatActivityGroup summary='Running commands'>
        <ChatActivityRow key='a'>{card({ status: 'loading' })}</ChatActivityRow>
      </ChatActivityGroup>,
    );
    await user.click(screen.getByRole('button', { name: 'Running commands' }));
    expect(container.querySelector('.animate-shiny-text, [class*="shiny"]')).not.toBeNull();

    rerender(
      <ChatActivityGroup isSettled summary='Running commands'>
        <ChatActivityRow key='a'>{card({ status: 'loading' })}</ChatActivityRow>
      </ChatActivityGroup>,
    );
    expect(container.querySelector('.animate-shiny-text, [class*="shiny"]')).toBeNull();
  });
});
