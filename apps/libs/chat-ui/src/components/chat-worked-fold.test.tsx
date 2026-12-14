// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { ChatWorkedFold } from '#components/chat-worked-fold.js';
import { ChatMessageSurface } from '#components/chat-message-surface.js';

describe('ChatWorkedFold', () => {
  it('rests closed on one line naming the work, and shows the narrative only when the reader opens it', async () => {
    render(
      <ChatWorkedFold summary='Read files, ran commands'>
        <p>Reading the model first.</p>
      </ChatWorkedFold>,
    );

    const line = screen.getByRole('button', { name: 'Worked · read files, ran commands' });
    expect(line).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('Reading the model first.')).not.toBeInTheDocument();

    await userEvent.click(line);

    expect(line).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('region', { name: 'Working narrative' })).toHaveTextContent('Reading the model first.');
  });

  it('reads "Worked" alone when the narrative ran no tool', () => {
    render(
      <ChatWorkedFold summary=''>
        <p>Thinking aloud.</p>
      </ChatWorkedFold>,
    );

    expect(screen.getByRole('button', { name: 'Worked' })).toBeInTheDocument();
  });

  it('leads with the time the turn worked when it has one', () => {
    render(
      <ChatWorkedFold summary='Read files' elapsed='5m 32s'>
        <p>Reading the model first.</p>
      </ChatWorkedFold>,
    );

    expect(screen.getByRole('button', { name: 'Worked for 5m 32s · read files' })).toBeInTheDocument();
  });

  it('names the work, never how it went, with the summary giving way first', () => {
    render(
      <ChatWorkedFold summary='Ran commands, read files' elapsed='27s'>
        <p>Reading the model first.</p>
      </ChatWorkedFold>,
    );

    const line = screen.getByRole('button', { name: 'Worked for 27s · ran commands, read files' });
    expect(line).toBeVisible();
    // One truncating label: the line cuts its words from the end, and nothing in it is held at a fixed width.
    const label = line.querySelector('[data-slot="activity-line-label"]');
    expect(label).toHaveTextContent('Worked for 27s · ran commands, read files');
    expect(label).toHaveClass('min-w-0', 'truncate');
    expect(label?.querySelector('.shrink-0')).toBeNull();
  });

  it('stands its line in a row box and its narrative in the answer’s 8 px block stack, with no block margin', async () => {
    render(
      <ChatWorkedFold summary='Read files' elapsed='12s'>
        <p>Reading.</p>
      </ChatWorkedFold>,
    );
    const line = screen.getByRole('button', { name: 'Worked for 12s · read files' });

    expect(line.parentElement).toHaveAttribute('data-slot', 'chat-row');

    await userEvent.click(line);

    const narrative = screen.getByRole('region', { name: 'Working narrative' });
    expect(narrative).toHaveAttribute('data-slot', 'chat-block-stack');
    expect(narrative).toHaveClass('flex', 'flex-col', 'gap-2');
    expect(narrative.getAttribute('class') ?? '').not.toMatch(/(?:^|\s)m[by]-/u);
  });
});

describe('ChatMessageSurface', () => {
  it('makes an answer the 8 px block stack and leaves a request’s bubble as it was', () => {
    render(
      <>
        <ChatMessageSurface isUser={false} data-testid='answer' />
        <ChatMessageSurface isUser data-testid='request' />
      </>,
    );

    expect(screen.getByTestId('answer')).toHaveAttribute('data-slot', 'chat-block-stack');
    expect(screen.getByTestId('answer')).toHaveClass('flex', 'flex-col', 'gap-2', 'py-1');
    expect(screen.getByTestId('request')).not.toHaveAttribute('data-slot');
    expect(screen.getByTestId('request')).toHaveClass('gap-3');
  });
});
