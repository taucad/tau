/* eslint-disable @typescript-eslint/naming-convention -- tool names and task statuses are snake_case wire values. */
import { describe, expect, it, vi } from 'vitest';
import { uiMessageTools } from '#schemas/tool-input.registry.js';
import {
  admitMessage,
  admitToolPart,
  createToolPartAdmissionCache,
  isToolMessagePart,
  isUnreadableToolPart,
  unreadableToolPartText,
} from '#schemas/tool-part-admission.js';
import type { MyMessagePart, MyUIMessage } from '#types/message.types.js';

/** A part as the fold may hold it, whatever its shape: the gate's input is any JSON value. */
// oxlint-disable-next-line typescript/consistent-type-assertions -- deliberately malformed parts exercise the runtime boundary.
const asPart = (value: unknown): MyMessagePart => value as MyMessagePart;

const fieldOf = (part: MyMessagePart, key: string): unknown => Reflect.get(part, key);

const states = [
  'input-streaming',
  'input-available',
  'approval-requested',
  'approval-responded',
  'output-available',
  'output-error',
  'output-denied',
] as const;

/** The states whose part carries an approval (`ai` `UIToolInvocation`). */
const approvalStates: ReadonlySet<string> = new Set(['approval-requested', 'approval-responded', 'output-denied']);
const approvalFor = (state: string): Readonly<Record<string, unknown>> =>
  approvalStates.has(state)
    ? {
        approval: {
          id: 'approval_1',
          ...(state === 'approval-requested' ? {} : { approved: state !== 'output-denied' }),
        },
      }
    : {};

const validTodos = {
  input: { chatId: 'chat_01', items: [{ id: 'slice-pyramid', title: 'Slice the pyramid', status: 'pending' }] },
  output: { path: '.tau/chats/chat_01/todos.json', counts: { pending: 1, in_progress: 0, done: 0 } },
};
const validReadFile = {
  input: { targetFile: 'main.ts' },
  output: { content: 'export {};', size: 10, contentKind: 'text', totalLines: 1 },
};

const isPlainObject = (value: unknown): boolean =>
  typeof value === 'object' && value !== null && Object.getPrototypeOf(value) === Object.prototype;

/** Whether an admitted part is valid for its state (the rule table, applied independently of the gate). */
const passesForState = (name: keyof typeof uiMessageTools, part: MyMessagePart): boolean => {
  const tool = uiMessageTools[name];
  const state = fieldOf(part, 'state');
  const input = fieldOf(part, 'input');
  const approval = fieldOf(part, 'approval');
  const hasApproval =
    typeof approval === 'object' && approval !== null && typeof Reflect.get(approval, 'id') === 'string';
  if ((approvalStates.has(String(state)) || approval !== undefined) && !hasApproval) {
    return false;
  }
  if (state === 'output-error') {
    return (
      typeof fieldOf(part, 'errorText') === 'string' &&
      (input === undefined || tool.inputSchema.safeParse(input).success)
    );
  }
  if (state === 'input-streaming') {
    return input === undefined || isPlainObject(input);
  }
  if (!tool.inputSchema.safeParse(input).success) {
    return false;
  }
  return state !== 'output-available' || tool.outputSchema.safeParse(fieldOf(part, 'output')).success;
};

const toolNames = Object.keys(uiMessageTools) as Array<keyof typeof uiMessageTools>;

describe('admitToolPart', () => {
  /* T-GATE: every registered tool, every state, every malformation. */
  it('admits a part only when it passes its schemas for its state, and demotes every other one', () => {
    const malformations: ReadonlyArray<Readonly<Record<string, unknown>>> = [
      { input: undefined },
      { input: {} },
      { input: 42 },
      { input: {}, output: undefined },
      { input: {}, output: 42 },
      { input: 'text', output: [] },
    ];
    const samples: Partial<Record<keyof typeof uiMessageTools, { input: unknown; output: unknown }>> = {
      update_todos: validTodos,
      read_file: validReadFile,
    };
    let admittedCount = 0;
    let demotedCount = 0;
    for (const name of toolNames) {
      const sample = samples[name];
      const cases = [
        ...malformations,
        ...(sample === undefined
          ? []
          : [sample, { ...sample, output: undefined }, { ...sample, output: 42 }, { ...sample, input: undefined }]),
      ];
      for (const state of states) {
        for (const malformation of cases) {
          const received = asPart({
            type: `tool-${name}`,
            toolCallId: 'call_1',
            state,
            ...(state === 'output-error' ? { errorText: 'The file was not found.' } : {}),
            ...approvalFor(state),
            ...malformation,
          });
          const { part, demotion } = admitToolPart(received);
          if (part === received) {
            admittedCount += 1;
            expect(demotion).toBeUndefined();
            expect(passesForState(name, part), `${name}/${state} admitted`).toBe(true);
          } else if (demotion === undefined) {
            // A failed call with invalid input: shown with its input cleared into rawInput, its error kept.
            admittedCount += 1;
            expect(state).toBe('output-error');
            expect(part).toStrictEqual({ ...received, input: undefined, rawInput: malformation.input });
            expect(passesForState(name, part), `${name}/${state} shown`).toBe(true);
          } else {
            demotedCount += 1;
            expect(fieldOf(part, 'state')).toBe('output-error');
            expect(Object.hasOwn(part, 'rawInput')).toBe(true);
            expect(fieldOf(part, 'rawInput')).toBe(malformation.input);
            expect(fieldOf(part, 'input')).toBeUndefined();
            expect(fieldOf(part, 'output')).toBeUndefined();
            expect(fieldOf(part, 'errorText')).toBe(unreadableToolPartText);
            expect(demotion).toMatchObject({ outcome: 'demoted', partState: state, toolCallId: 'call_1', received });
          }
        }
      }
    }
    expect(admittedCount).toBeGreaterThan(0);
    expect(demotedCount).toBeGreaterThan(0);
  });

  it('admits the valid samples in every state', () => {
    for (const state of states) {
      const received = asPart({
        type: 'tool-update_todos',
        toolCallId: 'call_1',
        state,
        errorText: 'x',
        ...approvalFor(state),
        ...validTodos,
      });
      expect(admitToolPart(received).part, state).toBe(received);
    }
  });

  /* Finding 3, R1a: the fold settles a call before its input arrives. */
  it('demotes the R1a part: update_todos output-available with no input', () => {
    const received = asPart({
      type: 'tool-update_todos',
      toolCallId: 'call_r1a',
      state: 'output-available',
      output: validTodos.output,
    });
    const { part, demotion } = admitToolPart(received);
    expect(part).toEqual({
      type: 'tool-update_todos',
      toolCallId: 'call_r1a',
      state: 'output-error',
      input: undefined,
      rawInput: undefined,
      output: undefined,
      errorText: "Tau couldn't read this step's record.",
    });
    expect(demotion).toMatchObject({ outcome: 'demoted', reason: 'input', partState: 'output-available' });
  });

  it('demotes the R1b part: an input of {} that would throw at items.find', () => {
    const received = asPart({ type: 'tool-update_todos', toolCallId: 'c', state: 'output-available', input: {} });
    const { part, demotion } = admitToolPart(received);
    expect(fieldOf(part, 'state')).toBe('output-error');
    expect(fieldOf(part, 'rawInput')).toEqual({});
    expect(demotion?.issues).toEqual([
      { code: 'invalid_type', path: ['input', 'chatId'] },
      { code: 'invalid_type', path: ['input', 'items'] },
    ]);
  });

  it('records schema keys only: a record key the schema does not declare is `*`, and no message or value', () => {
    const received = asPart({
      type: 'tool-update_todos',
      toolCallId: 'c',
      state: 'output-available',
      input: validTodos.input,
      output: { path: 'todos.json', counts: { pending: -1, in_progress: 0, done: 0 } },
    });
    const { demotion } = admitToolPart(received);
    expect(demotion?.reason).toBe('output');
    expect(demotion?.issues).toEqual([{ code: 'too_small', path: ['output', 'counts', '*'] }]);
  });

  it('checks a streaming input only for being absent or a plain object', () => {
    const partial = asPart({ type: 'tool-update_todos', toolCallId: 'c', state: 'input-streaming', input: {} });
    expect(admitToolPart(partial).part).toBe(partial);
    const array = asPart({ type: 'tool-update_todos', toolCallId: 'c', state: 'input-streaming', input: [] });
    expect(admitToolPart(array).demotion?.reason).toBe('input');
  });

  it('treats a preliminary output as input-available: its input is checked, its progress output is not', () => {
    const progress = asPart({
      type: 'tool-update_todos',
      toolCallId: 'c',
      state: 'output-available',
      preliminary: true,
      input: validTodos.input,
      output: { progress: 0.5 },
    });
    expect(admitToolPart(progress).part).toBe(progress);
    const noInput = asPart({ ...progress, input: undefined });
    expect(admitToolPart(noInput).demotion?.reason).toBe('input');
  });

  it('demotes an output-error whose errorText is not a string, and keeps a failed call with valid input', () => {
    const interrupted = asPart({
      type: 'tool-read_file',
      toolCallId: 'c',
      state: 'output-error',
      input: validReadFile.input,
      errorText: 'Interrupted by user.',
    });
    expect(admitToolPart(interrupted).part).toBe(interrupted);
    const broken = asPart({ ...interrupted, errorText: { message: 'x' } });
    expect(admitToolPart(broken).demotion).toMatchObject({ reason: 'shape', issues: [{ path: ['errorText'] }] });
  });

  /* A call the host rejected for invalid input (TOOL_INPUT_VALIDATION_FAILED) settles in `output-error` with the input
   * the model sent: the card reads `input` as typed, so the shown part clears it into `rawInput` (contract rule:
   * `output-error` may preserve malformed input in `rawInput` while clearing canonical `input`). */
  it('shows a failed call with invalid input with its input cleared into rawInput, its error kept', () => {
    const input = { targ: 1 };
    const rejected = asPart({
      type: 'tool-read_file',
      toolCallId: 'c',
      state: 'output-error',
      input,
      errorText: 'TOOL_INPUT_VALIDATION_FAILED',
    });
    const admission = admitToolPart(rejected);

    expect(admission.demotion).toBeUndefined();
    expect(admission.part).toStrictEqual({
      type: 'tool-read_file',
      toolCallId: 'c',
      state: 'output-error',
      input: undefined,
      rawInput: input,
      errorText: 'TOOL_INPUT_VALIDATION_FAILED',
    });
    expect(admission.rendering).toMatchObject({ kind: 'tool', name: 'read_file', part: admission.part });
    expect(fieldOf(rejected, 'input')).toBe(input);
    expect(input).toStrictEqual({ targ: 1 });
    // The shown part is admitted again as the same admission.
    expect(admitToolPart(admission.part)).toBe(admission);
  });

  /* TPI-3: the approval banner and the cards answer an approval by `approval.id`. */
  it('demotes a part whose state carries an approval when the approval is missing or has no string id', () => {
    for (const state of approvalStates) {
      const valid = asPart({ type: 'tool-read_file', toolCallId: 'c', state, ...approvalFor(state), ...validReadFile });
      expect(admitToolPart(valid).part, state).toBe(valid);
      for (const approval of [undefined, null, 'approval_1', {}, { id: 7 }]) {
        const received = asPart({ ...valid, approval });
        expect(admitToolPart(received).demotion, `${state} ${JSON.stringify(approval)}`).toMatchObject({
          outcome: 'demoted',
          reason: 'shape',
          issues: [{ code: 'invalid_type', path: ['approval'] }],
        });
        expect(fieldOf(admitToolPart(received).part, 'approval')).toBeUndefined();
      }
    }
    const dynamic = asPart({
      type: 'dynamic-tool',
      toolName: 'tau_agent_approval',
      toolCallId: 'c',
      state: 'approval-requested',
      input: {},
    });
    expect(admitToolPart(dynamic).demotion?.issues).toEqual([{ code: 'invalid_type', path: ['approval'] }]);
  });

  it('demotes an approval an output state carries when it has no string id, and keeps an output state without one', () => {
    const settled = asPart({ type: 'tool-read_file', toolCallId: 'c', state: 'output-available', ...validReadFile });
    expect(admitToolPart(settled).part).toBe(settled);
    const approved = asPart({ ...settled, approval: { id: 'approval_1', approved: true } });
    expect(admitToolPart(approved).part).toBe(approved);
    expect(admitToolPart(asPart({ ...settled, approval: { approved: true } })).demotion?.reason).toBe('shape');
  });

  it('demotes a static part without a call id or with an unknown state', () => {
    expect(admitToolPart(asPart({ type: 'tool-read_file', state: 'input-available' })).demotion?.reason).toBe('shape');
    expect(
      admitToolPart(asPart({ type: 'tool-read_file', toolCallId: 'c', state: 'finished' })).demotion?.partState,
    ).toBe('finished');
  });

  it('admits a retired static tool on its structure alone', () => {
    const retired = asPart({ type: 'tool-pose_model', toolCallId: 'c', state: 'output-available', input: 3 });
    expect(admitToolPart(retired).part).toBe(retired);
    expect(admitToolPart(asPart({ type: 'tool-pose_model', state: 'output-available' })).demotion?.reason).toBe(
      'shape',
    );
  });

  it('admits a dynamic tool on its structure alone, leaving its input unknown', () => {
    const dynamic = asPart({
      type: 'dynamic-tool',
      toolName: 'any server tool',
      toolCallId: 'c',
      state: 'output-available',
      input: 'anything',
      output: 7,
    });
    expect(admitToolPart(dynamic).part).toBe(dynamic);
    expect(admitToolPart(asPart({ ...dynamic, toolName: 3 })).demotion).toMatchObject({
      outcome: 'demoted',
      reason: 'shape',
    });
    expect(admitToolPart(asPart({ ...dynamic, state: 'running' })).demotion?.reason).toBe('shape');
  });

  it('shows an MCP part that fails its registered native schemas on the generic card, never cast', () => {
    const toolMetadata = { tau: { presentation: 'tau-mcp', nativeName: 'update_todos', server: 'tau' } };
    const valid = asPart({
      type: 'dynamic-tool',
      toolName: 'mcp__tau__update_todos',
      toolCallId: 'c',
      state: 'output-available',
      toolMetadata,
      ...validTodos,
    });
    expect(admitToolPart(valid).part).toBe(valid);

    const invalid = asPart({ ...valid, input: {} });
    const { part, demotion } = admitToolPart(invalid);
    expect(demotion).toMatchObject({ outcome: 'generic', reason: 'input' });
    expect(part).toEqual({ ...invalid, toolMetadata: { tau: { nativeName: 'update_todos', server: 'tau' } } });

    const unregistered = asPart({ ...invalid, toolMetadata: { tau: { presentation: 'tau-mcp', nativeName: 'x' } } });
    expect(admitToolPart(unregistered).part).toBe(unregistered);
  });

  it('passes every part that is not a tool part through as the same object', () => {
    const parts = [
      { type: 'text', text: 'hello' },
      { type: 'reasoning', text: 'x', state: 'done' },
      { type: 'step-start' },
      { type: 'data-usage', data: {} },
      { type: 'file', url: 'data:,', mediaType: 'text/plain' },
    ].map((part) => asPart(part));
    for (const part of parts) {
      expect(admitToolPart(part)).toEqual({ part, demotion: undefined });
    }
  });

  it('reads each part once per identity through the cache', () => {
    const cache = createToolPartAdmissionCache();
    const received = asPart({ type: 'tool-update_todos', toolCallId: 'c', state: 'input-available', input: {} });
    const first = admitToolPart(received, { cache });
    expect(admitToolPart(received, { cache })).toBe(first);
  });

  /* TPI-8: total for any JSON value. */
  it('never throws for 1,000 random JSON values as parts and inputs (seeded)', () => {
    /* Park–Miller: a fixed seed gives the same 1,000 values on every run. */
    let seed = 20_261_206;
    const random = (): number => {
      seed = (seed * 48_271) % 2_147_483_647;
      return (seed - 1) / 2_147_483_646;
    };
    const pick = <Value>(values: readonly Value[]): Value => values[Math.floor(random() * values.length)]!;
    const keys = ['type', 'state', 'input', 'output', 'toolCallId', 'toolName', 'errorText', 'items', 'chatId', 'tau'];
    const jsonValue = (depth: number): unknown => {
      const kind = Math.floor(random() * (depth > 3 ? 4 : 6));
      switch (kind) {
        case 0: {
          return null;
        }
        case 1: {
          return random() < 0.5;
        }
        case 2: {
          return pick([0, -1, 1.5, 1e308, Number.MAX_SAFE_INTEGER, Math.floor(random() * 100)]);
        }
        case 3: {
          return pick(['', 'x', 'tau-mcp', 'output-available', 'tool-update_todos', 'dynamic-tool', '__proto__']);
        }
        case 4: {
          return Array.from({ length: Math.floor(random() * 4) }, () => jsonValue(depth + 1));
        }
        default: {
          return Object.fromEntries(
            Array.from({ length: Math.floor(random() * 5) }, () => [pick(keys), jsonValue(depth + 1)]),
          );
        }
      }
    };
    const toolTypes = [...toolNames.map((name) => `tool-${name}`), 'dynamic-tool', 'tool-retired', 'text'];
    for (let iteration = 0; iteration < 1000; iteration += 1) {
      const value = jsonValue(0);
      const shaped = {
        type: pick(toolTypes),
        toolCallId: pick(['c', 1, undefined]),
        toolName: pick(['t', undefined]),
        state: pick([...states, 'x', undefined]),
        preliminary: random() < 0.2,
        input: jsonValue(0),
        output: jsonValue(0),
        errorText: pick(['e', 2, undefined]),
        toolMetadata: pick([
          undefined,
          { tau: { presentation: 'tau-mcp', nativeName: pick(toolNames) } },
          { tau: jsonValue(1) },
        ]),
      };
      expect(() => admitToolPart(asPart(value))).not.toThrow();
      expect(() => admitToolPart(asPart(shaped))).not.toThrow();
      expect(() =>
        // oxlint-disable-next-line typescript/consistent-type-assertions -- a malformed message exercises the boundary.
        admitMessage({ id: 'm', role: 'assistant', parts: [value, shaped] } as unknown as MyUIMessage),
      ).not.toThrow();
    }
  });
  it('admits a recorded result that carries a key its schema does not declare', () => {
    const received = asPart({
      type: 'tool-screenshot',
      toolCallId: 'call_extra_key',
      state: 'output-available',
      input: { targetFile: 'main.ts' },
      output: {
        success: true,
        images: [
          {
            view: 'model',
            angle: 'front',
            path: `attachments/${'a'.repeat(64)}.webp`,
            mimeType: 'image/webp',
            byteLength: 21_268,
            sha256: 'a'.repeat(64),
          },
        ],
      },
    });
    expect(admitToolPart(received).part).toBe(received);
  });

  it('drops the preliminary flag when it demotes a part, so it is never shown as still running', () => {
    const received = asPart({
      type: 'tool-update_todos',
      toolCallId: 'call_preliminary',
      state: 'output-error',
      preliminary: true,
      input: validTodos.input,
    });
    const { part } = admitToolPart(received);
    expect(fieldOf(part, 'state')).toBe('output-error');
    expect(fieldOf(part, 'errorText')).toBe(unreadableToolPartText);
    expect('preliminary' in part).toBe(false);
  });
});

describe('admitMessage', () => {
  const text = asPart({ type: 'text', text: 'hello' });
  const valid = asPart({ type: 'tool-update_todos', toolCallId: 'a', state: 'output-available', ...validTodos });
  const r1a = asPart({ type: 'tool-update_todos', toolCallId: 'b', state: 'output-available' });

  it('returns a message whose parts are all admitted as the same object', () => {
    const message: MyUIMessage = { id: 'm', role: 'assistant', parts: [text, valid] };
    expect(admitMessage(message)).toEqual({ message, demotions: [] });
    expect(admitMessage(message).message).toBe(message);
  });

  it('replaces only the demoted part, and names its index', () => {
    const message: MyUIMessage = { id: 'm', role: 'assistant', parts: [text, r1a, valid] };
    const { message: admitted, demotions } = admitMessage(message);
    expect(admitted).not.toBe(message);
    expect(admitted.parts[0]).toBe(text);
    expect(admitted.parts[2]).toBe(valid);
    expect(fieldOf(admitted.parts[1]!, 'state')).toBe('output-error');
    expect(demotions).toEqual([expect.objectContaining({ partIndex: 1, toolCallId: 'b', received: r1a })]);
    expect(message.parts[1]).toBe(r1a);
  });

  it('returns the cached admission for an unchanged message', () => {
    const cache = createToolPartAdmissionCache();
    const message: MyUIMessage = { id: 'm', role: 'assistant', parts: [text, r1a] };
    expect(admitMessage(message, { cache })).toBe(admitMessage(message, { cache }));
  });
});

/* WP4: the gate is the only producer of the part a card reads (TPI-2), and owns the states the UI used to re-derive. */
describe('admitToolPart rendering', () => {
  it('renders a registered static tool by its name, as the part it admitted', () => {
    const received = asPart({ type: 'tool-read_file', toolCallId: 'c', state: 'output-available', ...validReadFile });
    const { rendering } = admitToolPart(received);
    expect(rendering).toEqual({ kind: 'tool', name: 'read_file', part: received });
    expect(rendering?.part).toBe(received);
  });

  it('renders a preliminary result as still running (the former settledToolPart)', () => {
    const received = asPart({
      type: 'tool-update_todos',
      toolCallId: 'c',
      state: 'output-available',
      preliminary: true,
      input: validTodos.input,
      output: { progress: 1 },
    });
    const { part, rendering } = admitToolPart(received);
    expect(part).toBe(received);
    expect(rendering).toMatchObject({ kind: 'tool', name: 'update_todos', part: { state: 'input-available' } });
    expect(admitToolPart(received).rendering).toBe(rendering);
  });

  it('renders a retired static tool as a dynamic part under its own name (the former retiredToolPart)', () => {
    const received = asPart({ type: 'tool-request_print', toolCallId: 'c', state: 'input-available', input: 1 });
    expect(admitToolPart(received).rendering).toEqual({
      kind: 'dynamic',
      part: { type: 'dynamic-tool', toolName: 'request_print', toolCallId: 'c', state: 'input-available', input: 1 },
    });
  });

  it('renders a demoted part as its own tool in the output-error form', () => {
    const received = asPart({ type: 'tool-update_todos', toolCallId: 'c', state: 'output-available', input: {} });
    const { part, rendering } = admitToolPart(received);
    expect(isUnreadableToolPart(part)).toBe(true);
    expect(rendering).toEqual({ kind: 'tool', name: 'update_todos', part });
  });

  it('renders an admitted MCP part that names a registered tool as that tool, and a failing one as dynamic', () => {
    const toolMetadata = { tau: { presentation: 'tau-mcp', nativeName: 'update_todos' } };
    const valid = asPart({
      type: 'dynamic-tool',
      toolName: 'mcp__tau__update_todos',
      toolCallId: 'c',
      state: 'output-available',
      preliminary: true,
      toolMetadata,
      ...validTodos,
    });
    expect(admitToolPart(valid).rendering).toEqual({
      kind: 'tool',
      name: 'update_todos',
      part: { ...valid, type: 'tool-update_todos', state: 'input-available' },
    });

    const invalid = asPart({ ...valid, preliminary: false, input: {} });
    const { part, rendering } = admitToolPart(invalid);
    expect(rendering).toEqual({ kind: 'dynamic', part });

    const external = asPart({ type: 'dynamic-tool', toolName: 'Read', toolCallId: 'x', state: 'input-available' });
    expect(admitToolPart(external).rendering).toEqual({ kind: 'dynamic', part: external });
  });

  it('gives no rendering to a part that is not a tool part, or to a tool part without a call id or name', () => {
    expect(admitToolPart(asPart({ type: 'text', text: 'hi' })).rendering).toBeUndefined();
    expect(admitToolPart(asPart({ type: 'dynamic-tool', toolCallId: 'c', state: 'input-available' })).rendering).toBe(
      undefined,
    );
    expect(admitToolPart(asPart({ type: 'tool-grep', state: 'input-available' })).rendering).toBeUndefined();
  });

  it('admits a part it showed again as the same admission, parsing nothing', () => {
    const received = asPart({ type: 'tool-read_file', toolCallId: 'c', state: 'output-available', ...validReadFile });
    const demoted = asPart({ type: 'tool-read_file', toolCallId: 'd', state: 'output-available', input: {} });
    const first = admitToolPart(received);
    const shownDemoted = admitToolPart(demoted).part;
    const parse = vi.spyOn(uiMessageTools.read_file.inputSchema, 'safeParse');
    try {
      expect(admitToolPart(first.part)).toBe(first);
      const again = admitToolPart(shownDemoted);
      expect(again.part).toBe(shownDemoted);
      expect(again.demotion).toBeUndefined();
      expect(again.rendering).toEqual({ kind: 'tool', name: 'read_file', part: shownDemoted });
      expect(parse).not.toHaveBeenCalled();
    } finally {
      parse.mockRestore();
    }
  });

  it('tells a tool part from any other part', () => {
    expect(isToolMessagePart(asPart({ type: 'tool-grep' }))).toBe(true);
    expect(isToolMessagePart(asPart({ type: 'dynamic-tool' }))).toBe(true);
    expect(isToolMessagePart(asPart({ type: 'text', text: '' }))).toBe(false);
    expect(isUnreadableToolPart(asPart({ type: 'tool-grep', state: 'output-error', errorText: 'Not found.' }))).toBe(
      false,
    );
  });
});
