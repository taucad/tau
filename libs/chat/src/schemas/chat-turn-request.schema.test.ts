import { describe, expect, expectTypeOf, it, vi } from 'vitest';
import {
  chatRunAdmissionSchema,
  chatTurnRequestSchema,
  parseChatTurnRequest,
} from '#schemas/chat-turn-request.schema.js';
import { chatAdmissionKeySchema, generateChatAdmissionKey } from '#schemas/chat-admission-id.js';
import type { ChatTurnRequestInput } from '#schemas/chat-turn-request.schema.js';
import type { MyUIMessage } from '#types/message.types.js';
import { generateProjectId } from '@taucad/project-core/project-id';

const request = (messages: unknown[]) => ({
  id: 'chat_1',
  projectId: generateProjectId(),
  execution: { hostId: 'host_1', workspaceId: 'workspace_1', baseRevisionId: 'revision_1' },
  admission: { version: 1, idempotencyKey: 'request_0000000001' },
  messages,
  agent: {
    profile: 'cad',
    execution: { kind: 'tau', model: 'openai-gpt-5.5' },
    kernel: 'replicad',
    mode: 'agent',
    toolChoice: 'auto',
    testingEnabled: true,
  },
});

describe('parseChatTurnRequest', () => {
  it('keeps the synchronous envelope honest and rejects counterfeit messages asynchronously', async () => {
    const input = request([42]);

    expect(chatTurnRequestSchema.safeParse(input).success).toBe(true);
    await expect(parseChatTurnRequest(input)).rejects.toMatchObject({
      issues: [expect.objectContaining({ path: ['messages'] })],
    });
    expectTypeOf<ChatTurnRequestInput['messages'][number]>().toEqualTypeOf<unknown>();
  });

  it('returns fully validated messages from the shared parser', async () => {
    const message: MyUIMessage = { id: 'message_1', role: 'user', parts: [{ type: 'text', text: 'hello' }] };

    await expect(parseChatTurnRequest(request([message]))).resolves.toMatchObject({ messages: [message] });
  });
});

describe('parseChatTurnRequest ACP session parts', () => {
  const sessionPart = (ids: Readonly<{ hostId?: string; sessionId?: string }>) => ({
    type: 'data-acp-session',
    id: 'state',
    data: { type: 'acp-session', id: 'state', agentId: 'codex', commands: [], configOptions: [], ...ids },
  });

  /* A stored session part is read per id: one its kind does not parse is reported and dropped from that part, and the
   * request, with every other part, is admitted. */
  it.each([
    { label: 'an empty session id', ids: { hostId: 'desktop', sessionId: '' }, kept: { hostId: 'desktop' } },
    { label: 'an over-long session id', ids: { sessionId: 's'.repeat(1025) }, kept: {} },
    {
      label: 'an over-long host id',
      ids: { hostId: 'h'.repeat(257), sessionId: 'session-1' },
      kept: { sessionId: 'session-1' },
    },
  ])('drops $label from its part and admits the request', async ({ ids, kept }) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const user = { id: 'message_1', role: 'user', parts: [{ type: 'text', text: 'hello' }] };
      const session = { id: 'message_0', role: 'assistant', parts: [sessionPart(ids)] };

      const parsed = await parseChatTurnRequest(request([session, user]));

      expect(parsed.messages[0]?.parts).toEqual([
        { type: 'data-acp-session', id: 'state', data: { ...sessionPart(kept).data } },
      ]);
      expect(parsed.messages[1]).toMatchObject(user);
      expect(warn).toHaveBeenCalledOnce();
    } finally {
      warn.mockRestore();
    }
  });
});

describe('chatTurnRequestSchema projectId', () => {
  it.each(['project_1', 'proj 1', 'wc_0123456789abcdefghijk'])(
    'refuses %j as the project a turn belongs to',
    (projectId) => {
      const message = { id: 'message_1', role: 'user', parts: [{ type: 'text', text: 'hello' }] };
      const verdict = chatTurnRequestSchema.safeParse({ ...request([message]), projectId });

      expect(verdict).toMatchObject({
        success: false,
        error: { issues: [expect.objectContaining({ code: 'invalid_format', path: ['projectId'] })] },
      });
    },
  );
});

/* Branded ids ID2: a client chooses its admission key, so the kind is opaque; the admission asks for 16 to 128 characters.
 * Tau mints `cak_` keys, and a UUID key an earlier client minted still reads. */
describe('chat admission keys', () => {
  it('should mint a `cak_` key the admission accepts', () => {
    const key = generateChatAdmissionKey();

    expect(key).toMatch(/^cak_[\dA-Za-z]{21}$/u);
    expect(chatAdmissionKeySchema.parse(key)).toBe(key);
    expect(chatRunAdmissionSchema.parse({ version: 1, idempotencyKey: key }).idempotencyKey).toBe(key);
  });

  it('should accept an admission key an earlier client minted as a UUID', () => {
    const key = '0b6c1f8e-7d2a-4c3b-9e5f-1a2b3c4d5e6f';

    expect(chatRunAdmissionSchema.parse({ version: 1, idempotencyKey: key }).idempotencyKey).toBe(key);
  });

  it.each([
    ['15 characters', 'k'.repeat(15)],
    ['129 characters', 'k'.repeat(129)],
  ])('should refuse an admission key of %s', (_case, idempotencyKey) => {
    expect(chatRunAdmissionSchema.safeParse({ version: 1, idempotencyKey }).success).toBe(false);
  });
});

describe('chatExecutionTargetSchema', () => {
  const validRequest = () => request([{ id: 'message_1', role: 'user', parts: [{ type: 'text', text: 'hello' }] }]);

  it('requires nothing of a target but the host that writes', () => {
    // W3d/D7: placement is non-branching by default, so there is no revision
    // mode to name — the host that owns the tree records the turn either way.
    const verdict = chatTurnRequestSchema.safeParse({ ...validRequest(), execution: { hostId: 'origin' } });

    expect(verdict.success).toBe(true);
  });

  it('rejects a revision mode the wire no longer speaks', () => {
    const verdict = chatTurnRequestSchema.safeParse({
      ...validRequest(),
      execution: { ...validRequest().execution, mode: 'candidate' },
    });

    expect(verdict.success).toBe(false);
  });
});

it('rejects an unregistered static tool at the request boundary', async () => {
  await expect(
    parseChatTurnRequest(
      request([
        {
          id: 'unknown-tool-message',
          role: 'assistant',
          parts: [
            {
              type: 'tool-unregistered_operation',
              toolCallId: 'unknown',
              state: 'output-available',
              input: {},
              output: 'Old result',
            },
          ],
        },
      ]),
    ),
  ).rejects.toMatchObject({ issues: [expect.objectContaining({ path: ['messages'] })] });
});

it.each(['input-streaming', 'input-available', 'output-error'])(
  'rejects an unregistered historical static tool in %s state before normalization',
  async (state) => {
    await expect(
      parseChatTurnRequest(
        request([
          {
            id: 'unknown-tool-message',
            role: 'assistant',
            parts: [
              { type: 'tool-unregistered_operation', toolCallId: 'unknown', state, input: {}, errorText: 'Failed' },
            ],
          },
          { id: 'next-user-message', role: 'user', parts: [{ type: 'text', text: 'Continue' }] },
        ]),
      ),
    ).rejects.toMatchObject({ issues: [expect.objectContaining({ path: ['messages'] })] });
  },
);

it('preserves explicitly dynamic tools without imposing the static registry', async () => {
  const part = {
    type: 'dynamic-tool',
    toolName: 'external_operation',
    toolCallId: 'dynamic-call',
    state: 'output-available',
    input: { value: 'input' },
    output: 'External result',
  };
  await expect(
    parseChatTurnRequest(request([{ id: 'dynamic-message', role: 'assistant', parts: [part] }])),
  ).resolves.toMatchObject({ messages: [{ parts: [part] }] });
});
