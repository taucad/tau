/**
 * The durable tool-call vocabulary, against facts captured from a real ACP
 * turn.
 *
 * N11 rules out a second tool namespace: an external agent's call is recorded
 * as the *same* `tool-input`/`tool-output` pair Tau records for its own
 * dispatch, with the emitter's own facts in the typed `call` field. This
 * asserts the log can carry those facts losslessly, that a fact the vocabulary
 * has no field for survives anyway, and that neither one reaches the reducer
 * as an instruction.
 *
 * The ACP payloads below are verbatim `session/update` notifications; the
 * projection that turns them into messages lives in `@taucad/host`, which this
 * package must not depend on, so the mapping is restated here in the shape the
 * daemon writes.
 */

import { testMessageId, testToolCallId } from '#test/wire-ids.fixture.js';
import { describe, expect, it } from 'vitest';

import { createEventLogAppender } from '#log/event-log-appender.js';
import { withLength } from '#log/event-log-storage.fixture.js';
import type { BareEventLogStorage } from '#log/event-log-storage.fixture.js';
import { classifyLogRow } from '#log/event-schema.js';
import { reduceEventLog } from '#log/reducer.js';
import { serializeLogEvent } from '#log/serialization.js';
import { tauToolKinds } from '#harness/tools.js';
import { interruptedToolOutput } from '#harness/interrupt-recovery.js';
import { toolInputToProvider } from '#harness/session-record.js';
import type { AgentLogEvent, LogEventBase, ProviderMessage } from '#log/event-types.js';
import { interruptIdSchema } from '#wire/ids.js';
import { storedRunIdSchema } from '#wire/stored-ids.js';

/** One captured `tool_call` notification, exactly as the adapter sent it. */
const capturedToolCall = {
  sessionUpdate: 'tool_call',
  toolCallId: testToolCallId('call_a7f3'),
  title: 'Edit main.scad',
  kind: 'edit',
  status: 'in_progress',
  locations: [{ path: 'main.scad', line: 12 }],
  content: [{ type: 'diff', path: 'main.scad', oldText: 'cube(10);', newText: 'cube(12);' }],
  rawInput: { path: 'main.scad', replacement: 'cube(12);' },
  /* Neither shipping adapter sets ACP's experimental `name`; Claude puts the
   * programmatic identity here instead, so this is where it has to survive. */
  _meta: { claudeCode: { toolName: 'Edit' } },
} as const;

/** Its `tool_call_update`, carrying a field this vocabulary has no name for. */
const capturedToolCallUpdate = {
  sessionUpdate: 'tool_call_update',
  toolCallId: testToolCallId('call_a7f3'),
  status: 'completed',
  kind: 'edit',
  locations: [{ path: 'main.scad', line: 12 }],
  content: [{ type: 'content', content: { type: 'text', text: 'Applied.' } }],
  rawOutput: { bytesWritten: 9 },
  futureFact: { reviewedBy: 'nobody' },
} as const;

const base = (sequence: number): LogEventBase => ({
  version: 1,
  leaderEpoch: 'acp-epoch',
  sequence,
  recordedAt: '2026-09-07T00:00:00.000Z',
  runId: storedRunIdSchema.parse('run-acp'),
});

const externalMetadata = { tauInternal: { kind: 'external-tool', origin: 'external', agentId: 'codex' } } as const;

const memoryStorage = (): BareEventLogStorage & { bytes: () => Uint8Array<ArrayBuffer> } => {
  let bytes = new Uint8Array(new ArrayBuffer(0));
  return {
    bytes: () => bytes,
    read: async () => bytes,
    append: async (next) => {
      const combined = new Uint8Array(bytes.byteLength + next.byteLength);
      combined.set(bytes);
      combined.set(next, bytes.byteLength);
      bytes = combined;
    },
    truncate: async (size) => {
      bytes = bytes.slice(0, size);
    },
    close: async () => undefined,
  };
};

describe('the durable tool-call vocabulary', () => {
  it('round-trips captured ACP tool-call facts through one append and reopen', async () => {
    const storage = memoryStorage();
    const input: ProviderMessage = {
      id: testMessageId('message-tool-input'),
      role: 'tool-input',
      toolCallId: testToolCallId('tau-call-1'),
      toolName: 'Edit main.scad',
      call: {
        toolCallId: capturedToolCall.toolCallId,
        kind: capturedToolCall.kind,
        title: capturedToolCall.title,
        status: capturedToolCall.status,
        locations: capturedToolCall.locations,
        content: capturedToolCall.content,
        nativeName: 'Edit',
        meta: capturedToolCall._meta,
      },
      content: capturedToolCall.rawInput,
      metadata: externalMetadata,
    };
    const output: ProviderMessage = {
      id: testMessageId('message-tool-output'),
      role: 'tool-output',
      toolCallId: testToolCallId('tau-call-1'),
      toolName: 'Edit main.scad',
      /* The update as received: ACP's own field names are the vocabulary's, so
       * this both maps the named facts and carries the ones it has no field
       * for (`sessionUpdate`, `futureFact`) rather than stripping them. */
      call: { ...capturedToolCallUpdate },
      content: capturedToolCallUpdate.rawOutput,
      isError: false,
      metadata: externalMetadata,
    };
    const events: AgentLogEvent[] = [
      { ...base(0), type: 'message.appended', message: input },
      { ...base(1), type: 'message.appended', message: output },
    ];

    const writer = await createEventLogAppender(withLength(storage));
    for (const event of events) {
      // oxlint-disable-next-line no-await-in-loop -- one physical append order is the contract.
      await writer.append(event);
    }
    await writer.close();

    const reader = await createEventLogAppender(withLength(storage));
    const replayed = await reader.read();
    expect(replayed).toEqual(events);
    expect(replayed.map((event) => serializeLogEvent(event)).join('')).toBe(new TextDecoder().decode(storage.bytes()));

    const [replayedInput, replayedOutput] = reduceEventLog(replayed);
    expect(replayedInput).toMatchObject({
      role: 'tool-input',
      toolCallId: testToolCallId('tau-call-1'),
      call: { toolCallId: testToolCallId('call_a7f3'), kind: 'edit', status: 'in_progress', title: 'Edit main.scad' },
    });
    expect(replayedInput).toHaveProperty('call.locations.0.path', 'main.scad');
    expect(replayedInput).toMatchObject({ call: { nativeName: 'Edit' } });
    expect(replayedInput).toHaveProperty('call.meta.claudeCode.toolName', 'Edit');
    expect(replayedOutput).toMatchObject({ role: 'tool-output', call: { status: 'completed' } });
    // The unnamed fact survived the round trip rather than being stripped.
    expect(replayedOutput).toHaveProperty('call.futureFact.reviewedBy', 'nobody');
    expect(replayedOutput).toHaveProperty('call.sessionUpdate', 'tool_call_update');
    await reader.close();
  });

  it("records Tau's own dispatch in the same vocabulary, from the tool-kind table", () => {
    const input = toolInputToProvider({
      id: testMessageId('message-tau-input'),
      toolCallId: testToolCallId('tau-call-2'),
      toolName: 'list_directory',
      input: { path: '.' },
    });

    expect(input.call).toEqual({
      toolCallId: testToolCallId('tau-call-2'),
      kind: 'read',
      nativeName: 'list_directory',
    });
    /* Every tool Tau dispatches has a kind, so a client never has to special-case
     * "Tau's own calls are the ones with no vocabulary" (N11). */
    expect(tauToolKinds.get('get_parameters')).toBe('read');
    expect(tauToolKinds.get('apply_parameter_operation')).toBe('edit');
    expect(tauToolKinds.get('arrange_workbench')).toBe('edit');
    expect(tauToolKinds.get('get_print_profiles')).toBe('read');
    expect(tauToolKinds.get('ask_questions')).toBe('other');
    expect(tauToolKinds.get('install_packages')).toBe('edit');
    expect(tauToolKinds.get('machine_action')).toBe('other');
    expect(tauToolKinds.get('list_machines')).toBe('read');
    expect(tauToolKinds.get('install_packages')).toBe('edit');
    expect(tauToolKinds.get('shell')).toBe('execute');
    /* Not `read`: an external summary would word a hand-over as a file read. */
    expect(tauToolKinds.get('send_files')).toBe('other');
    expect(tauToolKinds.size).toBe(30);
  });

  it('preserves an ACP fact this vocabulary has no event for without acting on it', async () => {
    const storage = memoryStorage();
    const writer = await createEventLogAppender(withLength(storage));
    /* `plan`, `current_mode_update` and friends are dropped by the projection
     * today. A daemon that starts recording one must not make an older reader
     * unable to open the chat, and must not make this reader replay it. */
    const plan = {
      ...base(0),
      type: 'acp.plan',
      entries: [{ content: 'Measure the part', status: 'pending' }],
    } as unknown as AgentLogEvent;

    await expect(writer.append(plan)).resolves.toMatchObject({ appended: true });
    await writer.append({
      ...base(1),
      type: 'message.appended',
      message: { id: testMessageId('after-plan'), role: 'assistant', content: 'done' },
    });
    await writer.close();

    const reader = await createEventLogAppender(withLength(storage));
    const replayed = await reader.read();
    expect(replayed[0]).toMatchObject({ type: 'acp.plan', entries: [{ content: 'Measure the part' }] });
    expect(reduceEventLog(replayed).map((message) => message.id)).toEqual(['after-plan']);
    await reader.close();
  });

  it('records an approval spent before the call it approves, and a call with no output as interrupted (D23)', async () => {
    const storage = memoryStorage();
    const input = toolInputToProvider({
      id: testMessageId('message-shell-input'),
      toolCallId: testToolCallId('tau-call-3'),
      toolName: 'shell',
      input: { command: 'npm install' },
    });
    const events: AgentLogEvent[] = [
      { ...base(0), type: 'message.appended', message: input },
      {
        ...base(1),
        type: 'approval.spent',
        phase: 'spent',
        interruptId: interruptIdSchema.parse('interrupt-1'),
        toolCallId: testToolCallId('tau-call-3'),
        approvalKey: 'shell:digest',
      },
      {
        ...base(2),
        type: 'message.appended',
        message: interruptedToolOutput({
          id: testMessageId('message-shell-output'),
          toolCallId: testToolCallId('tau-call-3'),
          toolName: 'shell',
          timestamp: 0,
        }),
      },
    ];
    const writer = await createEventLogAppender(withLength(storage));
    for (const event of events) {
      // oxlint-disable-next-line no-await-in-loop -- one physical append order is the contract.
      await writer.append(event);
    }
    await writer.close();

    const reader = await createEventLogAppender(withLength(storage));
    const replayed = await reader.read();
    expect(replayed).toEqual(events);
    /* A known row, not an opaque one: a reader of this build folds it. */
    expect(classifyLogRow(replayed[1])).toMatchObject({ class: 'known' });
    /* It renders nothing and replays nothing: the reducer keeps only the call and its interrupted output. */
    expect(reduceEventLog(replayed).map((message) => message.id)).toEqual([
      'message-shell-input',
      'message-shell-output',
    ]);
    expect(reduceEventLog(replayed)[1]).toMatchObject({
      role: 'tool-output',
      isError: true,
      content: { status: 'interrupted', errorCode: 'CLIENT_DISCONNECTED' },
    });
    await reader.close();
  });
});
