// @vitest-environment jsdom
/* eslint-disable @typescript-eslint/naming-convention -- Sentry tag and context keys are wire names. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ErrorEvent } from '@sentry/react';
import { readErrorDetails } from '#lib/error-details.js';
import { sendSentryEventDirectly } from '#lib/sentry-event.lib.js';
import {
  reportableErrorName,
  reportableToolLabel,
  reportToolPartFailure,
  reportToolPartUnreadable,
  ToolPartRenderError,
  toolPartLabel,
} from '#lib/chat-part-reporting.js';

const mocks = vi.hoisted(() => ({ reportUiError: vi.fn(async () => undefined) }));

vi.mock('#environment.config.js', () => ({
  ENV: { SENTRY_DSN: 'https://public@o0.ingest.sentry.io/42', NODE_ENV: 'test' },
}));
vi.mock('#lib/error-reporting.js', () => ({ reportUiError: mocks.reportUiError }));

afterEach(() => {
  mocks.reportUiError.mockClear();
  vi.unstubAllGlobals();
});

const sentinel = 'SENTINEL-chat-content-7f3a';

/** What a card does with a part's input when it is not what it expects: V8 quotes the input in the message. */
const parseFailure = (): unknown => {
  try {
    JSON.parse(`${sentinel} {"items": ["private"]}`);
  } catch (error) {
    return error;
  }
  throw new Error('JSON.parse should have thrown');
};

describe('toolPartLabel', () => {
  it.each([
    ['a registered static tool', { type: 'tool-update_todos' }, { tool: 'update_todos', toolKind: 'static' }],
    ['a tool Tau no longer offers', { type: 'tool-request_print' }, { tool: 'retired', toolKind: 'retired' }],
    [
      'an MCP part naming a registered tool',
      { type: 'dynamic-tool', toolName: 'mcp__tau__screenshot', toolMetadata: { tau: { nativeName: 'screenshot' } } },
      { tool: 'external:screenshot', toolKind: 'external' },
    ],
    [
      'an MCP part naming a free-form tool',
      { type: 'dynamic-tool', toolName: 'mcp__acme__customer_lookup', toolMetadata: { tau: { nativeName: 'acme' } } },
      { tool: 'dynamic', toolKind: 'dynamic' },
    ],
    [
      'a dynamic part without metadata',
      { type: 'dynamic-tool', toolName: 'private_tool' },
      { tool: 'dynamic', toolKind: 'dynamic' },
    ],
    ['a value that is no part', 'text', { tool: 'part:other', toolKind: 'part' }],
    ['a text part', { type: 'text', text: 'Hello' }, { tool: 'part:text', toolKind: 'part' }],
    ['a thought', { type: 'reasoning', text: 'Hmm' }, { tool: 'part:reasoning', toolKind: 'part' }],
    ['a file', { type: 'file' }, { tool: 'part:file', toolKind: 'part' }],
    ['a source link', { type: 'source-url' }, { tool: 'part:source-url', toolKind: 'part' }],
    ['a source document', { type: 'source-document' }, { tool: 'part:source-document', toolKind: 'part' }],
    ['a step boundary', { type: 'step-start' }, { tool: 'part:step-start', toolKind: 'part' }],
    ['a data part', { type: 'data-acp-session', data: {} }, { tool: 'part:data', toolKind: 'part' }],
    ['a part of a free-form type', { type: 'customer_lookup' }, { tool: 'part:other', toolKind: 'part' }],
  ])('should label %s from the allowlist', (_name, part, label) => {
    expect(toolPartLabel(part)).toStrictEqual(label);
  });
});

describe('reportableToolLabel', () => {
  it.each([
    ['update_todos', 'static', { tool: 'update_todos', toolKind: 'static' }],
    ['customer_lookup', 'static', { tool: 'retired', toolKind: 'retired' }],
    ['screenshot', 'external', { tool: 'external:screenshot', toolKind: 'external' }],
    ['external:screenshot', 'external', { tool: 'external:screenshot', toolKind: 'external' }],
    ['external:customer_lookup', 'external', { tool: 'dynamic', toolKind: 'dynamic' }],
    ['mcp__acme__customer_lookup', 'dynamic', { tool: 'dynamic', toolKind: 'dynamic' }],
    ['anything', 'retired', { tool: 'retired', toolKind: 'retired' }],
    ['anything', 'message', { tool: 'message', toolKind: 'message' }],
    ['text', 'part', { tool: 'part:text', toolKind: 'part' }],
    ['part:reasoning', 'part', { tool: 'part:reasoning', toolKind: 'part' }],
    ['data-usage', 'part', { tool: 'part:data', toolKind: 'part' }],
    ['customer_lookup', 'part', { tool: 'part:other', toolKind: 'part' }],
  ] as const)('should report %s named as %s as its allowlisted label', (tool, toolKind, label) => {
    expect(reportableToolLabel(tool, toolKind)).toStrictEqual(label);
  });
});

describe('reportableErrorName', () => {
  it('should name the constructor and never the message', () => {
    expect(reportableErrorName(parseFailure())).toBe('SyntaxError');
    expect(reportableErrorName(new TypeError(sentinel))).toBe('TypeError');
    expect(reportableErrorName(sentinel)).toBe('NonError');
  });
});

describe('ToolPartRenderError', () => {
  it('should carry a fixed message, the original frames and constructor name, and none of the original message', () => {
    const original = parseFailure();
    const failure = new ToolPartRenderError('update_todos', 'output-available', original);

    expect(failure.message).toBe('Tool part failed to render: update_todos/output-available');
    expect(failure.name).toBe('ToolPartRenderError');
    expect(failure.errorName).toBe('SyntaxError');
    expect(failure.cause).toBeUndefined();
    expect(failure.stack).toMatch(
      /^ToolPartRenderError: Tool part failed to render: update_todos\/output-available\n\s+at /u,
    );
    expect(failure.stack).not.toContain(sentinel);
    expect(failure.stack).toContain((original as Error).stack?.split('\n').find((line) => line.includes(' at ')));
  });

  it('should drop a message that spans lines like frames, and keep a stack with no message as it is', () => {
    const quoting = new TypeError(`bad\n    at ${sentinel} (content)`);
    const gecko = Object.assign(new TypeError(sentinel), { stack: 'render@https://tau.new/chat.js:1:2\n' });

    expect(new ToolPartRenderError('update_todos', 'output-available', quoting).stack).not.toContain(sentinel);
    expect(new ToolPartRenderError('update_todos', 'output-available', gecko).stack).toBe(
      'render@https://tau.new/chat.js:1:2\n',
    );
  });
});

describe('reportToolPartFailure', () => {
  it('should report the content-safe error with the allowlisted tags, contexts, fingerprint and dedupe key', async () => {
    const original = new TypeError("Cannot read properties of undefined (reading 'items')");

    await reportToolPartFailure(original, {
      tool: 'update_todos',
      toolKind: 'static',
      partState: 'output-available',
      boundary: 'part',
      surface: 'transcript',
      chatId: 'chat_1',
      messageId: 'msg_1',
      toolCallId: 'call_1',
      partIndex: 3,
      componentStack: '\n    at UpdateTodosCard',
    });

    const dedupeKey = 'chat.tool_part_failed:chat_1:msg_1:call_1:output-available';
    expect(mocks.reportUiError).toHaveBeenCalledExactlyOnceWith(expect.any(ToolPartRenderError), {
      level: 'error',
      fingerprint: ['chat.tool_part_failed', 'update_todos', 'TypeError'],
      tags: {
        tau_event: 'chat.tool_part_failed',
        tool: 'update_todos',
        tool_kind: 'static',
        part_state: 'output-available',
        boundary: 'part',
        surface: 'transcript',
        error_name: 'TypeError',
      },
      contexts: {
        tau_chat_part: { message_id: 'msg_1', tool_call_id: 'call_1', part_index: 3 },
        react: { componentStack: '\n    at UpdateTodosCard' },
      },
      dedupeKey,
    });
    // The thrown value records the same key, so the root hook's copy of it is a duplicate.
    expect(readErrorDetails(original).dedupeKey).toBe(dedupeKey);
  });

  it('should never send a free-form tool name, an unknown state or an id that is not an id', async () => {
    await reportToolPartFailure(new Error('x'), {
      tool: 'mcp__acme__customer_lookup',
      toolKind: 'external',
      partState: 'customer said hello',
      boundary: 'message',
      surface: 'packages-panel',
      messageId: 'hello there, my address is',
    });

    const [[failure, details]] = mocks.reportUiError.mock.calls as unknown as [[Error, Record<string, unknown>]];
    expect(failure.message).toBe('Tool part failed to render: dynamic/unknown');
    expect(details).toMatchObject({
      fingerprint: ['chat.tool_part_failed', 'dynamic', 'Error'],
      tags: { tool: 'dynamic', tool_kind: 'dynamic', part_state: 'unknown' },
      contexts: { tau_chat_part: {} },
    });
    // The dedupe key stays on the page (`applyErrorDetails` never sends it); everything else is the event's.
    const { dedupeKey: _kept, ...sent } = details;
    expect(JSON.stringify(sent)).not.toMatch(/acme|hello|customer/u);
  });

  it('should send no part content on the path without the SDK, its raw stack included (T-PRIVACY)', async () => {
    const posted: string[] = [];
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      posted.push(typeof init.body === 'string' ? init.body : '');
      return new Response('{}');
    });
    const failure = new ToolPartRenderError('update_todos', 'output-available', parseFailure());

    await sendSentryEventDirectly(failure, {});

    const event = JSON.parse(posted[0]?.split('\n')[2] ?? '{}') as ErrorEvent;
    expect(event.exception?.values?.[0]).toMatchObject({
      type: 'ToolPartRenderError',
      value: 'Tool part failed to render: update_todos/output-available',
    });
    expect(posted.join('\n')).not.toContain(sentinel);
  });
});

describe('reportToolPartUnreadable', () => {
  it('should report a demotion at warning with issue codes and schema keys only, once per part identity', async () => {
    await reportToolPartUnreadable({
      tool: 'update_todos',
      toolKind: 'static',
      partState: 'output-available',
      reason: 'input',
      chatId: 'chat_1',
      messageId: 'msg_1',
      toolCallId: 'call_1',
      partIndex: 0,
      issues: [
        { code: 'invalid_type', path: ['items', 0, 'content'] },
        { code: `received ${sentinel}`, path: [`${sentinel} with spaces`, Symbol('s')] },
      ],
    });

    const [[error, details]] = mocks.reportUiError.mock.calls as unknown as [[Error, Record<string, unknown>]];
    expect(error.message).toBe('Tool part unreadable: update_todos/output-available/input');
    expect(details).toStrictEqual({
      level: 'warning',
      fingerprint: ['chat.tool_part_unreadable', 'update_todos', 'output-available', 'input'],
      tags: {
        tau_event: 'chat.tool_part_unreadable',
        tool: 'update_todos',
        tool_kind: 'static',
        part_state: 'output-available',
        reason: 'input',
      },
      contexts: {
        tau_chat_part: {
          message_id: 'msg_1',
          tool_call_id: 'call_1',
          part_index: 0,
          issues: [
            { code: 'invalid_type', path: ['items', 0, 'content'] },
            { code: 'unknown', path: ['*', '*'] },
          ],
        },
      },
      dedupeKey: 'chat.tool_part_unreadable:chat_1:msg_1:call_1:output-available',
    });
  });
});
