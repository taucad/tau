import { describe, expect, it } from 'vitest';
import type { MyMessagePart } from '@taucad/chat';
import type { ChatSidebarState } from '#types/chat-sidebar.types.js';
import { findLastMeaningfulPartIndex, groupAssistantParts } from '#utils/assistant-message-activity.js';
import { selectLiveLine } from '#utils/chat-live-line.js';
import type { LiveLineFacts } from '#utils/chat-live-line.js';

// oxlint-disable-next-line @typescript-eslint/consistent-type-assertions -- reducer-shaped parts for the frames
const part = (value: Record<string, unknown>): MyMessagePart => value as unknown as MyMessagePart;

const stepStart = part({ type: 'step-start' });
const emptyThought = part({ type: 'reasoning', text: '', state: 'streaming' });
const thought = part({
  type: 'reasoning',
  text: '**Sizing the blade**',
  state: 'streaming',
});
const doneThought = part({
  type: 'reasoning',
  text: '**Sizing the blade**',
  state: 'done',
});
const readFile = (state: string): MyMessagePart =>
  part({
    type: 'tool-read_file',
    toolCallId: 'read-1',
    state,
    input: { targetFile: 'main.ts' },
  });
const approval = part({
  type: 'dynamic-tool',
  toolName: 'read_file',
  toolCallId: 'read-2',
  state: 'approval-requested',
  input: {},
});
const taskList = part({
  type: 'tool-update_todos',
  toolCallId: 'todos-1',
  state: 'output-available',
  input: {},
});
const emptyText = part({ type: 'text', text: '', state: 'streaming' });
const words = part({ type: 'text', text: 'The shovel is', state: 'streaming' });
const checkpoint = part({
  type: 'text',
  text: 'Checking the socket.',
  state: 'streaming',
  providerMetadata: { common: { streamState: 'checkpoint' } },
});
const doneWords = part({
  type: 'text',
  text: 'The shovel is done.',
  state: 'done',
});

/** One turn, frame by frame, as the host streams it: every prefix the transcript can show. */
const frames: ReadonlyArray<readonly MyMessagePart[] | undefined> = [
  undefined,
  [stepStart],
  [stepStart, emptyThought],
  [stepStart, thought],
  [stepStart, doneThought, readFile('input-streaming')],
  [stepStart, doneThought, readFile('input-available')],
  [stepStart, doneThought, readFile('output-available'), approval],
  [stepStart, doneThought, readFile('output-available'), taskList],
  [stepStart, doneThought, readFile('output-available'), taskList, emptyText],
  [stepStart, doneThought, readFile('output-available'), checkpoint],
  [stepStart, doneThought, readFile('output-available'), checkpoint, stepStart],
  [stepStart, doneThought, readFile('output-available'), words],
  [stepStart, doneThought, readFile('output-available'), doneWords],
];

const runStates: ReadonlyArray<ChatSidebarState | undefined> = [
  undefined,
  'idle',
  'queued',
  'working',
  'tool',
  'approval',
  'question',
  'reconnecting',
  'done',
  'failed',
  'stopped',
];
const chatStatuses = ['submitted', 'streaming', 'ready', 'error'] as const;

/** The product of option lists: every combination, one value from each. */
const product = <T extends readonly unknown[]>(...lists: { readonly [K in keyof T]: ReadonlyArray<T[K]> }): T[] => {
  let combinations: unknown[][] = [[]];
  for (const list of lists) {
    combinations = combinations.flatMap((combination) => list.map((value) => [...combination, value]));
  }
  // oxlint-disable-next-line @typescript-eslint/consistent-type-assertions -- each combination holds one value per list, in order
  return combinations as unknown as T[];
};

/** Every combination of the facts the live line reads, over every frame of the turn. */
const everyFacts = (): LiveLineFacts[] =>
  product<
    [
      (typeof frames)[number],
      ChatSidebarState | undefined,
      (typeof chatStatuses)[number],
      boolean,
      string | undefined,
      boolean,
    ]
  >(
    frames,
    runStates,
    chatStatuses,
    [false, true],
    [undefined, 'Queued until this chat can take it'],
    [false, true],
  ).map(
    ([parts, runState, chatStatus, sending, queued, promoted]): LiveLineFacts => ({
      runState,
      chatStatus,
      sending,
      ...(queued === undefined ? {} : { queued }),
      ...(parts === undefined ? {} : { parts, answer: { id: 'answer', parts } }),
      ...(promoted && parts?.includes(taskList) ? { promotedPart: taskList } : {}),
    }),
  );

const terminal = new Set<ChatSidebarState | undefined>(['done', 'failed', 'stopped']);
const busy = new Set<ChatSidebarState | undefined>([
  'queued',
  'working',
  'tool',
  'approval',
  'question',
  'reconnecting',
]);
const waits = new Set<ChatSidebarState | undefined>(['approval', 'question', 'reconnecting']);

/** A send is leaving, queued or being admitted: the turn is starting whatever the run says. */
const isStarting = (facts: LiveLineFacts): boolean =>
  facts.sending === true || facts.queued !== undefined || facts.chatStatus === 'submitted';

/** The turn is under way: starting, or its run is not over and something says it is running. */
const isLive = (facts: LiveLineFacts): boolean =>
  isStarting(facts) ||
  (!terminal.has(facts.runState) && (facts.chatStatus === 'streaming' || busy.has(facts.runState)));

/** The answer's own words stream, so they say the turn is writing and no line is drawn beneath them. */
const isWriting = (facts: LiveLineFacts): boolean => {
  const parts = facts.parts ?? [];
  const tail = parts[findLastMeaningfulPartIndex(parts)];
  return (
    !isStarting(facts) &&
    !waits.has(facts.runState) &&
    tail?.type === 'text' &&
    tail.state === 'streaming' &&
    tail.providerMetadata?.['common']?.['streamState'] !== 'checkpoint'
  );
};

describe('selectLiveLine', () => {
  it('places a live cue somewhere, and nothing without one, in every state of a turn', () => {
    let checked = 0;
    for (const facts of everyFacts()) {
      const { cue, placement } = selectLiveLine(facts);
      expect(placement.at === 'none', JSON.stringify(facts)).toBe(cue === undefined);
      checked += 1;
    }
    expect(checked).toBeGreaterThan(4000);
  });

  it('merges the line only into the streaming answer’s trailing thought or tool row, by that row’s key', () => {
    for (const facts of everyFacts()) {
      const { placement } = selectLiveLine(facts);
      if (placement.at !== 'group') {
        continue;
      }
      expect(facts.chatStatus).toBe('streaming');
      expect(placement.messageId).toBe(facts.answer?.id);
      const last = groupAssistantParts(
        facts.answer!.parts,
        facts.promotedPart === undefined ? {} : { promotedPart: facts.promotedPart },
      ).at(-1);
      expect(last?.kind).toBe('aggregated');
      expect(last?.kind === 'aggregated' ? last.partIndices[0] : undefined).toBe(placement.groupKey);
    }
  });

  it('never leaves a live turn without a line unless its answer’s own words are streaming', () => {
    for (const facts of everyFacts().filter((each) => isLive(each) && !isWriting(each))) {
      expect(selectLiveLine(facts).placement.at, JSON.stringify(facts)).not.toBe('none');
    }
  });

  it('keeps the line at the turn’s end from the answer’s first chunk until it draws a row (#3611)', () => {
    for (const parts of [[stepStart], [stepStart, emptyThought], [stepStart, emptyText]]) {
      expect(
        selectLiveLine({
          runState: 'working',
          chatStatus: 'streaming',
          parts,
          answer: { id: 'answer', parts },
        }),
      ).toEqual({
        cue: { kind: 'working', sentence: 'Planning next moves' },
        placement: { at: 'tail' },
      });
    }
  });

  it('moves the line into a thought or tool row once one trails the answer, and back out after it', () => {
    const at = (parts: readonly MyMessagePart[]) =>
      selectLiveLine({
        runState: 'working',
        chatStatus: 'streaming',
        parts,
        answer: { id: 'answer', parts },
      }).placement;
    expect(at([stepStart, thought])).toEqual({
      at: 'group',
      messageId: 'answer',
      groupKey: 1,
    });
    expect(at([stepStart, doneThought, readFile('input-available')])).toEqual({
      at: 'group',
      messageId: 'answer',
      groupKey: 1,
    });
    expect(at([stepStart, doneThought, readFile('output-available'), checkpoint])).toEqual({ at: 'tail' });
  });

  it('keeps the line at the turn’s end when the trailing row is the chat’s task card', () => {
    const parts = [stepStart, doneThought, readFile('output-available'), taskList];
    expect(
      selectLiveLine({
        runState: 'working',
        chatStatus: 'streaming',
        parts,
        answer: { id: 'answer', parts },
        promotedPart: taskList,
      }).placement,
    ).toEqual({ at: 'tail' });
  });
});
