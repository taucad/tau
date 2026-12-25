/* eslint-disable @typescript-eslint/naming-convention -- the adapters' own `rawOutput` and `_meta` keys keep their wire names. */
/**
 * The ACP → durable-log projection, driven by notifications captured from the
 * two shipping adapters.
 *
 * The projection is the only place ACP's vocabulary is translated, so these
 * cases pin the facts a client cannot recover later: the emitter's programmatic
 * tool name (which neither adapter puts in ACP's own `name` field), its
 * `_meta`, a call that arrives already finished, a refinement that only ever
 * appears at `in_progress`, and reasoning.
 */

import { testMessageId, testToolCallId } from '#wire-ids.fixture.js';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it, vi } from 'vitest';

import type { SessionUpdate } from '@agentclientprotocol/sdk';
import type { ExternalAgentLogEvent } from '@taucad/agent-host/launcher';
import { providerMessageSchema, reduceEventLog } from '@taucad/agent-host';
import type { AgentLogEvent, ProviderMessage } from '@taucad/agent-host';

import { openAcpSession } from '#acp/acp-session.js';
import { chooseOption, createTurnProjection, promptUsageOf } from '#acp/session.js';
import type { AcpPromptTurn } from '#acp/session.js';
import type { AcpAdapter } from '#acp/registry.js';
import { acpSessionIdSchema, interruptIdSchema, storedRunIdSchema } from '@taucad/agent-host/wire';
import { admitToolPart } from '@taucad/chat/schemas/tool-part-admission';
import type { MyMessagePart } from '@taucad/chat';
import { acpRequestIdSchema } from '#host-ids.js';

type MessageOf<Role extends ProviderMessage['role']> = Extract<ProviderMessage, { role: Role }>;

const stubTurn = (appended: ExternalAgentLogEvent[] = []): AcpPromptTurn => ({
  append: async (events) => {
    appended.push(...events);
  },
  approve: async () => ({ interruptId: interruptIdSchema.parse('unused'), outcome: 'cancelled' }),
  publishLive: async () => undefined,
  signal: new AbortController().signal,
});

it.each(['grok', 'codex', 'claude'])('should project every additional Tau MCP capability for %s', async (agentId) => {
  const cases = [
    ['get_parameters', { targetFile: 'main.py' }, { status: 'unresolved', diagnostics: [] }],
    [
      'apply_parameter_operation',
      { action: 'cancel', targetFile: 'main.py', requestId: 'request-1' },
      { outcome: { status: 'cancelled-before-apply', requestId: 'request-1' } },
    ],
    ['list_machines', {}, 'No machines bound.'],
    ['get_machine', { machineId: 'fixture' }, 'Fixture simulator: idle.'],
    [
      'machine_action',
      { machineId: 'fixture', componentId: 'switch', action: 'switch.set' },
      { status: 'refused', message: 'Fixture only; no physical action.' },
    ],
    ['stop_machine', { machineId: 'fixture' }, { status: 'done', message: 'Fixture stopped.' }],
    ['get_print_profiles', { machineId: 'fixture' }, { engine: 'reference' }],
    [
      'request_job',
      { targetFile: 'main.py' },
      {
        job: { jobId: 'fixture-job', machineId: 'fixture', state: 'denied', program: { name: 'fixture' } },
        approval: 'denied',
        simulated: true,
      },
    ],
    ['check_job', { targetFile: 'main.py' }, { status: 'blocked', message: 'Fixture only.', simulated: true }],
  ] as const;
  for (const [name, input, output] of cases) {
    const carrier = typeof output === 'string' ? { value: output } : output;
    // oxlint-disable-next-line no-await-in-loop -- Exercise each call's independent projection lifecycle.
    const messages = await project(
      [
        {
          sessionUpdate: 'tool_call',
          toolCallId: name,
          title: `tau__${name}`,
          rawInput:
            agentId === 'grok'
              ? { tool_name: `tau__${name}`, tool_input: input }
              : agentId === 'claude'
                ? input
                : { server: 'tau', tool: name, arguments: input },
          _meta:
            agentId === 'grok'
              ? { 'x.ai/tool': { name: 'use_tool', namespace: 'grok_build' } }
              : agentId === 'claude'
                ? { claudeCode: { toolName: `mcp__tau__${name}` } }
                : { is_mcp_tool_call: true },
        },
        {
          sessionUpdate: 'tool_call_update',
          toolCallId: name,
          status: 'completed',
          rawOutput:
            agentId === 'grok'
              ? { type: 'MCP', tool_name: name, server_name: 'tau', output: { OkayOutput: JSON.stringify(carrier) } }
              : agentId === 'claude'
                ? JSON.stringify(carrier)
                : { result: { structuredContent: carrier, content: [] } },
        },
      ],
      agentId,
      undefined,
      'tau',
    );
    expect(messages[0]).toMatchObject({
      role: 'tool-input',
      toolName: name,
      content: input,
      call: { nativeName: name },
      metadata: { tauInternal: { presentation: 'tau-mcp' } },
    });
    expect(messages[1]).toMatchObject({
      role: 'tool-output',
      toolName: name,
      call: { nativeName: name },
      content: output,
      isError: false,
    });
  }
});

it('should name a streamed Claude MCP call as Tau’s tool before its arguments arrive', async () => {
  /* Captured from claude-agent-acp 0.70.0 (W7 live run): the call is announced
   * with `{}`, refined with its arguments, and its result is the
   * `structuredContent` JSON Claude Code hands its model. */
  const meta = { claudeCode: { toolName: 'mcp__tau__evaluate_model' } };
  const messages = await project(
    [
      {
        sessionUpdate: 'tool_call',
        toolCallId: testToolCallId('claude-mcp'),
        title: 'mcp__tau__evaluate_model',
        rawInput: {},
        _meta: meta,
      },
      {
        sessionUpdate: 'tool_call_update',
        toolCallId: testToolCallId('claude-mcp'),
        status: 'pending',
        rawInput: { targetFile: 'main.py' },
        _meta: meta,
      },
      {
        sessionUpdate: 'tool_call_update',
        toolCallId: testToolCallId('claude-mcp'),
        status: 'completed',
        rawOutput: JSON.stringify({ status: 'ready' }),
        _meta: meta,
      },
    ],
    'claude',
    undefined,
    'tau',
  );

  expect(messages[0]).toMatchObject({
    role: 'tool-input',
    toolName: 'evaluate_model',
    content: { targetFile: 'main.py' },
    metadata: { tauInternal: { presentation: 'tau-mcp' } },
  });
  expect(messages[1]).toMatchObject({ role: 'tool-output', toolName: 'evaluate_model', isError: false });
});

/*
 * Claude announces a Tau MCP call with `{}`, streams its top-level fields, refines it with the whole input and an empty
 * `content`, then settles it (claude-agent-acp 0.70.0, `toolCallNotification` and `streamedInputRefinement`). Every
 * row the chat reads must be the tool's own part valid for its state: a placeholder or partial input that fails the
 * native schema is a row still streaming its input, never `input-available` (`chat.tool_part_unreadable`, reason
 * `input`, outcome `generic`, on staging 0.6.0-staging.2438).
 */
describe('a streamed Claude Tau MCP call', () => {
  const streamed = [
    ['screenshot', { angles: ['isometric', 'top'] }, { targetFile: 'lib/bracket.ts', angles: ['isometric', 'top'] }],
    ['evaluate_model', { includeCapabilities: true }, { includeCapabilities: true, targetFile: 'main.ts' }],
    ['arrange_workbench', { basedOn: 'missing' }, { basedOn: 'missing', lanes: { chat: true } }],
  ] as const;

  /** The row as the chat shows it: input still streaming when the row says so, else the input it carries. */
  const shownRow = (row: MessageOf<'tool-input'>): MyMessagePart => {
    const streaming = row.metadata?.tauInternal?.['inputStreaming'] === true;
    // oxlint-disable-next-line typescript/consistent-type-assertions -- a dynamic part as the chat builds it.
    return {
      type: 'dynamic-tool',
      toolName: row.toolName,
      toolCallId: row.toolCallId,
      state: streaming ? 'input-streaming' : 'input-available',
      input: streaming ? undefined : row.content,
      toolMetadata: { tau: { presentation: 'tau-mcp', nativeName: row.toolName } },
    } as MyMessagePart;
  };

  const inputRows = (events: readonly ExternalAgentLogEvent[]): Array<MessageOf<'tool-input'>> =>
    events.flatMap((event) => {
      const message =
        event.type === 'message.appended'
          ? event.message
          : event.type === 'message.envelope-replaced'
            ? event.replacement
            : undefined;
      return message?.role === 'tool-input' ? [message] : [];
    });

  it.each(streamed)('should show %s natively at every step', async (name, partial, input) => {
    const meta = { claudeCode: { toolName: `mcp__tau__${name}` } };
    const toolCallId = testToolCallId(`claude-${name}`);
    const { appended, live } = await projectEvents(
      [
        {
          sessionUpdate: 'tool_call',
          toolCallId,
          title: `mcp__tau__${name}`,
          kind: 'other',
          status: 'pending',
          rawInput: {},
          content: [],
          _meta: meta,
        },
        {
          sessionUpdate: 'tool_call_update',
          toolCallId,
          title: `mcp__tau__${name}`,
          kind: 'other',
          rawInput: partial,
          _meta: meta,
        },
        {
          sessionUpdate: 'tool_call_update',
          toolCallId,
          title: `mcp__tau__${name}`,
          kind: 'other',
          rawInput: input,
          content: [],
          _meta: meta,
        },
        {
          sessionUpdate: 'tool_call_update',
          toolCallId,
          status: 'completed',
          rawOutput: JSON.stringify({ status: 'ready' }),
          _meta: meta,
        },
      ] as SessionUpdate[],
      'claude',
      undefined,
      'tau',
    );

    const rows = inputRows(appended);
    expect(rows.length).toBeGreaterThan(2);
    for (const row of rows) {
      expect(row.toolName).toBe(name);
      expect(admitToolPart(shownRow(row))).toMatchObject({ demotion: undefined, rendering: { kind: 'tool', name } });
    }
    expect(rows.at(-1)).toMatchObject({ content: input, metadata: { tauInternal: { presentation: 'tau-mcp' } } });
    expect(rows.at(-1)?.metadata?.tauInternal).not.toHaveProperty('inputStreaming');
    /* Only the refinement that brought the whole input reports its (empty) content as progress. */
    expect(live.filter((event) => event['type'] === 'tool-output-update')).toHaveLength(1);
  });

  it('should settle a refused call with the arguments the agent sent', async () => {
    const meta = { claudeCode: { toolName: 'mcp__tau__screenshot' } };
    const toolCallId = testToolCallId('claude-alias');
    const { appended } = await projectEvents(
      [
        {
          sessionUpdate: 'tool_call',
          toolCallId,
          title: 'mcp__tau__screenshot',
          rawInput: {},
          content: [],
          _meta: meta,
        },
        {
          sessionUpdate: 'tool_call_update',
          toolCallId,
          rawInput: { targetFile: './main.ts' },
          content: [],
          _meta: meta,
        },
        {
          sessionUpdate: 'tool_call_update',
          toolCallId,
          status: 'failed',
          rawOutput: [{ type: 'text', text: 'TOOL_INPUT_VALIDATION_FAILED: targetFile must be canonical.' }],
          _meta: meta,
        },
      ] as SessionUpdate[],
      'claude',
      undefined,
      'tau',
    );

    const rows = inputRows(appended);
    expect(rows.slice(0, -1).every((row) => row.metadata?.tauInternal?.['inputStreaming'] === true)).toBe(true);
    expect(rows.at(-1)).toMatchObject({ content: { targetFile: './main.ts' } });
    expect(rows.at(-1)?.metadata?.tauInternal).not.toHaveProperty('inputStreaming');
  });
});

it('should keep a Claude MCP failure’s Tau error code', async () => {
  const meta = { claudeCode: { toolName: 'mcp__tau__evaluate_model' } };
  const messages = await project(
    [
      {
        sessionUpdate: 'tool_call',
        toolCallId: testToolCallId('claude-mcp-failed'),
        title: 'mcp__tau__evaluate_model',
        rawInput: { targetFile: 'main.py' },
        _meta: meta,
      },
      {
        sessionUpdate: 'tool_call_update',
        toolCallId: testToolCallId('claude-mcp-failed'),
        status: 'failed',
        rawOutput: [{ type: 'text', text: 'TOOL_NOT_ALLOWED: evaluate_model is not allowed in this run.' }],
        _meta: meta,
      },
    ],
    'claude',
    undefined,
    'tau',
  );

  expect(messages[1]).toMatchObject({
    role: 'tool-output',
    toolName: 'evaluate_model',
    content: { errorCode: 'TOOL_NOT_ALLOWED', message: 'evaluate_model is not allowed in this run.' },
    isError: true,
  });
});

it('should read a Claude screenshot’s structured result after its resource-link text', async () => {
  /* Shaped as claude-agent-acp 0.70.0 forwards Tau's HTTP screenshot result:
   * Claude Code turns each resource_link into a `[Resource link: …]` text block
   * and appends `structuredContent` as JSON in the final text block. */
  const sha256 = 'b'.repeat(64);
  const image = {
    view: 'isometric',
    path: `attachments/${sha256}.webp`,
    absolutePath: `/tmp/tau-capture/${sha256}.webp`,
    mimeType: 'image/webp',
    byteLength: 3,
    sha256,
  };
  const rawOutput = [
    { type: 'text', text: `[Resource link: isometric screenshot] file://${image.absolutePath}` },
    { type: 'text', text: JSON.stringify({ images: [image] }) },
  ];
  const meta = { claudeCode: { toolName: 'mcp__tau__screenshot' } };
  const messages = await project(
    [
      {
        sessionUpdate: 'tool_call',
        toolCallId: testToolCallId('claude-capture'),
        title: 'mcp__tau__screenshot',
        rawInput: { targetFile: 'main.ts', angles: ['isometric'] },
        _meta: meta,
      },
      {
        sessionUpdate: 'tool_call_update',
        toolCallId: testToolCallId('claude-capture'),
        status: 'completed',
        rawOutput,
        content: rawOutput.map((block) => ({ type: 'content', content: block })),
        _meta: meta,
      },
    ] as SessionUpdate[],
    'claude',
    undefined,
    'tau',
  );

  expect(messages[1]).toMatchObject({
    role: 'tool-output',
    toolName: 'screenshot',
    content: { images: [image] },
    isError: false,
  });
});

it('should leave a Claude tool from another MCP server as Claude named it', async () => {
  const messages = await project(
    [
      {
        sessionUpdate: 'tool_call',
        toolCallId: testToolCallId('claude-other'),
        title: 'mcp__other__evaluate_model',
        rawInput: { targetFile: 'main.py' },
        _meta: { claudeCode: { toolName: 'mcp__other__evaluate_model' } },
      },
    ],
    'claude',
    undefined,
    'tau',
  );

  expect(messages[0]).toMatchObject({ role: 'tool-input', toolName: 'mcp__other__evaluate_model' });
});

it('should normalize a qualified Grok MCP call and its JSON output', async () => {
  const output = { status: 'ready' };
  const messages = await project(
    [
      {
        sessionUpdate: 'tool_call',
        toolCallId: testToolCallId('grok-mcp'),
        title: 'use_tool',
        rawInput: { tool_name: 'tau__evaluate_model', tool_input: { targetFile: 'main.py' } },
        _meta: { 'x.ai/tool': { version: 1, name: 'use_tool', namespace: 'grok_build' } },
      },
      {
        sessionUpdate: 'tool_call_update',
        toolCallId: testToolCallId('grok-mcp'),
        title: 'tau__evaluate_model',
        status: 'completed',
        rawOutput: {
          type: 'MCP',
          tool_name: 'evaluate_model',
          server_name: 'tau',
          output: { OkayOutput: JSON.stringify(output) },
        },
      },
    ],
    'grok',
    undefined,
    'tau',
  );
  expect(messages[0]).toMatchObject({
    role: 'tool-input',
    toolName: 'evaluate_model',
    content: { targetFile: 'main.py' },
    metadata: { tauInternal: { presentation: 'tau-mcp' } },
  });
  expect(messages[1]).toMatchObject({
    role: 'tool-output',
    toolName: 'evaluate_model',
    content: output,
    isError: false,
  });
});

it.each([false, true])('should validate Grok GeoSpec summary and JSON blocks (invalid=%s)', async (invalid) => {
  const output = { failures: [], passes: [], passed: 0, total: invalid ? 'invalid' : 0 };
  const messages = await project(
    [
      {
        sessionUpdate: 'tool_call',
        toolCallId: testToolCallId('geospec'),
        title: 'use_tool',
        rawInput: { tool_name: 'tau__test_model', tool_input: { files: ['main.geospec.ts'] } },
        _meta: { 'x.ai/tool': { name: 'use_tool', namespace: 'grok_build' } },
      },
      {
        sessionUpdate: 'tool_call_update',
        toolCallId: testToolCallId('geospec'),
        status: 'completed',
        rawOutput: {
          type: 'MCP',
          tool_name: 'test_model',
          server_name: 'tau',
          output: { OkayOutput: `GeoSpec not-run: 0 passed, 0 failed of 0.\n${JSON.stringify(output)}` },
        },
      },
    ],
    'grok',
    undefined,
    'tau',
  );
  expect(messages[1]).toMatchObject({
    role: 'tool-output',
    toolName: 'test_model',
    isError: invalid,
    content: invalid ? { errorCode: 'MCP_RESULT_INVALID' } : output,
  });
});

it.each([false, true])('should validate a Grok screenshot with flattened text blocks (invalid=%s)', async (invalid) => {
  const image = {
    view: 'front',
    path: `attachments/${'0'.repeat(64)}.png`,
    absolutePath: '/tmp/capture.png',
    mimeType: 'image/png',
    byteLength: 70,
    sha256: '0'.repeat(64),
  };
  const output = { images: invalid ? [{ view: 'front' }] : [image] };
  const messages = await project(
    [
      {
        sessionUpdate: 'tool_call',
        toolCallId: testToolCallId('capture'),
        title: 'use_tool',
        rawInput: { tool_name: 'tau__screenshot', tool_input: { targetFile: 'main.py' } },
        _meta: { 'x.ai/tool': { name: 'use_tool', namespace: 'grok_build' } },
      },
      {
        sessionUpdate: 'tool_call_update',
        toolCallId: testToolCallId('capture'),
        status: 'completed',
        rawOutput: {
          type: 'MCP',
          tool_name: 'screenshot',
          server_name: 'tau',
          output: {
            OkayOutput: `Captured 1 CAD view. Open each local image with your image-viewing tool:\nfront: /tmp/capture.png\n${JSON.stringify(output)}`,
          },
        },
      },
    ],
    'grok',
    undefined,
    'tau',
  );
  expect(messages[1]).toMatchObject({
    role: 'tool-output',
    toolName: 'screenshot',
    isError: invalid,
    content: invalid ? { errorCode: 'MCP_RESULT_INVALID' } : output,
  });
});

it('should prefer standard usage and ignore malformed or foreign Grok metadata', () => {
  const usage = { inputTokens: 10, outputTokens: 2, totalTokens: 12 };
  const response = { stopReason: 'end_turn', _meta: { usage } } as const;
  expect(promptUsageOf({ ...response, usage }, 'grok', usage)).toEqual(usage);
  expect(promptUsageOf(response, 'codex', undefined)).toBeUndefined();
  expect(
    promptUsageOf({ ...response, _meta: { usage: { ...usage, inputTokens: -1 } } }, 'grok', undefined),
  ).toBeUndefined();
  expect(promptUsageOf({ ...response, _meta: { usage: { totalTokens: 12 } } }, 'grok', undefined)).toBeUndefined();
});

it.each(['foreign-server', 'foreign-tool', 'invalid-json', 'invalid-schema', 'missing-output'])(
  'should refuse a Grok MCP %s result',
  async (variant) => {
    const messages = await project(
      [
        {
          sessionUpdate: 'tool_call',
          toolCallId: testToolCallId('grok-mcp'),
          title: 'use_tool',
          rawInput: { tool_name: 'tau__evaluate_model', tool_input: { targetFile: 'main.py' } },
          _meta: { 'x.ai/tool': { version: 1, name: 'use_tool', namespace: 'grok_build' } },
        },
        {
          sessionUpdate: 'tool_call_update',
          toolCallId: testToolCallId('grok-mcp'),
          status: 'completed',
          rawOutput: {
            type: 'MCP',
            tool_name: variant === 'foreign-tool' ? 'screenshot' : 'evaluate_model',
            server_name: variant === 'foreign-server' ? 'foreign' : 'tau',
            output:
              variant === 'missing-output'
                ? {}
                : {
                    OkayOutput:
                      variant === 'invalid-json'
                        ? '{broken'
                        : JSON.stringify(variant === 'invalid-schema' ? { unrelated: true } : { status: 'ready' }),
                  },
          },
        },
      ],
      'grok',
      undefined,
      'tau',
    );
    expect(messages[1]).toMatchObject({ role: 'tool-output', toolName: 'evaluate_model', isError: true });
  },
);

it.each(['foreign-server', 'unattested', 'foreign-agent'])(
  'should keep a %s Grok-shaped MCP call generic',
  async (variant) => {
    const messages = await project(
      [
        {
          sessionUpdate: 'tool_call',
          toolCallId: testToolCallId('grok-mcp'),
          title: 'use_tool',
          status: 'completed',
          rawInput: {
            tool_name: `${variant === 'foreign-server' ? 'foreign' : 'tau'}__evaluate_model`,
            tool_input: { targetFile: 'main.py' },
          },
          _meta:
            variant === 'unattested' ? {} : { 'x.ai/tool': { version: 1, name: 'use_tool', namespace: 'grok_build' } },
          rawOutput: {
            type: 'MCP',
            tool_name: 'evaluate_model',
            server_name: 'tau',
            output: { OkayOutput: '{"status":"ready"}' },
          },
        },
      ],
      variant === 'foreign-agent' ? 'codex' : 'grok',
      undefined,
      'tau',
    );
    expect(messages[0]).toMatchObject({ toolName: 'use_tool' });
    expect(messages[0]?.metadata?.tauInternal).not.toHaveProperty('presentation');
  },
);

it('should finalize named text exactly once after its durable append fails', async () => {
  const appended: ExternalAgentLogEvent[] = [];
  let failures = 0;
  const projection = createTurnProjection({
    agentId: 'codex',
    createId: randomUUID,
    turn: {
      ...stubTurn(appended),
      append: async (events) => {
        if (
          failures < 2 &&
          events.some((event) => event.type === 'message.appended' && event.message.metadata?.usage)
        ) {
          failures++;
          throw new Error('transient text append');
        }
        appended.push(...events);
      },
    },
  });
  projection.update({
    sessionUpdate: 'agent_message_chunk',
    messageId: 'stable',
    content: { type: 'text', text: 'answer' },
  });
  projection.report({ usage: { inputTokens: 100, outputTokens: 50, totalTokens: 150 } });
  await expect(projection.flush()).rejects.toThrow('transient text append');
  await projection.flush();
  await projection.flush();
  expect(
    appended.flatMap((event) =>
      event.type === 'message.appended' && event.message.metadata?.usage
        ? [event.message.metadata.usage.totalTokens]
        : [],
    ),
  ).toEqual([150]);
  expect(appended.filter((event) => event.type === 'message.appended')).toHaveLength(1);
});

it.each([0, 1, 2, 3, 4, 5, 6])(
  'should recover durable row %s without replaying a completed projection or earlier row',
  async (failedRow) => {
    const appended: ExternalAgentLogEvent[] = [];
    let attempt = 0;
    const projection = createTurnProjection({
      createId: randomUUID,
      agentId: 'codex',
      turn: {
        ...stubTurn(appended),
        append: async (events) => {
          if (attempt++ === failedRow) {
            throw new Error('transient ordered write');
          }
          appended.push(...events);
        },
      },
    });
    projection.update({
      sessionUpdate: 'agent_message_chunk',
      messageId: 'before',
      content: { type: 'text', text: 'before' },
    });
    projection.update({
      sessionUpdate: 'tool_call',
      toolCallId: testToolCallId('read'),
      title: 'Read file',
      kind: 'read',
      status: 'completed',
      rawOutput: { result: 'source' },
    });
    projection.update({
      sessionUpdate: 'agent_message_chunk',
      messageId: 'after',
      content: { type: 'text', text: 'after' },
    });
    projection.report({ usage: { inputTokens: 100, outputTokens: 50, totalTokens: 150 } });
    await projection.flush();
    await projection.flush();
    const messages = reduceEventLog(
      appended.map(
        (event, sequence) =>
          ({
            ...event,
            version: 1,
            leaderEpoch: 'test',
            sequence,
            recordedAt: new Date(0).toISOString(),
            runId: storedRunIdSchema.parse('run'),
          }) satisfies AgentLogEvent,
      ),
    );
    expect(messages.map((message) => message.role)).toEqual(['assistant', 'tool-input', 'tool-output', 'assistant']);
    expect(JSON.stringify(messages)).toContain('after');
    expect(
      messages.flatMap((message) => (message.metadata?.usage ? [message.metadata.usage.totalTokens] : [])),
    ).toEqual([150]);
  },
);

// oxlint-disable-next-line eslint/max-params -- Keeps table-driven projection cases terse without a fixture-options wrapper.
const projectEvents = async (
  updates: readonly SessionUpdate[],
  agentId = 'codex',
  report?: Parameters<ReturnType<typeof createTurnProjection>['report']>[0],
  tauMcpServerName?: string,
): Promise<{ readonly appended: ExternalAgentLogEvent[]; readonly live: Array<Record<string, unknown>> }> => {
  const appended: ExternalAgentLogEvent[] = [];
  const live: Array<Record<string, unknown>> = [];
  let nextId = 0;
  const turn: AcpPromptTurn = {
    append: async (events) => {
      appended.push(...events);
    },
    approve: async () => ({ interruptId: interruptIdSchema.parse('unused'), outcome: 'cancelled' }),
    publishLive: async (event) => {
      live.push(event);
    },
    signal: new AbortController().signal,
  };
  const createId = (): string => {
    nextId += 1;
    return `id-${String(nextId)}`;
  };
  const projection = createTurnProjection({
    turn,
    createId,
    agentId,
    ...(tauMcpServerName === undefined ? {} : { tauMcpServerName }),
  });
  for (const update of updates) {
    projection.update(update);
  }
  if (report) {
    projection.report(report);
  }
  await projection.flush();
  return { appended, live };
};

// oxlint-disable-next-line eslint/max-params -- Test helper mirrors the four independent projection inputs.
const project = async (
  updates: readonly SessionUpdate[],
  agentId = 'codex',
  report?: Parameters<ReturnType<typeof createTurnProjection>['report']>[0],
  tauMcpServerName?: string,
): Promise<ProviderMessage[]> => {
  const events = await projectEvents(updates, agentId, report, tauMcpServerName);
  return [
    ...reduceEventLog(
      events.appended.map(
        (event, sequence) =>
          ({
            ...event,
            version: 1,
            leaderEpoch: 'test',
            sequence,
            recordedAt: new Date(0).toISOString(),
            runId: storedRunIdSchema.parse('run-1'),
          }) satisfies AgentLogEvent,
      ),
    ),
  ];
};

/** The Codex `listFiles` pair, verbatim from the shape the adapter emits. */
const listFilesCall = {
  sessionUpdate: 'tool_call',
  toolCallId: testToolCallId('list-1'),
  name: 'listFiles',
  kind: 'read',
  title: 'List files',
  status: 'pending',
  rawInput: { path: '.' },
} as const satisfies SessionUpdate;

const listFilesResult = {
  sessionUpdate: 'tool_call_update',
  toolCallId: testToolCallId('list-1'),
  status: 'completed',
  rawOutput: { formatted_output: 'tau.json\npackage.json', exit_code: 0 },
} as const satisfies SessionUpdate;

describe('the ACP turn projection', () => {
  it('publishes text immediately with one stable block identity, then commits it once', async () => {
    const appended: ExternalAgentLogEvent[] = [];
    const live: Array<Record<string, unknown>> = [];
    let nextId = 0;
    const turn: AcpPromptTurn = {
      append: async (events) => {
        appended.push(...events);
      },
      approve: async () => ({ interruptId: interruptIdSchema.parse('unused'), outcome: 'cancelled' }),
      publishLive: async (event) => {
        live.push(event);
      },
      signal: new AbortController().signal,
    };
    const projection = createTurnProjection({
      turn,
      createId: () => `id-${String(++nextId)}`,
      agentId: 'codex',
    });

    projection.update({
      sessionUpdate: 'agent_message_chunk',
      messageId: 'message-1',
      content: { type: 'text', text: 'hel' },
    });
    projection.update({
      sessionUpdate: 'agent_message_chunk',
      messageId: 'message-1',
      content: { type: 'text', text: 'lo' },
    });
    await projection.flush();

    expect(live).toEqual([
      { type: 'text-start', messageId: testMessageId('id-1'), contentIndex: 0 },
      { type: 'text-delta', messageId: testMessageId('id-1'), contentIndex: 0, delta: 'hel', offset: 0 },
      { type: 'text-delta', messageId: testMessageId('id-1'), contentIndex: 0, delta: 'lo', offset: 3 },
      { type: 'text-end', messageId: testMessageId('id-1'), contentIndex: 0, content: 'hello' },
    ]);
    expect(appended).toHaveLength(1);
    expect(appended[0]).toMatchObject({
      type: 'message.appended',
      message: { id: 'id-1', content: [{ type: 'text', text: 'hello' }] },
    });
  });

  it('joins a sparse permission request to its queued tool context before pausing', async () => {
    const approvals: Array<{ readonly prompt: string; readonly payload?: unknown }> = [];
    const turn: AcpPromptTurn = {
      append: async () => undefined,
      approve: async (request) => {
        approvals.push(request);
        return { interruptId: interruptIdSchema.parse('approval-1'), outcome: 'cancelled' };
      },
      publishLive: async () => undefined,
      signal: new AbortController().signal,
    };
    const projection = createTurnProjection({ turn, createId: () => 'id-1', agentId: 'codex' });
    projection.update({
      sessionUpdate: 'tool_call',
      toolCallId: testToolCallId('call-opaque'),
      title: 'mcp.cua_repl.js',
      kind: 'execute',
      status: 'pending',
      rawInput: {
        server: 'cua_repl',
        tool: 'js',
        arguments: { code: 'await inspect()', apiKey: 'merge-secret' },
        _meta: { token: 'hidden-metadata' },
      },
    });
    await projection.approve({
      prompt: 'Allow call-opaque?',
      payload: {
        toolCall: { toolCallId: testToolCallId('call-opaque'), kind: 'execute', status: 'pending' },
        options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }],
      },
    });

    expect(approvals).toEqual([
      {
        prompt:
          'Allow mcp.cua_repl.js with {"server":"cua_repl","tool":"js","arguments":{"code":"await inspect()","apiKey":"[redacted]"}}?',
        payload: {
          toolCall: {
            toolCallId: testToolCallId('call-opaque'),
            kind: 'execute',
            status: 'pending',
            title: 'mcp.cua_repl.js',
            nativeName: 'js',
          },
          input: { server: 'cua_repl', tool: 'js', arguments: { code: 'await inspect()', apiKey: '[redacted]' } },
          options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }],
        },
      },
    ]);
  });

  it('records a call and its result as one tool-input/tool-output pair', async () => {
    const messages = await project([listFilesCall, listFilesResult]);

    expect(messages).toHaveLength(2);
    const input = messages[0] as MessageOf<'tool-input'>;
    expect(input.role).toBe('tool-input');
    expect(input.toolName).toBe('listFiles');
    expect(input.call).toEqual({
      toolCallId: testToolCallId('list-1'),
      kind: 'read',
      title: 'List files',
      status: 'completed',
      nativeName: 'listFiles',
    });
    expect(input.content).toEqual({ path: '.' });

    const output = messages[1] as MessageOf<'tool-output'>;
    expect(output.role).toBe('tool-output');
    expect(output.toolCallId).toBe(input.toolCallId);
    expect(output.isError).toBe(false);
    expect(output.call?.status).toBe('completed');
    expect(output.call?.nativeName).toBe('listFiles');
    expect(output.content).toEqual({ formatted_output: 'tau.json\npackage.json', exit_code: 0 });
  });

  it("reads Grok Build's canonical tool name from its `x.ai/tool` metadata", async () => {
    const messages = await project([
      {
        sessionUpdate: 'tool_call',
        toolCallId: testToolCallId('ask-1'),
        kind: 'other',
        title: 'Ask: Which wall thickness?',
        status: 'pending',
        rawInput: { questions: [{ question: 'Which wall thickness?', options: [] }] },
        _meta: { 'x.ai/tool': { version: 1, name: 'ask_user_question', kind: 'ask_user', namespace: 'grok_build' } },
      },
    ]);

    const input = messages[0] as MessageOf<'tool-input'>;
    expect(input.toolName).toBe('ask_user_question');
    expect(input.call?.nativeName).toBe('ask_user_question');
    expect(input.call?.title).toBe('Ask: Which wall thickness?');
  });

  it('does not duplicate a durable ACP tool-input on the live channel', async () => {
    const live: Array<Record<string, unknown>> = [];
    const projection = createTurnProjection({
      turn: {
        append: async () => undefined,
        approve: async () => ({ interruptId: interruptIdSchema.parse('unused'), outcome: 'cancelled' }),
        publishLive: async (event) => {
          live.push(event);
        },
        signal: new AbortController().signal,
      },
      createId: (() => {
        let id = 0;
        return () => `id-${String(++id)}`;
      })(),
      agentId: 'codex',
    });

    projection.update(listFilesCall);
    await projection.flush();

    expect(live).toEqual([]);
  });

  it("recovers Claude's native tool name from its own metadata, and keeps the metadata", async () => {
    const [input] = (await project(
      [
        {
          sessionUpdate: 'tool_call',
          toolCallId: testToolCallId('read-1'),
          title: 'Read main.scad (12 - 40)',
          kind: 'read',
          status: 'pending',
          _meta: { claudeCode: { toolName: 'Read', subagent: null } },
        },
      ],
      'claude',
    )) as [MessageOf<'tool-input'>];

    expect(input.call?.nativeName).toBe('Read');
    expect(input.toolName).toBe('Read');
    expect(input.call?.meta).toEqual({ claudeCode: { toolName: 'Read', subagent: null } });
  });

  it("recovers Tau's own tool name from a Codex MCP call", async () => {
    const [input] = (await project([
      {
        sessionUpdate: 'tool_call',
        toolCallId: testToolCallId('mcp-1'),
        title: 'mcp.tau.screenshot',
        kind: 'execute',
        status: 'pending',
        rawInput: { server: 'tau', tool: 'screenshot', arguments: {} },
        _meta: { is_mcp_tool_call: true },
      },
    ])) as [MessageOf<'tool-input'>];

    expect(input.call?.nativeName).toBe('screenshot');
    expect(input.toolName).toBe('screenshot');
  });

  it.each([
    [
      'arrange_workbench',
      { views: [{ id: 'front', name: 'Front', entryPath: 'main.scad' }] },
      {
        status: 'written',
        revisions: [
          { path: '.tau/workbench/layout.json', digest: `sha256:${'a'.repeat(64)}`, previousDigest: 'missing' },
        ],
        visible: [{ kind: 'view', view: 'front' }],
      },
    ],
    ['evaluate_model', { targetFile: 'main.ts' }, { status: 'ready' }],
    ['test_model', {}, { failures: [], passes: [], passed: 0, total: 0 }],
    [
      'screenshot',
      { targetFile: 'main.ts', angles: ['isometric'] },
      {
        images: [
          {
            view: 'isometric',
            path: `attachments/${'0'.repeat(64)}.webp`,
            absolutePath: '/tmp/capture.webp',
            mimeType: 'image/webp',
            byteLength: 1,
            sha256: '0'.repeat(64),
          },
        ],
      },
    ],
    [
      'export_model',
      { targetFile: 'main.ts', to: 'glb' },
      {
        to: 'glb',
        exportId: 'glb',
        files: [
          { name: 'main.glb', artifactPath: '.tau/artifacts/main.glb', mimeType: 'model/gltf-binary', byteLength: 1 },
        ],
      },
    ],
    [
      'send_files',
      { caption: 'Plate as STEP', files: [{ path: 'cad/plate.step' }] },
      {
        files: [
          {
            path: 'cad/plate.step',
            name: 'plate.step',
            mimeType: 'model/step',
            byteLength: 12,
            render: { path: '.tau/artifacts/mcp-send__send/1-plate.step.render.webp' },
          },
        ],
      },
    ],
  ] as const)('normalizes an attested Tau MCP %s call to the canonical durable schema', async (tool, args, output) => {
    const messages = await project(
      [
        {
          sessionUpdate: 'tool_call',
          toolCallId: testToolCallId(`mcp-${tool}`),
          title: `mcp.tau.${tool}`,
          kind: 'execute',
          status: 'pending',
          rawInput: { server: 'tau', tool, arguments: args },
          _meta: { is_mcp_tool_call: true },
        },
        {
          sessionUpdate: 'tool_call_update',
          toolCallId: testToolCallId(`mcp-${tool}`),
          status: 'completed',
          content: [{ type: 'content', content: { type: 'text', text: JSON.stringify(output) } }],
          rawOutput: {
            result: { content: [{ type: 'text', text: JSON.stringify(output) }], structuredContent: output },
            error: null,
          },
        },
      ] as SessionUpdate[],
      'codex',
      undefined,
      'tau',
    );

    expect(messages[0]).toMatchObject({
      role: 'tool-input',
      toolName: tool,
      content: args,
      call: { nativeName: tool },
      metadata: { tauInternal: { origin: 'external', agentId: 'codex', presentation: 'tau-mcp' } },
    });
    expect(messages[1]).toMatchObject({ role: 'tool-output', toolName: tool, content: output, isError: false });
    expect((messages[1] as MessageOf<'tool-output'>).call?.content).toBeUndefined();
  });

  it('keeps foreign and unattested same-name MCP calls generic', async () => {
    const call = (server: string): SessionUpdate => ({
      sessionUpdate: 'tool_call',
      toolCallId: testToolCallId(`mcp-${server}`),
      title: 'mcp.tau.screenshot',
      kind: 'execute',
      status: 'pending',
      rawInput: { server, tool: 'screenshot', arguments: { targetFile: 'main.ts', angles: ['isometric'] } },
      _meta: { is_mcp_tool_call: true },
    });
    const foreign = await project([call('other')], 'codex', undefined, 'tau');
    const unattested = await project([call('tau')]);

    expect(foreign[0]).toMatchObject({ content: { server: 'other', tool: 'screenshot' } });
    expect(unattested[0]).toMatchObject({ content: { server: 'tau', tool: 'screenshot' } });
    expect(foreign[0]?.metadata?.tauInternal).not.toHaveProperty('presentation');
    expect(unattested[0]?.metadata?.tauInternal).not.toHaveProperty('presentation');
  });

  it('does not promote malformed arrange input or invalid structured output', async () => {
    const input = {
      sessionUpdate: 'tool_call',
      toolCallId: testToolCallId('arrange-bad'),
      title: 'mcp.tau.arrange_workbench',
      kind: 'execute',
      status: 'pending',
      rawInput: { server: 'tau', tool: 'arrange_workbench', arguments: { views: [{ id: 'Front' }] } },
      _meta: { is_mcp_tool_call: true },
    } as const;
    const malformed = await project([input], 'codex', undefined, 'tau');
    expect(malformed[0]?.metadata?.tauInternal).not.toHaveProperty('presentation');

    const valid = {
      ...input,
      rawInput: {
        server: 'tau',
        tool: 'arrange_workbench',
        arguments: {
          open: [{ kind: 'pane', pane: 'model' }],
        },
      },
    };
    const invalidOutput = await project(
      [
        valid,
        {
          sessionUpdate: 'tool_call_update',
          toolCallId: testToolCallId('arrange-bad'),
          status: 'completed',
          rawOutput: { result: { structuredContent: { status: 'written', visible: [] }, content: [] }, error: null },
        },
      ],
      'codex',
      undefined,
      'tau',
    );
    expect(invalidOutput[1]).toMatchObject({
      role: 'tool-output',
      toolName: 'arrange_workbench',
      isError: true,
      content: { errorCode: 'MCP_RESULT_INVALID' },
    });
  });

  it('turns a nested MCP tool error into a truthful canonical failure', async () => {
    const messages = await project(
      [
        {
          sessionUpdate: 'tool_call',
          toolCallId: testToolCallId('mcp-error'),
          title: 'mcp.tau.screenshot',
          kind: 'execute',
          status: 'pending',
          rawInput: { server: 'tau', tool: 'screenshot', arguments: { targetFile: 'main.ts', angles: ['isometric'] } },
          _meta: { is_mcp_tool_call: true },
        },
        {
          sessionUpdate: 'tool_call_update',
          toolCallId: testToolCallId('mcp-error'),
          status: 'completed',
          rawOutput: {
            result: { isError: true, content: [{ type: 'text', text: 'OPERATION_TIMEOUT: Renderer did not settle.' }] },
            error: null,
          },
        },
      ] as SessionUpdate[],
      'codex',
      undefined,
      'tau',
    );

    expect(messages[1]).toMatchObject({
      role: 'tool-output',
      isError: true,
      content: { errorCode: 'OPERATION_TIMEOUT', message: 'Renderer did not settle.' },
    });
  });

  it('projects a persisted screenshot and names clipped MCP output precisely', async () => {
    const sha256 = 'a'.repeat(64);
    const image = {
      view: 'isometric',
      path: `attachments/${sha256}.webp`,
      absolutePath: `/tmp/tau-capture/${sha256}.webp`,
      mimeType: 'image/webp',
      byteLength: 3,
      sha256,
    };
    const input = {
      sessionUpdate: 'tool_call',
      toolCallId: testToolCallId('capture'),
      title: 'mcp.tau.screenshot',
      kind: 'execute',
      status: 'pending',
      rawInput: { server: 'tau', tool: 'screenshot', arguments: { targetFile: 'main.ts', angles: ['isometric'] } },
      _meta: { is_mcp_tool_call: true },
    } as const;
    const valid = await project(
      [
        input,
        {
          sessionUpdate: 'tool_call_update',
          toolCallId: testToolCallId('capture'),
          status: 'completed',
          rawOutput: {
            result: {
              content: [{ type: 'resource_link', uri: `file://${image.absolutePath}`, name: 'isometric screenshot' }],
              structuredContent: { images: [image] },
            },
          },
        },
      ] as SessionUpdate[],
      'codex',
      undefined,
      'tau',
    );
    expect(valid[1]).toMatchObject({ role: 'tool-output', isError: false, content: { images: [image] } });

    const clipped = await project(
      [
        input,
        {
          sessionUpdate: 'tool_call_update',
          toolCallId: testToolCallId('capture'),
          status: 'completed',
          rawOutput: {
            result: { content: [{ type: 'text', text: `{"images":"${'a'.repeat(128)}…4146 chars truncated…"}` }] },
          },
        },
      ] as SessionUpdate[],
      'codex',
      undefined,
      'tau',
    );
    expect(clipped[1]).toMatchObject({
      role: 'tool-output',
      isError: true,
      content: { errorCode: 'MCP_RESULT_TRUNCATED' },
    });

    await Promise.all(
      (
        [
          [undefined, 'MCP_RESULT_MISSING'],
          [{ images: [{ view: 'isometric', path: 'missing.webp' }] }, 'MCP_RESULT_INVALID'],
        ] as const
      ).map(async ([structuredContent, errorCode]) => {
        const messages = await project(
          [
            input,
            {
              sessionUpdate: 'tool_call_update',
              toolCallId: testToolCallId('capture'),
              status: 'completed',
              rawOutput: { result: { content: [], structuredContent } },
            },
          ] as SessionUpdate[],
          'codex',
          undefined,
          'tau',
        );
        expect(messages[1]).toMatchObject({ role: 'tool-output', isError: true, content: { errorCode } });
      }),
    );
  });

  it('trusts the terminal ACP status when an adapter omits MCP isError', async () => {
    const messages = await project(
      [
        {
          sessionUpdate: 'tool_call',
          toolCallId: testToolCallId('mcp-error'),
          title: 'mcp.tau.screenshot',
          kind: 'execute',
          status: 'pending',
          rawInput: { server: 'tau', tool: 'screenshot', arguments: { targetFile: 'main.ts', angles: ['isometric'] } },
          _meta: { is_mcp_tool_call: true },
        },
        {
          sessionUpdate: 'tool_call_update',
          toolCallId: testToolCallId('mcp-error'),
          status: 'failed',
          rawOutput: {
            result: { content: [{ type: 'text', text: 'UNKNOWN: Renderer returned no finite bounds.' }] },
            error: null,
          },
        },
      ] as SessionUpdate[],
      'codex',
      undefined,
      'tau',
    );

    expect(messages[1]).toMatchObject({
      role: 'tool-output',
      isError: true,
      content: { errorCode: 'UNKNOWN', message: 'Renderer returned no finite bounds.' },
    });
  });

  describe('keeps each audited failure category (L1)', () => {
    const call = {
      sessionUpdate: 'tool_call',
      toolCallId: testToolCallId('l1'),
      title: 'mcp.tau.screenshot',
      kind: 'execute',
      status: 'pending',
      rawInput: { server: 'tau', tool: 'screenshot', arguments: { targetFile: 'main.kcl', angles: ['isometric'] } },
      _meta: { is_mcp_tool_call: true },
    } as const satisfies SessionUpdate;
    /** A failed Codex MCP call as its rollout records it: text only, no `structuredContent`. */
    const failed = (text: string): SessionUpdate => ({
      sessionUpdate: 'tool_call_update',
      toolCallId: testToolCallId('l1'),
      status: 'failed',
      rawOutput: { result: { content: [{ type: 'text', text }], isError: true }, error: null },
    });
    const outputOf = async (update: SessionUpdate, signal = new AbortController().signal): Promise<unknown> => {
      const appended: ExternalAgentLogEvent[] = [];
      let nextId = 0;
      const projection = createTurnProjection({
        turn: { ...stubTurn(appended), signal },
        createId: () => {
          nextId += 1;
          return `id-${String(nextId)}`;
        },
        agentId: 'codex',
        tauMcpServerName: 'tau',
      });
      projection.update(call);
      projection.update(update);
      await projection.flush();
      const output = appended.find(
        (event) => event.type === 'message.appended' && event.message.role === 'tool-output',
      );
      return output?.type === 'message.appended' && output.message.role === 'tool-output'
        ? { content: output.message.content, isError: output.message.isError }
        : undefined;
    };

    it.each([
      {
        shape: 'a kernel authentication timeout',
        errorCode: 'AUTHENTICATION_ERROR',
        message: 'Authentication timeout',
      },
      {
        shape: 'a model or SDK error',
        errorCode: 'UNKNOWN',
        message: 'You need a previous curve to sketch a tangent arc',
      },
      {
        shape: 'a tool execution error',
        errorCode: 'IO_ERROR',
        message: 'Main refused the desktop runtime-port request.',
      },
    ])('projects $shape with its own code, never MCP_RESULT_INVALID', async ({ errorCode, message }) => {
      await expect(outputOf(failed(`${errorCode}: ${message}`))).resolves.toEqual({
        content: { errorCode, message },
        isError: true,
      });
    });

    it.each(['TOOL_INPUT_VALIDATION_FAILED', 'TOOL_NOT_ALLOWED', 'MCP_RUN_INACTIVE', 'INVALID_TOOL_CALL_ID'])(
      'preserves the Tau MCP host code %s from a text-only result',
      async (errorCode) => {
        await expect(outputOf(failed(`${errorCode}: Tool refused.`))).resolves.toEqual({
          content: { errorCode, message: 'Tool refused.' },
          isError: true,
        });
      },
    );

    it('keeps an MCP SDK refusal that carries no Tau code a generic tool failure', async () => {
      const message = 'MCP error -32602: Invalid arguments for tool test_model';
      await expect(outputOf(failed(message))).resolves.toEqual({
        content: { errorCode: 'MCP_TOOL_ERROR', message },
        isError: true,
      });
    });

    it('keeps an unrecognized uppercase prefix as a generic tool failure', async () => {
      const message = 'SERVICE_FELL_OVER: Runtime error';
      await expect(outputOf(failed(message))).resolves.toEqual({
        content: { errorCode: 'MCP_TOOL_ERROR', message },
        isError: true,
      });
    });

    it('keeps a Codex transport timeout a transport failure', async () => {
      await expect(
        outputOf({
          sessionUpdate: 'tool_call_update',
          toolCallId: testToolCallId('l1'),
          status: 'failed',
          rawOutput: {
            result: null,
            error: { message: 'tool call error: tool call failed for `tau/test_model`\n\nCaused by:\n    timed out' },
          },
        }),
      ).resolves.toMatchObject({ content: { errorCode: 'MCP_TRANSPORT_ERROR' }, isError: true });
    });

    it.each(['This operation was aborted', 'The turn was cancelled.'])(
      'records the abort failure %s of a stopped turn as the user interruption',
      async (message) => {
        await expect(outputOf(failed(message), AbortSignal.abort())).resolves.toEqual({
          content: { errorCode: 'USER_INTERRUPTED', message: 'Interrupted by user.' },
          isError: true,
        });
      },
    );

    it('preserves a completed tool failure when Stop races with its result', async () => {
      await expect(
        outputOf(failed('WRITE_VERIFICATION_FAILED: The file changed.'), AbortSignal.abort()),
      ).resolves.toEqual({
        content: { errorCode: 'WRITE_VERIFICATION_FAILED', message: 'The file changed.' },
        isError: true,
      });
    });

    it('does not call an unrelated MCP failure a user interruption after Stop', async () => {
      const message = 'MCP error -32602: Invalid arguments for tool test_model';
      await expect(outputOf(failed(message), AbortSignal.abort())).resolves.toEqual({
        content: { errorCode: 'MCP_TOOL_ERROR', message },
        isError: true,
      });
    });
  });

  it('falls back to the agent-authored title when no programmatic name exists', async () => {
    const [input] = (await project([
      {
        sessionUpdate: 'tool_call',
        toolCallId: testToolCallId('shell-1'),
        title: 'ls -la',
        kind: 'execute',
        status: 'pending',
      },
    ])) as [MessageOf<'tool-input'>];

    expect(input.toolName).toBe('ls -la');
    expect(input.call?.nativeName).toBeUndefined();
  });

  it('writes the result row for a call that arrives already terminal', async () => {
    const messages = await project([
      {
        sessionUpdate: 'tool_call',
        toolCallId: testToolCallId('image-1'),
        name: 'imageView',
        title: 'View Image render.png',
        kind: 'read',
        status: 'completed',
      },
    ]);

    expect(messages.map((message) => message.role)).toEqual(['tool-input', 'tool-output']);
    expect((messages[1] as MessageOf<'tool-output'>).call?.status).toBe('completed');
  });

  it('carries an in_progress refinement into a result the terminal update did not repeat', async () => {
    const diff = [{ type: 'diff', path: 'main.scad', oldText: 'cube(10);\n', newText: 'cube(12);\n' }];
    const messages = await project([
      {
        sessionUpdate: 'tool_call',
        toolCallId: testToolCallId('edit-1'),
        name: 'applyPatch',
        title: 'Editing files',
        kind: 'edit',
        status: 'pending',
      },
      { sessionUpdate: 'tool_call_update', toolCallId: testToolCallId('edit-1'), status: 'in_progress', content: diff },
      { sessionUpdate: 'tool_call_update', toolCallId: testToolCallId('edit-1'), status: 'completed' },
    ] as SessionUpdate[]);

    expect(messages.map((message) => message.role)).toEqual(['tool-input', 'tool-output']);
    const output = messages[1] as MessageOf<'tool-output'>;
    expect(output.call?.content).toEqual(diff);
    expect(output.content).toEqual(diff);
  });

  it('replaces tool input with terminal rawInput and final metadata', async () => {
    const appended: ExternalAgentLogEvent[] = [];
    let nextId = 0;
    const projection = createTurnProjection({
      turn: {
        append: async (events) => {
          appended.push(...events);
        },
        approve: async () => ({ interruptId: interruptIdSchema.parse('unused'), outcome: 'cancelled' }),
        publishLive: async () => undefined,
        signal: new AbortController().signal,
      },
      createId: () => `id-${String(++nextId)}`,
      agentId: 'codex',
    });
    projection.update({
      sessionUpdate: 'tool_call',
      toolCallId: testToolCallId('edit-final'),
      title: 'Editing',
      status: 'pending',
      rawInput: { patch: 'draft' },
    });
    projection.update({
      sessionUpdate: 'tool_call_update',
      toolCallId: testToolCallId('edit-final'),
      title: '',
      status: 'completed',
      rawInput: { patch: 'final' },
      locations: [],
      content: [],
      _meta: { final: true },
    });
    await projection.flush();

    const replacement = appended.findLast(
      (event): event is Extract<ExternalAgentLogEvent, { type: 'message.envelope-replaced' }> =>
        event.type === 'message.envelope-replaced' && event.replacement.role === 'tool-input',
    );
    expect(replacement?.replacement).toMatchObject({
      role: 'tool-input',
      content: { patch: 'final' },
      call: { title: '', locations: [], content: [], meta: { final: true } },
    });
  });

  it('publishes nonterminal rawOutput as progress on the same tool identity', async () => {
    const live: Array<Record<string, unknown>> = [];
    let nextId = 0;
    const projection = createTurnProjection({
      turn: {
        append: async () => undefined,
        approve: async () => ({ interruptId: interruptIdSchema.parse('unused'), outcome: 'cancelled' }),
        publishLive: async (event) => {
          live.push(event);
        },
        signal: new AbortController().signal,
      },
      createId: () => `id-${String(++nextId)}`,
      agentId: 'codex',
    });
    projection.update({
      sessionUpdate: 'tool_call',
      toolCallId: testToolCallId('shell-progress'),
      title: 'shell',
      name: 'shell',
      status: 'pending',
      rawInput: { command: 'build' },
    });
    projection.update({
      sessionUpdate: 'tool_call_update',
      toolCallId: testToolCallId('shell-progress'),
      status: 'in_progress',
      rawOutput: { line: '50%' },
    });
    await projection.flush();

    expect(live).toContainEqual(
      expect.objectContaining({
        type: 'tool-output-update',
        toolCallId: testToolCallId('id-1'),
        toolName: 'shell',
        output: { line: '50%' },
        isError: false,
      }),
    );
  });

  it('projects reasoning as a thinking block, separate from the assistant text', async () => {
    const messages = await project([
      {
        sessionUpdate: 'agent_thought_chunk',
        content: { type: 'text', text: 'The boss needs ' },
        messageId: 'm1',
      },
      {
        sessionUpdate: 'agent_thought_chunk',
        content: { type: 'text', text: '2mm clearance.' },
        messageId: 'm1',
      },
      {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: 'Done.' },
        messageId: 'm1',
      },
    ] as SessionUpdate[]);

    expect(messages).toHaveLength(2);
    expect(messages[0]?.content).toEqual([{ type: 'thinking', thinking: 'The boss needs 2mm clearance.' }]);
    const timing = (messages[0]?.metadata?.['reasoningTimings'] as Array<Record<string, unknown>> | undefined)?.[0];
    expect(timing?.['contentIndex']).toBe(0);
    expect(typeof timing?.['startedAtMs']).toBe('number');
    expect(typeof timing?.['endedAtMs']).toBe('number');
    expect(messages[1]?.content).toEqual([{ type: 'text', text: 'Done.' }]);
  });

  it('keeps named reasoning open across text and tool activity', async () => {
    const { live } = await projectEvents([
      {
        sessionUpdate: 'agent_thought_chunk',
        content: { type: 'text', text: 'Inspecting.' },
        messageId: 'm1',
      },
      {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: 'I will check it.' },
        messageId: 'm2',
      },
      listFilesCall,
      {
        sessionUpdate: 'tool_call_update',
        toolCallId: testToolCallId('list-1'),
        status: 'in_progress',
        rawOutput: { formatted_output: 'main.scad' },
      },
      listFilesResult,
      {
        sessionUpdate: 'agent_thought_chunk',
        content: { type: 'text', text: 'Done.' },
        messageId: 'm1',
      },
    ]);

    expect(live.map((event) => event['type'])).toEqual([
      'thinking-start',
      'thinking-delta',
      'text-start',
      'text-delta',
      'tool-output-update',
      'thinking-delta',
      'text-end',
      'thinking-end',
    ]);
    expect(
      new Set(live.filter((event) => event['type'] === 'thinking-start').map((event) => event['messageId'])).size,
    ).toBe(1);
  });

  it('preserves rich ACP assistant content instead of flattening it into text', async () => {
    const messages = await project([
      {
        sessionUpdate: 'agent_message_chunk',
        messageId: 'rich-1',
        content: { type: 'image', mimeType: 'image/png', data: 'aW1hZ2U=', uri: 'tau://capture' },
      },
      {
        sessionUpdate: 'agent_message_chunk',
        messageId: 'rich-1',
        content: { type: 'audio', mimeType: 'audio/wav', data: 'YXVkaW8=' },
      },
      {
        sessionUpdate: 'agent_message_chunk',
        messageId: 'rich-1',
        content: { type: 'resource_link', uri: 'tau://result', name: 'Kernel result', mimeType: 'application/json' },
      },
    ] as SessionUpdate[]);

    expect(messages.map((message) => message.content)).toEqual([
      [{ type: 'image', mimeType: 'image/png', data: 'aW1hZ2U=', uri: 'tau://capture' }],
      [{ type: 'audio', mimeType: 'audio/wav', data: 'YXVkaW8=' }],
      [{ type: 'resource_link', uri: 'tau://result', name: 'Kernel result', mimeType: 'application/json' }],
    ]);
  });
  const usage = {
    totalTokens: 1500,
    inputTokens: 1200,
    outputTokens: 300,
    thoughtTokens: 40,
    cachedReadTokens: 7,
  } as const;

  const usageUpdate = {
    sessionUpdate: 'usage_update',
    used: 1200,
    size: 200_000,
    cost: { amount: 0.01, currency: 'USD' },
  } as const satisfies SessionUpdate;

  const text = (value: string): SessionUpdate => ({
    sessionUpdate: 'agent_message_chunk',
    content: { type: 'text', text: value },
  });

  /*
   * V6. Usage is cumulative in both places ACP reports it, so exactly one
   * message per turn may carry it — the last — or a two-block turn would count
   * the same tokens twice.
   */
  it("stamps the vendor's report onto the turn's last message and no other", async () => {
    const messages = await project(
      [text('First. '), usageUpdate, listFilesCall, listFilesResult, text('Done.')],
      'codex',
      { usage, model: 'gpt-5.3-codex' },
    );

    const assistants = messages.filter((message) => message.role === 'assistant');
    expect(assistants).toHaveLength(2);
    expect(assistants[0]?.metadata).not.toHaveProperty('usage');
    expect(assistants.at(-1)?.metadata).toMatchObject({
      model: 'gpt-5.3-codex',
      responseModel: 'gpt-5.3-codex',
      usage: {
        input: 1200,
        output: 300,
        cacheRead: 7,
        cacheWrite: 0,
        reasoning: 40,
        totalTokens: 1500,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
    });
    /* The vendor's money is the vendor's, labelled and never priced as Tau
     * credits — the `cost` block above is zero on purpose. */
    expect(assistants.at(-1)?.metadata?.tauInternal).toMatchObject({
      agentId: 'codex',
      vendorCost: { amount: 0.01, currency: 'USD', reportedBy: 'codex' },
      vendorContext: { used: 1200, size: 200_000 },
    });
  });

  /* A turn that ends on a tool call has no open block to stamp, and the report
   * would otherwise be the one fact with nowhere to live. */
  it('records a usage-only message when the turn ended without text', async () => {
    const messages = await project([listFilesCall, listFilesResult], 'codex', { usage, model: 'gpt-5.3-codex' });

    const last = messages.at(-1);
    expect(last).toMatchObject({ role: 'assistant', content: [] });
    expect(last?.metadata).toMatchObject({ responseModel: 'gpt-5.3-codex', usage: { totalTokens: 1500 } });
  });

  it('retains context and vendor cost when no token report or text exists', async () => {
    const messages = await project([
      { sessionUpdate: 'usage_update', used: 17, size: 100, cost: { amount: 0.02, currency: 'USD' } },
    ]);

    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({
      role: 'assistant',
      content: [],
      metadata: {
        tauInternal: {
          vendorContext: { used: 17, size: 100 },
          vendorCost: { amount: 0.02, currency: 'USD', reportedBy: 'codex' },
        },
      },
    });
  });

  it('promotes a qualified Tau MCP identity first supplied by a partial update', async () => {
    const messages = await project(
      [
        {
          sessionUpdate: 'tool_call',
          toolCallId: testToolCallId('late'),
          title: 'Working',
          status: 'pending',
          kind: 'execute',
        },
        {
          sessionUpdate: 'tool_call_update',
          toolCallId: testToolCallId('late'),
          status: 'in_progress',
          rawInput: { server: 'tau', tool: 'evaluate_model', arguments: { targetFile: 'main.ts' } },
          _meta: { is_mcp_tool_call: true },
        },
        {
          sessionUpdate: 'tool_call_update',
          toolCallId: testToolCallId('late'),
          status: 'completed',
          rawOutput: { result: { structuredContent: { status: 'ready' }, content: [] }, error: null },
        },
      ],
      'codex',
      undefined,
      'tau',
    );

    expect(messages[0]).toMatchObject({
      role: 'tool-input',
      toolName: 'Working',
      call: { nativeName: 'evaluate_model', status: 'completed' },
    });
    expect(messages[1]).toMatchObject({
      role: 'tool-output',
      toolCallId: testToolCallId('id-1'),
      toolName: 'Working',
      call: { nativeName: 'evaluate_model', status: 'completed' },
      content: { status: 'ready' },
      metadata: { tauInternal: { presentation: 'tau-mcp' } },
    });
  });

  it.each([false, true])('stores media once and preserves a distinct preview (distinct: %s)', async (distinct) => {
    const payload = 'YXVkaXQtc2NyZWVuc2hvdC1ieXRlcw==';
    const provisional = {
      mimeType: 'image/png',
      data: distinct ? 'distinct_preview' : payload,
      type: 'image',
    } as const;
    const { appended } = await projectEvents(
      [
        {
          sessionUpdate: 'tool_call',
          toolCallId: testToolCallId('image'),
          title: 'Screenshot',
          status: 'pending',
          kind: 'execute',
          rawInput: { server: 'tau', tool: 'screenshot', arguments: { targetFile: 'main.ts', angles: ['isometric'] } },
          _meta: { is_mcp_tool_call: true },
        },
        {
          sessionUpdate: 'tool_call_update',
          toolCallId: testToolCallId('image'),
          status: 'in_progress',
          content: [
            { type: 'content', content: provisional },
            { type: 'content', content: { type: 'text', text: 'distinct progress note' } },
          ],
        },
        {
          sessionUpdate: 'tool_call_update',
          toolCallId: testToolCallId('image'),
          status: 'completed',
          content: [
            { type: 'content', content: { type: 'image', data: payload, mimeType: 'image/png' } },
            { type: 'content', content: { type: 'text', text: 'distinct terminal note' } },
          ],
          rawOutput: {
            result: {
              content: [{ type: 'image', data: payload, mimeType: 'image/png' }],
              structuredContent: { images: [{ view: 'isometric', dataUrl: `data:image/png;base64,${payload}` }] },
            },
            error: null,
          },
        },
      ],
      'codex',
      undefined,
      'tau',
    );
    const serialized = JSON.stringify(appended);

    expect(serialized.split(payload)).toHaveLength(2);
    if (distinct) {
      expect(serialized.split('distinct_preview')).toHaveLength(2);
    }
    expect(serialized).toContain('distinct progress note');
    expect(serialized).toContain('distinct terminal note');
  });

  it.each(['interrupted', 'invalid-result'] as const)('retains preview media after %s', async (outcome) => {
    const image = { type: 'content', content: { type: 'image', mimeType: 'image/png', data: 'cHJldmlldw==' } } as const;
    const messages = await project(
      [
        {
          sessionUpdate: 'tool_call',
          toolCallId: testToolCallId('image'),
          title: 'Screenshot',
          kind: 'execute',
          status: 'in_progress',
          rawInput: { server: 'tau', tool: 'screenshot', arguments: { targetFile: 'main.ts', angles: ['isometric'] } },
          _meta: { is_mcp_tool_call: true },
          content: [image],
        },
        ...(outcome === 'invalid-result'
          ? [
              {
                sessionUpdate: 'tool_call_update',
                toolCallId: testToolCallId('image'),
                status: 'completed',
                rawOutput: { result: { content: [image.content], structuredContent: { images: [] } } },
              } as const,
            ]
          : []),
      ],
      'codex',
      undefined,
      'tau',
    );
    expect(messages.find((message) => message.role === 'tool-input')?.call?.content).toContainEqual(image);
    expect(messages.filter((message) => message.role === 'tool-output')).toHaveLength(
      outcome === 'interrupted' ? 0 : 1,
    );
  });

  it('keeps one live segment when a stable message id resumes after a boundary', async () => {
    const { live } = await projectEvents([
      {
        sessionUpdate: 'agent_message_chunk',
        messageId: 'same',
        content: { type: 'text', text: 'Before ' },
      },
      { sessionUpdate: 'plan', entries: [{ content: 'Inspect', priority: 'medium', status: 'in_progress' }] },
      {
        sessionUpdate: 'agent_message_chunk',
        messageId: 'same',
        content: { type: 'text', text: 'after' },
      },
    ]);
    const types = live.filter((event) => event['messageId'] === 'id-1').map((event) => event['type']);

    expect(types).toEqual(['text-start', 'text-delta', 'text-delta', 'text-end']);
  });

  it('keeps interleaved stable text ids as two resumable UI parts', async () => {
    const { live } = await projectEvents([
      {
        sessionUpdate: 'agent_message_chunk',
        messageId: 'first',
        content: { type: 'text', text: 'Before ' },
      },
      {
        sessionUpdate: 'agent_message_chunk',
        messageId: 'second',
        content: { type: 'text', text: 'aside' },
      },
      {
        sessionUpdate: 'agent_message_chunk',
        messageId: 'first',
        content: { type: 'text', text: 'after' },
      },
    ]);

    expect(live.map((event) => [event['messageId'], event['type']])).toEqual([
      ['id-1', 'text-start'],
      ['id-1', 'text-delta'],
      ['id-2', 'text-start'],
      ['id-2', 'text-delta'],
      ['id-1', 'text-delta'],
      ['id-2', 'text-end'],
      ['id-1', 'text-end'],
    ]);
  });

  it('retains interleaved reasoning identities across a tool call until the turn ends', async () => {
    const { live } = await projectEvents([
      {
        sessionUpdate: 'agent_thought_chunk',
        messageId: 'first',
        content: { type: 'text', text: 'Inspect ' },
      },
      {
        sessionUpdate: 'agent_thought_chunk',
        messageId: 'second',
        content: { type: 'text', text: 'compare' },
      },
      {
        sessionUpdate: 'agent_thought_chunk',
        messageId: 'first',
        content: { type: 'text', text: 'source' },
      },
      {
        sessionUpdate: 'tool_call',
        toolCallId: testToolCallId('inspect'),
        title: 'Inspect source',
        status: 'completed',
        rawInput: { path: 'main.py' },
        rawOutput: { formatted_output: 'source', exit_code: 0 },
      },
    ]);

    expect(
      live
        .filter((event) => typeof event['type'] === 'string' && event['type'].startsWith('thinking-'))
        .map((event) => [event['messageId'], event['type']]),
    ).toEqual([
      ['id-1', 'thinking-start'],
      ['id-1', 'thinking-delta'],
      ['id-2', 'thinking-start'],
      ['id-2', 'thinking-delta'],
      ['id-1', 'thinking-delta'],
      ['id-2', 'thinking-end'],
      ['id-1', 'thinking-end'],
    ]);
  });

  it('replaces one durable ACP session record as plans and commands change', async () => {
    const appended: ExternalAgentLogEvent[] = [];
    const turn: AcpPromptTurn = {
      append: async (events) => {
        appended.push(...events);
      },
      approve: async () => ({ interruptId: interruptIdSchema.parse('unused'), outcome: 'cancelled' }),
      publishLive: async () => undefined,
      signal: new AbortController().signal,
    };
    const projection = createTurnProjection({ turn, createId: () => 'id-1', agentId: 'codex' });
    for (const update of [
      { sessionUpdate: 'plan', entries: [{ content: 'write hello.txt', priority: 'high', status: 'pending' }] },
      { sessionUpdate: 'plan_removed', planId: 'plan-1' },
      { sessionUpdate: 'available_commands_update', availableCommands: [{ name: 'compact', description: 'Compact' }] },
      { sessionUpdate: 'session_info_update', title: 'Fixture session' },
    ] as const satisfies readonly SessionUpdate[]) {
      projection.update(update);
    }
    await projection.flush();

    expect(appended).toHaveLength(4);
    expect(appended.at(-1)).toMatchObject({
      type: 'message.envelope-replaced',
      messageId: testMessageId('id-1'),
      replacement: {
        id: testMessageId('id-1'),
        role: 'assistant',
        content: [
          {
            type: 'acp-session',
            agentId: 'codex',
            commands: [{ name: 'compact', description: 'Compact' }],
            title: 'Fixture session',
          },
        ],
      },
    });
    expect(JSON.stringify(appended.at(-1))).not.toContain('write hello.txt');
    expect(projection.title).toBe('Fixture session');
  });
});

describe('ACP usage durability', () => {
  it('does not advance the cumulative baseline when its usage record was not stored', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'tau-acp-usage-durability-'));
    const adapter: AcpAdapter = {
      id: 'codex',
      package: 'fixture',
      version: '0.0.0',
      configEnv: [],
      displayName: 'Codex',
      modulePath: fileURLToPath(new URL('fixtures/fake-agent.ts', import.meta.url)),
    };
    const session = await openAcpSession({ adapter, cwd, createId: randomUUID });
    const firstTurn: AcpPromptTurn = {
      ...stubTurn(),
      append: async (events) => {
        if (
          events.some(
            (event) =>
              event.type === 'message.appended' &&
              event.message.role === 'assistant' &&
              event.message.metadata?.usage !== undefined,
          )
        ) {
          throw new Error('durable append failed');
        }
      },
    };
    const appended: ExternalAgentLogEvent[] = [];

    try {
      await expect(session.prompt('first noask', firstTurn)).rejects.toThrow('durable append failed');
      await session.prompt('second noask', stubTurn(appended));

      expect(
        appended.find(
          (event) =>
            event.type === 'message.appended' &&
            event.message.role === 'assistant' &&
            event.message.metadata?.usage !== undefined,
        ),
      ).toMatchObject({ message: { metadata: { usage: { totalTokens: 3000 } } } });
    } finally {
      await session.close();
      await rm(cwd, { recursive: true, force: true });
    }
  }, 30_000);
});

describe('ACP permission choices', () => {
  const options = [
    { optionId: 'once', name: 'Allow once', kind: 'allow_once' },
    { optionId: 'session', name: 'Allow for session', kind: 'allow_always' },
    { optionId: 'deny', name: 'Deny once', kind: 'reject_once' },
  ] as const;

  it('preserves an exact compatible option and never guesses for a stale explicit id', () => {
    expect(chooseOption(options, { outcome: 'approved', optionId: 'session' })).toBe('session');
    expect(chooseOption(options, { outcome: 'approved', optionId: 'stale' })).toBeUndefined();
  });

  it('allows an outcome-only decision to select only a once-scoped option', () => {
    expect(chooseOption(options, { outcome: 'approved' })).toBe('once');
    expect(chooseOption([options[1]], { outcome: 'approved' })).toBeUndefined();
    expect(chooseOption([options[1]], { outcome: 'denied' })).toBeUndefined();
  });
});

it('should preserve Codex phase through every live frame and durable replay without merging messages', async () => {
  const updates: SessionUpdate[] = [
    {
      sessionUpdate: 'agent_message_chunk',
      messageId: 'progress',
      content: { type: 'text', text: 'Checking ' },
      _meta: { codex: { phase: 'commentary' } },
    },
    {
      sessionUpdate: 'agent_message_chunk',
      messageId: 'progress',
      content: { type: 'text', text: 'the mounting holes.' },
    },
    {
      sessionUpdate: 'agent_message_chunk',
      messageId: 'answer',
      content: { type: 'text', text: 'Done.' },
      _meta: { codex: { phase: 'final_answer' } },
    },
  ];
  const { live } = await projectEvents(updates);
  expect(live.filter((event) => event['messageId'] === 'id-1').map((event) => event['phase'])).toEqual([
    'commentary',
    'commentary',
    'commentary',
    'commentary',
  ]);
  expect(live.filter((event) => event['messageId'] === 'id-2').map((event) => event['phase'])).toEqual([
    'final_answer',
    'final_answer',
    'final_answer',
  ]);
  const messages = await project(updates);
  expect(messages.map((message) => [message.content, message.metadata?.phase])).toEqual([
    [[{ type: 'text', text: 'Checking the mounting holes.' }], 'commentary'],
    [[{ type: 'text', text: 'Done.' }], 'final_answer'],
  ]);
});

it.each([
  ['codex', { codex: { phase: 'future_phase' } }, 'future_phase'],
  ['codex', { codex: { phase: 123 } }, undefined],
  ['codex', {}, undefined],
  ['claude', { codex: { phase: 'commentary' } }, undefined],
] as const)(
  'should preserve only explicit string phase metadata from its owning adapter (%s)',
  async (agentId, meta, expected) => {
    const updates: SessionUpdate[] = [
      {
        sessionUpdate: 'agent_message_chunk',
        messageId: 'm',
        content: { type: 'text', text: '**Checking geometry**' },
        _meta: meta,
      },
    ];
    const messages = await project(updates, agentId);
    expect(messages[0]?.metadata?.phase).toBe(expected);
  },
);

it('should preserve the latest structured Codex summary separately from the full thought', async () => {
  const updates: SessionUpdate[] = [
    {
      sessionUpdate: 'agent_thought_chunk',
      messageId: 'rs',
      content: { type: 'text', text: '**Preparing supplemental CAD details**' },
      _meta: { codex: { reasoningSummary: { index: 0, text: '**Preparing supplemental CAD details**' } } },
    },
    { sessionUpdate: 'agent_thought_chunk', messageId: 'rs', content: { type: 'text', text: '\n\n' } },
    {
      sessionUpdate: 'agent_thought_chunk',
      messageId: 'rs',
      content: { type: 'text', text: '**Checking ' },
      _meta: { codex: { reasoningSummary: { index: 1, text: '**Checking ' } } },
    },
    {
      sessionUpdate: 'agent_thought_chunk',
      messageId: 'rs',
      content: { type: 'text', text: 'plot quality**' },
      _meta: { codex: { reasoningSummary: { index: 1, text: 'plot quality**' } } },
    },
    {
      sessionUpdate: 'agent_thought_chunk',
      messageId: 'rs',
      content: { type: 'text', text: 'Raw detail is not a summary' },
    },
  ];
  const { appended, live } = await projectEvents(updates);
  const messages = appended.flatMap((event) => (event.type === 'message.appended' ? [event.message] : []));
  expect(messages[0]?.metadata?.reasoningSummary).toBe('**Checking plot quality**');
  expect(live.filter((event) => event['type'] === 'thinking-delta').map((event) => event['reasoningSummary'])).toEqual([
    '**Preparing supplemental CAD details**',
    '**Preparing supplemental CAD details**',
    '**Checking ',
    '**Checking plot quality**',
    '**Checking plot quality**',
  ]);
  expect(messages[0]?.content).toEqual([
    {
      type: 'thinking',
      thinking: '**Preparing supplemental CAD details**\n\n**Checking plot quality**Raw detail is not a summary',
    },
  ]);
});

it.each([
  ['claude', { index: 0, text: 'Not Codex' }],
  ['codex', { index: -1, text: 'Invalid index' }],
  ['codex', { index: 1.5, text: 'Invalid index' }],
  ['codex', { index: 0, text: 123 }],
] as const)('should reject unowned or malformed summary metadata (%s)', async (agentId, reasoningSummary) => {
  const messages = await project(
    [
      {
        sessionUpdate: 'agent_thought_chunk',
        messageId: 'rs',
        content: { type: 'text', text: '**Thinking**' },
        _meta: { codex: { reasoningSummary } },
      },
    ],
    agentId,
  );
  expect(messages[0]?.metadata?.reasoningSummary).toBeUndefined();
});

it('should keep summary indexes scoped to each Codex item and ignore stale or empty parts', async () => {
  const chunk = (messageId: string, index: number, text: string): SessionUpdate => ({
    sessionUpdate: 'agent_thought_chunk',
    messageId,
    content: { type: 'text', text },
    _meta: { codex: { reasoningSummary: { index, text } } },
  });
  const messages = await project([
    chunk('first', 1, 'Checking plot quality'),
    chunk('first', 0, 'Earlier summary'),
    chunk('first', 2, ''),
    chunk('second', 0, 'Preparing a status comment'),
  ]);
  expect(messages.map((message) => message.metadata?.reasoningSummary)).toEqual([
    'Checking plot quality',
    'Preparing a status comment',
  ]);
});

it('should retain a completed-only summary without losing earlier transcript sections', async () => {
  const messages = await project([
    {
      sessionUpdate: 'agent_thought_chunk',
      messageId: 'completed',
      content: { type: 'text', text: 'Preparing supplemental CAD details\n\nChecking plot quality' },
      _meta: { codex: { reasoningSummary: { index: 1, text: 'Checking plot quality' } } },
    },
  ]);
  expect(messages[0]?.metadata?.reasoningSummary).toBe('Checking plot quality');
  expect(messages[0]?.content).toEqual([
    { type: 'thinking', thinking: 'Preparing supplemental CAD details\n\nChecking plot quality' },
  ]);
});

it('should durably retain Grok activity, child outcomes and served model without changing selection', async () => {
  const events: ExternalAgentLogEvent[] = [];
  const projection = createTurnProjection({
    turn: stubTurn(events),
    agentId: 'grok',
    requestId: acpRequestIdSchema.parse('turn-1'),
    createId: randomUUID,
  });
  projection.sessionState({
    sessionId: acpSessionIdSchema.parse('session-1'),
    commands: [],
    configOptions: [{ id: 'model', currentValue: 'selected-model' }],
  });
  projection.grokNotification({ sessionId: 'other', update: { sessionUpdate: 'served_model', display_name: 'wrong' } });
  projection.grokNotification({
    sessionId: 'session-1',
    _meta: { promptId: 'old' },
    update: { sessionUpdate: 'served_model', display_name: 'stale' },
  });
  projection.grokNotification({
    sessionId: 'session-1',
    _meta: { promptId: 'turn-1' },
    update: { sessionUpdate: 'served_model', display_name: 'Actual Grok' },
  });
  projection.grokNotification({
    sessionId: 'session-1',
    _meta: { promptId: 'turn-1' },
    update: {
      sessionUpdate: 'subagent_spawned',
      subagent_id: 'worker',
      child_session_id: 'child',
      parent_session_id: 'session-1',
      parent_prompt_id: 'turn-1',
      subagent_type: 'explore',
      description: 'Inspect fixtures',
      attempt_id: 'attempt-1',
    },
  });
  projection.grokNotification({
    sessionId: 'session-1',
    update: {
      sessionUpdate: 'auto_compact_started',
      tokens_used: 80,
      context_window: 100,
      percentage: 80,
      reason: 'Window full',
    },
  });
  projection.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Done' } });
  projection.report({
    model: 'selected-model',
    grokUsage: {
      inputTokens: 100,
      outputTokens: 20,
      totalTokens: 120,
      costUsdTicks: 0,
      costIsPartial: false,
      usageIsIncomplete: false,
    },
  });
  await projection.flush();
  const messages = events.flatMap((event) =>
    event.type === 'message.appended'
      ? [event.message]
      : event.type === 'message.envelope-replaced'
        ? [event.replacement]
        : [],
  );
  const last = messages.at(-1);
  expect(last?.metadata?.responseModel).toBe('Actual Grok');
  expect(last?.metadata?.tauInternal?.['vendorCost']).toEqual({
    amount: 0,
    currency: 'USD',
    reportedBy: 'grok',
    costUsdTicks: 0,
  });
  const presentation = messages.findLast((message) =>
    JSON.stringify(message.content).includes('"type":"acp-activity"'),
  );
  expect(presentation?.content).toMatchObject([
    {
      servedModel: 'Actual Grok',
      subagents: [{ id: 'child', status: 'unobserved', description: 'Inspect fixtures' }],
    },
  ]);
  expect(JSON.stringify(presentation?.content)).not.toContain('"activity"');
});

it('should count Grok cached input once while retaining its full vendor ledger', () => {
  const response = {
    stopReason: 'end_turn',
    _meta: {
      usage: {
        inputTokens: 100,
        outputTokens: 20,
        totalTokens: 120,
        cachedReadTokens: 40,
        cacheCreationTokens: 10,
      },
    },
  } as const;
  expect(promptUsageOf(response, 'grok', undefined)).toEqual({
    inputTokens: 50,
    outputTokens: 20,
    totalTokens: 120,
    cachedReadTokens: 40,
    cachedWriteTokens: 10,
  });
  expect(
    promptUsageOf(response, 'grok', {
      inputTokens: 50,
      outputTokens: 20,
      totalTokens: 120,
      cachedReadTokens: 40,
      cachedWriteTokens: 10,
    }),
  ).toEqual({
    inputTokens: 100,
    outputTokens: 40,
    totalTokens: 240,
    cachedReadTokens: 80,
    cachedWriteTokens: 20,
  });
});
const permissionObservation = {
  version: 1,
  provider: 'codex',
  optionId: 'allow_always',
  toolCallId: testToolCallId('permission-call'),
  requestedScope: 'persistent',
  stored: 'present',
  effective: 'allowed',
  preexisting: false,
  observation: 'config-readback',
  layerKind: 'user',
  reason: 'policy-observed',
} as const;

it('should bind a provider settings observation to the exact resolved permission once', async () => {
  const rows: ExternalAgentLogEvent[] = [];
  let id = 0;
  const projection = createTurnProjection({
    turn: {
      ...stubTurn(rows),
      approve: async () => ({
        interruptId: interruptIdSchema.parse('permission-interrupt'),
        outcome: 'approved',
        optionId: 'allow_always',
      }),
    },
    createId: () => `readback-${String(id++)}`,
    agentId: 'codex',
    permissionReadback: true,
  });
  await projection.approve({
    prompt: 'Allow?',
    payload: {
      toolCall: { toolCallId: testToolCallId('permission-call') },
      providerPermission: {
        owner: 'provider',
        persistence: 'unverified',
        readback: 'config-layers',
        options: [{ optionId: 'allow_always', requestedScope: 'persistent' }],
      },
    },
  });
  const update: SessionUpdate = {
    sessionUpdate: 'tool_call_update',
    toolCallId: testToolCallId('permission-call'),
    status: 'completed',
    _meta: { 'tau/permissionPersistence': permissionObservation },
  };
  projection.update(update);
  projection.update(update);
  await projection.flush();
  const observations = rows.filter(
    (row) =>
      row.type === 'message.appended' &&
      row.message.metadata?.tauInternal?.['kind'] === 'provider-permission-observation',
  );
  expect(observations).toHaveLength(1);
  expect(observations[0]).toMatchObject({
    message: {
      content: [
        {
          type: 'provider-permission-observation',
          interruptId: 'permission-interrupt',
          resolution: { outcome: 'approved', optionId: 'allow_always', observation: permissionObservation },
        },
      ],
    },
  });
});

it.each(['wrong-call', 'wrong-option', 'denied', 'unnegotiated', 'before-decision', 'aborted'])(
  'should reject %s permission readback',
  async (scenario) => {
    const rows: ExternalAgentLogEvent[] = [];
    const controller = new AbortController();
    const projection = createTurnProjection({
      turn: {
        ...stubTurn(rows),
        signal: controller.signal,
        approve: async () => ({
          interruptId: interruptIdSchema.parse('permission-interrupt'),
          outcome: scenario === 'denied' ? 'denied' : 'approved',
          optionId: scenario === 'wrong-option' ? 'allow_once' : 'allow_always',
        }),
      },
      createId: () => randomUUID(),
      agentId: 'codex',
      permissionReadback: scenario !== 'unnegotiated',
    });
    if (scenario !== 'before-decision') {
      await projection.approve({
        prompt: 'Allow?',
        payload: {
          toolCall: { toolCallId: testToolCallId('permission-call') },
          providerPermission: {
            owner: 'provider',
            persistence: 'unverified',
            readback: 'config-layers',
            options: [{ optionId: 'allow_always', requestedScope: 'persistent' }],
          },
        },
      });
    }
    if (scenario === 'aborted') {
      controller.abort();
    }
    projection.update({
      sessionUpdate: 'tool_call_update',
      toolCallId: testToolCallId('permission-call'),
      status: 'completed',
      _meta: {
        'tau/permissionPersistence': {
          ...permissionObservation,
          toolCallId: scenario === 'wrong-call' ? 'someone-else' : 'permission-call',
        },
      },
    });
    await projection.flush();
    expect(
      rows.filter(
        (row) =>
          row.type === 'message.appended' &&
          row.message.metadata?.tauInternal?.['kind'] === 'provider-permission-observation',
      ),
    ).toEqual([]);
  },
);

it('should stop correlating readback when a provider reuses a permission call identity', async () => {
  const rows: ExternalAgentLogEvent[] = [];
  let decisions = 0;
  const projection = createTurnProjection({
    turn: {
      ...stubTurn(rows),
      approve: async () => ({
        interruptId: interruptIdSchema.parse(`decision-${String(decisions++)}`),
        outcome: 'approved',
        optionId: 'allow_always',
      }),
    },
    createId: randomUUID,
    agentId: 'codex',
    permissionReadback: true,
  });
  const request = {
    prompt: 'Allow?',
    payload: {
      toolCall: { toolCallId: testToolCallId('permission-call') },
      providerPermission: {
        owner: 'provider',
        persistence: 'unverified',
        readback: 'config-layers',
        options: [{ optionId: 'allow_always', requestedScope: 'persistent' }],
      },
    },
  };
  await projection.approve(request);
  await projection.approve(request);
  projection.update({
    sessionUpdate: 'tool_call_update',
    toolCallId: testToolCallId('permission-call'),
    status: 'completed',
    _meta: { 'tau/permissionPersistence': permissionObservation },
  });
  await projection.flush();
  expect(
    rows.filter(
      (row) =>
        row.type === 'message.appended' &&
        row.message.metadata?.tauInternal?.['kind'] === 'provider-permission-observation',
    ),
  ).toEqual([]);
});

it.each(['approve-then-reuse', 'reuse-then-approve', 'reuse-during-approval'])(
  'should pair no settings readback with a call whose id another open call reuses (%s)',
  async (order) => {
    const rows: ExternalAgentLogEvent[] = [];
    let answer: () => void = () => undefined;
    const answered = new Promise<void>((resolve) => {
      answer = resolve;
    });
    let asked: () => void = () => undefined;
    const askedPerson = new Promise<void>((resolve) => {
      asked = resolve;
    });
    const projection = createTurnProjection({
      turn: {
        ...stubTurn(rows),
        approve: async () => {
          if (order === 'reuse-during-approval') {
            asked();
            await answered;
          }
          return {
            interruptId: interruptIdSchema.parse('permission-interrupt'),
            outcome: 'approved',
            optionId: 'allow_always',
          };
        },
      },
      createId: randomUUID,
      agentId: 'codex',
      permissionReadback: true,
    });
    const open = (title: string) => {
      projection.update({
        sessionUpdate: 'tool_call',
        toolCallId: testToolCallId('permission-call'),
        title,
        status: 'pending',
      });
    };
    const approve = async () =>
      projection.approve({
        prompt: 'Allow?',
        payload: {
          toolCall: { toolCallId: testToolCallId('permission-call') },
          providerPermission: {
            owner: 'provider',
            persistence: 'unverified',
            readback: 'config-layers',
            options: [{ optionId: 'allow_always', requestedScope: 'persistent' }],
          },
        },
      });
    open('first');
    if (order === 'approve-then-reuse') {
      await approve();
      open('second');
    } else if (order === 'reuse-then-approve') {
      open('second');
      await approve();
    } else {
      const approval = approve();
      /* The person is being asked before the id is reused, and answers only once the reuse is projected. */
      await askedPerson;
      open('second');
      await vi.waitFor(() => {
        expect(rows.filter((row) => row.type === 'message.appended' && row.message.role === 'tool-input')).toHaveLength(
          2,
        );
      });
      answer();
      await approval;
    }
    projection.update({
      sessionUpdate: 'tool_call_update',
      toolCallId: testToolCallId('permission-call'),
      status: 'completed',
      _meta: { 'tau/permissionPersistence': permissionObservation },
    });
    await projection.flush();
    expect(
      rows.filter(
        (row) =>
          row.type === 'message.appended' &&
          row.message.metadata?.tauInternal?.['kind'] === 'provider-permission-observation',
      ),
    ).toEqual([]);
  },
);

it('should preserve the actual tool result when settings readback arrives before its ordinary completion', async () => {
  const rows: ExternalAgentLogEvent[] = [];
  const projection = createTurnProjection({
    turn: {
      ...stubTurn(rows),
      approve: async () => ({
        interruptId: interruptIdSchema.parse('decision'),
        outcome: 'approved',
        optionId: 'allow_always',
      }),
    },
    createId: randomUUID,
    agentId: 'codex',
    permissionReadback: true,
  });
  projection.update({
    sessionUpdate: 'tool_call',
    toolCallId: testToolCallId('permission-call'),
    title: 'MCP tool',
    status: 'pending',
  });
  await projection.approve({
    prompt: 'Allow?',
    payload: {
      toolCall: { toolCallId: testToolCallId('permission-call') },
      providerPermission: {
        owner: 'provider',
        persistence: 'unverified',
        readback: 'config-layers',
        options: [{ optionId: 'allow_always', requestedScope: 'persistent' }],
      },
    },
  });
  projection.update({
    sessionUpdate: 'tool_call_update',
    toolCallId: testToolCallId('permission-call'),
    status: 'completed',
    _meta: { 'tau/permissionPersistence': permissionObservation },
  });
  projection.update({
    sessionUpdate: 'tool_call_update',
    toolCallId: testToolCallId('permission-call'),
    status: 'completed',
    rawOutput: { actual: 'result' },
  });
  await projection.flush();
  expect(
    rows.flatMap((row) =>
      row.type === 'message.appended' && row.message.role === 'tool-output' ? [row.message.content] : [],
    ),
  ).toEqual([{ actual: 'result' }]);
});

it('should observe Grok settings only after the selected matching request completes', async () => {
  const rows: ExternalAgentLogEvent[] = [];
  let reads = 0;
  const projection = createTurnProjection({
    turn: {
      ...stubTurn(rows),
      approve: async () => ({
        interruptId: interruptIdSchema.parse('grok-decision'),
        outcome: 'approved',
        optionId: 'always-allow',
      }),
    },
    createId: randomUUID,
    agentId: 'grok',
  });
  await projection.approve(
    {
      prompt: 'Allow?',
      payload: {
        toolCall: { toolCallId: testToolCallId('grok-call') },
        providerPermission: {
          owner: 'provider',
          persistence: 'unverified',
          readback: 'permission-file',
          options: [{ optionId: 'always-allow', requestedScope: 'persistent' }],
        },
      },
    },
    {
      observe: async () => {
        reads++;
        return {
          version: 1,
          provider: 'grok',
          optionId: 'always-allow',
          toolCallId: testToolCallId('grok-call'),
          requestedScope: 'persistent',
          stored: 'present',
          effective: 'unknown',
          preexisting: false,
          observation: 'permission-file-readback',
          layerKind: 'project',
          reason: 'policy-observed',
        };
      },
    },
  );
  projection.update({
    sessionUpdate: 'tool_call_update',
    toolCallId: testToolCallId('grok-call'),
    status: 'in_progress',
  });
  await new Promise<void>((resolve) => {
    setImmediate(resolve);
  });
  expect(reads).toBe(0);
  projection.update({
    sessionUpdate: 'tool_call_update',
    toolCallId: testToolCallId('another-call'),
    status: 'completed',
  });
  projection.update({
    sessionUpdate: 'tool_call_update',
    toolCallId: testToolCallId('grok-call'),
    status: 'completed',
  });
  projection.update({
    sessionUpdate: 'tool_call_update',
    toolCallId: testToolCallId('grok-call'),
    status: 'completed',
  });
  await projection.flush();
  expect(reads).toBe(1);
  const observed = rows.flatMap((row) =>
    row.type === 'message.appended' && row.message.metadata?.tauInternal?.['kind'] === 'provider-permission-observation'
      ? [row.message.content]
      : [],
  );
  expect(observed).toHaveLength(1);
  expect(observed[0]).toEqual([
    {
      type: 'provider-permission-observation',
      interruptId: 'grok-decision',
      resolution: {
        outcome: 'approved',
        optionId: 'always-allow',
        observation: {
          version: 1,
          provider: 'grok',
          optionId: 'always-allow',
          toolCallId: testToolCallId('grok-call'),
          requestedScope: 'persistent',
          stored: 'present',
          effective: 'unknown',
          preexisting: false,
          observation: 'permission-file-readback',
          layerKind: 'project',
          reason: 'policy-observed',
        },
      },
    },
  ]);
});

it.each(['denied', 'once', 'aborted', 'cancel-during-read', 'wrong-call', 'throw'] as const)(
  'should not publish Grok settings for %s and preserve the real tool result',
  async (scenario) => {
    const rows: ExternalAgentLogEvent[] = [];
    const controller = new AbortController();
    let reads = 0;
    const projection = createTurnProjection({
      turn: {
        ...stubTurn(rows),
        signal: controller.signal,
        approve: async () => ({
          interruptId: interruptIdSchema.parse('grok-decision'),
          outcome: scenario === 'denied' ? 'denied' : 'approved',
          optionId: scenario === 'once' ? 'allow-once' : 'always-allow',
        }),
      },
      createId: randomUUID,
      agentId: 'grok',
    });
    projection.update({
      sessionUpdate: 'tool_call',
      toolCallId: testToolCallId('grok-call'),
      title: 'MCP tool',
      status: 'pending',
    });
    await projection.approve(
      {
        prompt: 'Allow?',
        payload: {
          toolCall: { toolCallId: testToolCallId('grok-call') },
          providerPermission: {
            owner: 'provider',
            persistence: 'unverified',
            readback: 'permission-file',
            options: [{ optionId: 'always-allow', requestedScope: 'persistent' }],
          },
        },
      },
      {
        observe: async () => {
          reads++;
          if (scenario === 'throw') {
            throw new Error('read unavailable');
          }
          if (scenario === 'cancel-during-read') {
            controller.abort();
          }
          return {
            version: 1,
            provider: 'grok',
            optionId: 'always-allow',
            toolCallId: testToolCallId(scenario === 'wrong-call' ? 'different' : 'grok-call'),
            requestedScope: 'persistent',
            stored: 'present',
            effective: 'unknown',
            preexisting: false,
            observation: 'permission-file-readback',
            layerKind: 'project',
            reason: 'policy-observed',
          };
        },
      },
    );
    if (scenario === 'aborted') {
      controller.abort();
    }
    projection.update({
      sessionUpdate: 'tool_call_update',
      toolCallId: testToolCallId('grok-call'),
      status: 'completed',
      rawOutput: { actual: 'result' },
    });
    projection.update({
      sessionUpdate: 'tool_call_update',
      toolCallId: testToolCallId('grok-call'),
      status: 'completed',
    });
    await projection.flush();
    expect(reads).toBe(['denied', 'once', 'aborted'].includes(scenario) ? 0 : 1);
    expect(
      rows.filter(
        (row) =>
          row.type === 'message.appended' &&
          row.message.metadata?.tauInternal?.['kind'] === 'provider-permission-observation',
      ),
    ).toEqual([]);
    expect(
      rows.flatMap((row) =>
        row.type === 'message.appended' && row.message.role === 'tool-output' ? [row.message.content] : [],
      ),
    ).toEqual([{ actual: 'result' }]);
  },
);

it('should record a vendor call with empty names, ids and paths as rows the log accepts (E-3)', async () => {
  const appended: ExternalAgentLogEvent[] = [];
  const projection = createTurnProjection({ agentId: 'codex', createId: randomUUID, turn: stubTurn(appended) });

  projection.update({
    sessionUpdate: 'tool_call',
    toolCallId: '',
    title: '',
    kind: 'execute',
    status: 'pending',
    locations: [{ path: '' }, { path: 'src/main.ts', line: 3 }],
  } as SessionUpdate);
  projection.update({
    sessionUpdate: 'agent_message_chunk',
    content: { type: 'text', text: 'after' },
  } as SessionUpdate);
  await projection.flush();

  const messages = appended.flatMap((event) => (event.type === 'message.appended' ? [event.message] : []));
  for (const message of messages) {
    expect(providerMessageSchema.safeParse(message).success).toBe(true);
  }
  const input = messages.find((message): message is MessageOf<'tool-input'> => message.role === 'tool-input');
  expect(input).toMatchObject({
    toolName: 'execute',
    call: { toolCallId: testToolCallId('unnamed'), locations: [{ path: 'src/main.ts', line: 3 }] },
  });
  expect(
    messages.some((message) => message.role === 'assistant' && JSON.stringify(message.content).includes('after')),
  ).toBe(true);
});

it('should record a vendor call whose id no tool-call id parses under the unnamed id, and accept its row (E-3)', async () => {
  const appended: ExternalAgentLogEvent[] = [];
  const projection = createTurnProjection({ agentId: 'codex', createId: randomUUID, turn: stubTurn(appended) });

  projection.update({
    sessionUpdate: 'tool_call',
    toolCallId: 'c'.repeat(8193),
    title: 'Run it',
    kind: 'execute',
    status: 'pending',
  } as SessionUpdate);
  await projection.flush();

  const messages = appended.flatMap((event) => (event.type === 'message.appended' ? [event.message] : []));
  const input = messages.find((message): message is MessageOf<'tool-input'> => message.role === 'tool-input');
  expect(input).toMatchObject({ call: { toolCallId: testToolCallId('unnamed') } });
  expect(providerMessageSchema.safeParse(input).success).toBe(true);
});

it('should record a vendor call id of 8192 characters, or one with a tab, as the vendor gave it (E-3)', async () => {
  const appended: ExternalAgentLogEvent[] = [];
  const projection = createTurnProjection({ agentId: 'codex', createId: randomUUID, turn: stubTurn(appended) });
  const longest = testToolCallId('c'.repeat(8192));
  const tabbed = testToolCallId('call\twith-tab');

  for (const toolCallId of [longest, tabbed]) {
    projection.update({
      sessionUpdate: 'tool_call',
      toolCallId,
      title: 'Run it',
      kind: 'execute',
      status: 'pending',
    });
  }
  await projection.flush();

  const messages = appended.flatMap((event) => (event.type === 'message.appended' ? [event.message] : []));
  const inputs = messages.filter((message): message is MessageOf<'tool-input'> => message.role === 'tool-input');
  expect(inputs.map((input) => input.call?.toolCallId)).toEqual([longest, tabbed]);
  for (const input of inputs) {
    expect(providerMessageSchema.safeParse(input).success).toBe(true);
  }
});

it('should give neither call a result when two open calls share an empty id (E-3)', async () => {
  const appended: ExternalAgentLogEvent[] = [];
  const projection = createTurnProjection({ agentId: 'codex', createId: randomUUID, turn: stubTurn(appended) });

  for (const title of ['first', 'second']) {
    projection.update({
      sessionUpdate: 'tool_call',
      toolCallId: '',
      title,
      kind: 'execute',
      status: 'pending',
    } as SessionUpdate);
  }
  /* Either call may have finished first: the updates cannot say which. */
  for (const rawOutput of ['done', 'again']) {
    projection.update({
      sessionUpdate: 'tool_call_update',
      toolCallId: '',
      status: 'completed',
      rawOutput,
    } as SessionUpdate);
  }
  /* A third call that arrives finished carries its own result in the same notification. */
  projection.update({
    sessionUpdate: 'tool_call',
    toolCallId: '',
    title: 'third',
    kind: 'execute',
    status: 'completed',
    rawOutput: 'own',
  } as SessionUpdate);
  await projection.flush();

  const messages = appended.flatMap((event) => (event.type === 'message.appended' ? [event.message] : []));
  const inputs = messages.filter((message): message is MessageOf<'tool-input'> => message.role === 'tool-input');
  const outputs = messages.filter((message): message is MessageOf<'tool-output'> => message.role === 'tool-output');
  expect(inputs.map((input) => input.toolName)).toEqual(['first', 'second', 'third']);
  expect(outputs.map((output) => [output.toolCallId, output.content])).toEqual([[inputs[2]?.toolCallId, 'own']]);
});

it('should describe a permission request under a shared id by the request alone (E-3)', async () => {
  const appended: ExternalAgentLogEvent[] = [];
  const approvals: unknown[] = [];
  const projection = createTurnProjection({
    agentId: 'codex',
    createId: randomUUID,
    turn: {
      ...stubTurn(appended),
      approve: async (approval) => {
        approvals.push(approval);
        return { interruptId: interruptIdSchema.parse('interrupt'), outcome: 'approved', optionId: 'allow_once' };
      },
    },
  });

  for (const command of ['ls', 'rm -rf build']) {
    projection.update({
      sessionUpdate: 'tool_call',
      toolCallId: '',
      title: 'Run',
      kind: 'execute',
      status: 'pending',
      rawInput: { command },
    } as SessionUpdate);
  }
  const request = { prompt: 'Allow Run?', payload: { toolCall: { toolCallId: '', title: 'Run' } } };
  await projection.approve(request);
  await projection.flush();

  expect(approvals).toEqual([request]);
});
