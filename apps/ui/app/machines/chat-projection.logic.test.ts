/**
 * The chat projection (W9 PV-S7): parity with the page's scans on recorded logs,
 * O(1) work per row, discarded non-contiguous batches and a JSON-safe context.
 */

import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAgentLauncher } from '@taucad/agent-host/launcher';
import { createNodeChatStore } from '@taucad/agent-host/node';
import {
  createTauCloudGatewayModelTransport,
  foreignRunAskPullMilliseconds,
  foreignRunStaleMilliseconds,
} from '@taucad/agent-host';
import { pathToFileURL } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { reduceChunks } from '@taucad/chat-ui/services/ui-message-reducer';
import type { UIMessageChunk } from 'ai';
import { createActor } from 'xstate';
import { foreignEventChanges } from '@taucad/xstate-testing/paths';
import type { AgentLogEvent } from '@taucad/agent-host';
import type { MyUIMessage } from '@taucad/chat';
import { projectAgentHostEvent, runFailureText } from '@taucad/chat-ui/services/agent-host-event-projection';
import {
  chatProjectionLogic,
  chunksOf,
  digestLogSegments,
  initialChatProjection,
  reduceChatProjection,
  selectAttentionRow,
  selectCaughtUp,
  selectOpenInterrupts,
  selectRunElsewhere,
  selectRunElsewhereAwaitsPull,
  selectRunElsewhereChangesAt,
  selectRunElsewhereRecheckDelay,
  selectRunFailure,
  selectPosition,
  selectLiveAnchor,
  selectRunPhase,
  selectTranscript,
  selectDisplayedTurnTerminals,
  selectTranscriptSource,
  selectToolsInFlight,
  selectTurnRevision,
  remoteSegmentParsesOf,
} from '#machines/chat-projection.logic.js';
import type { ChatProjection, ChatProjectionEvent, ChatProjectionReadAnswer } from '#machines/chat-projection.logic.js';
import { lifecycleRow, logRow, runningRows } from '#machines/chat-projection.fixture.js';
import { testChatId, testMessageId, testRunId, testToolCallId, testTurnId } from '#services/agent-ids.fixture.js';
import { storedRunIdSchema, segmentDeviceIdSchema } from '@taucad/agent-host/wire';
import { turnIdSchema } from '@taucad/project-core/chat-history-id';
import { exampleId } from '@taucad/ids/testing';

const anotherRun = exampleId(storedRunIdSchema, 'another-run');
const turnU1 = exampleId(turnIdSchema, 'u1');

/* Three recorded runs, and two seeded logs whose runs pause on an interrupt. */
const logs = [
  'recorded/in-project-ping-pong-turn',
  'recorded/daemon-reattach-hexnut',
  'recorded/daemon-reattach-hexnut-4runs',
  'seeded/legal-attempts',
  'seeded/cancel-after-settled-pause',
  'recorded/kinetic-regenerate-resume',
] as const;

const terminalChunk = new Set(['finish', 'error', 'abort']);
/** What a reopen keeps: everything but the terminal marker. */
const durable = (chunks: ReadonlyArray<{ type: string }>) => chunks.filter((chunk) => !terminalChunk.has(chunk.type));
/** What a reopen appends: the end time taken back, since chunks only append. */
const reopenedEnd = { type: 'message-metadata', messageMetadata: { endedAt: null } };

const readLog = (name: string): AgentLogEvent[] =>
  readFileSync(
    new URL(`../../../../packages/agent-host/specs/ChatLog/${name}.jsonl`, pathToFileURL(import.meta.filename)),
    'utf8',
  )
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line) as AgentLogEvent);

const batch = (rows: readonly unknown[], cursor: number, endCursor: number): ChatProjectionReadAnswer => ({
  status: 'batch',
  cursor,
  nextCursor: cursor + rows.length,
  endCursor,
  events: rows,
});

/** Feed a log in batches of `size`, as a reader at the projection's cursor would. */
const project = (rows: readonly unknown[], size: number, start: ChatProjection = initialChatProjection) => {
  let state = start;
  for (let at = 0; at < rows.length; at += size) {
    state = reduceChatProjection(state, {
      type: 'batch',
      answer: batch(rows.slice(at, at + size), at, rows.length),
    }).state;
  }
  return state;
};

/**
 * Today's page, as the parity oracle: the tool parts the AI SDK holds after each row's chunks, counted the way
 * `countToolParts` counts them (in flight: `input-*`; approvals: `approval-requested`).
 */
const pageScan = () => {
  const parts = new Map<string, 'input' | 'output' | 'approval'>();
  const names = new Map<string, string>();
  return (event: AgentLogEvent) => {
    for (const chunk of projectAgentHostEvent(event)) {
      switch (chunk.type) {
        case 'tool-input-available':
        case 'tool-input-start': {
          parts.set(chunk.toolCallId, 'input');
          names.set(chunk.toolCallId, chunk.toolName);
          break;
        }
        case 'tool-output-available':
        case 'tool-output-error': {
          parts.set(chunk.toolCallId, 'output');
          break;
        }
        case 'tool-approval-request': {
          parts.set(chunk.toolCallId, 'approval');
          break;
        }
        default: {
          break;
        }
      }
    }
    const inFlight = [...parts].filter(([, state]) => state === 'input').map(([id]) => id);
    return {
      inFlight: inFlight.length,
      approvals: [...parts.values()].filter((state) => state === 'approval').length,
      toolName: inFlight.length === 0 ? undefined : names.get(inFlight.at(-1)!),
    };
  };
};

describe('chatProjectionLogic (PV-S7)', () => {
  it('publishes validated catch-up once while retaining the latest foreign projection', () => {
    const actor = createActor(chatProjectionLogic).start();
    try {
      const base = actor.getSnapshot().context;
      const staged = project([lifecycleRow(0, 'admitted'), lifecycleRow(1, 'running')], 1);
      expect(actor.getSnapshot().context.ledger.position.cursor).toBe(0);
      actor.send({
        type: 'remote',
        at: 0,
        segments: [
          {
            deviceId: segmentDeviceIdSchema.parse('other-device'),
            bytes: new TextEncoder().encode(JSON.stringify(lifecycleRow(0, 'admitted', 'foreign-run')) + '\n'),
          },
        ],
      });
      const currentRemote = actor.getSnapshot().context.remote;
      const commit = { type: 'catch-up', base, projection: staged } as const;
      actor.send(commit);
      expect(actor.getSnapshot().context.ledger.position.cursor).toBe(2);
      expect(actor.getSnapshot().context.remote).toBe(currentRemote);
    } finally {
      actor.stop();
    }
  });

  it('retains a nonzero reset version when validated catch-up installs its private initial fold', () => {
    const actor = createActor(chatProjectionLogic).start();
    try {
      actor.send({ type: 'reset' });
      const base = actor.getSnapshot().context;
      const staged = project([lifecycleRow(0, 'admitted')], 1);
      const commit = { type: 'catch-up', base, projection: staged } as const;
      actor.send(commit);
      expect(actor.getSnapshot().context.ledger.position.cursor).toBe(1);
      expect(actor.getSnapshot().context.resetVersion).toBe(base.resetVersion);
    } finally {
      actor.stop();
    }
  });

  it('rejects held catch-up after empty reset even when the empty ledger identity is reused', () => {
    const actor = createActor(chatProjectionLogic).start();
    try {
      const base = actor.getSnapshot().context;
      const staged = project([lifecycleRow(0, 'admitted')], 1);
      actor.send({ type: 'reset' });
      const commit = { type: 'catch-up', base, projection: staged } as const;
      actor.send(commit);
      expect(actor.getSnapshot().context.ledger.position.cursor).toBe(0);
    } finally {
      actor.stop();
    }
  });

  it('should preserve external admission before its canonical user arrives', async () => {
    const user = {
      id: testMessageId('external-user'),
      role: 'user',
      content: 'Which other printer?',
    } as const;
    const rows = [
      {
        ...lifecycleRow(0, 'admitted'),
        admission: { kind: 'external', turnId: user.id, message: user },
      },
    ];
    expect(selectTranscript(project(rows, 1))).toEqual([
      expect.objectContaining({
        id: user.id,
        role: 'user',
        parts: [{ type: 'text', text: user.content }],
      }),
      expect.objectContaining({ id: testMessageId('run_1'), role: 'assistant', parts: [] }),
    ]);
  });

  it('should keep original input and authentic steering between their assistant segments for every read chunking', async () => {
    const user = {
      id: testMessageId('original-user'),
      role: 'user',
      content: 'Original prompt',
    } as const;
    const rows = [
      {
        ...lifecycleRow(0, 'admitted'),
        admission: { kind: 'tau', turnId: user.id, message: user },
      },
      lifecycleRow(1, 'running'),
      logRow(2, { type: 'message.appended', message: user }),
      logRow(3, {
        type: 'message.appended',
        message: {
          id: testMessageId('answer-before'),
          role: 'assistant',
          content: 'Before steering',
        },
      }),
      logRow(4, {
        type: 'message.appended',
        message: {
          id: testMessageId('tau:approval-answer:1'),
          role: 'user',
          content: 'Internal reminder',
          metadata: { tauInternal: { kind: 'approval-answer' } },
        },
      }),
      logRow(5, {
        type: 'message.appended',
        message: {
          id: testMessageId('steer:command-1'),
          role: 'user',
          content: 'Real steering',
        },
      }),
      logRow(6, {
        type: 'message.appended',
        message: {
          id: testMessageId('answer-after'),
          role: 'assistant',
          content: 'After steering',
        },
      }),
      lifecycleRow(7, 'completed'),
    ];
    await Promise.all(
      Array.from({ length: rows.length }, async (_unused, index) => {
        const result = selectTranscript(project(rows, index + 1));
        expect(result.map((message) => message.id)).toEqual([
          'original-user',
          'run_1',
          'steer:command-1',
          'run_1:steer:command-1',
        ]);
        expect(
          result.map((message) =>
            message.parts
              .filter((part) => part.type === 'text')
              .map((part) => part.text)
              .join(''),
          ),
        ).toEqual(['Original prompt', 'Before steering', 'Real steering', 'After steering']);
      }),
    );
    const replacement = {
      id: testMessageId('steer:command-1'),
      role: 'user',
      content: 'Edited steering',
    } as const;
    const rewindRows = [
      ...rows,
      {
        ...lifecycleRow(8, 'admitted', 'run_2'),
        admission: {
          kind: 'tau',
          turnId: replacement.id,
          message: replacement,
          rewind: {
            trigger: 'edit',
            retainedMessageIds: [
              testMessageId('original-user'),
              testMessageId('answer-before'),
              testMessageId('tau:approval-answer:1'),
            ],
          },
        },
      },
      logRow(9, {
        runId: 'run_2',
        type: 'history.rewound',
        trigger: 'edit',
        retainedMessageIds: [
          testMessageId('original-user'),
          testMessageId('answer-before'),
          testMessageId('tau:approval-answer:1'),
        ],
      }),
      lifecycleRow(10, 'running', 'run_2'),
      logRow(11, {
        runId: 'run_2',
        type: 'message.appended',
        message: replacement,
      }),
      logRow(12, {
        runId: 'run_2',
        type: 'message.appended',
        message: {
          id: testMessageId('replacement-answer'),
          role: 'assistant',
          content: 'Replacement output',
        },
      }),
      lifecycleRow(13, 'completed', 'run_2'),
    ];
    await Promise.all(
      Array.from({ length: rewindRows.length }, async (_unused, index) => {
        const result = selectTranscript(project(rewindRows, index + 1));
        expect(result.map((message) => message.id)).toEqual(['original-user', 'run_1', 'steer:command-1', 'run_2']);
        expect(
          result.map((message) =>
            message.parts
              .filter((part) => part.type === 'text')
              .map((part) => part.text)
              .join(''),
          ),
        ).toEqual(['Original prompt', 'Before steering', 'Edited steering', 'Replacement output']);
      }),
    );
  });

  it('keeps the admitted Tau user until canonical history replaces it once', async () => {
    const message = { id: testMessageId('u-seed'), role: 'user', content: 'Make a cube' } as const;
    const admitted = {
      ...lifecycleRow(0, 'admitted'),
      admission: { kind: 'tau', trigger: 'submit', turnId: message.id, message },
    };
    const pending = project([admitted], 1);
    const pendingMessages = selectTranscript(pending);
    expect(pendingMessages.filter((entry) => entry.role === 'user').map((entry) => entry.id)).toEqual([message.id]);

    const appended = project(
      [admitted, logRow(1, { type: 'message.appended', message: { ...message, content: 'Make a cylinder' } })],
      1,
    );
    const appendedMessages = selectTranscript(appended);
    expect(appendedMessages.filter((entry) => entry.role === 'user')).toEqual([
      expect.objectContaining({ id: message.id, parts: [{ type: 'text', text: 'Make a cylinder' }] }),
    ]);

    const committed = project(
      [
        admitted,
        logRow(1, {
          type: 'turn.history-projection-committed',
          retainedMessageIds: [],
          message: { ...message, content: 'Make a sphere' },
          context: { version: 1, systemPrompt: 'system', initialMessages: [], postCompactionMessages: [] },
        }),
      ],
      1,
    );
    const committedMessages = selectTranscript(committed);
    expect(committedMessages.filter((entry) => entry.role === 'user')).toEqual([
      expect.objectContaining({ id: message.id, parts: [{ type: 'text', text: 'Make a sphere' }] }),
    ]);
    expect(
      project([{ ...admitted, admission: { ...admitted.admission, message: { ...message, role: 'assistant' } } }], 1)
        .views['run_1']?.user,
    ).toBeUndefined();
    expect(
      project([{ ...admitted, admission: { ...admitted.admission, kind: 'other' } }], 1).views['run_1']?.user,
    ).toBeUndefined();
  });

  it('keeps live text in an ephemeral watched overlay and reconciles durable output without doubling it', () => {
    const running = project([lifecycleRow(0, 'admitted'), lifecycleRow(1, 'running')], 2);
    const preview = reduceChatProjection(running, {
      type: 'live',
      event: {
        type: 'text-delta',
        chatId: testChatId('chat_1'),
        runId: storedRunIdSchema.parse('run_1'),
        messageId: testMessageId('assistant-1'),
        contentIndex: 0,
        delta: 'Partial reply',
      },
    }).state;
    expect(chunksOf(preview.live?.chunks).filter((chunk) => chunk.type === 'text-delta')).toEqual([
      expect.objectContaining({ delta: 'Partial reply' }),
    ]);
    expect(chunksOf(preview.views['run_1']?.chunks).some((chunk) => chunk.type === 'text-delta')).toBe(false);

    const completed = reduceChatProjection(preview, {
      type: 'batch',
      answer: batch(
        [
          logRow(2, {
            type: 'message.appended',
            message: {
              id: testMessageId('assistant-1'),
              role: 'assistant',
              content: [{ type: 'text', text: 'Partial reply' }],
            },
          }),
          lifecycleRow(3, 'completed'),
        ],
        2,
        4,
      ),
    }).state;
    expect(chunksOf(completed.live?.chunks).filter((chunk) => chunk.type === 'text-delta')).toHaveLength(1);
    expect(chunksOf(completed.views['run_1']?.chunks).filter((chunk) => chunk.type === 'text-delta')).toHaveLength(1);
    expect(
      reduceChatProjection(completed, {
        type: 'clear-live',
        runId: anotherRun,
      }).state.live,
    ).toBeDefined();
    const retired = reduceChatProjection(completed, {
      type: 'clear-live',
      runId: storedRunIdSchema.parse('run_1'),
    }).state;
    expect(retired.live).toBeUndefined();
    expect(chunksOf(retired.views['run_1']?.chunks).filter((chunk) => chunk.type === 'text-delta')).toHaveLength(1);
  });
  it.each(logs)('agrees with the page’s run phase and tool scans at every row of %s', (name) => {
    const rows = readLog(name);
    const scan = pageScan();
    let state = initialChatProjection;
    let lifecycle = 'none';
    for (const [index, row] of rows.entries()) {
      state = reduceChatProjection(state, { type: 'batch', answer: batch([row], index, rows.length) }).state;
      const page = scan(row);
      lifecycle = row.type === 'run.lifecycle' ? row.state : lifecycle;
      expect(selectRunPhase(state), `row ${String(index)}`).toBe(lifecycle);
      expect(Object.keys(selectOpenInterrupts(state)).length, `row ${String(index)}`).toBe(page.approvals);
      /* The chat machine clears its tool facts when a run ends (`clearRunDetail`); the page scan never does. */
      if (lifecycle === 'admitted' || lifecycle === 'running') {
        const tools = selectToolsInFlight(state);
        expect({ count: tools.count, toolName: tools.toolName }, `row ${String(index)}`).toEqual({
          count: page.inFlight,
          toolName: page.toolName,
        });
      }
    }
    expect(selectPosition(state).cursor).toBe(rows.length);
  });

  it('names an open question over a later call opened beside it (I5)', () => {
    const withCalls = (...names: string[]): ChatProjection => ({
      ...initialChatProjection,
      openTools: Object.fromEntries(
        names.map((toolName, index) => [`call_${String(index)}`, { runId: testRunId('run_1'), toolName }]),
      ),
    });
    expect(selectToolsInFlight(withCalls('AskUserQuestion', 'write_file'))).toEqual({
      count: 2,
      toolName: 'AskUserQuestion',
    });
    expect(selectToolsInFlight(withCalls('read_file', 'write_file'))).toEqual({ count: 2, toolName: 'write_file' });
    expect(selectToolsInFlight(withCalls())).toEqual({ count: 0 });
  });

  it('is invariant to how the log is chunked', () => {
    const rows = readLog('recorded/daemon-reattach-hexnut-4runs');
    const one = project(rows, 1);
    for (const size of [2, 7, 16, rows.length]) {
      expect(project(rows, size)).toEqual(one);
    }
  });

  it('keeps each run’s durable UI chunks for a watch without a second log reader', () => {
    const rows = readLog('recorded/in-project-ping-pong-turn');
    const state = project(rows, 7);
    const { runId } = rows.find((row) => row.type === 'run.lifecycle' && row.state === 'admitted')!;
    const chunks = chunksOf(state.views[runId]?.chunks);

    expect(chunks[0]).toMatchObject({ type: 'start', messageId: runId });
    expect(chunks.some((chunk) => chunk.type === 'finish')).toBe(true);
    expect(chunks.some((chunk) => chunk.type === 'text-delta')).toBe(true);
    // oxlint-disable-next-line unicorn/prefer-structured-clone -- the JSON round trip proves watch state is serializable.
    expect(JSON.parse(JSON.stringify(state.views))).toEqual(state.views);
  });

  it('folds the live transcript from the same terminal log', () => {
    const rows = readLog('recorded/in-project-ping-pong-turn');
    const projected = project(rows, 7);
    expect(selectTranscript(projected)).toEqual(selectTranscript(project(rows, 1)));
    expect(selectTranscript(projected)).toEqual(selectTranscript(projected));
  });

  /*
   * A heartbeat changes one device's segment every minute; the others' bytes are the same and are not parsed again, and
   * the one that grew parses just its new rows. The parses live beside the projection state, never in it.
   */
  it('parses again only the segments whose bytes changed, and only what a grown segment gained', () => {
    const encode = (rows: readonly unknown[]) =>
      new TextEncoder().encode(rows.map((row) => JSON.stringify(row)).join('\n') + '\n');
    const steady = {
      deviceId: segmentDeviceIdSchema.parse('device-a'),
      bytes: encode([lifecycleRow(0, 'admitted', 'run_a')]),
    };
    const first = reduceChatProjection(initialChatProjection, {
      type: 'remote',
      at: 0,
      segments: [
        steady,
        { deviceId: segmentDeviceIdSchema.parse('device-b'), bytes: encode([lifecycleRow(0, 'admitted', 'run_b')]) },
      ],
    }).state;
    const second = reduceChatProjection(first, {
      type: 'remote',
      at: 0,
      segments: [
        { deviceId: segmentDeviceIdSchema.parse('device-a'), bytes: Uint8Array.from(steady.bytes) },
        {
          deviceId: segmentDeviceIdSchema.parse('device-b'),
          bytes: encode([lifecycleRow(0, 'admitted', 'run_b'), lifecycleRow(1, 'running', 'run_b')]),
        },
      ],
    }).state;
    const rowsOf = (state: typeof first, deviceId: string) =>
      remoteSegmentParsesOf(state.remote)?.get(deviceId)?.events;

    expect(rowsOf(second, 'device-a')).toBeDefined();
    expect(rowsOf(second, 'device-a')).toBe(rowsOf(first, 'device-a'));
    expect(rowsOf(second, 'device-b')).toHaveLength(2);
    expect(rowsOf(second, 'device-b')![0]).toBe(rowsOf(first, 'device-b')![0]);
    expect(second.remote).not.toHaveProperty('parsed');
    /* Nor is the unchanged segment's run folded on its ledger again. */
    const runOf = (state: typeof first) => state.remote?.unsettled?.find((run) => run.deviceId === steady.deviceId);
    expect(runOf(second)).toBeDefined();
    expect(runOf(second)).toBe(runOf(first));
  });

  it('refolds another device’s run when its segment digest changes', async () => {
    const own = readLog('recorded/in-project-ping-pong-turn');
    const remote = readLog('recorded/daemon-reattach-hexnut');
    const segment = (rows: readonly AgentLogEvent[]) => [
      {
        deviceId: segmentDeviceIdSchema.parse('other-device'),
        bytes: new TextEncoder().encode(rows.map((row) => JSON.stringify(row)).join('\n') + '\n'),
      },
    ];
    const before = segment(remote.slice(0, 3));
    const after = segment(remote);
    const ownProjection = project(own.slice(0, 10), 7);
    const first = reduceChatProjection(ownProjection, { type: 'remote', at: 0, segments: before }).state;
    const second = reduceChatProjection(first, { type: 'remote', at: 0, segments: after }).state;
    const completed = project(own, 7, second);

    expect(digestLogSegments(after)).not.toBe(digestLogSegments(before));
    expect(second.remote?.digest).toBe(digestLogSegments(after));
    expect(selectTranscript(completed)).toEqual([
      ...selectTranscript(project(remote, 1)),
      ...selectTranscript(project(own, 1)),
    ]);
    expect(reduceChatProjection(second, { type: 'remote', at: 0, segments: after }).state).toBe(second);
    expect(completed.remote).toBe(second.remote);
  });

  /* XD3: a run in flight on another device holds this chat's composer until it settles or goes stale. */
  describe('another device’s run in flight', () => {
    const at = Date.parse('2026-09-28T00:00:00.000Z');
    const remoteOf = (rows: readonly unknown[], pulledQuiet?: number) => [
      {
        deviceId: segmentDeviceIdSchema.parse('other-device'),
        bytes: new TextEncoder().encode(rows.map((row) => JSON.stringify(row)).join('\n')),
        ...(pulledQuiet === undefined ? {} : { pulledQuiet }),
      },
    ];

    it('names the run while it is unsettled and inside the bound', () => {
      const remote = reduceChatProjection(initialChatProjection, {
        type: 'remote',
        at,
        segments: remoteOf([lifecycleRow(0, 'admitted', 'run_other'), lifecycleRow(1, 'running', 'run_other')]),
      }).state;

      expect(selectRunElsewhere(remote, at + 60_000)).toMatchObject({
        deviceId: 'other-device',
        runId: 'run_other',
        state: 'running',
        lastRecordedAt: at,
        observedAt: at,
      });
    });

    /* Rounds 18 and 19: gone stale means pulls found nothing newer for more than the bound, never this clock alone. */
    it('names none once the run settles, or once pulls found nothing newer for more than the bound', () => {
      const settled = reduceChatProjection(initialChatProjection, {
        type: 'remote',
        at,
        segments: remoteOf([
          lifecycleRow(0, 'admitted', 'run_other'),
          lifecycleRow(1, 'running', 'run_other'),
          lifecycleRow(2, 'completed', 'run_other'),
        ]),
      }).state;
      const running = reduceChatProjection(initialChatProjection, {
        type: 'remote',
        at,
        segments: remoteOf([lifecycleRow(0, 'admitted', 'run_other')]),
      }).state;
      const pulled = reduceChatProjection(running, {
        type: 'remote',
        at,
        segments: remoteOf([lifecycleRow(0, 'admitted', 'run_other')], foreignRunStaleMilliseconds + 1),
      }).state;

      expect(selectRunElsewhere(settled, at)).toBeUndefined();
      expect(selectRunElsewhere(running, at + foreignRunStaleMilliseconds + 1)).toBeDefined();
      expect(selectRunElsewhereAwaitsPull(running, at + foreignRunStaleMilliseconds + 1)).toBe(true);
      expect(selectRunElsewhere(pulled, at + foreignRunStaleMilliseconds + 1)).toBeUndefined();
      expect(selectRunElsewhereAwaitsPull(pulled, at + foreignRunStaleMilliseconds + 1)).toBe(false);
    });

    /*
     * Round 27: a device whose pull was refused CHAT_NOT_SHARED (chat sync off, no remote, no record identity) can never
     * get the pulls a quiet run awaits, so that run no longer holds the chat here, as the host's fence reads it.
     */
    it('names none once a run quiet past the ask interval awaits pulls this device was refused', () => {
      const running = reduceChatProjection(initialChatProjection, {
        type: 'remote',
        at,
        segments: remoteOf([lifecycleRow(0, 'admitted', 'run_other'), lifecycleRow(1, 'running', 'run_other')]),
      }).state;
      const refused = reduceChatProjection(running, { type: 'pulls', pulls: false }).state;
      const quiet = at + foreignRunAskPullMilliseconds + 1;

      expect(selectRunElsewhere(running, quiet)).toBeDefined();
      expect(selectRunElsewhere(refused, quiet)).toBeUndefined();
      /* The page still asks, so an answer that changes (chat sync turned back on) brings the run back. */
      expect(selectRunElsewhereAwaitsPull(refused, quiet)).toBe(true);
      expect(
        selectRunElsewhere(reduceChatProjection(refused, { type: 'pulls', pulls: true }).state, quiet),
      ).toBeDefined();
      /* The answer is this device's, not the segments': a later read of them keeps it, and so does a catch-up. */
      const reread = reduceChatProjection(refused, {
        type: 'remote',
        at,
        segments: remoteOf([lifecycleRow(0, 'admitted', 'run_other'), lifecycleRow(1, 'paused', 'run_other')]),
      }).state;
      expect(selectRunElsewhere(reread, quiet)).toBeUndefined();
      const caughtUp = reduceChatProjection(refused, {
        type: 'catch-up',
        base: refused,
        projection: initialChatProjection,
      }).state;
      expect(selectRunElsewhere(caughtUp, quiet)).toBeUndefined();
    });

    it('still names a run quiet here for less than the ask interval on a device whose pulls are refused', () => {
      const running = reduceChatProjection(initialChatProjection, {
        type: 'remote',
        at,
        segments: remoteOf([lifecycleRow(0, 'admitted', 'run_other'), lifecycleRow(1, 'running', 'run_other')]),
      }).state;
      const refused = reduceChatProjection(running, { type: 'pulls', pulls: false }).state;

      expect(selectRunElsewhere(refused, at + foreignRunAskPullMilliseconds)).toMatchObject({ runId: 'run_other' });
      expect(selectRunElsewhereChangesAt(refused, at + 60_000)).toBe(at + foreignRunAskPullMilliseconds + 1);
    });

    it('names the moment the answer next changes with the clock, and none once nothing is unsettled', () => {
      const running = reduceChatProjection(initialChatProjection, {
        type: 'remote',
        at,
        segments: remoteOf([lifecycleRow(0, 'admitted', 'run_other'), lifecycleRow(1, 'running', 'run_other')]),
      }).state;
      const settled = reduceChatProjection(initialChatProjection, {
        type: 'remote',
        at,
        segments: remoteOf([lifecycleRow(0, 'admitted', 'run_other'), lifecycleRow(1, 'completed', 'run_other')]),
      }).state;
      const changesAt = selectRunElsewhereChangesAt(running, at + 60_000);

      expect(changesAt).toBe(at + foreignRunAskPullMilliseconds + 1);
      expect(selectRunElsewhereAwaitsPull(running, changesAt! - 1)).toBe(false);
      /* From then on only a pull changes it: the run awaits one, and still holds the chat. */
      expect(selectRunElsewhereAwaitsPull(running, changesAt!)).toBe(true);
      expect(selectRunElsewhere(running, changesAt!)).toBeDefined();
      expect(selectRunElsewhereChangesAt(running, changesAt!)).toBeUndefined();
      expect(selectRunElsewhereChangesAt(settled, at)).toBeUndefined();
      expect(selectRunElsewhereChangesAt(initialChatProjection, at)).toBeUndefined();
    });

    /* Round 16: a far-future foreign clock decides nothing; the reader waits from when it saw the run (round 19: until it asks for pulls). */
    it('waits for the next change from when it saw the run, whatever its clock, and not at all when nothing can change', () => {
      const farAhead = reduceChatProjection(initialChatProjection, {
        type: 'remote',
        at,
        segments: remoteOf([{ ...lifecycleRow(0, 'admitted', 'run_other'), recordedAt: '2027-09-28T00:00:00.000Z' }]),
      }).state;
      const running = reduceChatProjection(initialChatProjection, {
        type: 'remote',
        at,
        segments: remoteOf([lifecycleRow(0, 'admitted', 'run_other')]),
      }).state;

      expect(selectRunElsewhereRecheckDelay(farAhead, at)).toBe(foreignRunAskPullMilliseconds + 1);
      expect(selectRunElsewhereRecheckDelay(running, at)).toBe(foreignRunAskPullMilliseconds + 1);
      expect(selectRunElsewhereRecheckDelay(running, at + foreignRunAskPullMilliseconds + 5)).toBeUndefined();
      expect(selectRunElsewhereRecheckDelay(initialChatProjection, at)).toBeUndefined();
    });

    it('never names this device’s own run, read back from a segment', () => {
      const own = project(runningRows('run_own'), 2);
      const remote = reduceChatProjection(own, {
        type: 'remote',
        at,
        segments: remoteOf(runningRows('run_own')),
      }).state;

      expect(selectRunElsewhere(remote, at)).toBeUndefined();
    });
  });

  it('keeps a device’s run order when its clock moves backwards', () => {
    const rows = [
      { ...lifecycleRow(0, 'admitted', 'run_z'), leaderEpoch: 'earlier', recordedAt: '2026-09-28T00:00:02.000Z' },
      { ...lifecycleRow(0, 'admitted', 'run_a'), leaderEpoch: 'later', recordedAt: '2026-09-28T00:00:01.000Z' },
    ];
    const segment = {
      deviceId: segmentDeviceIdSchema.parse('other-device'),
      bytes: new TextEncoder().encode(rows.map((row) => JSON.stringify(row)).join('\n')),
    };
    const remote = reduceChatProjection(initialChatProjection, { type: 'remote', at: 0, segments: [segment] }).state;

    expect(selectTranscriptSource(remote).map((view) => view.runId)).toEqual(['run_z', 'run_a']);
  });

  describe('selectDisplayedTurnTerminals', () => {
    const user = { id: testMessageId('original-user'), role: 'user', content: 'Original prompt' } as const;
    const steering = { id: testMessageId('steer:command-1'), role: 'user', content: 'Real steering' } as const;
    const rows = (terminal: string, runId = 'run_1') => [
      { ...lifecycleRow(0, 'admitted', runId), admission: { kind: 'tau', turnId: user.id, message: user } },
      lifecycleRow(1, 'running', runId),
      logRow(2, { runId, type: 'message.appended', message: user }),
      logRow(3, {
        runId,
        type: 'message.appended',
        message: { id: 'answer-1', role: 'assistant', content: 'Working' },
      }),
      lifecycleRow(4, terminal, runId),
    ];

    it('reads the ending of the run whose request starts the displayed turn', () => {
      expect(selectDisplayedTurnTerminals(project(rows('cancelled'), 5)).get('original-user')).toBe('cancelled');
      expect(selectDisplayedTurnTerminals(project(rows('completed'), 5)).get('original-user')).toBe('completed');
      expect(selectDisplayedTurnTerminals(project(rows('completed'), 5)).get('someone-else')).toBeUndefined();
    });

    it('reads a steered run’s ending at its steering input, and none at the segment the steering sealed', () => {
      const steered = [
        ...rows('cancelled').slice(0, 4),
        logRow(4, { type: 'message.appended', message: steering }),
        logRow(5, { type: 'message.appended', message: { id: 'answer-2', role: 'assistant', content: 'After' } }),
        lifecycleRow(6, 'cancelled'),
      ];
      const projection = project(steered, steered.length);

      expect(selectDisplayedTurnTerminals(projection).get('steer:command-1')).toBe('cancelled');
      expect(selectDisplayedTurnTerminals(projection).get('original-user')).toBeUndefined();
    });

    it('reads a run another device ran', () => {
      const remote = reduceChatProjection(initialChatProjection, {
        type: 'remote',
        at: 0,
        segments: [
          {
            deviceId: segmentDeviceIdSchema.parse('other-device'),
            bytes: new TextEncoder().encode(
              rows('cancelled', 'run_remote')
                .map((row) => JSON.stringify(row))
                .join('\n'),
            ),
          },
        ],
      }).state;

      expect(selectDisplayedTurnTerminals(remote).get('original-user')).toBe('cancelled');
    });
  });

  it('refolds same-length remote bytes when an earlier row changes but the tail key does not', async () => {
    const remote = readLog('recorded/daemon-reattach-hexnut').slice(0, 3);
    const segment = (rows: readonly AgentLogEvent[]) => [
      {
        deviceId: segmentDeviceIdSchema.parse('other-device'),
        bytes: new TextEncoder().encode(rows.map((row) => JSON.stringify(row)).join('\n')),
      },
    ];
    const before = segment(remote);
    const after = [
      {
        deviceId: segmentDeviceIdSchema.parse('other-device'),
        bytes: new TextEncoder().encode(new TextDecoder().decode(before[0]!.bytes).replace('30mm', '40mm')),
      },
    ];
    expect(after[0]?.bytes.byteLength).toBe(before[0]?.bytes.byteLength);
    expect(new TextDecoder().decode(after[0]!.bytes).split('\n').at(-1)).toBe(
      new TextDecoder().decode(before[0]!.bytes).split('\n').at(-1),
    );
    expect(digestLogSegments(after)).not.toBe(digestLogSegments(before));

    const first = reduceChatProjection(initialChatProjection, { type: 'remote', at: 0, segments: before }).state;
    const second = reduceChatProjection(first, { type: 'remote', at: 0, segments: after }).state;
    expect(second.remote?.views).not.toEqual(first.remote?.views);
    expect(selectTranscript(second)).not.toEqual(selectTranscript(first));
    expect(JSON.stringify(selectTranscript(second))).toContain('40mm');
  });

  it('never revisits a row it already folded: O(1) work per row (L3 D19)', () => {
    const rows = readLog('recorded/daemon-reattach-hexnut-4runs');
    const reads = rows.map(() => 0);
    const watched = rows.map(
      (row, index) =>
        new Proxy(row, {
          get: (target, key, receiver) => {
            reads[index]! += 1;
            return Reflect.get(target, key, receiver) as unknown;
          },
        }),
    );
    let state = initialChatProjection;
    for (const [index, row] of watched.entries()) {
      const before = reads.slice(0, index);
      state = reduceChatProjection(state, { type: 'batch', answer: batch([row], index, rows.length) }).state;
      expect(reads.slice(0, index)).toEqual(before);
    }
    expect(selectPosition(state).cursor).toBe(rows.length);
  });

  it('drops the rows it already holds when a stream replays the log from row 0 (SC-R12)', () => {
    const rows = readLog('recorded/daemon-reattach-hexnut-4runs');
    const held = project(rows.slice(0, 10), 10);
    expect(project(rows, 16, held)).toEqual(project(rows, 1));
    const replayed = reduceChatProjection(held, { type: 'batch', answer: batch(rows.slice(0, 4), 0, rows.length) });
    expect(replayed.state.ledger).toBe(held.ledger);
    expect(replayed.state.openTools).toBe(held.openTools);
    expect(replayed.state.views).toBe(held.views);
    expect(replayed.state.blocks).toBe(held.blocks);
    /* It still learns where the log ends, so it knows it no longer holds all of it. */
    expect(replayed.state.endCursor).toBe(rows.length);
  });

  it('holds the log only once its cursor reaches the end the last answer stated', () => {
    const rows = readLog('recorded/in-project-ping-pong-turn');
    const first = reduceChatProjection(initialChatProjection, {
      type: 'batch',
      answer: batch(rows.slice(0, 16), 0, rows.length),
    }).state;
    expect(selectCaughtUp(first)).toBe(false);
    expect(selectCaughtUp(project(rows, 16))).toBe(true);
  });

  it('keeps what a failed row said until its run’s next lifecycle row', () => {
    const rows = readLog('seeded/legal-attempts');
    const failedAt = rows.findIndex((row) => row.type === 'run.lifecycle' && row.state === 'failed');
    const failed = rows[failedAt]!;
    const detail = failed.type === 'run.lifecycle' ? failed.detail : undefined;
    const atFailure = project(rows.slice(0, failedAt + 1), 1);
    expect(selectRunFailure(atFailure, failed.runId)).toBe(runFailureText(detail));
    expect(selectRunFailure(atFailure, anotherRun)).toBeUndefined();
    const reopened = rows.findIndex((row, index) => index > failedAt && row.type === 'run.lifecycle');
    expect(selectRunFailure(project(rows.slice(0, reopened + 1), 1), failed.runId)).toBeUndefined();
  });

  it('should keep the committed attempt and drop only its terminal marker when a failed run reopens', async () => {
    const rows = readLog('seeded/legal-attempts');
    const failedAt = rows.findIndex((row) => row.type === 'run.lifecycle' && row.state === 'failed');
    const reopenedAt = rows.findIndex(
      (row, index) => index > failedAt && row.type === 'run.lifecycle' && row.state === 'running',
    );
    const pausedAt = rows.findIndex(
      (row, index) => index > reopenedAt && row.type === 'run.lifecycle' && row.state === 'paused',
    );
    const continuedAt = rows.findIndex(
      (row, index) => index > pausedAt && row.type === 'run.lifecycle' && row.state === 'running',
    );
    const { runId } = rows[failedAt]!;
    const failed = project(rows.slice(0, failedAt + 1), 1).views[runId]!;
    expect(chunksOf(failed.chunks).at(-1)?.type).toBe('error');

    const reopened = project(rows.slice(0, reopenedAt + 1), 1).views[runId]!;
    expect(chunksOf(reopened.chunks)).toEqual([
      ...durable(chunksOf(failed.chunks)),
      reopenedEnd,
      { type: 'start-step' },
    ]);
    const paused = project(rows.slice(0, pausedAt + 1), 1).views[runId]!;
    const continued = project(rows.slice(0, continuedAt + 1), 1).views[runId]!;
    expect(chunksOf(continued.chunks).slice(0, chunksOf(paused.chunks).length)).toEqual(chunksOf(paused.chunks));

    const completed = project(rows.slice(0, rows.findIndex((row) => row.type === 'turn.finalized') + 1), 1);
    expect(chunksOf(completed.views[runId]?.chunks).some((chunk) => chunk.type === 'error')).toBe(false);
    const messages = selectTranscript(completed);
    expect(messages.some((message) => message.role === 'assistant')).toBe(true);
  });

  /* The kinetic-desk-toy chat (sanitized): a failed first turn, two regenerates of it — the first stopped by the
   * person, resumed and failed again, the second completed — then a turn orphaned while waiting for approval. */
  it('should keep a stopped turn whole when it resumes, and show a regenerated turn once', async () => {
    const rows = readLog('recorded/kinetic-regenerate-resume');
    const stoppedAt = rows.findIndex((row) => row.type === 'run.lifecycle' && row.state === 'cancelled');
    const { runId } = rows[stoppedAt]!;
    const resumedAt = rows.findIndex(
      (row, index) => index > stoppedAt && row.type === 'run.lifecycle' && row.state === 'running',
    );
    const before = project(rows.slice(0, stoppedAt + 1), 7).views[runId]!;
    const after = project(rows.slice(0, resumedAt + 1), 7).views[runId]!;
    expect(durable(chunksOf(before.chunks)).length).toBeGreaterThan(20);
    expect(chunksOf(after.chunks).slice(0, durable(chunksOf(before.chunks)).length)).toEqual(
      durable(chunksOf(before.chunks)),
    );

    const transcript = selectTranscript(project(rows, 7));
    const users = transcript.filter((message) => message.role === 'user').map((message) => message.id);
    expect(users).toEqual(['msg_1JskO6ClYBK41k3UxSBc9', 'msg_qhR4h2Hntr2ECEKBa5LFy']);
    expect(transcript.map((message) => message.role)).toEqual(['user', 'assistant', 'user', 'assistant']);
  });

  /* Resume everywhere, over every corpus: a reopen never removes durable content, and a rewind leaves each user turn
   * in the transcript at most once. */
  it.each(logs)('should never lose durable chunks to a reopen, nor repeat a user turn, in %s', async (name) => {
    const rows = readLog(name);
    for (const [index, row] of rows.entries()) {
      const before =
        row.type === 'run.lifecycle' && row.state === 'running' ? project(rows.slice(0, index), 1) : undefined;
      const view = before?.views[row.runId];
      if (view?.terminal !== undefined) {
        const after = project(rows.slice(0, index + 1), 1).views[row.runId]!;
        expect(chunksOf(after.chunks).slice(0, durable(chunksOf(view.chunks)).length)).toEqual(
          durable(chunksOf(view.chunks)),
        );
      }
    }
    const transcript = selectTranscript(project(rows, 3));
    const users = transcript.filter((message) => message.role === 'user').map((message) => message.id);
    expect(new Set(users).size).toBe(users.length);
  });

  it('should hide a run whose user turn a regenerate dropped, but keep a turn a compaction evicted', async () => {
    const user = (id: string) => ({ id, role: 'user', content: 'x' });
    const assistant = (id: string) => ({ id, role: 'assistant', content: [{ type: 'text', text: id }] });
    const rows = [
      lifecycleRow(0, 'admitted', 'r1'),
      logRow(1, { runId: 'r1', type: 'message.appended', message: user('u1') }),
      lifecycleRow(2, 'running', 'r1'),
      logRow(3, { runId: 'r1', type: 'message.appended', message: assistant('a1') }),
      lifecycleRow(4, 'completed', 'r1'),
      lifecycleRow(5, 'admitted', 'r2'),
      logRow(6, { runId: 'r2', type: 'message.appended', message: user('u2') }),
      lifecycleRow(7, 'running', 'r2'),
      logRow(8, {
        runId: 'r2',
        type: 'history.compacted',
        evictedMessageIds: [testMessageId('u1'), testMessageId('a1')],
        summary: { id: testMessageId('s1'), role: 'user', content: 'summary' },
      }),
      logRow(9, { runId: 'r2', type: 'message.appended', message: assistant('a2') }),
      logRow(10, {
        runId: 'r2',
        type: 'run.lifecycle',
        state: 'failed',
        attempt: 1,
        detail: { message: 'no', code: 'FATAL_TEST' },
      }),
      lifecycleRow(11, 'admitted', 'r3'),
      logRow(12, {
        runId: 'r3',
        type: 'history.rewound',
        trigger: 'regenerate',
        retainedMessageIds: [testMessageId('s1')],
      }),
      logRow(13, { runId: 'r3', type: 'message.appended', message: user('u2') }),
    ];
    const projection = project(rows, 2);
    expect(selectTranscriptSource(projection).map((run) => run.runId)).toEqual(['r1', 'r3']);
    const transcript = selectTranscript(projection);
    expect(transcript.filter((message) => message.role === 'user')).toHaveLength(2);
  });

  /* Chat UX F2: only the host's record of a take-back leaves a request out; any other cancel keeps it in place. */
  it.each([
    {
      name: 'a take-back',
      detail: { code: 'TURN_WITHDRAWN', message: 'You took this request back.' },
      output: false,
      kept: false,
    },
    { name: 'a steer or close cancel', detail: undefined, output: false, kept: true },
    {
      name: 'a kept turn',
      detail: { code: 'USER_STOPPED', message: 'You stopped this turn.' },
      output: false,
      kept: true,
    },
    {
      name: 'a take-back after output',
      detail: { code: 'TURN_WITHDRAWN', message: 'You took this request back.' },
      output: true,
      kept: true,
    },
  ])('should keep the request of $name in the transcript: $kept', ({ detail, output, kept }) => {
    const rows = [
      lifecycleRow(0, 'admitted', 'r1'),
      logRow(1, {
        runId: 'r1',
        type: 'message.appended',
        message: { id: testMessageId('u1'), role: 'user', content: 'x' },
      }),
      lifecycleRow(2, 'running', 'r1'),
      ...(output
        ? [
            logRow(3, {
              runId: 'r1',
              type: 'message.appended',
              message: { id: testMessageId('a1'), role: 'assistant', content: 'y' },
            }),
          ]
        : [lifecycleRow(3, 'running', 'r1')]),
      logRow(4, {
        runId: 'r1',
        type: 'run.lifecycle',
        state: 'cancelled',
        attempt: 1,
        ...(detail === undefined ? {} : { detail }),
      }),
    ];
    const projection = project(rows, 1);
    expect(projection.views['r1']?.withdrawn).toBe(detail?.code === 'TURN_WITHDRAWN' ? true : undefined);
    expect(selectTranscriptSource(projection).map((run) => run.runId)).toEqual(kept ? ['r1'] : []);
    /* A seed check still sees every request the log holds. */
    expect(selectTranscriptSource(projection, { withRetracted: true }).map((run) => run.runId)).toEqual(['r1']);
  });

  it('should leave out a request another device took back', () => {
    const rows = [
      lifecycleRow(0, 'admitted', 'r1'),
      logRow(1, {
        runId: 'r1',
        type: 'message.appended',
        message: { id: testMessageId('u1'), role: 'user', content: 'x' },
      }),
      logRow(2, {
        runId: 'r1',
        type: 'run.lifecycle',
        state: 'cancelled',
        attempt: 1,
        detail: { code: 'TURN_WITHDRAWN', message: 'You took this request back.' },
      }),
    ];
    const foreign = project(rows, 3);
    const projection: ChatProjection = { ...initialChatProjection, remote: { digest: 'd', views: foreign.views } };
    expect(selectTranscriptSource(projection)).toEqual([]);
  });

  it('should trim only the messages a rewind dropped from a run that keeps its user turn', async () => {
    const user = (id: string) => ({ id, role: 'user', content: 'x' });
    const assistant = (id: string) => ({ id, role: 'assistant', content: [{ type: 'text', text: id }] });
    const rows = [
      lifecycleRow(0, 'admitted', 'r1'),
      logRow(1, { runId: 'r1', type: 'message.appended', message: user('u1') }),
      lifecycleRow(2, 'running', 'r1'),
      logRow(3, { runId: 'r1', type: 'message.appended', message: assistant('a1') }),
      logRow(4, { runId: 'r1', type: 'message.appended', message: assistant('a2') }),
      logRow(5, { runId: 'r1', type: 'run.lifecycle', state: 'failed', attempt: 1, detail: { message: 'no' } }),
      logRow(6, {
        runId: 'r1',
        type: 'history.rewound',
        trigger: 'retry',
        retainedMessageIds: [testMessageId('u1'), testMessageId('a1')],
      }),
    ];
    const projection = project(rows, 1);
    const texts = chunksOf(projection.views['r1']?.chunks)
      .filter((chunk) => chunk.type === 'text-delta')
      .map((chunk) => chunk.delta);
    expect(texts).toEqual(['a1']);
    expect(selectTranscriptSource(projection).map((run) => run.runId)).toEqual(['r1']);
  });

  it('should retain an earlier corrected envelope without keeping a later rewound message', async () => {
    const assistant = (id: string, text: string, checkpoint = false) => ({
      id,
      role: 'assistant',
      content: [{ type: 'text', text }],
      ...(checkpoint ? { metadata: { tauInternal: { kind: 'stream', streamState: 'checkpoint' } } } : {}),
    });
    const rows = [
      lifecycleRow(0, 'admitted', 'r1'),
      logRow(1, {
        runId: 'r1',
        type: 'message.appended',
        message: { id: testMessageId('u1'), role: 'user', content: 'x' },
      }),
      lifecycleRow(2, 'running', 'r1'),
      logRow(3, { runId: 'r1', type: 'message.appended', message: assistant('a1', 'first', true) }),
      ...['first extended', 'first extended again', 'first extended again finally'].map((text, index) =>
        logRow(index + 4, {
          runId: 'r1',
          type: 'message.envelope-replaced',
          messageId: testMessageId('a1'),
          replacement: assistant('a1', text, true),
        }),
      ),
      logRow(7, { runId: 'r1', type: 'message.appended', message: assistant('a2', 'later must disappear') }),
      logRow(8, {
        runId: 'r1',
        type: 'message.envelope-replaced',
        messageId: testMessageId('a1'),
        replacement: assistant('a1', 'corrected first'),
      }),
      logRow(9, {
        runId: 'r1',
        type: 'history.rewound',
        trigger: 'retry',
        retainedMessageIds: [testMessageId('u1'), testMessageId('a1')],
      }),
    ];
    const transcript = selectTranscript(project(rows, 1));
    const reply = transcript.find((message) => message.role === 'assistant');
    expect(reply?.parts.filter((part) => part.type === 'text').map((part) => part.text)).toEqual(['corrected first']);
  });

  it('should remove deleted blocks from an earlier envelope before rewinding its successor', async () => {
    const assistant = (id: string, texts: readonly string[]) => ({
      id,
      role: 'assistant',
      content: texts.map((text) => ({ type: 'text', text })),
    });
    const rows = [
      lifecycleRow(0, 'admitted', 'r1'),
      logRow(1, {
        runId: 'r1',
        type: 'message.appended',
        message: { id: testMessageId('u1'), role: 'user', content: 'x' },
      }),
      lifecycleRow(2, 'running', 'r1'),
      logRow(3, { runId: 'r1', type: 'message.appended', message: assistant('a1', ['retained', 'removed']) }),
      logRow(4, { runId: 'r1', type: 'message.appended', message: assistant('a2', ['rewound']) }),
      logRow(5, {
        runId: 'r1',
        type: 'message.envelope-replaced',
        messageId: testMessageId('a1'),
        replacement: assistant('a1', ['retained']),
      }),
      logRow(6, {
        runId: 'r1',
        type: 'history.rewound',
        trigger: 'retry',
        retainedMessageIds: [testMessageId('u1'), testMessageId('a1')],
      }),
    ];
    const transcript = selectTranscript(project(rows, 1));
    const reply = transcript.find((message) => message.role === 'assistant');
    expect(reply?.parts.filter((part) => part.type === 'text').map((part) => part.text)).toEqual(['retained']);
  });

  it.each([
    {
      name: 'array text to a shorter string',
      before: [
        { type: 'text', text: 'long original' },
        { type: 'text', text: 'removed' },
      ],
      after: 'short',
      expected: [{ type: 'text', text: 'short' }],
    },
    {
      name: 'text to thinking at the same index and prefix',
      before: [{ type: 'text', text: 'same prefix' }],
      after: [{ type: 'thinking', thinking: 'same prefix' }],
      expected: [{ type: 'reasoning', text: 'same prefix' }],
    },
  ])('should replace a checkpoint changing $name', async ({ before, after, expected }) => {
    const assistant = (content: unknown) => ({
      id: testMessageId('a1'),
      role: 'assistant',
      content,
      metadata: { tauInternal: { kind: 'stream', streamState: 'checkpoint' } },
    });
    const rows = [
      lifecycleRow(0, 'admitted'),
      logRow(1, { type: 'message.appended', message: { id: testMessageId('u1'), role: 'user', content: 'x' } }),
      lifecycleRow(2, 'running'),
      logRow(3, { type: 'message.appended', message: assistant(before) }),
      logRow(4, { type: 'message.envelope-replaced', messageId: testMessageId('a1'), replacement: assistant(after) }),
    ];
    const transcript = selectTranscript(project(rows, 1));
    const reply = transcript.find((message) => message.role === 'assistant');
    expect(
      reply?.parts
        .filter((part) => part.type === 'text' || part.type === 'reasoning')
        .map(({ type, text }) => ({ type, text })),
    ).toEqual(expected);
  });

  it('should correct an envelope in a sealed steering segment without moving it to the active segment', async () => {
    const assistant = (id: string, text: string) => ({ id, role: 'assistant', content: text });
    const rows = [
      lifecycleRow(0, 'admitted'),
      logRow(1, {
        type: 'message.appended',
        message: { id: testMessageId('u1'), role: 'user', content: 'Original prompt' },
      }),
      lifecycleRow(2, 'running'),
      logRow(3, { type: 'message.appended', message: assistant('a1', 'Original answer') }),
      logRow(4, {
        type: 'message.appended',
        message: { id: testMessageId('steer:1'), role: 'user', content: 'Steering' },
      }),
      logRow(5, { type: 'message.appended', message: assistant('a2', 'Active answer') }),
      logRow(6, {
        type: 'message.envelope-replaced',
        messageId: testMessageId('a1'),
        replacement: assistant('a1', 'Corrected answer'),
      }),
    ];
    const transcript = selectTranscript(project(rows, 1));
    expect(
      transcript.map((message) =>
        message.parts
          .filter((part) => part.type === 'text')
          .map((part) => part.text)
          .join(''),
      ),
    ).toEqual(['Original prompt', 'Corrected answer', 'Steering', 'Active answer']);
  });

  it('should trim a rewind prefix ending inside a sealed steering segment', async () => {
    const assistant = (id: string, text: string) => ({ id, role: 'assistant', content: text });
    const rows = [
      lifecycleRow(0, 'admitted'),
      logRow(1, {
        type: 'message.appended',
        message: { id: testMessageId('u1'), role: 'user', content: 'Original prompt' },
      }),
      lifecycleRow(2, 'running'),
      logRow(3, { type: 'message.appended', message: assistant('a1', 'Retained answer') }),
      logRow(4, { type: 'message.appended', message: assistant('a2', 'Dropped answer') }),
      logRow(5, {
        type: 'message.appended',
        message: { id: testMessageId('steer:1'), role: 'user', content: 'Dropped steering' },
      }),
      logRow(6, { type: 'message.appended', message: assistant('a3', 'Dropped active answer') }),
      lifecycleRow(7, 'admitted', 'run_2'),
      logRow(8, {
        runId: 'run_2',
        type: 'history.rewound',
        trigger: 'retry',
        retainedMessageIds: [testMessageId('u1'), testMessageId('a1')],
      }),
    ];
    const transcript = selectTranscript(project(rows, 1));
    expect(
      transcript
        .filter((message) => message.role === 'assistant')
        .flatMap((message) => message.parts.filter((part) => part.type === 'text').map((part) => part.text)),
    ).toEqual(['Retained answer']);
  });

  it('should retain visible compaction-evicted messages inside a sealed steering segment', async () => {
    const rows = [
      lifecycleRow(0, 'admitted'),
      logRow(1, {
        type: 'message.appended',
        message: { id: testMessageId('u1'), role: 'user', content: 'Original prompt' },
      }),
      lifecycleRow(2, 'running'),
      logRow(3, {
        type: 'message.appended',
        message: { id: testMessageId('a1'), role: 'assistant', content: 'Visible original answer' },
      }),
      logRow(4, {
        type: 'message.appended',
        message: { id: testMessageId('steer:1'), role: 'user', content: 'Dropped steering' },
      }),
      logRow(5, {
        type: 'history.compacted',
        evictedMessageIds: [testMessageId('u1'), testMessageId('a1')],
        summary: { id: testMessageId('summary'), role: 'user', content: 'Provider-only summary' },
      }),
      lifecycleRow(6, 'admitted', 'run_2'),
      logRow(7, {
        runId: 'run_2',
        type: 'history.rewound',
        trigger: 'retry',
        retainedMessageIds: [testMessageId('summary')],
      }),
    ];
    const transcript = selectTranscript(project(rows, 1));
    expect(
      transcript.flatMap((message) => message.parts.filter((part) => part.type === 'text').map((part) => part.text)),
    ).toEqual(['Original prompt', 'Visible original answer']);
  });

  it('should keep a turn a compaction evicted even when a rewind drops its summary', () => {
    const user = (id: string) => ({ id, role: 'user', content: 'x' });
    const assistant = (id: string) => ({ id, role: 'assistant', content: [{ type: 'text', text: id }] });
    const rows = [
      lifecycleRow(0, 'admitted', 'r1'),
      logRow(1, { runId: 'r1', type: 'message.appended', message: user('u1') }),
      lifecycleRow(2, 'running', 'r1'),
      logRow(3, { runId: 'r1', type: 'message.appended', message: assistant('a1') }),
      lifecycleRow(4, 'completed', 'r1'),
      lifecycleRow(5, 'admitted', 'r2'),
      logRow(6, {
        runId: 'r2',
        type: 'history.compacted',
        evictedMessageIds: [testMessageId('u1'), testMessageId('a1')],
        summary: { id: testMessageId('s1'), role: 'user', content: 'summary' },
      }),
      logRow(7, { runId: 'r2', type: 'history.rewound', trigger: 'edit', retainedMessageIds: [] }),
    ];
    expect(selectTranscriptSource(project(rows, 1)).map((run) => run.runId)).toEqual(['r1', 'r2']);
  });

  it('should not repeat streamed text when a resumed run replays an earlier envelope', async () => {
    const assistant = (text: string) => ({
      id: testMessageId('a1'),
      role: 'assistant',
      content: [{ type: 'text', text }],
    });
    const rows = [
      lifecycleRow(0, 'admitted', 'r1'),
      logRow(1, {
        runId: 'r1',
        type: 'message.appended',
        message: { id: testMessageId('u1'), role: 'user', content: 'x' },
      }),
      lifecycleRow(2, 'running', 'r1'),
      logRow(3, { runId: 'r1', type: 'message.appended', message: assistant('hello') }),
      logRow(4, { runId: 'r1', type: 'run.lifecycle', state: 'cancelled', attempt: 1, detail: { message: 'stop' } }),
      lifecycleRow(5, 'running', 'r1'),
      logRow(6, {
        runId: 'r1',
        type: 'message.envelope-replaced',
        messageId: testMessageId('a1'),
        replacement: assistant('hello'),
      }),
    ];
    const transcript = selectTranscript(project(rows, 1));
    const message = transcript.find((entry) => entry.role === 'assistant');
    expect(message?.parts.filter((part) => part.type === 'text').map((part) => part.text)).toEqual(['hello']);
  });

  it('keeps the newest row that asks for the person, and never a cancelled run (PV-S8)', () => {
    const rows = readLog('seeded/cancel-after-settled-pause');
    const requested = rows.findIndex((row) => row.type === 'interrupt.recorded' && row.phase === 'requested');
    const key = (index: number) => ({ leaderEpoch: rows[index]!.leaderEpoch, sequence: rows[index]!.sequence });
    expect(selectAttentionRow(project(rows.slice(0, requested), 1))).toBeUndefined();
    expect(selectAttentionRow(project(rows.slice(0, requested + 1), 1))).toEqual(key(requested));
    /* The run is cancelled after its pause: the interrupt it opened is still the newest attention row. */
    expect(selectAttentionRow(project(rows, 1))).toEqual(key(requested));
    const completed = readLog('recorded/in-project-ping-pong-turn');
    const last = completed.findLastIndex((row) => row.type === 'run.lifecycle' && row.state === 'completed');
    expect(selectAttentionRow(project(completed, 7))).toEqual({
      leaderEpoch: completed[last]!.leaderEpoch,
      sequence: completed[last]!.sequence,
    });
  });

  it('reads a turn’s revision facts from its newest attempt: terminal row, then settlement (PV-S9)', () => {
    const rows = readLog('recorded/in-project-ping-pong-turn');
    const first = rows.find((row) => row.type === 'turn.finalized')!;
    const settledAt = rows.indexOf(first);
    expect(selectTurnRevision(project(rows.slice(0, 1), 1), first.turnId)).toBeUndefined();
    expect(selectTurnRevision(project(rows.slice(0, settledAt - 1), 1), first.turnId)).toEqual({
      attempt: 1,
      hasChanges: false,
      isWaiting: false,
    });
    /* The terminal row is folded and the settlement row is not: the save is on its way. */
    expect(selectTurnRevision(project(rows.slice(0, settledAt), 1), first.turnId)).toEqual({
      attempt: 1,
      hasChanges: false,
      terminal: 'completed',
      isWaiting: false,
    });
    expect(selectTurnRevision(project(rows, 7), first.turnId)).toEqual({
      attempt: 1,
      hasChanges: false,
      terminal: 'completed',
      isWaiting: false,
      settlement: { type: 'turn.finalized', revisionId: first.revisionId },
    });
    const last = rows.findLast((row) => row.type === 'turn.finalized')!;
    expect(selectTurnRevision(project(rows, 7), last.turnId)?.settlement).toEqual({ type: 'turn.finalized' });
    expect(selectTurnRevision(project(rows, 7), exampleId(turnIdSchema, 'another-turn'))).toBeUndefined();
  });

  it.each([true, false])('retains only a verified earlier result across run IDs (proof=%s)', (verified) => {
    const rows = [
      lifecycleRow(0, 'admitted'),
      logRow(1, { type: 'message.appended', message: { id: testMessageId('u1'), role: 'user', content: 'Edit' } }),
      lifecycleRow(2, 'running'),
      logRow(
        3,
        verified
          ? {
              type: 'turn.changed',
              chatId: testChatId('chat-1'),
              turnId: testTurnId('u1'),
              attempt: 1,
              checkoutId: 'live',
            }
          : { type: 'message.appended', message: { id: testMessageId('a1'), role: 'assistant', content: 'Done' } },
      ),
      lifecycleRow(4, 'completed'),
      logRow(5, {
        type: 'turn.finalized',
        chatId: testChatId('chat-1'),
        projectId: 'p',
        turnId: testTurnId('u1'),
        attempt: 1,
        revisionId: 'rev-5',
        changedPaths: [],
        runIds: ['run_1'],
        trigger: 'turn',
      }),
      lifecycleRow(6, 'admitted', 'run_2'),
      logRow(7, {
        type: 'message.appended',
        runId: 'run_2',
        message: { id: testMessageId('u1'), role: 'user', content: 'Edit' },
      }),
      lifecycleRow(8, 'running', 'run_2'),
    ];
    const selected = selectTurnRevision(project(rows, 1), turnU1);
    expect(selected?.hasChanges).toBe(false);
    expect(selected?.previousRevisionId).toBe(verified ? 'rev-5' : undefined);
  });

  it('keeps a turn waiting while its attempt is paused on an interrupt (PV-S9)', () => {
    const rows = [
      lifecycleRow(0, 'admitted'),
      logRow(1, { type: 'message.appended', message: { id: testMessageId('u1'), role: 'user', content: 'Add holes' } }),
      lifecycleRow(2, 'running'),
    ];
    expect(selectTurnRevision(project(rows, 1), turnU1)?.isWaiting).toBe(false);
    const asked = [
      ...rows,
      logRow(3, { type: 'interrupt.recorded', interruptId: 'i1', phase: 'requested', reason: 'approval' }),
    ];
    expect(selectTurnRevision(project(asked, 1), turnU1)?.isWaiting).toBe(true);
    expect(selectTurnRevision(project([...asked, lifecycleRow(4, 'paused')], 1), turnU1)?.isWaiting).toBe(true);
  });

  it('discards a batch that does not start at its cursor, and asks for it again', () => {
    const rows = readLog('recorded/in-project-ping-pong-turn');
    const state = project(rows.slice(0, 5), 5);
    const skipped = reduceChatProjection(state, { type: 'batch', answer: batch(rows.slice(6, 9), 6, rows.length) });
    expect(skipped.state.ledger).toBe(state.ledger);
    expect(skipped.emit).toEqual({ type: 'stale' });
  });

  it('resets and asks for a reread when the host refuses the reader’s identity', () => {
    const state = project(readLog('recorded/in-project-ping-pong-turn'), 44);
    const refused = reduceChatProjection(state, {
      type: 'batch',
      answer: { status: 'refused', reason: 'identity-mismatch' },
    });
    expect(refused.state).toEqual({ ...initialChatProjection, resetVersion: state.resetVersion + 1 });
    expect(refused.emit).toEqual({ type: 'reread' });
    const unreadable = reduceChatProjection(state, {
      type: 'batch',
      answer: { status: 'refused', reason: 'unreadable' },
    });
    expect(unreadable.state.fault).toBe('unreadable');
  });

  it('keeps a context that survives a JSON round trip', () => {
    const state = project(readLog('recorded/daemon-reattach-hexnut-4runs'), 16);
    // oxlint-disable-next-line unicorn/prefer-structured-clone -- the JSON round trip is what this row proves.
    expect(JSON.parse(JSON.stringify(state))).toEqual(state);
  });

  it('ignores @xstate.init and every foreign event (MC-R20)', () => {
    expect(foreignEventChanges(chatProjectionLogic)).toEqual([]);
  });

  it('emits a reread as an actor', () => {
    const actor = createActor(chatProjectionLogic).start();
    const emitted: string[] = [];
    actor.on('reread', (event) => emitted.push(event.type));
    actor.send({ type: 'batch', answer: { status: 'refused', reason: 'cursor-ahead' } });
    expect(emitted).toEqual(['reread']);
    actor.stop();
  });
});

/* D1 (T1, T4): where the SDK reader rejected the whole transcript, the fold skips the chunk that does not fit. */
it('should skip an output with no call and keep the run around it', () => {
  const projection = project(
    [
      lifecycleRow(0, 'admitted'),
      logRow(1, {
        type: 'message.appended',
        message: { id: testMessageId('prefix'), role: 'assistant', content: 'Before malformed tool' },
      }),
      logRow(2, {
        type: 'message.appended',
        message: {
          id: testMessageId('orphan'),
          role: 'tool-output',
          toolCallId: testToolCallId('missing-input'),
          toolName: 'read',
          content: 'result',
          isError: false,
        },
      }),
      lifecycleRow(3, 'completed'),
    ],
    1,
  );
  expect(selectTranscript(projection)).toEqual([
    expect.objectContaining({
      id: 'run_1',
      parts: [expect.objectContaining({ type: 'text', text: 'Before malformed tool' }), { type: 'step-start' }],
    }),
  ]);
});

it('should retain failed-run history and finalize its interrupted tool tail', async () => {
  const projection = project(
    [
      lifecycleRow(0, 'admitted'),
      logRow(1, {
        type: 'message.appended',
        message: {
          id: testMessageId('input'),
          role: 'tool-input',
          toolCallId: testToolCallId('interrupted'),
          toolName: 'read',
          content: { file: 'main.ts' },
        },
      }),
      lifecycleRow(2, 'failed'),
    ],
    1,
  );
  const messages = selectTranscript(projection);
  expect(messages).toHaveLength(1);
  expect(messages[0]?.parts).toContainEqual(
    expect.objectContaining({
      type: 'tool-read',
      toolCallId: testToolCallId('interrupted'),
      state: 'output-error',
      input: { file: 'main.ts' },
    }),
  );
});

describe('compact captured projection parity', () => {
  const redeliveredRunning = lifecycleRow(1, 'running');
  const redeliveredAdmission = lifecycleRow(0, 'admitted');
  const redeliveredSteering = logRow(4, {
    type: 'message.appended',
    message: { id: testMessageId('steer:duplicate'), role: 'user', content: 'Real steering' },
  });
  const redeliveredMessage = logRow(5, {
    type: 'message.appended',
    message: { id: testMessageId('answer-after'), role: 'assistant', content: 'After steering' },
  });
  const duplicateCases = [
    {
      name: 'duplicate old lifecycle cannot reopen a completed presentation',
      rows: [
        redeliveredAdmission,
        redeliveredRunning,
        lifecycleRow(2, 'completed'),
        redeliveredAdmission,
        redeliveredRunning,
      ],
      verify(projection: ChatProjection) {
        expect.soft(projection.ledger.runs['run_1']?.lifecycle).toBe('completed');
        expect.soft(projection.views['run_1']?.terminal).toBe('completed');
        expect
          .soft(chunksOf(projection.views['run_1']?.chunks).filter((chunk) => chunk.type === 'finish'))
          .toHaveLength(1);
      },
    },
    {
      name: 'duplicate opaque boundary cannot revive an earlier running row',
      rows: [
        redeliveredAdmission,
        redeliveredRunning,
        logRow(2, { type: 'future.presentation' }),
        lifecycleRow(3, 'completed'),
        logRow(2, { type: 'future.presentation' }),
        redeliveredRunning,
      ],
      verify(projection: ChatProjection) {
        expect.soft(projection.ledger.runs['run_1']?.lifecycle).toBe('completed');
        expect.soft(projection.views['run_1']?.terminal).toBe('completed');
        expect.soft(projection.ledger.terms['g1']?.lastSequence).toBe(3);
        expect
          .soft(chunksOf(projection.views['run_1']?.chunks).filter((chunk) => chunk.type === 'finish'))
          .toHaveLength(1);
      },
    },
    {
      name: 'duplicate steering and assistant cannot add a second segment or message',
      rows: [
        redeliveredAdmission,
        redeliveredRunning,
        logRow(2, {
          type: 'message.appended',
          message: { id: testMessageId('original-user'), role: 'user', content: 'Original prompt' },
        }),
        logRow(3, {
          type: 'message.appended',
          message: { id: testMessageId('answer-before'), role: 'assistant', content: 'Before steering' },
        }),
        redeliveredSteering,
        redeliveredMessage,
        lifecycleRow(6, 'completed'),
        redeliveredSteering,
        redeliveredMessage,
      ],
      expectedTranscript: {
        ids: ['original-user', 'run_1', 'steer:duplicate', 'run_1:steer:duplicate'],
        texts: ['Original prompt', 'Before steering', 'Real steering', 'After steering'],
      },
      verify(projection: ChatProjection) {
        expect.soft(projection.views['run_1']?.segments).toHaveLength(1);
        expect.soft(projection.views['run_1']?.terminal).toBe('completed');
      },
    },
  ];
  const compactCases = [
    ...duplicateCases.flatMap((fixture) => [1, 16].map((pageSize) => ({ ...fixture, pageSize }))),
    ...logs.map((name) => ({ name, rows: readLog(name) })),
    {
      name: 'sealed correction, compaction and partial rewind',
      rows: [
        lifecycleRow(0, 'admitted'),
        logRow(1, {
          type: 'message.appended',
          message: { id: testMessageId('u1'), role: 'user', content: 'Original prompt' },
        }),
        lifecycleRow(2, 'running'),
        logRow(3, {
          type: 'message.appended',
          message: {
            id: testMessageId('a1'),
            role: 'assistant',
            content: [
              { type: 'text', text: 'original' },
              { type: 'text', text: 'remove' },
            ],
          },
        }),
        logRow(4, {
          type: 'message.appended',
          message: { id: testMessageId('a2'), role: 'assistant', content: 'later answer' },
        }),
        logRow(5, {
          type: 'message.appended',
          message: { id: testMessageId('steer:1'), role: 'user', content: 'Steer' },
        }),
        logRow(6, {
          type: 'message.envelope-replaced',
          messageId: testMessageId('a1'),
          replacement: { id: testMessageId('a1'), role: 'assistant', content: 'corrected' },
        }),
        logRow(7, {
          type: 'history.compacted',
          evictedMessageIds: [testMessageId('u1'), testMessageId('a1')],
          summary: { id: testMessageId('summary'), role: 'user', content: 'summary' },
        }),
        logRow(8, { type: 'history.rewound', retainedMessageIds: [testMessageId('summary')], trigger: 'regenerate' }),
      ],
    },
    {
      name: 'independent rewind and opaque history rows',
      rows: [
        lifecycleRow(0, 'admitted'),
        logRow(1, {
          type: 'message.appended',
          message: { id: testMessageId('u1'), role: 'user', content: 'Original prompt' },
        }),
        logRow(2, {
          type: 'message.appended',
          message: { id: testMessageId('a1'), role: 'assistant', content: 'Original answer' },
        }),
        logRow(3, {
          type: 'run.lifecycle',
          state: 'admitted',
          admission: { rewind: { retainedMessageIds: [testMessageId('u1')] } },
        }),
        logRow(4, { type: 'future.presentation', content: 'opaque' }),
        logRow(5, {
          type: 'message.appended',
          message: { id: testMessageId('future'), role: 'future-role', content: 'opaque history' },
        }),
      ],
    },
    {
      name: 'physical duplicate known and opaque rows',
      rows: [
        lifecycleRow(0, 'admitted'),
        lifecycleRow(0, 'admitted'),
        logRow(1, { type: 'future.presentation' }),
        logRow(1, { type: 'future.presentation' }),
        { ...lifecycleRow(2, 'running'), commandId: 'after-physical-duplicates' },
      ],
    },
  ];
  it.each(compactCases)(
    'should preserve all visible and ledger facts from the actual host for $name',
    async (fixture) => {
      const { rows } = fixture;
      const pageSize = 'pageSize' in fixture ? fixture.pageSize : undefined;
      const root = await mkdtemp(join(tmpdir(), 'tau-render-compact-'));
      const directory = join(root, '.tau/chats/parity');
      await mkdir(directory, { recursive: true });
      await writeFile(join(directory, 'events.jsonl'), rows.map((row) => JSON.stringify(row)).join('\n') + '\n');
      const model = { id: 'fixture-model', providerKind: 'vertexai', contextWindow: 200_000, maxTokens: 4096 } as const;
      const launcher = createAgentLauncher({
        chats: createNodeChatStore({ workspaceRoot: root }),
        model,
        modelTransport: createTauCloudGatewayModelTransport({
          baseUrl: 'https://gateway.example',
          model,
          auth: () => 'unused',
          fetch: async () => {
            throw new Error('Projection parity must not invoke a model.');
          },
        }),
        credential: () => ({ mode: 'session' }),
        systemPrompt: 'You are Tau.',
        toolRegistry: { list: () => [], invoke: async () => ({ content: 'unused', isError: true }) },
      });
      const actor = createActor(chatProjectionLogic).start();
      try {
        let raw = project(rows, pageSize ?? 7);
        let validated = false;
        for await (const frame of launcher.catchUp({
          chatId: testChatId('parity'),
          limit: pageSize ?? 1,
          maxBytes: 1024 * 1024,
        })) {
          if (frame.type === 'page') {
            const event = { type: 'facts', answer: frame.answer };
            actor.send(event);
          } else if (frame.type === 'validated') {
            expect(frame.position.cursor).toBe(rows.length);
            expect(frame.observedEndCursor).toBe(rows.length);
            const last = rows.at(-1);
            expect(frame.position.last).toEqual({ leaderEpoch: last?.leaderEpoch, sequence: last?.sequence });
            const answer: Extract<ChatProjectionReadAnswer, { status: 'batch' }> = {
              status: 'batch',
              cursor: rows.length,
              nextCursor: rows.length,
              endCursor: rows.length,
              events: [],
              sourceGeneration: frame.position.sourceGeneration,
              sourceHealth: frame.health,
            };
            actor.send({ type: 'batch', answer });
            raw = reduceChatProjection(raw, { type: 'batch', answer }).state;
            validated = true;
          } else {
            throw new Error(`Unexpected catch-up refusal: ${frame.answer.reason}`);
          }
        }
        expect(validated).toBe(true);
        const compact = actor.getSnapshot().context;
        expect(compact.ledger.position.cursor).toBe(rows.length);
        expect(raw.ledger.position.cursor).toBe(rows.length);
        const lastPhysical = rows.at(-1);
        expect(compact.ledger.position.last).toEqual({
          leaderEpoch: lastPhysical?.leaderEpoch,
          sequence: lastPhysical?.sequence,
        });
        if ('verify' in fixture) {
          fixture.verify(raw);
          fixture.verify(compact);
        }
        if ('expectedTranscript' in fixture && fixture.expectedTranscript !== undefined) {
          for (const messages of await Promise.all([selectTranscript(raw), selectTranscript(compact)])) {
            expect.soft(messages.map((message) => message.id)).toEqual(fixture.expectedTranscript.ids);
            expect
              .soft(
                messages.map((message) =>
                  message.parts
                    .filter((part) => part.type === 'text')
                    .map((part) => part.text)
                    .join(''),
                ),
              )
              .toEqual(fixture.expectedTranscript.texts);
          }
        }
        expect(compact.ledger).toEqual(raw.ledger);
        expect(compact.openTools).toEqual(raw.openTools);
        expect(compact.failure).toEqual(raw.failure);
        expect(compact.attentionRow).toEqual(raw.attentionRow);
        expect(selectTranscript(compact)).toEqual(selectTranscript(raw));
      } finally {
        actor.stop();
        await launcher.close();
        await rm(root, { recursive: true, force: true });
      }
    },
  );
});

it('should retain uncommitted live output when a different historical run is corrected', () => {
  const message = (content: string) => ({
    id: testMessageId('a1'),
    role: 'assistant',
    content,
    metadata: { tauInternal: { kind: 'stream', streamState: 'checkpoint' } },
  });
  const base = project(
    [
      lifecycleRow(0, 'admitted'),
      logRow(1, { type: 'message.appended', message: message('old answer') }),
      lifecycleRow(2, 'admitted', 'active-run'),
      lifecycleRow(3, 'running', 'active-run'),
    ],
    1,
  );
  const live = reduceChatProjection(base, {
    type: 'live',
    event: {
      type: 'text-delta',
      chatId: testChatId('chat_1'),
      runId: storedRunIdSchema.parse('active-run'),
      messageId: testMessageId('new-message'),
      contentIndex: 0,
      delta: 'Uncommitted',
      offset: 0,
    },
  }).state;
  const next = reduceChatProjection(live, {
    type: 'batch',
    answer: batch(
      [
        logRow(4, {
          type: 'message.envelope-replaced',
          messageId: testMessageId('a1'),
          replacement: message('corrected'),
        }),
      ],
      4,
      5,
    ),
  }).state;
  expect(next.live).toBe(live.live);
});

const retainedPresentation = () => {
  const rows = [
    lifecycleRow(0, 'admitted'),
    lifecycleRow(1, 'running'),
    logRow(2, {
      type: 'message.appended',
      message: { id: testMessageId('durable-text'), role: 'assistant', content: 'Retained answer.' },
    }),
    logRow(3, {
      type: 'message.appended',
      message: {
        id: testMessageId('pending-tool'),
        role: 'tool-input',
        toolCallId: testToolCallId('pending-call'),
        toolName: 'read',
        content: { path: 'main.ts' },
      },
    }),
  ];
  const folded = reduceChatProjection(initialChatProjection, {
    type: 'batch',
    answer: {
      status: 'batch',
      events: rows,
      cursor: 0,
      nextCursor: rows.length,
      endCursor: rows.length,
      sourceGeneration: 'retained-source',
      sourceHealth: { historyIntact: true, newerHistory: false, quarantined: false },
    },
  }).state;
  const { state } = reduceChatProjection(folded, {
    type: 'live',
    event: {
      type: 'text-delta',
      chatId: testChatId('chat_1'),
      runId: storedRunIdSchema.parse('run_1'),
      messageId: testMessageId('live-text'),
      contentIndex: 0,
      delta: 'Still arriving.',
      offset: 0,
    },
  });
  return { state, rows };
};

describe('presentation identity for semantically empty observations', () => {
  it.each([
    { duplicate: false, damaged: false },
    { duplicate: false, damaged: true },
    { duplicate: true, damaged: false },
    { duplicate: true, damaged: true },
  ])('should retain presentation identities for duplicate=$duplicate damaged=$damaged', ({ duplicate, damaged }) => {
    const { state, rows } = retainedPresentation();
    expect(Object.keys(state.blocks)).not.toHaveLength(0);
    expect(Object.keys(state.views)).not.toHaveLength(0);
    expect(state.openTools['pending-call']).toEqual({ runId: 'run_1', toolName: 'read' });
    expect(state.live?.runId).toBe('run_1');
    const events = duplicate ? [rows[3]!] : [];
    const endCursor = rows.length + events.length;
    const sourceHealth = { historyIntact: !damaged, newerHistory: false, quarantined: damaged };
    const next = reduceChatProjection(state, {
      type: 'batch',
      answer: {
        status: 'batch',
        events,
        cursor: rows.length,
        nextCursor: endCursor,
        endCursor,
        sourceGeneration: 'retained-source',
        sourceHealth,
      },
    }).state;

    expect.soft(next.blocks).toBe(state.blocks);
    expect.soft(next.views).toBe(state.views);
    expect.soft(next.live).toBe(state.live);
    expect.soft(next.openTools).toBe(state.openTools);
    expect.soft(next.views['run_1']?.chunks).toBe(state.views['run_1']?.chunks);
    expect(next.sourceHealth).toBe(sourceHealth);
    expect(next.ledger.historyIntact).toBe(!damaged);
    expect(next.ledger.position).toEqual({ ...state.ledger.position, cursor: endCursor });
    expect(next.endCursor).toBe(endCursor);
    expect(next.resetVersion).toBe(state.resetVersion);
  });

  it('should preserve authority refusal and reset behavior for an empty observation', () => {
    const { state, rows } = retainedPresentation();
    const changed = reduceChatProjection(state, {
      type: 'batch',
      answer: {
        status: 'batch',
        events: [],
        cursor: rows.length,
        nextCursor: rows.length,
        endCursor: rows.length,
        sourceGeneration: 'replacement-source',
        sourceHealth: { historyIntact: true, newerHistory: false, quarantined: false },
      },
    });
    expect(changed.emit).toEqual({ type: 'reread' });
    expect(changed.state.ledger.position.cursor).toBe(0);
    expect(changed.state.resetVersion).toBe(state.resetVersion + 1);
    expect(changed.state.views).toEqual({});
    expect(changed.state.live).toBeUndefined();
    expect(changed.state.sourceHealth).toBeUndefined();

    const unreadable = reduceChatProjection(state, {
      type: 'batch',
      answer: { status: 'refused', reason: 'unreadable' },
    });
    expect(unreadable.state.fault).toBe('unreadable');
    expect(unreadable.state.views).toBe(state.views);
    expect(unreadable.state.blocks).toBe(state.blocks);
    expect(unreadable.state.ledger).toBe(state.ledger);
  });
});

it.each(['live delta', 'durable checkpoint'] as const)(
  'should leave completed blocks untouched when a long active run receives a %s',
  (delivery) => {
    let state = project([lifecycleRow(0, 'admitted'), lifecycleRow(1, 'running')], 1);
    for (let index = 0; index < 64; index++) {
      state = reduceChatProjection(state, {
        type: 'live',
        event: {
          type: 'text-end',
          chatId: testChatId('chat_1'),
          runId: storedRunIdSchema.parse('run_1'),
          messageId: testMessageId(`completed-${index}`),
          contentIndex: 0,
          content: `Completed block ${index}.`,
        },
      }).state;
    }
    state = reduceChatProjection(state, {
      type: 'live',
      event: {
        type: 'text-delta',
        chatId: testChatId('chat_1'),
        runId: storedRunIdSchema.parse('run_1'),
        messageId: testMessageId('active-tail'),
        contentIndex: 0,
        delta: 'Tail',
        offset: 0,
      },
    }).state;
    if (delivery === 'durable checkpoint') {
      // A checkpoint never changes an anchored block (D6): the subscription that anchored it is replaced first.
      state = reduceChatProjection(state, { type: 'unanchor-live' }).state;
    }
    const previous = state;
    const previousLive = previous.live!;
    const tailKey = JSON.stringify(['run_1', 'active-tail', 0]);
    const completed = Object.entries(previousLive.blocks).filter(([key]) => key !== tailKey);
    expect(completed).toHaveLength(64);
    const historicalContentReads = { count: 0 };
    for (const [, block] of completed) {
      const retainedContent = block.content;
      Object.defineProperty(block, 'content', {
        configurable: true,
        enumerable: true,
        get: () => {
          historicalContentReads.count++;
          return retainedContent;
        },
      });
    }
    const next =
      delivery === 'live delta'
        ? reduceChatProjection(previous, {
            type: 'live',
            event: {
              type: 'text-delta',
              chatId: testChatId('chat_1'),
              runId: storedRunIdSchema.parse('run_1'),
              messageId: testMessageId('active-tail'),
              contentIndex: 0,
              delta: ' suffix',
              offset: 4,
            },
          }).state
        : reduceChatProjection(previous, {
            type: 'batch',
            answer: batch(
              [
                logRow(2, {
                  type: 'message.appended',
                  message: {
                    id: testMessageId('active-tail'),
                    role: 'assistant',
                    content: 'Tail suffix',
                    metadata: { tauInternal: { kind: 'stream', streamState: 'checkpoint' } },
                  },
                }),
              ],
              2,
              3,
            ),
          }).state;
    // A tail update has no semantic dependency on any completed block's content.
    expect.soft(historicalContentReads.count).toBe(0);
    expect(previous.live).toBe(previousLive);
    expect(previousLive.blocks[tailKey]?.content).toBe('Tail');
    expect(next.live?.blocks[tailKey]?.content).toBe('Tail suffix');
    expect(next.live?.blocks[tailKey]).not.toBe(previousLive.blocks[tailKey]);
    for (const [key, block] of completed) {
      expect.soft(next.live?.blocks[key]).toBe(block);
      expect(block.closed).toBe(true);
      expect(block.content).toMatch(/^Completed block \d+\.$/u);
    }
    expect(chunksOf(next.live!.chunks)).toContainEqual(
      expect.objectContaining({
        type: 'text-delta',
        id: 'active-tail:text:0',
        delta: ' suffix',
      }),
    );
  },
);

it.each(['text', 'thinking'] as const)(
  'should isolate old %s blocks across checkpoints, corrections and late frames',
  (kind) => {
    const identity = {
      chatId: testChatId('chat_1'),
      runId: storedRunIdSchema.parse('run_1'),
      messageId: testMessageId('streamed'),
      contentIndex: 0,
    };
    const key = JSON.stringify(['run_1', 'streamed', 0]);
    const active = project([lifecycleRow(0, 'admitted'), lifecycleRow(1, 'running')], 1);
    const first = reduceChatProjection(active, {
      type: 'live',
      event: { ...identity, type: kind === 'text' ? 'text-delta' : 'thinking-delta', delta: 'base', offset: 0 },
    }).state;
    const firstSnapshot = JSON.stringify(first);
    const checkpoint = reduceChatProjection(first, {
      type: 'batch',
      answer: batch(
        [
          logRow(2, {
            type: 'message.appended',
            message: {
              id: testMessageId('streamed'),
              role: 'assistant',
              content: kind === 'text' ? [{ type: 'text', text: 'base' }] : [{ type: 'thinking', thinking: 'base' }],
              metadata: { tauInternal: { kind: 'stream', streamState: 'checkpoint' } },
            },
          }),
        ],
        2,
        3,
      ),
    }).state;
    expect(JSON.stringify(first)).toBe(firstSnapshot);
    const checkpointSnapshot = JSON.stringify(checkpoint);
    const continued = reduceChatProjection(checkpoint, {
      type: 'live',
      event: { ...identity, type: kind === 'text' ? 'text-delta' : 'thinking-delta', delta: ' tail', offset: 4 },
    }).state;
    expect(JSON.stringify(checkpoint)).toBe(checkpointSnapshot);
    expect(continued.live?.blocks[key]?.content).toBe('base tail');
    const continuedSnapshot = JSON.stringify(continued);
    const ended = reduceChatProjection(continued, {
      type: 'live',
      event: { ...identity, type: kind === 'text' ? 'text-end' : 'thinking-end', content: 'corrected final' },
    }).state;
    expect(JSON.stringify(continued)).toBe(continuedSnapshot);
    expect(ended.live?.blocks[key]?.content).toBe('corrected final');
    expect(ended.live?.blocks[key]?.closed).toBe(true);
    const endedSnapshot = JSON.stringify(ended);
    const late = reduceChatProjection(ended, {
      type: 'live',
      event: { ...identity, type: kind === 'text' ? 'text-delta' : 'thinking-delta', delta: ' ignored', offset: 15 },
    }).state;
    expect(late.live?.blocks[key]).toBe(ended.live?.blocks[key]);
    expect(JSON.stringify(ended)).toBe(endedSnapshot);
    const corrected = reduceChatProjection(ended, {
      type: 'batch',
      answer: batch(
        [
          logRow(3, {
            type: 'message.envelope-replaced',
            messageId: testMessageId('streamed'),
            replacement: {
              id: testMessageId('streamed'),
              role: 'assistant',
              content:
                kind === 'text'
                  ? [{ type: 'text', text: 'authoritative correction' }]
                  : [{ type: 'thinking', thinking: 'authoritative correction' }],
            },
          }),
        ],
        3,
        4,
      ),
    }).state;
    expect(JSON.stringify(ended)).toBe(endedSnapshot);
    expect(corrected.blocks['run_1']?.[key]?.content).toBe('authoritative correction');
  },
);

it('should isolate tool input and output blocks from previously published snapshots', () => {
  const identity = {
    chatId: testChatId('chat_1'),
    runId: storedRunIdSchema.parse('run_1'),
    messageId: testMessageId('tool-message'),
    contentIndex: 0,
    toolCallId: testToolCallId('call-1'),
    toolName: 'read_file',
  };
  const key = JSON.stringify(['run_1', 'tool', 'call-1']);
  const active = project([lifecycleRow(0, 'admitted'), lifecycleRow(1, 'running')], 1);
  const started = reduceChatProjection(active, {
    type: 'live',
    event: { ...identity, type: 'tool-input-start' },
  }).state;
  const startedSnapshot = JSON.stringify(started);
  const available = reduceChatProjection(started, {
    type: 'live',
    event: { ...identity, type: 'tool-input-end', input: { targetFile: 'main.txt' } },
  }).state;
  expect(JSON.stringify(started)).toBe(startedSnapshot);
  expect(started.live?.blocks[key]).toMatchObject({ input: 'started', closed: false });
  expect(available.live?.blocks[key]).toMatchObject({ input: 'available', closed: false });
  const availableSnapshot = JSON.stringify(available);
  const preview = reduceChatProjection(available, {
    type: 'live',
    event: { ...identity, type: 'tool-output-update', output: 'preview', isError: false },
  }).state;
  expect(preview.live?.blocks[key]).toBe(available.live?.blocks[key]);
  const settled = reduceChatProjection(preview, {
    type: 'batch',
    answer: batch(
      [
        logRow(2, {
          type: 'message.appended',
          message: {
            id: testMessageId('output-1'),
            role: 'tool-output',
            toolCallId: testToolCallId('call-1'),
            toolName: 'read_file',
            content: 'actual',
            isError: false,
          },
        }),
      ],
      2,
      3,
    ),
  }).state;
  expect(JSON.stringify(available)).toBe(availableSnapshot);
  expect(settled.live?.blocks[key]).toMatchObject({ input: 'available', closed: true });
  const late = reduceChatProjection(settled, {
    type: 'live',
    event: { ...identity, type: 'tool-output-update', output: 'ignored', isError: false },
  }).state;
  expect(late.live?.blocks[key]).toBe(settled.live?.blocks[key]);
});

describe('completed long-run transcript fold controls', () => {
  it.each([
    { rounds: 64, outputBytes: 256, dynamic: false },
    { rounds: 64, outputBytes: 256, dynamic: true },
    { rounds: 1, outputBytes: 256, dynamic: false },
    { rounds: 1, outputBytes: 256, dynamic: true },
    { rounds: 1, outputBytes: 65_536, dynamic: false },
    { rounds: 1, outputBytes: 65_536, dynamic: true },
  ])(
    'counts actual projected $rounds-round/$outputBytes-byte tools with dynamic=$dynamic and preserves snapshots',
    async ({ rounds, outputBytes, dynamic }) => {
      const rows = [lifecycleRow(0, 'admitted'), lifecycleRow(1, 'running')];
      for (let index = 0; index < rounds; index++) {
        rows.push(
          logRow(rows.length, {
            type: 'message.appended',
            message: {
              id: testMessageId(`assistant-${index}`),
              role: 'assistant',
              content: [
                { type: 'thinking', thinking: `reason-${index}` },
                { type: 'text', text: `text-${index}` },
              ],
              metadata: {
                reasoningTimings: [{ contentIndex: 0, startedAtMs: 1000 + index * 2, endedAtMs: 1001 + index * 2 }],
              },
            },
          }),
        );
        rows.push(
          logRow(rows.length, {
            type: 'message.appended',
            message: {
              id: testMessageId(`input-${index}`),
              role: 'tool-input',
              toolCallId: testToolCallId(`call-${index}`),
              toolName: 'read_file',
              content: { targetFile: `file-${index}.txt` },
              ...(dynamic ? { metadata: { tauInternal: { kind: 'acp', origin: 'external' } } } : {}),
            },
          }),
        );
        rows.push(
          logRow(rows.length, {
            type: 'message.appended',
            message: {
              id: testMessageId(`output-${index}`),
              role: 'tool-output',
              toolCallId: testToolCallId(`call-${index}`),
              toolName: 'read_file',
              content: { value: String(index % 10).repeat(outputBytes) },
              isError: false,
              ...(dynamic ? { metadata: { tauInternal: { kind: 'acp', origin: 'external' } } } : {}),
            },
          }),
        );
      }
      rows.push(lifecycleRow(rows.length, 'completed'));
      const projection = project(rows, 16);
      const run = selectTranscriptSource(projection)[0];
      expect(run).toBeDefined();
      if (!run) {
        throw new Error('Expected projected completed run');
      }
      const chunks = chunksOf(run.chunks);
      expect(chunks).toHaveLength(rounds * (dynamic ? 9 : 11) + 3);
      expect(chunks.filter((chunk) => chunk.type === 'start-step')).toHaveLength(dynamic ? 1 : rounds + 1);
      expect(chunks.filter((chunk) => chunk.type === 'finish-step')).toHaveLength(rounds * (dynamic ? 1 : 2));
      expect(chunks.at(-1)).toMatchObject({ type: 'finish', messageMetadata: { status: 'success' } });
      const before = JSON.stringify(chunks);
      const clones = vi.spyOn(globalThis, 'structuredClone');
      try {
        const existing = selectTranscript(projection);
        const message = existing[0];
        expect(message).toMatchObject({
          id: testMessageId('run_1'),
          role: 'assistant',
          metadata: { status: 'success' },
        });
        expect(message?.parts).toHaveLength(rounds * (dynamic ? 3 : 4) + 1);
        expect(message?.parts.filter((part) => part.type === 'reasoning').map((part) => part.text)).toEqual(
          Array.from({ length: rounds }, (_, index) => `reason-${index}`),
        );
        expect(message?.parts.filter((part) => part.type === 'text').map((part) => part.text)).toEqual(
          Array.from({ length: rounds }, (_, index) => `text-${index}`),
        );
        expect(
          message?.parts.filter((part) => part.type === (dynamic ? 'dynamic-tool' : 'tool-read_file')),
        ).toMatchObject(
          Array.from({ length: rounds }, (_, index) => ({
            toolCallId: testToolCallId(`call-${index}`),
            state: 'output-available',
            input: { targetFile: `file-${index}.txt` },
            output: { value: String(index % 10).repeat(outputBytes) },
          })),
        );
        expect(JSON.stringify(chunks)).toBe(before);
        /* The fold reads the projection's immutable chunks without cloning them (T4): no SDK snapshot copy. */
        expect(clones).not.toHaveBeenCalled();
        expect(selectTranscript(projection, existing)[0]).toBe(message);
      } finally {
        clones.mockRestore();
      }
    },
  );

  it.each(['no start', 'missing start ID', 'trailing step', 'metadata-free finish'] as const)(
    'should preserve actual materializer reader semantics for %s',
    async (shape) => {
      const chunks: UIMessageChunk[] = [
        ...(shape === 'no start'
          ? []
          : shape === 'missing start ID'
            ? [{ type: 'start' } as const]
            : [{ type: 'start', messageId: testMessageId('run_1') } as const]),
        { type: 'text-start', id: 'text' },
        { type: 'text-delta', id: 'text', delta: 'answer' },
        { type: 'text-end', id: 'text' },
        { type: 'finish', messageMetadata: { status: 'success' } },
        ...(shape === 'trailing step' || shape === 'metadata-free finish' ? [{ type: 'start-step' } as const] : []),
        ...(shape === 'metadata-free finish' ? [{ type: 'finish' } as const] : []),
      ];
      const before = structuredClone(chunks);
      const runId = storedRunIdSchema.parse('run_1');
      const projection: ChatProjection = {
        ...initialChatProjection,
        views: { [runId]: { runId, admittedAt: '2026-10-01T00:00:00.000Z', terminal: 'completed', chunks } },
      };
      const messages = selectTranscript(projection);
      expect(messages).toHaveLength(1);
      expect(messages[0]?.id).toBe(shape === 'no start' || shape === 'missing start ID' ? '' : 'run_1');
      expect(messages[0]?.parts).toEqual([
        { type: 'text', text: 'answer', state: 'done', providerMetadata: undefined },
      ]);
      expect(chunks).toEqual(before);
      expect(selectTranscript(projection)).toEqual(messages);
    },
  );

  it.each([undefined, 'completed', 'failed', 'cancelled'] as const)(
    'should preserve actual materializer pending-tool finalization for terminal=%s',
    async (terminal) => {
      const rows = [
        lifecycleRow(0, 'admitted'),
        logRow(1, {
          type: 'message.appended',
          message: {
            id: testMessageId('input'),
            role: 'tool-input',
            toolCallId: testToolCallId('pending'),
            toolName: 'read_file',
            content: { targetFile: 'main.ts' },
          },
        }),
        ...(terminal === undefined ? [] : [lifecycleRow(2, terminal)]),
      ];
      const projection = project(rows, 1);
      const messages = selectTranscript(projection);
      expect(messages).toHaveLength(1);
      expect(messages[0]?.parts).toContainEqual(
        expect.objectContaining({
          type: 'tool-read_file',
          toolCallId: testToolCallId('pending'),
          input: { targetFile: 'main.ts' },
          state: terminal === undefined ? 'input-available' : 'output-error',
        }),
      );
      const again = selectTranscript(projection);
      expect(again[0]).toBe(messages[0]);
    },
  );
});

describe('late tool input envelope corrections', () => {
  const cases = [false, true].flatMap((isError) =>
    (['active', 'completed', 'sealed'] as const).flatMap((scope) =>
      ([false, true, 'replaced'] as const).flatMap((refined) =>
        [false, true].map((clear) => ({ isError, scope, refined, clear })),
      ),
    ),
  );
  it.each(cases.flatMap((entry) => [false, true].map((single) => ({ ...entry, single }))))(
    'retains corrected facts and terminal output: %j',
    async ({ isError, scope, refined, clear, single }) => {
      const content = clear ? [] : [{ type: 'text', text: 'Corrected content' }];
      const metadata = { tauInternal: { kind: 'external-tool', origin: 'external', agentId: 'codex' } };
      const input = {
        id: testMessageId('corrected-input'),
        role: 'tool-input',
        toolCallId: testToolCallId('corrected-call'),
        toolName: 'shell',
        content: { command: 'old' },
        metadata,
        call: {
          toolCallId: testToolCallId('vendor-call'),
          title: 'Old title',
          content: [{ type: 'text', text: 'Old content' }],
        },
      };
      const refinement = refined
        ? { title: 'Output refinement', content: [{ type: 'text', text: 'Output content' }] }
        : {};
      const rows = [
        lifecycleRow(0, 'admitted'),
        lifecycleRow(1, 'running'),
        logRow(2, { type: 'message.appended', message: { id: testMessageId('user'), role: 'user', content: 'Start' } }),
        logRow(3, { type: 'message.appended', message: input }),
        logRow(4, {
          type: 'message.appended',
          message: {
            id: testMessageId('settled-output'),
            role: 'tool-output',
            toolCallId: testToolCallId('corrected-call'),
            toolName: 'shell',
            content: 'Terminal result',
            isError,
            metadata,
            call: {
              toolCallId: testToolCallId('vendor-call'),
              status: isError ? 'failed' : 'completed',
              ...refinement,
            },
          },
        }),
        ...(scope === 'completed'
          ? [lifecycleRow(5, 'completed')]
          : scope === 'sealed'
            ? [
                logRow(5, {
                  type: 'message.appended',
                  message: { id: testMessageId('steer:next'), role: 'user', content: 'Next' },
                }),
              ]
            : []),
      ];
      if (refined === 'replaced') {
        refinement.title = 'Replaced output refinement';
        refinement.content = [];
        rows.push(
          logRow(rows.length, {
            type: 'message.envelope-replaced',
            messageId: testMessageId('settled-output'),
            replacement: {
              id: testMessageId('settled-output'),
              role: 'tool-output',
              toolCallId: testToolCallId('corrected-call'),
              toolName: 'shell',
              content: 'Terminal result',
              isError,
              metadata,
              call: {
                toolCallId: testToolCallId('vendor-call'),
                status: isError ? 'failed' : 'completed',
                ...refinement,
              },
            },
          }),
        );
      }
      rows.push(
        logRow(rows.length, {
          type: 'message.envelope-replaced',
          messageId: input.id,
          replacement: {
            ...input,
            content: { command: 'corrected' },
            call: { ...input.call, title: 'Corrected title', content },
          },
        }),
      );
      const state = project(rows, single ? 1 : rows.length);
      const messages = selectTranscript(state);
      const parts = messages.flatMap((message) => message.parts).filter((part) => part.type === 'dynamic-tool');
      expect(parts).toHaveLength(1);
      expect(parts[0]).toMatchObject({
        type: 'dynamic-tool',
        toolCallId: testToolCallId('corrected-call'),
        input: { command: 'corrected' },
        state: isError ? 'output-error' : 'output-available',
        ...(isError ? { errorText: 'Terminal result' } : { output: 'Terminal result' }),
        toolMetadata: {
          tau: {
            toolCallId: testToolCallId('vendor-call'),
            title: 'Corrected title',
            content,
            ...refinement,
            status: isError ? 'failed' : 'completed',
            origin: 'external',
            agentId: 'codex',
          },
        },
      });
      if (scope === 'active') {
        expect(state.blocks['run_1']?.[JSON.stringify(['run_1', 'tool', 'corrected-call'])]).toMatchObject({
          closed: true,
          toolMetadata: parts[0]?.toolMetadata,
        });
        const continued = reduceChatProjection(state, {
          type: 'batch',
          answer: batch(
            [
              logRow(rows.length, {
                type: 'message.appended',
                message: {
                  id: testMessageId('later-output'),
                  role: 'tool-output',
                  toolCallId: testToolCallId('corrected-call'),
                  toolName: 'shell',
                  content: 'Terminal result',
                  isError,
                  metadata,
                },
              }),
            ],
            rows.length,
            rows.length + 1,
          ),
        }).state;
        const continuedMessages = selectTranscript(continued);
        const continuedParts = continuedMessages
          .flatMap((message) => message.parts)
          .filter((part) => part.type === 'dynamic-tool');
        expect(continuedParts).toEqual(parts);
      }
      // Serialization is the projection persistence boundary, not merely a deep copy.
      const serialized = JSON.stringify(state);
      expect(selectTranscript(JSON.parse(serialized) as ChatProjection)).toEqual(messages);
    },
  );
});

it('isolates late corrected tool metadata by call and run', async () => {
  const rows: Array<Record<string, unknown>> = [];
  for (const runId of ['run_1', 'run_2']) {
    rows.push(lifecycleRow(rows.length, 'admitted', runId));
    for (const toolCallId of ['call_1', 'call_2']) {
      rows.push(
        logRow(rows.length, {
          runId,
          type: 'message.appended',
          message: {
            id: testMessageId(`${runId}-${toolCallId}`),
            role: 'tool-input',
            toolCallId,
            toolName: 'shell',
            metadata: { tauInternal: { kind: 'external-tool', origin: 'external', agentId: 'codex' } },
            content: {},
            call: { toolCallId, title: `${runId}-${toolCallId}` },
          },
        }),
      );
      rows.push(
        logRow(rows.length, {
          runId,
          type: 'message.appended',
          message: {
            id: testMessageId(`${runId}-${toolCallId}-out`),
            role: 'tool-output',
            toolCallId,
            toolName: 'shell',
            metadata: { tauInternal: { kind: 'external-tool', origin: 'external', agentId: 'codex' } },
            content: 'done',
            isError: false,
          },
        }),
      );
    }
    rows.push(lifecycleRow(rows.length, 'completed', runId));
  }
  rows.push(
    logRow(rows.length, {
      type: 'message.envelope-replaced',
      messageId: testMessageId('run_1-call_1'),
      replacement: {
        id: testMessageId('run_1-call_1'),
        role: 'tool-input',
        toolCallId: testToolCallId('call_1'),
        toolName: 'shell',
        metadata: { tauInternal: { kind: 'external-tool', origin: 'external', agentId: 'codex' } },
        content: {},
        call: { toolCallId: testToolCallId('call_1'), title: 'Corrected' },
      },
    }),
  );
  const state = project(rows, 1);
  const messages = selectTranscript(state);
  expect(messages.flatMap((message) => message.parts).filter((part) => part.type === 'dynamic-tool')).toMatchObject([
    { state: 'output-available', output: 'done', toolMetadata: { tau: { title: 'Corrected' } } },
    { state: 'output-available', output: 'done', toolMetadata: { tau: { title: 'run_1-call_2' } } },
    { state: 'output-available', output: 'done', toolMetadata: { tau: { title: 'run_2-call_1' } } },
    { state: 'output-available', output: 'done', toolMetadata: { tau: { title: 'run_2-call_2' } } },
  ]);
  expect(state.blocks).toEqual({});
});

it.each(['text', 'thinking'] as const)(
  'should preserve %s activity metadata when catch-up retains a live suffix',
  (kind) => {
    const base = project([lifecycleRow(0, 'admitted'), lifecycleRow(1, 'running')], 1);
    const live = reduceChatProjection(base, {
      type: 'live',
      event: {
        chatId: testChatId('chat_1'),
        runId: storedRunIdSchema.parse('run_1'),
        messageId: testMessageId('progress'),
        contentIndex: 0,
        type: kind === 'text' ? 'text-delta' : 'thinking-delta',
        delta: 'Checking plot quality',
        offset: 0,
        ...(kind === 'text' ? { phase: 'commentary' } : { reasoningSummary: 'Checking plot quality' }),
      },
    }).state;
    const next = reduceChatProjection(live, { type: 'catch-up', base, projection: base }).state;
    const chunks = chunksOf(next.live?.chunks);
    expect(
      chunks.findLast((chunk) => chunk.type === (kind === 'text' ? 'text-delta' : 'reasoning-delta')),
    ).toMatchObject({
      providerMetadata: {
        common: kind === 'text' ? { messagePhase: 'commentary' } : { reasoningSummary: 'Checking plot quality' },
      },
    });
  },
);

describe('anchored presentation keeps what a block presents (D6)', () => {
  const identity = {
    chatId: testChatId('chat_1'),
    runId: storedRunIdSchema.parse('run_1'),
    messageId: testMessageId('streamed'),
    contentIndex: 0,
  } as const;
  const running = [lifecycleRow(0, 'admitted'), lifecycleRow(1, 'running')];
  const checkpoint = (kind: 'text' | 'thinking', content: string, sequence = 2) =>
    logRow(sequence, {
      type: 'message.appended',
      message: {
        id: testMessageId('streamed'),
        role: 'assistant',
        content: kind === 'text' ? [{ type: 'text', text: content }] : [{ type: 'thinking', thinking: content }],
        metadata: { tauInternal: { kind: 'stream', streamState: 'checkpoint' } },
      },
    });
  type LiveEvent = Extract<ChatProjectionEvent, { type: 'live' }>['event'];
  const live = (state: ChatProjection, event: LiveEvent): ChatProjection =>
    reduceChatProjection(state, { type: 'live', event }).state;
  const start = (kind: 'text' | 'thinking'): LiveEvent =>
    kind === 'text'
      ? { ...identity, type: 'text-start', phase: 'commentary' }
      : { ...identity, type: 'thinking-start', reasoningSummary: 'Checking fit', timestamp: 1000 };
  const delta = (kind: 'text' | 'thinking', text: string, offset?: number): LiveEvent => ({
    ...identity,
    type: kind === 'text' ? 'text-delta' : 'thinking-delta',
    delta: text,
    ...(offset === undefined ? {} : { offset }),
  });
  /** The block's part in the transcript, with the presentation the activity cue reads. */
  const part = (state: ChatProjection, kind: 'text' | 'thinking') =>
    selectTranscript(state)
      .flatMap((message) => message.parts)
      .findLast((candidate) => candidate.type === (kind === 'text' ? 'text' : 'reasoning'));
  const presentation = (kind: 'text' | 'thinking') =>
    kind === 'text' ? { messagePhase: 'commentary' } : { reasoningSummary: 'Checking fit', reasoningStartedAtMs: 1000 };

  it.each(['text', 'thinking'] as const)(
    "should keep a %s block's presentation when a catch-up keeps the anchored block behind its captured checkpoint",
    (kind) => {
      const base = project(running, 1);
      const shown = live(live(base, start(kind)), delta(kind, 'ab', 0));
      const captured = project([...running, checkpoint(kind, 'abcd')], 1);
      const next = reduceChatProjection(shown, { type: 'catch-up', base, projection: captured }).state;
      expect(part(next, kind)).toMatchObject({ text: 'ab', providerMetadata: { common: presentation(kind) } });
      if (kind === 'text') {
        /* The captured checkpoint says the host stopped writing; the kept block keeps saying so (chat activity R1). */
        expect(part(next, kind)).toMatchObject({ providerMetadata: { common: { streamState: 'checkpoint' } } });
      }
    },
  );

  it.each(['text', 'thinking'] as const)(
    "should keep a %s block's presentation when a tail entry replaces its durable view",
    (kind) => {
      let state = live(live(project(running, 1), start(kind)), delta(kind, 'a', 0));
      state = reduceChatProjection(state, { type: 'unanchor-live' }).state;
      state = reduceChatProjection(state, { type: 'batch', answer: batch([checkpoint(kind, 'abcd')], 2, 3) }).state;
      state = live(state, delta(kind, 'ab', 0));
      expect(part(state, kind)).toMatchObject({ text: 'ab', providerMetadata: { common: presentation(kind) } });
    },
  );

  it.each(['text', 'thinking'] as const)(
    'should keep a %s block anchored when a catch-up captures a checkpoint equal to what it shows',
    (kind) => {
      const base = project(running, 1);
      const shown = live(live(base, start(kind)), delta(kind, 'ab', 0));
      const captured = project([...running, checkpoint(kind, 'ab')], 1);
      let next = reduceChatProjection(shown, { type: 'catch-up', base, projection: captured }).state;
      expect(selectLiveAnchor(next, identity)).toMatchObject({ anchored: true, durableView: false });
      next = live(next, delta(kind, 'c'));
      expect(part(next, kind)).toMatchObject({ text: 'abc' });
    },
  );

  it.each(['text', 'thinking'] as const)(
    'should drop the anchor of a %s block whose captured checkpoint closed it',
    (kind) => {
      const base = project(running, 1);
      const shown = live(live(base, start(kind)), delta(kind, 'ab', 0));
      const captured = project(
        [
          ...running,
          logRow(2, {
            type: 'message.appended',
            message: {
              id: testMessageId('streamed'),
              role: 'assistant',
              content: kind === 'text' ? [{ type: 'text', text: 'ab' }] : [{ type: 'thinking', thinking: 'ab' }],
            },
          }),
        ],
        1,
      );
      const next = reduceChatProjection(shown, { type: 'catch-up', base, projection: captured }).state;
      /* The captured row closed the block: no overlay is kept for its anchor, and the durable view shows it. */
      expect(next.live).toBeUndefined();
      expect(part(next, kind)).toMatchObject({ text: 'ab' });
    },
  );
});

describe('durable tool results read after the next step went live (LiveOverlay.tla)', () => {
  const calls = ['skill', 'main', 'config'] as const;
  const toolCall = (id: string) => ({
    type: 'toolCall',
    id,
    name: 'read_file',
    arguments: { targetFile: id },
  });
  /* The host's own order: the step's tool calls, its final message, then every result before the next request. */
  const stepRows = [
    lifecycleRow(0, 'admitted'),
    lifecycleRow(1, 'running'),
    logRow(2, {
      type: 'message.appended',
      message: {
        id: testMessageId('step-1'),
        role: 'assistant',
        content: calls.map((id) => toolCall(id)),
      },
    }),
    ...calls.map((id, index) =>
      logRow(3 + index, {
        type: 'message.appended',
        message: {
          id: testMessageId(`input-${id}`),
          role: 'tool-input',
          toolCallId: id,
          toolName: 'read_file',
          content: { id },
        },
      }),
    ),
  ];
  const outputRow = (id: string, sequence: number) =>
    logRow(sequence, {
      type: 'message.appended',
      message: {
        id: testMessageId(`output-${id}`),
        role: 'tool-output',
        toolCallId: id,
        toolName: 'read_file',
        content: id,
        isError: false,
      },
    });
  type ThinkingEvent =
    | Readonly<{ type: 'thinking-start' }>
    | Readonly<{ type: 'thinking-delta'; delta: string }>
    | Readonly<{ type: 'thinking-end'; content: string }>;
  const thinking = (event: ThinkingEvent): ChatProjectionEvent => ({
    type: 'live',
    event: {
      chatId: testChatId('chat_1'),
      runId: storedRunIdSchema.parse('run_1'),
      messageId: testMessageId('step-2'),
      contentIndex: 0,
      ...event,
    },
  });
  const present = (state: ChatProjection) =>
    reduceChunks(chunksOf(state.live?.chunks ?? state.views['run_1']?.chunks)).message;

  const thinkThroughResults = () => {
    let state = project(stepRows, stepRows.length);
    state = reduceChatProjection(state, thinking({ type: 'thinking-start' })).state;
    state = reduceChatProjection(state, thinking({ type: 'thinking-delta', delta: 'Reading. ' })).state;
    for (const [index, id] of calls.entries()) {
      const at = stepRows.length + index;
      state = reduceChatProjection(state, {
        type: 'batch',
        answer: batch([outputRow(id, at)], at, at + 1),
      }).state;
      state = reduceChatProjection(state, thinking({ type: 'thinking-delta', delta: `${id} read. ` })).state;
    }
    return state;
  };

  it('should conclude every tool call and keep streaming the open reasoning block', () => {
    const message = present(thinkThroughResults());

    expect(message?.parts.filter((part) => part.type === 'tool-read_file')).toMatchObject(
      calls.map((id) => ({ toolCallId: id, state: 'output-available' })),
    );
    expect(message?.parts.find((part) => part.type === 'reasoning')).toMatchObject({
      text: 'Reading. skill read. main read. config read. ',
      state: 'streaming',
    });
  });

  it('should end the reasoning block when the step closes and keep its concluded tools', () => {
    let state = thinkThroughResults();
    const text = 'Reading. skill read. main read. config read. ';
    state = reduceChatProjection(state, thinking({ type: 'thinking-end', content: text })).state;
    const at = stepRows.length + calls.length;
    const closing = [
      logRow(at, {
        type: 'message.appended',
        message: {
          id: testMessageId('step-2'),
          role: 'assistant',
          content: [{ type: 'thinking', thinking: text }],
        },
      }),
    ];
    state = reduceChatProjection(state, {
      type: 'batch',
      answer: batch(closing, at, at + 1),
    }).state;

    const message = present(state);

    expect(message?.parts.filter((part) => part.type === 'tool-read_file')).toMatchObject(
      calls.map((id) => ({ toolCallId: id, state: 'output-available' })),
    );
    expect(message?.parts.filter((part) => part.type === 'reasoning')).toMatchObject([{ text, state: 'done' }]);
  });
});

describe('the time an answer worked', () => {
  const at = (row: Readonly<Record<string, unknown>>, recordedAt: string) => ({ ...row, recordedAt });
  const assistantTimes = (messages: readonly MyUIMessage[]) =>
    messages
      .filter((message) => message.role === 'assistant')
      .map((message) => [message.id, message.metadata?.createdAt, message.metadata?.endedAt]);
  /** The times the displayed transcript shows. */
  const shownTimes = (projection: ChatProjection) => assistantTimes(selectTranscript(projection));

  it('should end each recorded answer at its run settling row, wall clock from its admission', () => {
    const hexnutProjection = project(readLog('recorded/daemon-reattach-hexnut-4runs'), 7);
    const hexnut = selectTranscript(hexnutProjection);
    expect(
      hexnut
        .filter((message) => message.role === 'assistant')
        .map((message) => message.metadata!.endedAt! - message.metadata!.createdAt!),
    ).toEqual([38_768, 7532, 27_790, 4225]);

    // Stopped for an approval at 04:58:49, failed by a later host at 05:07:09: wall clock counts the wait.
    const kineticProjection = project(readLog('recorded/kinetic-regenerate-resume'), 7);
    const kinetic = selectTranscript(kineticProjection);
    const [, last] = kinetic.filter((message) => message.role === 'assistant');
    expect(last?.metadata?.endedAt).toBe(Date.parse('2026-10-04T05:07:09.700Z'));
    expect(last!.metadata!.endedAt! - last!.metadata!.createdAt!).toBe(832_628);
  });

  it('should take the end away when a stopped run resumes, and state the later end once it settles again', () => {
    const rows = [
      at(lifecycleRow(0, 'admitted'), '2026-09-28T00:00:00.000Z'),
      at(lifecycleRow(1, 'running'), '2026-09-28T00:00:00.000Z'),
      at(
        logRow(2, {
          type: 'message.appended',
          message: { id: testMessageId('a-1'), role: 'assistant', content: 'Working' },
        }),
        '2026-09-28T00:00:10.000Z',
      ),
      at(lifecycleRow(3, 'cancelled'), '2026-09-28T00:00:39.000Z'),
      at(lifecycleRow(4, 'running'), '2026-09-28T00:13:00.000Z'),
      at(lifecycleRow(5, 'completed'), '2026-09-28T00:14:06.000Z'),
    ];
    const start = Date.parse('2026-09-28T00:00:00.000Z');

    expect(shownTimes(project(rows.slice(0, 4), 1))).toEqual([['run_1', start, start + 39_000]]);
    expect(shownTimes(project(rows.slice(0, 5), 1))).toEqual([['run_1', start, null]]);
    expect(shownTimes(project(rows, 1))).toEqual([['run_1', start, start + 846_000]]);
  });

  it('should take the end back in the live watch too when a stopped run resumes', () => {
    const rows = [
      at(lifecycleRow(0, 'admitted'), '2026-09-28T00:00:00.000Z'),
      at(lifecycleRow(1, 'running'), '2026-09-28T00:00:00.000Z'),
    ];
    const watched = reduceChatProjection(project(rows, 2), {
      type: 'live',
      event: {
        type: 'text-delta',
        chatId: testChatId('chat_1'),
        runId: storedRunIdSchema.parse('run_1'),
        messageId: testMessageId('live-text'),
        contentIndex: 0,
        delta: 'Working',
        offset: 0,
      },
    }).state;
    /** The end a replay of the watch's chunks leaves on the message: metadata merges last write wins. */
    const replayedEnd = (state: ChatProjection): unknown =>
      chunksOf(state.live?.chunks)
        .flatMap((chunk) =>
          chunk.type === 'message-metadata' && typeof chunk.messageMetadata === 'object' && chunk.messageMetadata
            ? [chunk.messageMetadata as Readonly<Record<string, unknown>>]
            : [],
        )
        .findLast((metadata) => 'endedAt' in metadata)?.['endedAt'];
    const stopped = reduceChatProjection(watched, {
      type: 'batch',
      answer: batch([at(lifecycleRow(2, 'cancelled'), '2026-09-28T00:00:39.000Z')], 2, 3),
    }).state;
    expect(replayedEnd(stopped)).toBe(Date.parse('2026-09-28T00:00:39.000Z'));

    const resumed = reduceChatProjection(stopped, {
      type: 'batch',
      answer: batch([at(lifecycleRow(3, 'running'), '2026-09-28T00:13:00.000Z')], 3, 4),
    }).state;
    expect(replayedEnd(resumed)).toBeNull();
    // Chunks only append, so a watch's delivered offset stays valid.
    expect(resumed.live!.chunks.length).toBeGreaterThan(stopped.live!.chunks.length);
  });

  it('should end a steered answer at the steering input and start the next one there', () => {
    const user = { id: testMessageId('user-1'), role: 'user', content: 'Build it' } as const;
    const rows = [
      at(
        { ...lifecycleRow(0, 'admitted'), admission: { kind: 'tau', turnId: user.id, message: user } },
        '2026-09-28T00:00:00.000Z',
      ),
      at(lifecycleRow(1, 'running'), '2026-09-28T00:00:00.000Z'),
      at(logRow(2, { type: 'message.appended', message: user }), '2026-09-28T00:00:00.000Z'),
      at(
        logRow(3, {
          type: 'message.appended',
          message: { id: testMessageId('a-1'), role: 'assistant', content: 'Before' },
        }),
        '2026-09-28T00:00:05.000Z',
      ),
      at(
        logRow(4, {
          type: 'message.appended',
          message: { id: testMessageId('steer:c-1'), role: 'user', content: 'Steer' },
        }),
        '2026-09-28T00:00:20.000Z',
      ),
      at(
        logRow(5, {
          type: 'message.appended',
          message: { id: testMessageId('a-2'), role: 'assistant', content: 'After' },
        }),
        '2026-09-28T00:00:25.000Z',
      ),
      at(lifecycleRow(6, 'completed'), '2026-09-28T00:01:00.000Z'),
    ];
    const start = Date.parse('2026-09-28T00:00:00.000Z');

    expect(shownTimes(project(rows, 2))).toEqual([
      ['run_1', start, start + 20_000],
      ['run_1:steer:c-1', start + 20_000, start + 60_000],
    ]);
  });
});
