import { expect, it } from 'vitest';
import { durableMessages, latestCompletedRun, toolResult } from '#support/acp-evidence.js';

/** Rows as the log holds them: the readers parse each row's envelope, as the host does. */
const enveloped = (rows: ReadonlyArray<Record<string, unknown>>, from = 0): string =>
  rows
    .map((row, index) =>
      JSON.stringify({
        version: 1,
        leaderEpoch: 'e01',
        sequence: from + index,
        recordedAt: '2026-09-26T00:00:00.000Z',
        ...row,
      }),
    )
    .join('\n');

const log = (runId: string, targetFile: string, { callId = 'capture', from = 0 } = {}): string =>
  enveloped(
    [
      {
        type: 'message.appended',
        runId,
        message: {
          id: 'input',
          role: 'tool-input',
          toolCallId: callId,
          toolName: 'screenshot',
          content: { targetFile },
        },
      },
      {
        type: 'message.appended',
        runId,
        message: {
          id: 'output',
          role: 'tool-output',
          toolCallId: 'capture',
          toolName: 'screenshot',
          content: { images: ['nonblank'] },
          isError: false,
        },
      },
    ],
    from,
  );

it('rejects stale-run, wrong-target and unmatched-call captures even when nonblank', () => {
  const expected = { runId: 'repair', toolName: 'screenshot', targetFile: 'main.py' };
  expect(toolResult(log('repair', 'main.py'), expected)).toEqual({ images: ['nonblank'] });
  expect(() => toolResult(log('older', 'main.py'), expected)).toThrow();
  expect(() => toolResult(log('repair', 'other.py'), expected)).toThrow();
  expect(() => toolResult(log('repair', 'main.py', { callId: 'other-call' }), expected)).toThrow();
});

it('does not reuse a completed run when the latest run failed or remains active', () => {
  // Rows as the log holds them: the chat ledger reads the envelope.
  const row = (sequence: number, runId: string, state: string) =>
    JSON.stringify({
      version: 1,
      leaderEpoch: 'e01',
      sequence,
      recordedAt: '2026-09-26T00:00:00.000Z',
      type: 'run.lifecycle',
      runId,
      state,
    });
  const completed = [row(0, 'old', 'admitted'), row(1, 'old', 'completed')].join('\n');
  expect(latestCompletedRun(completed)).toBe('old');
  for (const state of ['running', 'failed', 'cancelled']) {
    const newer = [row(2, 'new', 'admitted'), row(3, 'new', state)].join('\n');
    expect(() => latestCompletedRun(`${completed}\n${newer}`)).toThrow();
  }
});

it('selects the matching call when one run captures two different targets', () => {
  const first = log('repair', 'main.py');
  const second = log('repair', 'other.py', { from: 2 })
    .replaceAll('"input"', '"input-2"')
    .replaceAll('"output"', '"output-2"')
    .replaceAll('"capture"', '"capture-2"');
  expect(toolResult(`${first}\n${second}`, { runId: 'repair', toolName: 'screenshot', targetFile: 'main.py' })).toEqual(
    { images: ['nonblank'] },
  );
});

it('binds GeoSpec results to the specification file, not the model filename', () => {
  const events = enveloped([
    {
      type: 'message.appended',
      runId: 'run',
      message: {
        id: 'test-input',
        role: 'tool-input',
        toolName: 'test_model',
        toolCallId: 'test',
        content: { files: ['main.geospec.ts'] },
      },
    },
    {
      type: 'message.appended',
      runId: 'run',
      message: {
        id: 'test-output',
        role: 'tool-output',
        toolName: 'test_model',
        toolCallId: 'test',
        isError: false,
        content: { passes: [{ targetFile: 'main.geospec.ts' }], passed: 1, total: 1 },
      },
    },
  ]);
  expect(toolResult(events, { runId: 'run', toolName: 'test_model', targetFile: 'main.geospec.ts' })).toMatchObject({
    passed: 1,
  });
  expect(() => toolResult(events, { runId: 'run', toolName: 'test_model', targetFile: 'main.scad' })).toThrow();
});

it('reads a replacement written compactly with the content the file last wrote for that message (WP-17)', () => {
  const content = [{ type: 'text', text: 'Done.' }];
  const events = enveloped([
    { type: 'message.appended', runId: 'run', message: { id: 'reply', role: 'assistant', content } },
    {
      type: 'message.envelope-replaced',
      runId: 'run',
      messageId: 'reply',
      replacement: { id: 'reply', role: 'assistant', stopReason: 'stop', contentKept: true },
    },
  ]);
  expect(durableMessages(events)).toMatchObject([
    { id: 'reply', role: 'assistant', runId: 'run', stopReason: 'stop', content },
  ]);
});
