import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { UIMessagePart } from 'ai';
import { ChatMessagePartUnknown, unknownPartName } from '#routes/w.$workspace.$project/chat-message-tool-unknown.js';

const flags = vi.hoisted(() => ({ isDebug: false }));

vi.mock('#flags/use-feature.js', () => ({ useFeature: () => flags.isDebug }));

afterEach(() => {
  cleanup();
  flags.isDebug = false;
});

const part = { type: 'tool-print_report', toolCallId: 'call-1', state: 'output-available', output: { pages: 2 } };

describe('unknownPartName', () => {
  it('reads a part type as words', () => {
    expect(unknownPartName('tool-print_report')).toBe('print report');
    expect(unknownPartName('data-build-log')).toBe('build log');
    expect(unknownPartName('tool-')).toBe('tool-');
  });
});

describe('ChatMessagePartUnknown', () => {
  it('names the step in one quiet row and opens to a plain sentence, never the record', async () => {
    render(<ChatMessagePartUnknown part={part as unknown as UIMessagePart<never, never>} />);
    const header = screen.getByRole('button', { name: 'Can’t show print report' });
    expect(header).toHaveAttribute('aria-expanded', 'false');
    await userEvent.click(header);

    expect(screen.getByText('Tau doesn’t know how to show this step. Reloading the page may help.')).toBeVisible();
    expect(document.body.textContent).not.toMatch(/pages|toolCallId/u);
  });

  it('shows the record, bounded, below the sentence with the debug setting on', async () => {
    flags.isDebug = true;
    render(<ChatMessagePartUnknown part={part as unknown as UIMessagePart<never, never>} />);
    await userEvent.click(screen.getByRole('button', { name: 'Can’t show print report' }));

    expect(screen.getByText('Tau doesn’t know how to show this step. Reloading the page may help.')).toBeVisible();
    // The record is highlighted as code, so it reads as one text run only across its spans.
    await waitFor(() => {
      expect(document.body.textContent).toContain('"pages": 2');
    });
    const record = document.querySelector('pre')?.parentElement;
    expect(record).toHaveClass('max-h-64', 'overflow-auto');
  });
});
