// @vitest-environment node
/* eslint-disable @typescript-eslint/naming-convention -- Sentry context keys and the environment are wire names. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MyUIMessage } from '@taucad/chat';
import { reportToolOutputBeforeInput } from '#lib/chat-fold-reporting.js';

const mocks = vi.hoisted(() => ({ reportUiError: vi.fn(async () => undefined) }));

vi.mock('#environment.config.js', () => ({
  ENV: { SENTRY_DSN: 'https://public@o0.ingest.sentry.io/42', NODE_ENV: 'test' },
}));
vi.mock('#lib/error-reporting.js', () => ({ reportUiError: mocks.reportUiError }));

afterEach(() => {
  mocks.reportUiError.mockClear();
});

const textOnly: MyUIMessage = { id: 'm-text', role: 'assistant', parts: [{ type: 'text', text: 'SENTINEL' }] };

describe('reportToolOutputBeforeInput', () => {
  it('should report nothing for a zero count', async () => {
    await reportToolOutputBeforeInput(textOnly, 0);

    expect(mocks.reportUiError).not.toHaveBeenCalled();
  });

  it('should report a count that names no call once per page, with the count alone', async () => {
    await reportToolOutputBeforeInput(textOnly, 2);
    await reportToolOutputBeforeInput(undefined, 1);

    expect(mocks.reportUiError).toHaveBeenCalledOnce();
    expect(mocks.reportUiError).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'Tool output arrived before its input' }),
      expect.objectContaining({
        fingerprint: ['chat.tool_output_before_input', 'unknown'],
        contexts: { tau_chat_fold: { message_id: 'm-text', settled_without_input: 2 } },
        dedupeKey: 'chat.tool_output_before_input',
      }),
    );
    expect(JSON.stringify(mocks.reportUiError.mock.calls)).not.toContain('SENTINEL');
  });
});
