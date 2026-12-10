import { describe, expect, it } from 'vitest';
import type { MyMessagePart } from '@taucad/chat';
import { stoppedTurnLine, stoppedTurnModelState } from '#utils/chat-turn-ending.js';

/** One of Tau's own tool calls; only its type and state matter here. */
const call = (type: string, state = 'output-available'): MyMessagePart => {
  const part: unknown = { type, toolCallId: `${type}:${state}`, state, input: {}, output: {} };
  return part as MyMessagePart;
};

/** An external agent's call, with the facts the host records about it. */
const external = (tau: Record<string, unknown>, state = 'output-available', toolName = 'acp'): MyMessagePart => {
  const part: unknown = {
    type: 'dynamic-tool',
    toolName,
    toolCallId: `${toolName}:${JSON.stringify(tau)}`,
    state,
    input: {},
    toolMetadata: { tau },
  };
  return part as MyMessagePart;
};

const text = (value: string): MyMessagePart => ({ type: 'text', text: value, state: 'done' });

describe('stoppedTurnModelState', () => {
  it('should say the model was not changed when the turn made no calls', () => {
    expect(stoppedTurnModelState([])).toBe('unchanged');
    expect(stoppedTurnModelState([text('Let me look at the hinge first.')])).toBe('unchanged');
  });

  it('should say the model was not changed when the calls only read, looked or checked', () => {
    expect(
      stoppedTurnModelState([
        call('tool-use_skill'),
        call('tool-read_file'),
        call('tool-grep'),
        call('tool-evaluate_model'),
        call('tool-screenshot'),
        call('tool-test_model', 'input-available'),
        call('tool-update_todos'),
        call('tool-history'),
        call('tool-export_model'),
        call('tool-ask_questions', 'input-available'),
      ]),
    ).toBe('unchanged');
  });

  it.each([
    'tool-edit_file',
    'tool-create_file',
    'tool-delete_file',
    'tool-apply_parameter_operation',
    'tool-install_packages',
  ])('should say the model was changed once a %s came back', (type) => {
    expect(stoppedTurnModelState([call('tool-read_file'), call(type), call('tool-evaluate_model')])).toBe('changed');
  });

  it.each(['input-available', 'approval-responded', 'output-error'])(
    'should only say the model may have changed when a change ended %s',
    (state) => {
      expect(stoppedTurnModelState([call('tool-edit_file', state)])).toBe('maybe-changed');
    },
  );

  it.each(['input-streaming', 'approval-requested', 'output-denied'])(
    'should not count a change that never ran (%s)',
    (state) => {
      expect(stoppedTurnModelState([call('tool-edit_file', state), call('tool-shell', state)])).toBe('unchanged');
    },
  );

  it('should only say the model may have changed after a step whose effect Tau cannot see', () => {
    expect(stoppedTurnModelState([call('tool-shell')])).toBe('maybe-changed');
    expect(stoppedTurnModelState([external({ kind: 'execute' })])).toBe('maybe-changed');
    expect(stoppedTurnModelState([external({ kind: 'other', title: 'Interact with subagent' })])).toBe('maybe-changed');
    expect(stoppedTurnModelState([external({ nativeName: 'mcp__linear__create_issue' })])).toBe('maybe-changed');
    expect(stoppedTurnModelState([external({ kind: 'execute', title: 'mcp.github.create_issue' })])).toBe(
      'maybe-changed',
    );
  });

  it('should keep a proven change over a later step whose effect is unknown', () => {
    expect(stoppedTurnModelState([call('tool-edit_file'), call('tool-shell', 'input-available')])).toBe('changed');
    expect(stoppedTurnModelState([call('tool-shell'), call('tool-edit_file')])).toBe('changed');
  });

  it('should read an external agent’s calls by the same families as Tau’s own', () => {
    expect(stoppedTurnModelState([external({ kind: 'read' }), external({ kind: 'search' })])).toBe('unchanged');
    expect(stoppedTurnModelState([external({ kind: 'edit' })])).toBe('changed');
    expect(stoppedTurnModelState([external({ kind: 'delete' }, 'input-available')])).toBe('maybe-changed');
    expect(
      stoppedTurnModelState([external({ presentation: 'tau-mcp', nativeName: 'edit_file' }, 'output-available')]),
    ).toBe('changed');
  });

  it('should not count an external agent’s thinking, questions, task list or Tau steps with no family', () => {
    expect(
      stoppedTurnModelState([
        external({ kind: 'think' }),
        external({ kind: 'switch_mode' }),
        external({ kind: 'other', nativeName: 'AskUserQuestion' }),
        external({ kind: 'other', nativeName: 'TodoWrite' }),
        external({ presentation: 'tau-mcp', nativeName: 'export_model' }),
      ]),
    ).toBe('unchanged');
  });

  it.each(['input-available', 'output-available', 'output-error'])(
    'should not count an export or a hand-over (%s), native or through Tau MCP, as a change to the model',
    (state) => {
      expect(
        stoppedTurnModelState([
          call('tool-export_model', state),
          call('tool-send_files', state),
          external({ presentation: 'tau-mcp', nativeName: 'export_model' }, state),
          external({ presentation: 'tau-mcp', nativeName: 'export_geometry' }, state),
          external({ presentation: 'tau-mcp', nativeName: 'send_files' }, state),
        ]),
      ).toBe('unchanged');
    },
  );

  it('should not count arranging the panes as a change to the model', () => {
    expect(stoppedTurnModelState([call('tool-arrange_workbench')])).toBe('unchanged');
    expect(stoppedTurnModelState([external({ presentation: 'tau-mcp', nativeName: 'arrange_workbench' })])).toBe(
      'unchanged',
    );
  });
});

describe('stoppedTurnLine', () => {
  it('should say the turn stopped, then what state the model is in', () => {
    expect(stoppedTurnLine('changed')).toBe(
      'This turn stopped before it finished. Your model was changed and may be unfinished.',
    );
    expect(stoppedTurnLine('maybe-changed')).toBe(
      'This turn stopped before it finished. Your model may have been changed.',
    );
    expect(stoppedTurnLine('unchanged')).toBe('This turn stopped before it finished. Your model wasn’t changed.');
  });

  it('should keep the workshop out of the line', () => {
    for (const state of ['changed', 'maybe-changed', 'unchanged'] as const) {
      expect(stoppedTurnLine(state)).not.toMatch(/\b(?:tools?|files?|tests?|commands?|runs?|errors?|failed)\b/iu);
    }
  });
});
