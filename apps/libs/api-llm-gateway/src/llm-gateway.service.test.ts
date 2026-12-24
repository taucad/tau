import { Logger } from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';
import type { FastifyReply } from 'fastify';
import { LlmGatewayService } from '#llm-gateway.service.js';
import type { LlmGatewayRelayInput } from '#llm-gateway.service.js';
import type { ModelInvocationService } from '#model-invocation.types.js';
import { modelAttemptIdSchema } from '@taucad/agent-host/wire';
import { testUserId } from '@taucad/types/testing/user-id.fixture';
import { creditOperationIdSchema } from '@taucad/project-core/credit-operation-id';
import { exampleId } from '@taucad/ids/testing';

afterEach(() => vi.restoreAllMocks());

describe('LlmGatewayService', () => {
  it('passes one authenticated attempt to the funded owner', async () => {
    const invocations = {
      invoke: vi.fn(async () => ({
        state: 'pending',
        operationId: 'operation',
      })),
    };
    const service = new LlmGatewayService(invocations as unknown as ModelInvocationService);
    const reply = { header: vi.fn(), status: vi.fn(), send: vi.fn() };
    reply.header.mockReturnValue(reply);
    reply.status.mockReturnValue(reply);
    await service.relay({
      provider: 'openai-completions',
      body: { model: 'gpt' },
      principalId: testUserId('user'),
      attemptId: modelAttemptIdSchema.parse('attempt'),
      reply: reply as unknown as FastifyReply,
      signal: new AbortController().signal,
    });
    expect(invocations.invoke).toHaveBeenCalledOnce();
  });

  it('passes the host labels to the invocation owner only when the caller sent some', async () => {
    const invocations = mock<ModelInvocationService>();
    invocations.invoke.mockResolvedValue({
      state: 'pending',
      operationId: exampleId(creditOperationIdSchema, 'operation'),
    });
    const service = new LlmGatewayService(invocations);
    const reply = { header: vi.fn(), status: vi.fn(), send: vi.fn() };
    reply.header.mockReturnValue(reply);
    reply.status.mockReturnValue(reply);
    const relay = async (extra: Pick<LlmGatewayRelayInput, 'hostLabels'>) =>
      service.relay({
        provider: 'anthropic',
        body: {},
        principalId: testUserId('user'),
        attemptId: modelAttemptIdSchema.parse('attempt'),
        reply: reply as unknown as FastifyReply,
        signal: new AbortController().signal,
        ...extra,
      });

    await relay({ hostLabels: { host: 'browser', kernel: 'unknown' } });
    await relay({});

    expect(invocations.invoke.mock.calls[0]![0].hostLabels).toEqual({ host: 'browser', kernel: 'unknown' });
    expect(invocations.invoke.mock.calls[1]![0]).not.toHaveProperty('hostLabels');
  });

  it('installs the operation header when admission commits even if provider execution rejects', async () => {
    const invocations = {
      invoke: vi.fn(async (input: { onAdmitted?: (operationId: string) => void }) => {
        input.onAdmitted?.('operation');
        throw new Error('provider rejected');
      }),
    };
    const service = new LlmGatewayService(invocations as unknown as ModelInvocationService);
    const reply = { header: vi.fn(), status: vi.fn(), send: vi.fn() };
    reply.header.mockReturnValue(reply);

    await expect(
      service.relay({
        provider: 'openai-responses',
        body: { model: 'openai-gpt-6-luna' },
        principalId: testUserId('user'),
        attemptId: modelAttemptIdSchema.parse('attempt'),
        reply: reply as unknown as FastifyReply,
        signal: new AbortController().signal,
      }),
    ).rejects.toThrow('provider rejected');
    expect(reply.header).toHaveBeenCalledWith('x-tau-operation-id', 'operation');
  });

  it('should log a settlement failure without sending a second response', async () => {
    const settlement = Promise.withResolvers<void>();
    const error = new Error('ledger unavailable');
    const invocations = mock<ModelInvocationService>();
    invocations.invoke.mockResolvedValue({
      state: 'streaming',
      operationId: exampleId(creditOperationIdSchema, 'operation'),
      response: new Response('data: [DONE]\n\n', {
        headers: { 'content-type': 'text/event-stream' },
      }),
      completion: settlement.promise,
    });
    const service = new LlmGatewayService(invocations);
    const reply = mock<FastifyReply>();
    reply.header.mockReturnValue(reply);
    reply.status.mockReturnValue(reply);
    reply.send.mockReturnValue(reply);
    const logged = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => {
      // Test-local logger sink.
    });

    const relaying = service.relay({
      provider: 'openai-completions',
      body: { model: 'google-gemini-4-hydrogen' },
      principalId: testUserId('user'),
      attemptId: modelAttemptIdSchema.parse('attempt'),
      reply,
      signal: new AbortController().signal,
    });
    await vi.waitFor(() => {
      expect(reply.send).toHaveBeenCalledOnce();
    });
    settlement.reject(error);

    await expect(relaying).resolves.toBeUndefined();
    expect(reply.send).toHaveBeenCalledOnce();
    expect(logged).toHaveBeenCalledOnce();
    expect(logged).toHaveBeenCalledWith(
      { err: error, operationId: 'operation' },
      'Model invocation settlement failed after the response stream was sent',
    );
  });
});
