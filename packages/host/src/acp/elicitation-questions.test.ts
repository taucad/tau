/* eslint-disable @typescript-eslint/naming-convention -- form field keys are the ACP adapters' wire names */
import { describe, expect, it } from 'vitest';
import { agent, client } from '@agentclientprotocol/sdk';
import type { CreateElicitationRequest, CreateElicitationResponse } from '@agentclientprotocol/sdk';

import { askOfElicitation, elicitationResponseOf } from '#acp/elicitation-questions.js';
import { askIdSchema } from '@taucad/chat';

const now = Date.parse('2026-10-03T00:00:00.000Z');
const at = new Date(now).toISOString();
const context = { agentId: 'claude', askId: askIdSchema.parse('ask_1'), now };

/* The shape claude-agent-acp 0.70 sends for a one-question AskUserQuestion. */
const claudeRequest: CreateElicitationRequest = {
  mode: 'form',
  sessionId: 's1',
  toolCallId: 'toolu_1',
  message: 'Restore the evidence rows, or drop the seeds?',
  requestedSchema: {
    type: 'object',
    properties: {
      question_0: {
        type: 'string',
        title: 'Seeds',
        oneOf: [
          { const: 'Paste rows', title: 'Paste rows', description: 'The test stays.' },
          { const: 'Drop seeds (Recommended)', title: 'Drop seeds (Recommended)', description: 'Remove them.' },
        ],
      },
      question_0_custom: {
        type: 'string',
        title: 'Other',
        _meta: { _askUserQuestionCustomAnswer: { questionId: 'question_0', isCustomAnswer: true } },
      },
    },
  },
};

/* The shape codex-acp 2.13.0 sends for request_user_input (`buildUserInputRequest`). */
const codexRequest = {
  mode: 'form',
  sessionId: 's1',
  toolCallId: 'item_1',
  message: 'Codex needs your input to continue.',
  requestedSchema: {
    type: 'object',
    required: ['publish'],
    properties: {
      publish: {
        type: 'string',
        title: 'How should the fork publish?',
        description: 'Publish',
        oneOf: [
          { const: 'npm token (Recommended)', title: 'npm token (Recommended)', description: 'CI publishes.' },
          { const: 'From your Mac', title: 'From your Mac' },
          {
            const: 'None of the above',
            title: 'None of the above',
            description: 'Provide a different answer in the note field.',
          },
        ],
        _meta: { codex: { isOther: true, isSecret: false } },
      },
      publish_note: {
        type: 'string',
        title: 'Additional answer or note',
        _meta: { codex: { questionId: 'publish', role: 'user_note', isSecret: false } },
      },
    },
  },
  // oxlint-disable-next-line tau-lint/no-time-unit-suffix -- codex-acp's wire field name.
  _meta: { codex: { autoResolutionMs: 30_000 } },
} satisfies CreateElicitationRequest;

describe('askOfElicitation', () => {
  it('reads a Claude AskUserQuestion form with its recommended option and own-words field', () => {
    const read = askOfElicitation(claudeRequest, context);

    expect(read?.dialect).toBe('claude');
    expect(read?.ask).toEqual({
      id: 'ask_1',
      callId: 'toolu_1',
      askedAt: at,
      deadline: new Date(now + 120_000).toISOString(),
      source: 'acp',
      agentId: 'claude',
      questions: [
        {
          id: 'question_0',
          header: 'Seeds',
          question: 'Restore the evidence rows, or drop the seeds?',
          field: { type: 'string', required: true },
          options: [
            { value: 'Paste rows', label: 'Paste rows', description: 'The test stays.' },
            { value: 'Drop seeds (Recommended)', label: 'Drop seeds', description: 'Remove them.' },
          ],
          recommended: 1,
          allowsText: true,
        },
      ],
    });
  });

  it('reads a Codex form with its note field as own words and honours autoResolutionMs', () => {
    const read = askOfElicitation(codexRequest, { ...context, agentId: 'codex' });

    expect(read?.dialect).toBe('codex');
    expect(read?.ask.deadline).toBe(new Date(now + 30_000).toISOString());
    expect(read?.ask.message).toBeUndefined();
    expect(read?.ask.questions).toEqual([
      {
        id: 'publish',
        header: 'Publish',
        question: 'How should the fork publish?',
        field: { type: 'string', required: true },
        options: [
          { value: 'npm token (Recommended)', label: 'npm token', description: 'CI publishes.' },
          { value: 'From your Mac', label: 'From your Mac' },
        ],
        recommended: 0,
        allowsText: true,
      },
    ]);
  });

  it('shows a Codex question without a header, and waits for the person when Codex does not', () => {
    const { description: _header, ...publish } = codexRequest.requestedSchema.properties.publish;
    const read = askOfElicitation(
      {
        ...codexRequest,
        message: 'Codex keeps working while you answer.',
        requestedSchema: { type: 'object', properties: { publish } },
        _meta: { codex: { delivery: 'async' } },
      },
      { ...context, agentId: 'codex' },
    );

    expect(read?.ask.deadline).toBeNull();
    expect(read?.ask.message).toBe('Codex keeps working while you answer.');
    expect(read?.ask.questions).toHaveLength(1);
    expect(read?.ask.questions[0]).toMatchObject({ question: 'How should the fork publish?', allowsText: false });
    expect(read?.ask.questions[0]).not.toHaveProperty('header');
    expect(read?.ask.questions[0]).not.toHaveProperty('recommended');
  });

  it('gives any other form no deadline and no default', () => {
    const read = askOfElicitation(
      {
        mode: 'form',
        sessionId: 's1',
        message: 'Retry with the fallback model?',
        requestedSchema: {
          type: 'object',
          properties: {
            choice: {
              type: 'string',
              oneOf: [
                { const: 'retry_fallback', title: 'Retry' },
                { const: 'cancelled', title: 'Keep the refusal' },
              ],
            },
          },
        },
      },
      context,
    );

    expect(read?.dialect).toBe('form');
    expect(read?.ask.deadline).toBeNull();
    expect(read?.ask.questions[0]?.recommended).toBeUndefined();
    expect(read?.ask.message).toBe('Retry with the fallback model?');
  });
});

describe('elicitationResponseOf', () => {
  it('answers Claude with the chosen value, or the person’s words in the custom field', () => {
    const read = askOfElicitation(claudeRequest, context)!;

    expect(elicitationResponseOf(read, { questions: { question_0: { choice: 'Paste rows', at } } })).toEqual({
      action: 'accept',
      content: { question_0: 'Paste rows' },
    });
    expect(elicitationResponseOf(read, { questions: { question_0: { text: 'Both, in that order', at } } })).toEqual({
      action: 'accept',
      content: { question_0_custom: 'Both, in that order' },
    });
  });

  it('answers a defaulted Claude question with the recommended value and says why', () => {
    const response = elicitationResponseOf(askOfElicitation(claudeRequest, context)!, undefined);

    expect(response).toMatchObject({ action: 'accept', content: { question_0: 'Drop seeds (Recommended)' } });
    expect(JSON.stringify(response)).toContain('no reply from the person in time');
  });

  it('answers Codex own words in its note field and a default with the answer and why', () => {
    const read = askOfElicitation(codexRequest, { ...context, agentId: 'codex' })!;

    expect(elicitationResponseOf(read, { questions: { publish: { text: 'Trusted publishing', at } } })).toEqual({
      action: 'accept',
      content: { publish: 'None of the above', publish_note: 'Trusted publishing' },
    });
    expect(elicitationResponseOf(read, undefined)).toEqual({
      action: 'accept',
      content: {
        publish: 'npm token (Recommended)',
        publish_note: 'npm token (no reply from the person in time; Tau adopted the recommended option)',
      },
    });
  });

  it('declines when the person declines, and cancels an unanswered form with no default', () => {
    const generic = askOfElicitation(
      {
        mode: 'form',
        sessionId: 's1',
        message: 'API key name?',
        requestedSchema: { type: 'object', properties: { name: { type: 'string', title: 'Name' } } },
      },
      context,
    )!;

    expect(elicitationResponseOf(generic, { declined: true, questions: {} })).toEqual({ action: 'decline' });
    expect(elicitationResponseOf(generic, undefined)).toEqual({ action: 'cancel' });
    expect(elicitationResponseOf(generic, { questions: { name: { text: 'tau-ci', at } } })).toEqual({
      action: 'accept',
      content: { name: 'tau-ci' },
    });
  });
});

describe('typed form fidelity', () => {
  it('should refuse an unsupported required object field instead of asking for text', () => {
    expect(
      askOfElicitation(
        {
          mode: 'form',
          sessionId: 's1',
          message: 'Structured input',
          requestedSchema: {
            type: 'object',
            required: ['shape'],
            properties: { shape: { type: 'object' } },
          },
        },
        context,
      ),
    ).toBeUndefined();
  });

  it('should reject a fractional integer and refuse partial required content', () => {
    const form = askOfElicitation(
      {
        mode: 'form',
        sessionId: 's1',
        message: 'Copies',
        requestedSchema: {
          type: 'object',
          required: ['count'],
          properties: { count: { type: 'integer', minimum: 1, maximum: 5 } },
        },
      },
      context,
    )!;
    expect(elicitationResponseOf(form, { questions: { count: { text: '1.5', at } } })).toEqual({ action: 'cancel' });
    expect(elicitationResponseOf(form, { questions: { count: { text: '6', at } } })).toEqual({ action: 'cancel' });
  });
});

it('should preserve exact values with duplicate labels, arrays, numbers, false, and optional omission', () => {
  const form = askOfElicitation(
    {
      mode: 'form',
      sessionId: 's1',
      message: 'Typed values',
      requestedSchema: {
        type: 'object',
        required: ['pick', 'tags', 'count', 'enabled'],
        properties: {
          pick: {
            type: 'string',
            oneOf: [
              { const: 'a', title: 'Same' },
              { const: 'b', title: 'Same' },
            ],
          },
          tags: { type: 'array', minItems: 2, maxItems: 2, items: { type: 'string', enum: ['red', 'blue', 'green'] } },
          count: { type: 'integer', minimum: 1, maximum: 5 },
          enabled: { type: 'boolean' },
          note: { type: 'string' },
        },
      },
    },
    context,
  )!;
  expect(
    elicitationResponseOf(form, {
      questions: {
        pick: { value: 'b', at },
        tags: { value: ['red', 'blue'], at },
        count: { value: 3, at },
        enabled: { value: false, at },
        note: { skipped: true, at },
      },
    }),
  ).toEqual({ action: 'accept', content: { pick: 'b', tags: ['red', 'blue'], count: 3, enabled: false } });
  for (const value of [['red'], ['red', 'red'], ['red', 'blue', 'green'], ['red', 'unknown']]) {
    expect(
      elicitationResponseOf(form, {
        questions: {
          pick: { value: 'b', at },
          tags: { value, at },
          count: { value: 3, at },
          enabled: { value: false, at },
        },
      }),
    ).toEqual({ action: 'cancel' });
  }
});

it('should refuse secret-bearing fields before writing a project record', () => {
  expect(
    askOfElicitation(
      {
        mode: 'form',
        sessionId: 's1',
        message: 'Secret',
        requestedSchema: {
          type: 'object',
          properties: { secret: { type: 'string', _meta: { codex: { isSecret: true } } } },
        },
      },
      context,
    ),
  ).toBeUndefined();
});

it('should decline a request whose tool-call id is too long to record rather than record an ask no card can find', () => {
  expect(askOfElicitation({ ...claudeRequest, toolCallId: 'x'.repeat(8193) }, context)).toBeUndefined();
  expect(askOfElicitation({ ...claudeRequest, toolCallId: 'x'.repeat(8192) }, context)?.ask.callId).toBe(
    'x'.repeat(8192),
  );
});

it('should refuse a secret companion field even when its choice field is ordinary', () => {
  const { properties } = codexRequest.requestedSchema;
  expect(
    askOfElicitation(
      {
        ...codexRequest,
        requestedSchema: {
          ...codexRequest.requestedSchema,
          properties: {
            ...properties,
            publish_note: {
              type: 'string',
              _meta: { codex: { questionId: 'publish', isOtherAnswer: true, isSecret: true } },
            },
          },
        },
      },
      context,
    ),
  ).toBeUndefined();
});

it('should answer titled arrays after real SDK request parsing without an items type', async () => {
  const receiver = client().onRequest('elicitation/create', ({ params }): CreateElicitationResponse => {
    const form = askOfElicitation(params, context);
    return form === undefined
      ? { action: 'decline' }
      : elicitationResponseOf(form, { questions: { colors: { value: ['red', 'blue'], at } } });
  });
  const response = await agent().connectWith(receiver, async (remote) =>
    remote.request('elicitation/create', {
      mode: 'form',
      sessionId: 's1',
      message: 'Colors',
      requestedSchema: {
        type: 'object',
        required: ['colors'],
        properties: {
          colors: {
            type: 'array',
            items: {
              anyOf: [
                { const: 'red', title: 'Red' },
                { const: 'blue', title: 'Blue' },
              ],
            },
          },
        },
      },
    }),
  );
  expect(response).toEqual({ action: 'accept', content: { colors: ['red', 'blue'] } });
});

it.each([
  { type: 'object', allOf: [{ required: ['other'] }], properties: { name: { type: 'string' } } },
  { type: 'object', properties: { amount: { type: 'number', const: 5 } } },
  { type: 'object', properties: { name: { type: 'string', oneOf: [{ const: 'a', title: 'A' }], enum: ['b'] } } },
  { type: 'object', properties: { colors: { type: 'array', items: { type: 'string', enum: ['a'], pattern: '^b$' } } } },
])('should refuse unsupported validation rather than discard it: %j', (requestedSchema) => {
  expect(
    askOfElicitation({ mode: 'form', sessionId: 's1', message: 'Form', requestedSchema }, context),
  ).toBeUndefined();
});
