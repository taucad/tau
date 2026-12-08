import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { UIMessagePart } from 'ai';
import { ChatMessagePartUnknown, unknownPartName } from '#routes/w.$workspace.$project/chat-message-tool-unknown.js';

afterEach(() => {
  cleanup();
});

describe('unknownPartName', () => {
  it('reads a part type as words', () => {
    expect(unknownPartName('tool-print_report')).toBe('print report');
    expect(unknownPartName('data-build-log')).toBe('build log');
    expect(unknownPartName('tool-')).toBe('tool-');
  });
});

describe('ChatMessagePartUnknown', () => {
  it('names the step in one quiet row and keeps its record behind the disclosure', async () => {
    const part = { type: 'tool-print_report', toolCallId: 'call-1', state: 'output-available', output: { pages: 2 } };
    render(<ChatMessagePartUnknown part={part as unknown as UIMessagePart<never, never>} />);
    const header = screen.getByRole('button', { name: 'Can’t show print report' });
    expect(header).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText(/"pages"/u)).not.toBeInTheDocument();
    await userEvent.click(header);
    // The record is highlighted as code, so it reads as one text run only across its spans.
    await waitFor(() => {
      expect(document.body.textContent).toContain('"pages": 2');
    });
  });
});
