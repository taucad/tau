import { describe, expect, it } from 'vitest';

import {
  generateMessageId,
  generateRunId,
  messageIdSchema,
  runIdSchema,
  toolCallIdSchema,
  turnIdOf,
  turnIdSchema,
} from '#chat-history-id.js';

/* Every shape history already holds parses, so no stored row is refused for its id; only an empty or over-long one is. */
const storedShapes = [
  ['a page message id', 'msg_PzXoIbKQbuHHjLyNr7YTb'],
  ['an agent host message id', '020fc069d2f6121bc8d59e81923112aa'],
  ['a terminal client message id', '0b6f1c1e-6a4e-4a4e-9d55-0c1f3c1e2a4b'],
  ['a gateway message id', 'msg_0b6f1c1e-6a4e-4a4e-9d55-0c1f3c1e2a4b'],
  ['a safeguard reminder id', 'tau:safeguard:per_target_edit:main.scad:5'],
  [
    'a safeguard reminder id with a path',
    'tau:safeguard:per_target_edit:src/my part.scad:3:020fc069d2f6121bc8d59e81923112aa',
  ],
  ['an earlier run id', 'req_dEqkkdxpPXcHoK4NPXuTK'],
  ['an Anthropic tool-call id', 'toolu_01A09q90qw90lq917835lq9'],
  ['an OpenAI tool-call id', 'call_abc123'],
  ['a loopback tool-call id', 'loopback:0b6f1c1e-6a4e-4a4e-9d55-0c1f3c1e2a4b'],
  ['a tab', 'msg\t1'],
  ['a line break', 'msg_1\nmsg_2'],
  ['a control character', 'msg\u0000'],
  ['600 characters', 'm'.repeat(600)],
  ['8192 characters', 'm'.repeat(8192)],
] as const;

const schemas = [
  ['message id', messageIdSchema],
  ['turn id', turnIdSchema],
  ['tool-call id', toolCallIdSchema],
] as const;

describe.each(schemas)('%s', (_noun, schema) => {
  it.each(storedShapes)('should accept %s', (_case, id) => {
    expect(schema.parse(id)).toBe(id);
  });

  it.each([
    ['an empty id', '', ['too_small']],
    ['8193 characters', 'm'.repeat(8193), ['too_big']],
  ])('should refuse %s', (_case, id, codes) => {
    const result = schema.safeParse(id);

    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => issue.code)).toEqual(codes);
  });
});

describe('message ids', () => {
  it('should mint a message id under the message prefix that parses as a message id', () => {
    const messageId = generateMessageId();

    expect(messageId).toMatch(/^msg_[\dA-Za-z]{21}$/u);
    expect(messageIdSchema.safeParse(messageId).success).toBe(true);
  });
});

describe('turn ids', () => {
  it('should name a turn by its user message id', () => {
    const messageId = messageIdSchema.parse('msg_PzXoIbKQbuHHjLyNr7YTb');

    expect(turnIdOf(messageId)).toBe('msg_PzXoIbKQbuHHjLyNr7YTb');
  });
});

describe('run ids', () => {
  it('should mint a run id under the run prefix that parses as a run id', () => {
    const runId = generateRunId();

    expect(runId).toMatch(/^run_[\dA-Za-z]{21}$/u);
    expect(runIdSchema.safeParse(runId).success).toBe(true);
  });

  /* R6 (operator ruling OQ-B5): a run admitted under the `req_` prefix it once shared with other kinds is no run id. */
  it.each([
    ['an earlier run id', 'req_dEqkkdxpPXcHoK4NPXuTK'],
    ['a short body', 'run_1'],
    ['a message id', 'msg_PzXoIbKQbuHHjLyNr7YTb'],
  ])('should refuse %s', (_case, id) => {
    expect(runIdSchema.safeParse(id).success).toBe(false);
  });
});
