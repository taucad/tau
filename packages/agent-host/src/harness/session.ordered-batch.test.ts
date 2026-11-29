/**
 * One response's tool calls give the results they would give if run one at a time in the order the model wrote them,
 * and two calls overlap exactly when their claims do not conflict.
 *
 * A call states what it touches (`HostToolDefinition.claims`) and whether it may start while its response is still
 * arriving (`startsEarly`). The session admits the calls to one claim queue in the order written. So three edits to
 * one file compose, a read after a write sees it, edits to different files still overlap, and a tool that asks the
 * person or acts outside the project never starts mid-response.
 *
 * Every ordering here is driven by gates the test opens, never by timers: a call records when it starts, waits for
 * its gate, acts, and records when it ends.
 *
 * The same contract through the real chat tool registry is proved in
 * `libs/agent-tools/src/registry/ordered-batch.harness.test.ts`. Tau Brain
 * `research/chat-parallel-tool-calls-blueprint.md`, WP-2 (guards G6, G7, G10).
 */
import { describe, expect, it, vi } from 'vitest';
import { createMemoryEventLog } from '#harness/harness.fixture.js';
import { createAgentSession } from '#harness/session.js';
import type { AgentLogEvent, JsonValue } from '#log/event-types.js';
import type {
  DurableEventLog,
  HostToolClaim,
  HostToolDefinition,
  HostToolResult,
  ModelStreamEvent,
  ModelStreamRequest,
  ModelTransport,
  ToolRegistry,
} from '#waist/ports.js';

type Call = { readonly id: string; readonly name: string; readonly input: JsonValue };

/** A transport that answers its first request with the given calls, then in plain text. */
const scriptedTransport = (calls: readonly Call[]): ModelTransport & { readonly requests: ModelStreamRequest[] } => {
  const requests: ModelStreamRequest[] = [];
  return {
    funding: { type: 'unfunded' },
    requests,
    async *stream(request): AsyncGenerator<ModelStreamEvent> {
      requests.push(request);
      if (requests.length === 1) {
        for (const call of calls) {
          yield { type: 'tool-input', toolCallId: call.id, toolName: call.name, input: call.input };
        }
        yield { type: 'completed', stopReason: 'toolUse' };
        return;
      }
      yield { type: 'text-delta', text: 'Done.' };
      yield { type: 'completed', stopReason: 'stop' };
    },
  };
};

/** A log that calls `onToolUseReply` once, right after the completed tool-calling reply is written. */
const notifyingAtToolUseReply = (log: DurableEventLog, onToolUseReply: () => void): DurableEventLog => {
  let fired = false;
  return new Proxy(log, {
    get(target, property, receiver) {
      if (property === 'append') {
        return async (event: AgentLogEvent) => {
          const outcome = await target.append(event);
          const message =
            event.type === 'message.appended'
              ? event.message
              : event.type === 'message.envelope-replaced'
                ? event.replacement
                : undefined;
          if (!fired && message?.role === 'assistant' && message.metadata?.stopReason === 'toolUse') {
            fired = true;
            onToolUseReply();
          }
          return outcome;
        };
      }
      const value: unknown = Reflect.get(target, property, receiver);
      // oxlint-disable-next-line typescript/no-unsafe-return, typescript/no-unsafe-call, typescript/no-unsafe-member-access -- a transparent proxy binds whatever method the log has
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
};

const model = { id: 'stub', contextWindow: 200_000, providerKind: 'anthropic' } as const;
const anyInput = { type: 'object' } as const;

type Fields = {
  readonly targetFile?: string;
  readonly content?: string;
  readonly oldString?: string;
  readonly newString?: string;
  readonly todos?: JsonValue;
  readonly view?: string;
  readonly slug?: string;
};
// oxlint-disable-next-line @typescript-eslint/consistent-type-assertions -- the scripted calls below are the only inputs.
const fields = (input: JsonValue): Fields => input as Fields;

/* The key space the chat tool registry uses (`libs/agent-tools/src/registry/tool-claims.ts`): files under `fs:`,
 * everything else on a key outside it. */
const project: HostToolClaim = { key: 'fs:', descendantPrefix: 'fs:' };
const fileKey = (input: JsonValue): string => {
  const { targetFile } = fields(input);
  if (targetFile === undefined || targetFile.split('/').includes('..')) {
    throw new Error('not a rooted path');
  }
  return `fs:${targetFile}`;
};
const tool = (name: string, claims: HostToolDefinition['claims'], startsEarly = true): HostToolDefinition => ({
  name,
  description: name,
  inputSchema: anyInput,
  claims,
  startsEarly,
});

const definitions: readonly HostToolDefinition[] = [
  tool('read_file', (input) => [{ key: fileKey(input), shared: true }]),
  tool('create_file', (input) => [{ key: fileKey(input) }]),
  tool('edit_file', (input) => [{ key: fileKey(input) }]),
  tool('delete_file', (input) => [{ key: fileKey(input), descendantPrefix: `${fileKey(input)}/` }]),
  tool('evaluate_model', () => [{ ...project, shared: true }]),
  tool('use_skill', () => [{ ...project, shared: true }]),
  tool('screenshot', () => [
    { ...project, shared: true },
    { key: 'workbench', shared: true },
  ]),
  tool('arrange_workbench', () => [{ key: 'workbench' }]),
  tool('update_todos', () => [{ key: 'todos' }]),
  tool('web_search', () => []),
  /* Person-facing or outside the project: never started while the response is still arriving. */
  tool('export_model', () => [project], false),
  tool('shell', () => [project], false),
  tool('ask_questions', () => [{ key: 'ask' }], false),
  /* A tool that declares nothing, as a third-party host's might. */
  { name: 'legacy_tool', description: 'legacy_tool', inputSchema: anyInput },
];

type Project = {
  readonly files: Map<string, string>;
  todos: JsonValue;
  view: string;
};

/** What one call does to the project once its gate is open. */
const act = (state: Project, toolName: string, input: JsonValue): HostToolResult => {
  const { targetFile = '', content, oldString = '', newString = '', todos, view, slug } = fields(input);
  const ok = (value: JsonValue): HostToolResult => ({ content: value, isError: false });
  const refused = (errorCode: string): HostToolResult => ({ content: { success: false, errorCode }, isError: true });
  switch (toolName) {
    case 'create_file': {
      state.files.set(targetFile, content ?? '');
      return ok({ success: true });
    }
    case 'edit_file': {
      const current = state.files.get(targetFile);
      if (current === undefined) {
        return refused('FILE_NOT_FOUND');
      }
      if (!current.includes(oldString)) {
        return refused('NO_MATCH');
      }
      state.files.set(targetFile, current.replace(oldString, newString));
      return ok({ success: true });
    }
    case 'delete_file': {
      state.files.delete(targetFile);
      return ok({ success: true });
    }
    case 'update_todos': {
      state.todos = todos ?? null;
      return ok({ success: true });
    }
    case 'arrange_workbench': {
      state.view = view ?? '';
      return ok({ success: true });
    }
    case 'screenshot': {
      return ok({ success: true, view: state.view });
    }
    case 'use_skill': {
      const skill = state.files.get(`.agents/skills/${slug}/SKILL.md`);
      return skill === undefined ? refused('SKILL_NOT_FOUND') : ok({ success: true, skill });
    }
    default: {
      return targetFile.split('/').includes('..')
        ? refused('VALIDATION_ERROR')
        : ok({ success: true, read: state.files.get(targetFile) ?? null });
    }
  }
};

/** The results the model is handed on its next request, in the order they are sent. */
const handedBack = (
  transport: ReturnType<typeof scriptedTransport>,
): Array<{ readonly toolCallId: string; readonly content: JsonValue }> =>
  (transport.requests[1]?.messages ?? []).flatMap((message) =>
    message.role === 'tool-output' ? [{ toolCallId: message.toolCallId, content: message.content }] : [],
  );

type Batch = {
  readonly events: string[];
  readonly state: Project;
  /** Open one held call's gate. */
  readonly release: (id: string) => void;
  /** Resolves once every listed call has started and the whole response has been recorded. */
  readonly held: (...ids: readonly string[]) => Promise<void>;
  /** The run's results, in the order the model is handed them. */
  readonly outputs: Promise<Array<{ readonly toolCallId: string; readonly content: JsonValue }>>;
};

/**
 * Start one turn whose first response holds `calls`, over a project that holds `main.ts`.
 *
 * @param calls - The response's tool calls, in the order the model wrote them.
 * @param hold - The calls that wait, after starting, for the test to release them.
 * @param tools - The tools the registry lists.
 * @returns The running batch.
 */
const startBatch = async (
  calls: readonly Call[],
  hold: readonly string[] = [],
  tools: readonly HostToolDefinition[] = definitions,
): Promise<Batch> => {
  const state: Project = { files: new Map([['main.ts', 'const roof = 1;']]), todos: null, view: 'front' };
  const events: string[] = [];
  const gates = new Map(hold.map((id) => [id, Promise.withResolvers<void>()]));
  const registry: ToolRegistry = {
    list: () => tools,
    invoke: async ({ toolName, toolCallId, input }) => {
      events.push(`start ${toolCallId}`);
      try {
        await gates.get(toolCallId)?.promise;
        return act(state, toolName, input);
      } finally {
        events.push(`end ${toolCallId}`);
      }
    },
  };
  const transport = scriptedTransport(calls);
  const session = await createAgentSession({
    chatId: 'chat-1',
    runId: 'run-1',
    leaderEpoch: 'epoch-1',
    systemPrompt: 'system',
    model,
    modelTransport: transport,
    toolRegistry: registry,
    eventLog: notifyingAtToolUseReply(await createMemoryEventLog(), () => {
      events.push('response recorded');
    }),
  });
  const outputs = (async () => {
    try {
      const outcome = await session.prompt({ id: 'user-1', role: 'user', content: 'Change the model and check it.' });
      expect(outcome).toEqual({ outcome: 'completed' });
      return handedBack(transport);
    } finally {
      await session.close();
    }
  })();
  return {
    events,
    state,
    outputs,
    release: (id) => gates.get(id)?.resolve(),
    held: async (...ids) => {
      await vi.waitFor(
        () => {
          expect(events).toEqual(expect.arrayContaining(['response recorded', ...ids.map((id) => `start ${id}`)]));
        },
        { timeout: 2000, interval: 1 },
      );
      /* Let anything that could start, start: pi has the whole batch by now. */
      await new Promise((resolve) => {
        setTimeout(resolve, 10);
      });
    },
  };
};

/** The call events only, without the marker for the end of the response. */
const callEvents = (events: readonly string[]): string[] => events.filter((event) => event !== 'response recorded');

const edit = (id: string, [oldString, newString]: readonly [string, string], targetFile = 'main.ts'): Call => ({
  id,
  name: 'edit_file',
  input: { targetFile, oldString, newString },
});
const read = (id: string, targetFile = 'main.ts'): Call => ({ id, name: 'read_file', input: { targetFile } });
const create = (id: string, targetFile: string, content: string): Call => ({
  id,
  name: 'create_file',
  input: { targetFile, content },
});

describe('calls of one response whose claims conflict', () => {
  it('three edit_file on one file compose in call order', async () => {
    const batch = await startBatch(
      [
        edit('edit-1', ['roof = 1;', 'roof = 1; // pitch']),
        /* Matches only text the first edit wrote. */
        edit('edit-2', ['1; // pitch', '35; // pitch']),
        edit('edit-3', ['roof = 35;', 'roof = 40;']),
      ],
      ['edit-1'],
    );
    await batch.held('edit-1');
    expect(callEvents(batch.events)).toEqual(['start edit-1']);
    batch.release('edit-1');

    expect(await batch.outputs).toEqual([
      { toolCallId: 'edit-1', content: { success: true } },
      { toolCallId: 'edit-2', content: { success: true } },
      { toolCallId: 'edit-3', content: { success: true } },
    ]);
    expect(batch.state.files.get('main.ts')).toBe('const roof = 40; // pitch');
    expect(callEvents(batch.events)).toEqual([
      'start edit-1',
      'end edit-1',
      'start edit-2',
      'end edit-2',
      'start edit-3',
      'end edit-3',
    ]);
  });

  it('edit_file then read_file on one path reads the new bytes', async () => {
    const batch = await startBatch([edit('edit', ['roof = 1;', 'roof = 2;']), read('read')], ['edit']);
    await batch.held('edit');
    expect(callEvents(batch.events)).toEqual(['start edit']);
    batch.release('edit');

    expect(await batch.outputs).toEqual([
      { toolCallId: 'edit', content: { success: true } },
      { toolCallId: 'read', content: { success: true, read: 'const roof = 2;' } },
    ]);
  });

  it.each<{
    name: string;
    calls: readonly Call[];
    second: JsonValue;
    check: (state: Project) => void;
  }>([
    {
      name: 'create then edit applies the edit to the created bytes',
      calls: [create('first', 'part.ts', 'const part = 1;'), edit('second', ['part = 1;', 'part = 2;'], 'part.ts')],
      second: { success: true },
      check: (state: Project) => {
        expect(state.files.get('part.ts')).toBe('const part = 2;');
      },
    },
    {
      name: 'delete then edit refuses with not found',
      calls: [
        { id: 'first', name: 'delete_file', input: { targetFile: 'main.ts' } },
        edit('second', ['roof = 1;', 'roof = 2;']),
      ],
      second: { success: false, errorCode: 'FILE_NOT_FOUND' },
      check: (state: Project) => {
        expect(state.files.has('main.ts')).toBe(false);
      },
    },
    {
      name: 'deleting a directory then creating a file inside it leaves the file',
      calls: [
        { id: 'first', name: 'delete_file', input: { targetFile: 'parts' } },
        create('second', 'parts/bolt.ts', 'bolt'),
      ],
      second: { success: true },
      check: (state: Project) => {
        expect(state.files.get('parts/bolt.ts')).toBe('bolt');
      },
    },
    {
      name: 'two update_todos leave the second list',
      calls: [
        { id: 'first', name: 'update_todos', input: { todos: ['draft'] } },
        { id: 'second', name: 'update_todos', input: { todos: ['draft', 'check'] } },
      ],
      second: { success: true },
      check: (state: Project) => {
        expect(state.todos).toEqual(['draft', 'check']);
      },
    },
    {
      name: 'arrange_workbench then screenshot of that view captures the new view',
      calls: [
        { id: 'first', name: 'arrange_workbench', input: { view: 'section' } },
        { id: 'second', name: 'screenshot', input: { targetFile: 'main.ts' } },
      ],
      second: { success: true, view: 'section' },
      check: () => undefined,
    },
    {
      name: 'a skill file written then use_skill resolves it',
      calls: [
        create('first', '.agents/skills/thread/SKILL.md', '# Threads'),
        { id: 'second', name: 'use_skill', input: { slug: 'thread' } },
      ],
      second: { success: true, skill: '# Threads' },
      check: () => undefined,
    },
    {
      name: 'a write then evaluate_model reads the new bytes',
      calls: [
        create('first', 'main.ts', 'v2'),
        { id: 'second', name: 'evaluate_model', input: { targetFile: 'main.ts' } },
      ],
      second: { success: true, read: 'v2' },
      check: () => undefined,
    },
  ])('$name', async ({ calls, second, check }) => {
    const batch = await startBatch(calls, ['first']);
    await batch.held('first');
    /* The second call waits for the first, however long the first takes. */
    expect(callEvents(batch.events)).toEqual(['start first']);
    batch.release('first');

    const outputs = await batch.outputs;
    expect(outputs.map((output) => output.toolCallId)).toEqual(['first', 'second']);
    expect(outputs[1]?.content).toEqual(second);
    check(batch.state);
    expect(callEvents(batch.events)).toEqual(['start first', 'end first', 'start second', 'end second']);
  });

  it('a later reader does not overtake a writer that is still waiting', async () => {
    const batch = await startBatch(
      [read('read-1'), edit('edit', ['roof = 1;', 'roof = 2;']), read('read-2')],
      ['read-1'],
    );
    await batch.held('read-1');
    expect(callEvents(batch.events)).toEqual(['start read-1']);
    batch.release('read-1');

    const outputs = await batch.outputs;
    expect(outputs[0]?.content).toEqual({ success: true, read: 'const roof = 1;' });
    expect(outputs[2]?.content).toEqual({ success: true, read: 'const roof = 2;' });
  });
});

describe('calls of one response whose claims do not conflict', () => {
  it('two edits to different files overlap', async () => {
    const batch = await startBatch(
      [
        create('seed', 'part.ts', 'const part = 1;'),
        edit('edit-main', ['roof = 1;', 'roof = 2;']),
        edit('edit-part', ['part = 1;', 'part = 2;'], 'part.ts'),
      ],
      ['edit-main', 'edit-part'],
    );
    /* Both are running at once: neither is released until both have started. */
    await batch.held('edit-main', 'edit-part');
    batch.release('edit-part');
    batch.release('edit-main');

    const outputs = await batch.outputs;
    expect(outputs.map((output) => output.toolCallId)).toEqual(['seed', 'edit-main', 'edit-part']);
    expect(batch.state.files.get('main.ts')).toBe('const roof = 2;');
    expect(batch.state.files.get('part.ts')).toBe('const part = 2;');
  });

  it('reads of one file, a verdict and a capture overlap, and a call with no claim overlaps a write', async () => {
    const calls: Call[] = [
      read('read-1'),
      read('read-2'),
      { id: 'evaluate', name: 'evaluate_model', input: { targetFile: 'main.ts' } },
      { id: 'capture', name: 'screenshot', input: { targetFile: 'main.ts' } },
      { id: 'todos', name: 'update_todos', input: { todos: [] } },
      { id: 'search', name: 'web_search', input: {} },
    ];
    const ids = calls.map((call) => call.id);
    const batch = await startBatch(calls, ids);
    await batch.held(...ids);
    for (const id of ids.toReversed()) {
      batch.release(id);
    }

    const outputs = await batch.outputs;
    expect(outputs.map((output) => output.toolCallId)).toEqual(ids);
  });

  it('starts every such call while the response is still arriving', async () => {
    const batch = await startBatch([read('read-1'), read('read-2')]);

    const outputs = await batch.outputs;
    expect(batch.events.indexOf('start read-1')).toBeLessThan(batch.events.indexOf('response recorded'));
    expect(batch.events.indexOf('start read-2')).toBeLessThan(batch.events.indexOf('response recorded'));
    expect(outputs.map((output) => output.toolCallId)).toEqual(['read-1', 'read-2']);
  });
});

describe('a call that may not start while its response is arriving', () => {
  it.each(['ask_questions', 'shell', 'export_model', 'legacy_tool'])(
    '%s does not start before the message ends',
    async (name) => {
      const batch = await startBatch([{ id: 'call', name, input: { targetFile: 'main.ts' } }]);

      await batch.outputs;
      expect(batch.events).toEqual(['response recorded', 'start call', 'end call']);
    },
  );

  it.each(['export_model', 'shell'])(
    'a write placed after %s waits for the message to end, and then for its claims',
    async (name) => {
      const batch = await startBatch(
        [{ id: 'held', name, input: { targetFile: 'main.ts' } }, create('write', 'main.ts', 'v2')],
        ['held'],
      );
      await batch.held('held');
      /* Nothing started while the response was arriving, and the write waits for the call it follows. */
      expect(batch.events).toEqual(['response recorded', 'start held']);
      batch.release('held');

      const outputs = await batch.outputs;
      /* The call answered for the bytes that were there when the model placed it, and the write still landed. */
      expect(outputs[0]).toMatchObject({ toolCallId: 'held', content: { read: 'const roof = 1;' } });
      expect(outputs.map((output) => output.toolCallId)).toEqual(['held', 'write']);
      expect(batch.state.files.get('main.ts')).toBe('v2');
      expect(batch.events).toEqual(['response recorded', 'start held', 'end held', 'start write', 'end write']);
    },
  );

  it('a call that does not conflict with it still waits for the message to end, then overlaps it', async () => {
    const batch = await startBatch([{ id: 'ask', name: 'ask_questions', input: {} }, read('read')], ['ask', 'read']);
    await batch.held('ask', 'read');
    expect(batch.events).toEqual(['response recorded', 'start ask', 'start read']);
    batch.release('read');
    batch.release('ask');

    const outputs = await batch.outputs;
    expect(outputs.map((output) => output.toolCallId)).toEqual(['ask', 'read']);
  });

  it('a call written before it still starts early', async () => {
    const batch = await startBatch([
      read('read'),
      { id: 'export', name: 'export_model', input: { targetFile: 'main.ts' } },
      create('write', 'main.ts', 'v2'),
    ]);

    await batch.outputs;
    /* The read ran while the response was still arriving; the write after the export waited for its turn. */
    expect(batch.events.indexOf('end read')).toBeLessThan(batch.events.indexOf('response recorded'));
    expect(batch.events.indexOf('start export')).toBeGreaterThan(batch.events.indexOf('response recorded'));
    expect(batch.events.indexOf('start write')).toBeGreaterThan(batch.events.indexOf('end export'));
  });
});

describe('a call whose claims cannot be known', () => {
  it('a call with an invalid path runs alone and in order, and fails in its handler as before', async () => {
    const batch = await startBatch(
      [read('read-1'), read('escaping', '../outside.ts'), { id: 'todos', name: 'update_todos', input: { todos: [] } }],
      ['read-1'],
    );
    await batch.held('read-1');
    /* Not even a call on a key of its own overlaps it. */
    expect(callEvents(batch.events)).toEqual(['start read-1']);
    batch.release('read-1');

    const outputs = await batch.outputs;
    expect(outputs[1]?.content).toEqual({ success: false, errorCode: 'VALIDATION_ERROR' });
    expect(callEvents(batch.events)).toEqual([
      'start read-1',
      'end read-1',
      'start escaping',
      'end escaping',
      'start todos',
      'end todos',
    ]);
  });

  it('a call of a tool that declares nothing runs alone and in order', async () => {
    const batch = await startBatch(
      [read('read-1'), { id: 'legacy', name: 'legacy_tool', input: {} }, read('read-2')],
      ['read-1', 'legacy'],
    );
    await batch.held('read-1');
    expect(batch.events).toEqual(['start read-1', 'response recorded']);
    batch.release('read-1');
    await batch.held('legacy');
    expect(callEvents(batch.events)).toEqual(['start read-1', 'end read-1', 'start legacy']);
    batch.release('legacy');

    const outputs = await batch.outputs;
    expect(outputs.map((output) => output.toolCallId)).toEqual(['read-1', 'legacy', 'read-2']);
    expect(callEvents(batch.events).slice(3)).toEqual(['end legacy', 'start read-2', 'end read-2']);
  });
});

/* G7. Random responses over one scripted tool with random claims. The seed chooses the calls and the order their
 * gates open in. Three things must hold for every seed: the calls running at any moment are exactly those whose
 * earlier conflicting calls have all settled (so conflicting calls never overlap, and calls that may overlap do);
 * every result equals a serial run in call order; and the results are handed back in call order. */
describe('any response, any completion order', () => {
  const keys = ['a', 'b', 'd/x', 'd/y'];
  const subtree: HostToolClaim = { key: 'd', descendantPrefix: 'd/' };
  type OpInput = { readonly claims: readonly HostToolClaim[] };
  // oxlint-disable-next-line @typescript-eslint/consistent-type-assertions -- the generator below is the only source of inputs.
  const opInput = (input: JsonValue): OpInput => input as unknown as OpInput;
  const covers = (claim: HostToolClaim, key: string): boolean =>
    claim.key === key || (claim.descendantPrefix !== undefined && key.startsWith(claim.descendantPrefix));
  const conflict = (left: readonly HostToolClaim[], right: readonly HostToolClaim[]): boolean =>
    left.some((one) =>
      right.some(
        (other) => (one.shared !== true || other.shared !== true) && (covers(one, other.key) || covers(other, one.key)),
      ),
    );
  const readOf = (state: ReadonlyMap<string, string>, claims: readonly HostToolClaim[]): Record<string, string> =>
    Object.fromEntries(
      keys.filter((key) => claims.some((claim) => covers(claim, key))).map((key) => [key, state.get(key) ?? '']),
    );
  /* Not commutative: a write appends the call's id to what the call read when it started. */
  const writeOf = (
    state: Map<string, string>,
    input: { readonly id: string; readonly claims: readonly HostToolClaim[]; readonly seen: Record<string, string> },
  ): void => {
    for (const key of keys) {
      if (input.claims.some((claim) => claim.shared !== true && covers(claim, key))) {
        state.set(key, `${input.seen[key] ?? ''}${input.id}`);
      }
    }
  };
  const opTools: readonly HostToolDefinition[] = [
    tool('op_early', (input) => opInput(input).claims, true),
    tool('op_late', (input) => opInput(input).claims, false),
  ];

  /* Park-Miller: a small seeded generator, so a failing seed replays exactly. */
  const random = (seed: number): (() => number) => {
    let state = seed;
    const step = (): number => {
      state = (state * 48_271) % 2_147_483_647;
      return state / 2_147_483_647;
    };
    /* A small seed's first values are small; discard them. */
    step();
    step();
    return step;
  };

  it.each(Array.from({ length: 40 }, (_, seed) => seed + 1))('seed %i', async (seed) => {
    const next = random(seed);
    const pick = (bound: number): number => Math.floor(next() * bound);
    const calls = Array.from({ length: 2 + pick(5) }, (_, index) => {
      const claims: HostToolClaim[] = Array.from({ length: pick(3) }, () => {
        const base = pick(5) === 0 ? subtree : { key: keys[pick(keys.length)]! };
        return pick(2) === 0 ? { ...base, shared: true } : base;
      });
      /* Most tools may start early; one in five may not, which also holds back every call written after it. */
      return { id: `c${index}`, name: pick(5) === 0 ? 'op_late' : 'op_early', claims };
    });

    /* The oracle: the same calls, one at a time, in the order written. */
    const serial = new Map<string, string>();
    const expected = calls.map(({ id, claims }) => {
      const seen = readOf(serial, claims);
      writeOf(serial, { id, claims, seen });
      return { toolCallId: id, content: seen };
    });

    const state = new Map<string, string>();
    const started: string[] = [];
    const settled = new Set<string>();
    const gates = new Map(calls.map(({ id }) => [id, Promise.withResolvers<void>()]));
    const registry: ToolRegistry = {
      list: () => opTools,
      invoke: async ({ toolCallId, input }) => {
        const { claims } = opInput(input);
        const seen = readOf(state, claims);
        started.push(toolCallId);
        await gates.get(toolCallId)?.promise;
        writeOf(state, { id: toolCallId, claims, seen });
        return { content: seen, isError: false };
      },
    };
    const transport = scriptedTransport(
      // oxlint-disable-next-line @typescript-eslint/consistent-type-assertions -- claims are plain JSON.
      calls.map(({ id, name, claims }) => ({ id, name, input: { claims } as unknown as JsonValue })),
    );
    const session = await createAgentSession({
      chatId: 'chat-1',
      runId: 'run-1',
      leaderEpoch: 'epoch-1',
      systemPrompt: 'system',
      model,
      modelTransport: transport,
      toolRegistry: registry,
      eventLog: await createMemoryEventLog(),
    });
    try {
      const prompt = session.prompt({ id: 'user-1', role: 'user', content: 'Go.' });
      while (settled.size < calls.length) {
        /* Exactly the calls every earlier conflicting call of which has settled. */
        const eligible = calls
          .filter(
            (call, index) =>
              !settled.has(call.id) &&
              calls
                .slice(0, index)
                .every((earlier) => settled.has(earlier.id) || !conflict(earlier.claims, call.claims)),
          )
          .map((call) => call.id);
        // oxlint-disable-next-line no-await-in-loop -- the driver opens one gate at a time by design.
        await vi.waitFor(
          () => {
            expect(started.filter((id) => !settled.has(id)).toSorted()).toEqual(eligible.toSorted());
          },
          { timeout: 2000, interval: 1 },
        );
        const released = eligible[pick(eligible.length)]!;
        settled.add(released);
        gates.get(released)?.resolve();
      }
      expect(await prompt).toEqual({ outcome: 'completed' });
      expect(handedBack(transport)).toEqual(expected);
      expect(Object.fromEntries(state)).toEqual(Object.fromEntries(serial));
    } finally {
      await session.close();
    }
  });
});
