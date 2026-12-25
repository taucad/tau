import { describe, expect, it } from 'vitest';
import type { SourceLiveEvent } from '@taucad/agent-host';
import { createLiveAnchor } from '#chat-clients/_internal/live-anchor.js';
import { testChatId, testMessageId, testToolCallId } from '#services/agent-ids.fixture.js';
import { storedRunIdSchema } from '@taucad/agent-host/wire';

const block = (runId = 'run_1', sourceGeneration = 'host-a') =>
  ({
    chatId: testChatId('chat_1'),
    runId: storedRunIdSchema.parse(runId),
    messageId: testMessageId('assistant_1'),
    contentIndex: 0,
    sourceGeneration,
  }) as const;
const orphan = (runId?: string, generation?: string): SourceLiveEvent => ({
  type: 'text-delta',
  ...block(runId, generation),
  delta: 'x',
});
const unanchored = { anchored: false, durableView: false } as const;

describe('createLiveAnchor (D6)', () => {
  it('should pass tool events, ends, offset-stating deltas and deltas of anchored blocks', () => {
    const anchor = createLiveAnchor();
    expect(
      anchor.verdict(
        {
          type: 'tool-input-delta',
          chatId: testChatId('chat_1'),
          runId: storedRunIdSchema.parse('run_1'),
          messageId: testMessageId('assistant_1'),
          contentIndex: 1,
          toolCallId: testToolCallId('c'),
          toolName: 't',
          delta: '{',
          sourceGeneration: 'g',
        },
        undefined,
      ),
    ).toBe('pass');
    expect(anchor.verdict({ type: 'text-end', ...block(), content: 'all' }, undefined)).toBe('pass');
    expect(anchor.verdict({ ...orphan(), offset: 3 } as SourceLiveEvent, unanchored)).toBe('pass');
    expect(anchor.verdict(orphan(), { anchored: true, durableView: false })).toBe('pass');
    expect(anchor.size).toBe(0);
  });

  it('should withhold the live start of a block in the durable view, which does not anchor it', () => {
    const anchor = createLiveAnchor();
    expect(anchor.verdict({ type: 'text-start', ...block() }, { anchored: false, durableView: true })).toBe('withhold');
    expect(anchor.verdict({ type: 'text-start', ...block() }, unanchored)).toBe('pass');
    expect(anchor.size).toBe(0);
  });

  it('should ask for one resubscription per block, across a writer or holder change, then withhold until the end', () => {
    const anchor = createLiveAnchor();
    expect(anchor.verdict(orphan(), unanchored)).toBe('resubscribe');
    expect(anchor.verdict(orphan(), unanchored)).toBe('withhold');
    expect(anchor.verdict(orphan(), undefined)).toBe('withhold');
    expect(anchor.verdict(orphan(undefined, 'host-b'), unanchored)).toBe('withhold');
    expect(anchor.verdict(orphan('run_2'), unanchored)).toBe('resubscribe');
    expect(anchor.size).toBe(2);
  });

  it("should count a discarded block's resubscription once the attachment makes it, and not before", () => {
    const anchor = createLiveAnchor();
    anchor.owe(orphan());
    expect(anchor.verdict(orphan(), unanchored)).toBe('resubscribe');
    const other = createLiveAnchor();
    other.owe(orphan());
    other.resubscribed();
    expect(other.verdict(orphan(undefined, 'host-b'), unanchored)).toBe('withhold');
    expect(other.size).toBe(1);
  });

  it('should owe nothing for a discard the attachment dropped, of one run or of every run', () => {
    const anchor = createLiveAnchor();
    anchor.owe(orphan('run_1'));
    anchor.owe(orphan('run_2'));
    anchor.forgive(storedRunIdSchema.parse('run_1'));
    anchor.resubscribed();
    expect(anchor.verdict(orphan('run_1'), unanchored)).toBe('resubscribe');
    expect(anchor.verdict(orphan('run_2'), unanchored)).toBe('withhold');
    const all = createLiveAnchor();
    all.owe(orphan('run_1'));
    all.forgive();
    all.resubscribed();
    expect(all.verdict(orphan('run_1'), unanchored)).toBe('resubscribe');
  });

  it("should drop a block's key at its live end", () => {
    const anchor = createLiveAnchor();
    expect(anchor.verdict(orphan(), unanchored)).toBe('resubscribe');
    anchor.verdict({ type: 'text-end', ...block(), content: 'x' }, unanchored);
    expect(anchor.size).toBe(0);
    expect(anchor.verdict(orphan(), unanchored)).toBe('resubscribe');
  });

  it('should drop the key of a block whose end never comes at the prune that follows a read showing its run ended', () => {
    const anchor = createLiveAnchor();
    anchor.verdict(orphan('run_1'), unanchored);
    anchor.verdict(orphan('run_2'), unanchored);
    anchor.prune((runId) => runId === storedRunIdSchema.parse('run_1'));
    expect(anchor.size).toBe(1);
    anchor.clear();
    expect(anchor.size).toBe(0);
  });
});
