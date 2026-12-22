// @vitest-environment node
/* eslint-disable @typescript-eslint/naming-convention -- tool names and task statuses are snake_case wire values. */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { MockInstance } from 'vitest';
import { uiMessageTools } from '@taucad/chat';
import type { MyUIMessage } from '@taucad/chat';
import { unreadableToolPartText } from '@taucad/chat/schemas/tool-part-admission';
import type * as ChatPartReporting from '#lib/chat-part-reporting.js';
import { chatNameSchema } from '@taucad/project-core/stored-chat-id';

/*
 * The display admission gate in `presentMessages` (chat tool part isolation blueprint R3, WP3): T-COST (TPI-7), the
 * R1a part shown as the demoted `output-error`, and one content-free `chat.tool_part_unreadable` report per part.
 */

const reporting = vi.hoisted(() => ({ unreadable: vi.fn(async () => undefined) }));

vi.mock('#lib/chat-part-reporting.js', async (importOriginal) => ({
  ...(await importOriginal<typeof ChatPartReporting>()),
  reportToolPartUnreadable: reporting.unreadable,
}));

const { presentMessages } = await import('#services/chat-session-store.js');

type Part = MyUIMessage['parts'][number];

// oxlint-disable-next-line typescript/consistent-type-assertions -- a fixture part of a fixed tool and state.
const asPart = (value: Readonly<Record<string, unknown>>): Part => value as unknown as Part;

const sentinel = 'SENTINEL_CONTENT_7f3a';

const readFile = (toolCallId: string): Part =>
  asPart({
    type: 'tool-read_file',
    toolCallId,
    state: 'output-available',
    input: { targetFile: 'main.ts' },
    output: { content: sentinel, size: 1, contentKind: 'text', totalLines: 1 },
  });

/* Finding 3, R1a: `tool-update_todos`, `output-available`, `input` undefined. */
const r1a = (toolCallId: string): Part =>
  asPart({
    type: 'tool-update_todos',
    toolCallId,
    state: 'output-available',
    output: { path: sentinel, counts: { pending: 1, in_progress: 0, done: 0 } },
  });

/** A transcript of 100 messages of 10 parts each: text, eight `read_file` calls and one R1a part. */
const transcript = (): MyUIMessage[] =>
  Array.from(
    { length: 100 },
    (_, message): MyUIMessage => ({
      id: `message_${String(message)}`,
      role: 'assistant',
      parts: [
        { type: 'text', text: sentinel },
        ...Array.from({ length: 8 }, (_unused, call) => readFile(`call_${String(message)}_${String(call)}`)),
        r1a(`todos_${String(message)}`),
      ],
    }),
  );

let spies: Array<MockInstance<(...args: never[]) => unknown>> = [];

/** The reports for one chat: earlier rows' reports may still be settling when a later row starts. */
const reportsFor = (chatId: string): unknown[] =>
  reporting.unreadable.mock.calls
    .map((call: unknown[]) => call[0])
    .filter((context) => typeof context === 'object' && context !== null && Reflect.get(context, 'chatId') === chatId);

const safeParseCalls = (): number => spies.reduce((sum, spy) => sum + spy.mock.calls.length, 0);

beforeAll(() => {
  const schemas = new Set(Object.values(uiMessageTools).flatMap((tool) => [tool.inputSchema, tool.outputSchema]));
  spies = [...schemas].map((schema) => vi.spyOn(schema, 'safeParse'));
});

afterEach(() => {
  for (const spy of spies) {
    spy.mockClear();
  }
  reporting.unreadable.mockClear();
});

describe('presentMessages display admission', () => {
  /* T-COST (TPI-7). */
  it('re-presents an unchanged 1,000-part transcript with no schema reads, and a changed part with at most 2', () => {
    const messages = transcript();
    expect(messages.flatMap((message) => message.parts)).toHaveLength(1000);
    const first = presentMessages(messages, undefined, chatNameSchema.parse('chat_cost'));
    const firstReads = safeParseCalls();
    /* 800 settled reads parse input and output; 100 R1a parts stop at their missing input. */
    expect(firstReads).toBe(1700);

    for (const spy of spies) {
      spy.mockClear();
    }
    expect(presentMessages(messages, first, chatNameSchema.parse('chat_cost'))).toBe(first);
    /* A new transcript array holding the same message objects, presented without the previous index. */
    presentMessages([...messages], undefined, chatNameSchema.parse('chat_cost'));
    expect(safeParseCalls()).toBe(0);

    const changedAt = 50;
    const changed: MyUIMessage = {
      ...messages[changedAt]!,
      parts: messages[changedAt]!.parts.map((part, index) => (index === 3 ? readFile('call_changed') : part)),
    };
    const next = presentMessages(messages.with(changedAt, changed), first, chatNameSchema.parse('chat_cost'));
    expect(safeParseCalls()).toBeLessThanOrEqual(2);
    expect(safeParseCalls()).toBe(2);
    expect(next.messagesById.get(changed.id)?.parts[3]).toBe(changed.parts[3]);
    expect(next.messagesById.get('message_0')).toBe(first.messagesById.get('message_0'));
  });

  it('shows the R1a part as the demoted output-error and leaves the fold untouched', () => {
    const received = r1a('todos_r1a');
    const text: Part = { type: 'text', text: 'hello' };
    const message: MyUIMessage = { id: 'message_r1a', role: 'assistant', parts: [text, received] };
    const presented = presentMessages([message], undefined, chatNameSchema.parse('chat_r1a'));
    const shown = presented.messagesById.get('message_r1a');
    expect(shown?.parts[0]).toBe(text);
    expect(shown?.parts[1]).toMatchObject({
      type: 'tool-update_todos',
      toolCallId: 'todos_r1a',
      state: 'output-error',
      input: undefined,
      output: undefined,
      errorText: unreadableToolPartText,
    });
    expect(Object.hasOwn(shown!.parts[1]!, 'rawInput')).toBe(true);
    /* Display only (OQ2): the folded message still holds the part as received. */
    expect(message.parts[1]).toBe(received);
    expect(presented.messages[0]).toBe(message);
    /* The task card never reads a demoted list. */
    expect(presented.latestTaskList).toBeUndefined();
  });

  it('reports each demoted part once per identity, without its content', async () => {
    const received = r1a('todos_report');
    const message: MyUIMessage = { id: 'message_report', role: 'assistant', parts: [received] };
    let presented = presentMessages([message], undefined, chatNameSchema.parse('chat_report'));
    for (let round = 0; round < 5; round += 1) {
      /* The fold replaces the message (a later part streams in) and keeps this part's identity. */
      const next: MyUIMessage = { ...message, parts: [received, { type: 'text', text: String(round) }] };
      presented = presentMessages([next], presented, chatNameSchema.parse('chat_report'));
    }
    await vi.waitFor(() => {
      expect(reportsFor('chat_report')).toHaveLength(1);
    });
    expect(reportsFor('chat_report')[0]).toEqual({
      tool: 'update_todos',
      toolKind: 'static',
      partState: 'output-available',
      chatId: 'chat_report',
      messageId: 'message_report',
      toolCallId: 'todos_report',
      partIndex: 0,
      reason: 'input',
      issues: [{ code: 'invalid_type', path: ['input'] }],
    });
    expect(JSON.stringify(reportsFor('chat_report'))).not.toContain(sentinel);

    /* A new part object for the same call is a new identity: it is reported again (the reporter dedupes per key). */
    presentMessages([{ ...message, parts: [r1a('todos_report')] }], presented, chatNameSchema.parse('chat_report'));
    await vi.waitFor(() => {
      expect(reportsFor('chat_report')).toHaveLength(2);
    });
  });
});
