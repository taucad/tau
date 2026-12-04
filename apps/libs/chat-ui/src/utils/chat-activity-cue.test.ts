import { describe, expect, it } from 'vitest';
import type { MyMessagePart } from '@taucad/chat';
import { selectChatActivityCue } from '#utils/chat-activity-cue.js';

/** One of Tau's own tool calls while it runs; only its type and state matter to the cue. */
const runningTool = (type: string): MyMessagePart => {
  const part: unknown = { type, toolCallId: 'call', state: 'input-available', input: {} };
  return part as MyMessagePart;
};

describe('selectChatActivityCue', () => {
  it.each(['done', 'failed', 'stopped'] as const)(
    'should honor terminal %s despite stale streaming state',
    (runState) => {
      expect(selectChatActivityCue({ runState, chatStatus: 'streaming' })).toBeUndefined();
    },
  );
  it.each([
    ['queued', 'Reading your request…'],
    ['working', 'Reading your request…'],
    ['tool', 'Reading your request…'],
    ['approval', 'Waiting for approval'],
    ['question', 'Waiting for your answer'],
    ['reconnecting', 'Reconnecting…'],
  ] as const)('should describe host state %s while the SDK is ready', (runState, sentence) => {
    expect(selectChatActivityCue({ runState, chatStatus: 'ready' })?.sentence).toBe(sentence);
  });
  it('should cover admission before the run exists', () => {
    expect(selectChatActivityCue({ runState: undefined, chatStatus: 'submitted' })?.sentence).toBe(
      'Reading your request…',
    );
    expect(selectChatActivityCue({ runState: undefined, chatStatus: 'ready' })).toBeUndefined();
  });
  it('should never present a send that starts a turn as queued', () => {
    // Chat UX F1: a turn being admitted, or a send leaving for one, reads like the turn it starts.
    expect(selectChatActivityCue({ runState: 'queued', chatStatus: 'ready' })?.sentence).not.toMatch(/queued/iu);
    expect(selectChatActivityCue({ runState: 'done', chatStatus: 'ready', sending: true })?.sentence).toBe(
      'Reading your request…',
    );
    expect(selectChatActivityCue({ runState: undefined, chatStatus: 'ready', sending: true })?.sentence).toBe(
      'Reading your request…',
    );
  });
  it('should say a send that waits for its host is queued, and why, over the turn it will start (PERF-5)', () => {
    const queued = 'Queued. Your message is sent as soon as this chat can take it.';
    expect(selectChatActivityCue({ runState: 'done', chatStatus: 'submitted', sending: true, queued })).toEqual({
      kind: 'waiting',
      sentence: queued,
    });
  });
  it('should not describe the previous turn’s parts while a new turn starts', () => {
    expect(
      selectChatActivityCue({
        runState: 'queued',
        chatStatus: 'ready',
        parts: [
          { type: 'text', text: 'Earlier commentary', providerMetadata: { common: { messagePhase: 'commentary' } } },
        ],
      })?.sentence,
    ).toBe('Reading your request…');
  });
  it('should show a newly submitted request before the previous terminal host state catches up', () => {
    expect(selectChatActivityCue({ runState: 'done', chatStatus: 'submitted' })?.sentence).toBe(
      'Reading your request…',
    );
  });

  it('should say the request is being read until anything comes back, then that the next step is being worked out', () => {
    // Agent prose policy rule 9: the row shows from the moment of send, in words about the request, not the tools.
    expect(selectChatActivityCue({ runState: undefined, chatStatus: 'ready', sending: true })).toEqual({
      kind: 'working',
      sentence: 'Reading your request…',
    });
    expect(
      selectChatActivityCue({ runState: 'working', chatStatus: 'streaming', parts: [{ type: 'step-start' }] })
        ?.sentence,
    ).toBe('Reading your request…');
    expect(
      selectChatActivityCue({
        runState: 'working',
        chatStatus: 'streaming',
        parts: [{ type: 'text', text: 'I’ll make the box at 80 × 50 × 30 mm.', state: 'done' }],
      })?.sentence,
    ).toBe('Working out the next step…');
  });
  it.each([
    ['tool-use_skill', 'Getting ready'],
    ['tool-read_file', 'Looking at your project'],
    ['tool-grep', 'Searching your project'],
    ['tool-edit_file', 'Building your model'],
    ['tool-evaluate_model', 'Building the 3D shape'],
    ['tool-test_model', 'Checking the part'],
    ['tool-screenshot', 'Looking at the part'],
    ['tool-update_todos', 'Updating the task list'],
    ['tool-shell', 'Working on your project'],
    ['tool-export_model', 'Working on your request'],
  ] as const)('should say what a running %s does to the part, never its tool family', (type, sentence) => {
    const cue = selectChatActivityCue({
      runState: 'tool',
      chatStatus: 'streaming',
      parts: [runningTool(type)],
    });
    expect(cue).toEqual({ kind: 'working', sentence });
    expect(sentence).not.toMatch(/\b(?:tools?|files?|tests?|commands?|skills?|kernels?|render\w*|images?)\b/iu);
  });
  it('should name the running command over an earlier open thought', () => {
    expect(
      selectChatActivityCue({
        runState: 'tool',
        chatStatus: 'streaming',
        parts: [
          { type: 'reasoning', text: 'Old thought', state: 'streaming' },
          {
            type: 'dynamic-tool',
            toolName: 'exec',
            toolCallId: 'cmd',
            state: 'input-available',
            input: {},
            toolMetadata: { tau: { kind: 'execute' } },
          },
        ],
      })?.sentence,
    ).toBe('Working on your project');
  });
  it('should stop describing a settled tool as running', () => {
    expect(
      selectChatActivityCue({
        runState: 'working',
        chatStatus: 'streaming',
        parts: [
          {
            type: 'dynamic-tool',
            toolName: 'exec',
            toolCallId: 'cmd',
            state: 'output-available',
            input: {},
            output: 'done',
          },
        ],
      })?.sentence,
    ).toBe('Working out the next step…');
  });
  it('should use a generic thought label and distinguish writing from a resting checkpoint', () => {
    expect(
      selectChatActivityCue({
        runState: 'working',
        chatStatus: 'streaming',
        parts: [{ type: 'reasoning', text: 'Earlier\n**Checking the wall thickness**', state: 'streaming' }],
      })?.sentence,
    ).toBe('Thinking…');
    expect(
      selectChatActivityCue({
        runState: 'working',
        chatStatus: 'streaming',
        parts: [{ type: 'text', text: 'Result', state: 'streaming' }],
      })?.sentence,
    ).toBe('Writing a reply…');
    expect(
      selectChatActivityCue({
        runState: 'working',
        chatStatus: 'streaming',
        parts: [
          {
            type: 'text',
            text: 'Result',
            state: 'streaming',
            providerMetadata: { common: { streamState: 'checkpoint' } },
          },
        ],
      })?.sentence,
    ).toBe('Working out the next step…');
  });
});

it('should use explicit commentary verbatim through checkpoints and subsequent reasoning', () => {
  const text = '**Literal progress**, not a parsed heading.\nSecond line.';
  const parts = [
    {
      type: 'text',
      text,
      state: 'done',
      providerMetadata: { common: { messagePhase: 'commentary', streamState: 'checkpoint' } },
    },
    { type: 'reasoning', text: '**Unrelated title**\nReasoning paragraph', state: 'streaming' },
  ] as const;
  expect(selectChatActivityCue({ runState: 'working', chatStatus: 'streaming', parts })?.sentence).toBe(text);
  expect(selectChatActivityCue({ runState: 'working', chatStatus: 'submitted', parts })?.sentence).toBe(
    'Reading your request…',
  );
  for (const runState of ['done', 'failed', 'stopped'] as const) {
    expect(selectChatActivityCue({ runState, chatStatus: 'streaming', parts })).toBeUndefined();
  }
  expect(selectChatActivityCue({ runState: 'approval', chatStatus: 'streaming', parts })?.sentence).toBe(
    'Waiting for approval',
  );
  expect(selectChatActivityCue({ runState: 'reconnecting', chatStatus: 'streaming', parts })?.sentence).toBe(
    'Reconnecting…',
  );
});

it.each(['final_answer', 'partial_answer', 'future_phase', undefined])(
  'should not infer progress from %s or reuse earlier commentary',
  (phase) => {
    expect(
      selectChatActivityCue({
        runState: 'working',
        chatStatus: 'streaming',
        parts: [
          {
            type: 'text',
            text: 'Old progress',
            state: 'done',
            providerMetadata: { common: { messagePhase: 'commentary' } },
          },
          {
            type: 'text',
            text: '**Checking geometry**',
            state: 'streaming',
            providerMetadata: { common: phase === undefined ? {} : { messagePhase: phase } },
          },
        ],
      })?.sentence,
    ).toBe('Writing a reply…');
  },
);

it('should let tool activity supersede commentary and not resurrect it when the tool settles', () => {
  for (const state of ['input-available', 'output-available'] as const) {
    expect(
      selectChatActivityCue({
        runState: 'working',
        chatStatus: 'streaming',
        parts: [
          {
            type: 'text',
            text: 'Old progress',
            state: 'done',
            providerMetadata: { common: { messagePhase: 'commentary' } },
          },
          {
            type: 'dynamic-tool',
            toolName: 'exec',
            toolCallId: 'cmd',
            ...(state === 'output-available' ? { state, output: 'done' } : { state }),
            input: {},
            toolMetadata: { tau: { kind: 'execute' } },
          },
        ],
      })?.sentence,
    ).toBe(state === 'input-available' ? 'Working on your project' : 'Working out the next step…');
  }
});

it('should use a typed reasoning summary over older commentary without parsing thought formatting', () => {
  expect(
    selectChatActivityCue({
      runState: 'working',
      chatStatus: 'streaming',
      parts: [
        {
          type: 'text',
          text: 'Old commentary',
          state: 'done',
          providerMetadata: { common: { messagePhase: 'commentary' } },
        },
        {
          type: 'reasoning',
          text: '**Preparing supplemental CAD details**\n\n**Checking plot quality**',
          state: 'streaming',
          providerMetadata: { common: { reasoningSummary: '**Checking plot quality**' } },
        },
      ],
    })?.sentence,
  ).toBe('Checking plot quality');
});

it.each(['approval', 'question', 'reconnecting', 'done', 'failed', 'stopped'] as const)(
  'should not let a summary override authoritative %s state',
  (runState) => {
    const parts = [
      {
        type: 'reasoning',
        text: 'Details',
        state: 'streaming',
        providerMetadata: { common: { reasoningSummary: '**Checking plot quality**' } },
      },
    ] as const;
    expect(selectChatActivityCue({ runState, chatStatus: 'streaming', parts })).toEqual(
      selectChatActivityCue({ runState, chatStatus: 'streaming' }),
    );
  },
);

it('should parse the whole typed summary for display and never select a heading from it', () => {
  expect(
    selectChatActivityCue({
      runState: 'working',
      chatStatus: 'streaming',
      parts: [
        {
          type: 'reasoning',
          text: 'Not the summary',
          state: 'done',
          providerMetadata: {
            common: {
              reasoningSummary:
                '**Checking plot quality**\n\nValidate `main.cs` and [dimensions](https://example.com).',
            },
          },
        },
      ],
    })?.sentence,
  ).toBe('Checking plot quality Validate main.cs and dimensions.');
});

it('should prefer active tools and not resurrect summaries after a later tool or answer', () => {
  const summary = {
    type: 'reasoning',
    text: 'Details',
    state: 'streaming',
    providerMetadata: { common: { reasoningSummary: '**Checking plot quality**' } },
  } as const;
  const tool = {
    type: 'dynamic-tool',
    toolName: 'exec',
    toolCallId: 'exec',
    state: 'input-available',
    input: {},
    toolMetadata: { tau: { kind: 'execute' } },
  } as const;
  expect(selectChatActivityCue({ runState: 'tool', chatStatus: 'streaming', parts: [tool, summary] })?.sentence).toBe(
    'Working on your project',
  );
  expect(
    selectChatActivityCue({
      runState: 'working',
      chatStatus: 'streaming',
      parts: [summary, { ...tool, state: 'output-available', output: 'done' }],
    })?.sentence,
  ).toBe('Working out the next step…');
  expect(
    selectChatActivityCue({
      runState: 'working',
      chatStatus: 'streaming',
      parts: [summary, { type: 'text', text: 'Answer', state: 'streaming' }],
    })?.sentence,
  ).toBe('Writing a reply…');
});
