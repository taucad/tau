import { describe, expect, it } from 'vitest';

import { canonicalJson } from '#log/canonical-json.js';
import { emptyChatLedger, foldChatLedger } from '#log/chat-ledger.js';
import { classifyLogRow } from '#log/event-schema.js';
import { reduceEventLog } from '#log/reducer.js';
import { parseEventLog, serializeLogEvent } from '#log/serialization.js';

/*
 * A chat an earlier build wrote, where every id has a shape this build's kinds refuse: a run named before run ids had a
 * prefix, a command key of the retired `req_` prefix, a checkout, revision, tree and project no kind accepts, a billing
 * operation with a space and an interrupt an external agent named in its own way.
 */
const legacyRun = 'daemon run #1/2026';
const legacyAttempt = 'req_0123456789abcdefABCDE:1:0';
const envelope = (sequence: number): Record<string, unknown> => ({
  version: 1,
  leaderEpoch: 'epoch-legacy',
  sequence,
  recordedAt: `2025-04-01T00:00:0${String(sequence)}.000Z`,
  runId: legacyRun,
});
const placement = { checkoutId: 'live checkout: main', baseRevisionId: 'draft-7 of plate', mode: 'direct' };
const legacyRows: ReadonlyArray<Readonly<Record<string, unknown>>> = [
  { ...envelope(0), commandId: 'req_key before prefixes', type: 'run.lifecycle', state: 'admitted' },
  {
    ...envelope(1),
    type: 'message.appended',
    message: { id: 'user-1', role: 'user', content: 'Make a plate.', timestamp: 1 },
  },
  { ...envelope(2), type: 'run.lifecycle', state: 'running', placement },
  {
    ...envelope(3),
    type: 'model.invocation-prepared',
    attemptId: legacyAttempt,
    purpose: 'generation',
    modelId: 'some provider/some model',
  },
  {
    ...envelope(4),
    type: 'model.invocation-bound',
    attemptId: legacyAttempt,
    operationId: 'operation of 2025\u00A0april',
    status: 'pending',
  },
  { ...envelope(5), type: 'interrupt.recorded', interruptId: 'ask #1 (ä)', phase: 'requested', reason: 'Write?' },
  { ...envelope(6), type: 'interrupt.recorded', interruptId: 'ask #2', phase: 'requested', reason: 'Delete?' },
  {
    ...envelope(7),
    type: 'interrupt.recorded',
    interruptId: 'ask #1 (ä)',
    phase: 'resolved',
    reason: 'approved',
    payload: { outcome: 'approved' },
  },
  { ...envelope(8), type: 'run.lifecycle', state: 'completed' },
  {
    ...envelope(9),
    type: 'turn.finalized',
    turnId: 'user-1',
    chatId: 'chat-1',
    projectId: 'my-project',
    checkoutId: placement.checkoutId,
    revisionId: 'draft-8 of plate',
    changedPaths: ['plate.ts'],
    treeId: 'not a tree',
    trigger: 'turn',
    runIds: [legacyRun],
  },
];

describe('ids an earlier build stored in a chat log', () => {
  it.each(legacyRows.map((row) => [`${String(row['type'])} ${String(row['sequence'])}`, row] as const))(
    'should read %s as a row of this build, with its text and digest unchanged',
    (_name, row) => {
      const read = classifyLogRow(row);

      expect(read).toStrictEqual({ class: 'known', event: row });
      expect(read.class === 'known' && canonicalJson(read.event)).toBe(canonicalJson(row));
    },
  );

  it('should fold the run, its answer, its charge and its result into the chat', () => {
    const ledger = foldChatLedger(emptyChatLedger, legacyRows);

    expect(ledger.anomalies).toStrictEqual([]);
    expect(ledger.historyIntact).toBe(true);
    expect(ledger.currentRunId).toBe(legacyRun);
    expect(ledger.applied['req_key before prefixes']).toMatchObject({ runId: legacyRun });
    expect(ledger.runs[legacyRun]).toMatchObject({
      lifecycle: 'completed',
      placement,
      settlements: [
        { attempt: 1, event: { projectId: 'my-project', revisionId: 'draft-8 of plate', treeId: 'not a tree' } },
      ],
      resolvedInterrupts: ['ask #1 (ä)'],
      lastResolution: { interruptId: 'ask #1 (ä)', outcome: 'approved' },
    });
    expect(Object.keys(ledger.runs[legacyRun]!.pendingInterrupts)).toStrictEqual(['ask #2']);
    expect(ledger.invocations[legacyAttempt]).toMatchObject({
      runId: legacyRun,
      operationId: 'operation of 2025\u00A0april',
    });
  });

  it('should keep the person’s message in the chat', () => {
    const events = parseEventLog(legacyRows.map((row) => JSON.stringify(row)).join('\n'));

    expect(reduceEventLog(events).map(({ content }) => content)).toStrictEqual(['Make a plate.']);
  });

  it('should write each row back as it was read, however often', () => {
    for (const row of legacyRows) {
      const [first] = parseEventLog(`${JSON.stringify(row)}\n`);
      const line = serializeLogEvent(first!);
      const [second] = parseEventLog(line);

      expect(line).toBe(`${JSON.stringify(row)}\n`);
      expect(serializeLogEvent(second!)).toBe(line);
    }
  });
});
