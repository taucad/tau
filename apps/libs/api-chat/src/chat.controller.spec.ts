import { describe, expect, it } from 'vitest';
import { agentHostIdSchema, originAgentHostId } from '@taucad/project-core/agent-host-id';
import { mockDeep } from 'vitest-mock-extended';
import { Reflector } from '@nestjs/core';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { chatAdmissionKeySchema } from '@taucad/chat/schemas';
import type { ChatTurnRequest } from '@taucad/chat/schemas';
import { ChatController } from '#chat.controller.js';
import type { ChatService } from '#chat.service.js';
import { ChatMessagesValidationPipe } from '#chat.dto.js';
import { generateProjectId } from '@taucad/project-core/project-id';
import { testUserId } from '@taucad/types/testing/user-id.fixture';
import { creditOperationIdSchema } from '@taucad/project-core/credit-operation-id';
import { revisionIdSchema } from '@taucad/project-core/revision-id';
import { chatIdSchema } from '@taucad/project-core/chat-id';
import { checkoutIdSchema } from '@taucad/project-core/checkout-id';

/** Nest's own `METHOD_METADATA` key: `@nestjs/common/constants` is not an exported subpath of the installed package. */
const methodMetadataKey = 'method';

const projectId = generateProjectId();

const generatorBody = (profile: 'project_name' | 'commit_name'): ChatTurnRequest => ({
  id: chatIdSchema.parse('chat_1'),
  projectId,
  admission: { version: 1, idempotencyKey: chatAdmissionKeySchema.parse('request_chat_1_00000000') },
  messages: [{ id: 'msg_1', role: 'user', parts: [{ type: 'text', text: 'hello' }] }],
  agent: { profile },
});

const cadBody = (): ChatTurnRequest => ({
  id: chatIdSchema.parse('chat_1'),
  projectId,
  execution: {
    hostId: agentHostIdSchema.parse('host_1'),
    workspaceId: checkoutIdSchema.parse('workspace_1'),
    baseRevisionId: revisionIdSchema.parse('rev_1'),
  },
  admission: { version: 1, idempotencyKey: chatAdmissionKeySchema.parse('request_chat_1_00000000') },
  messages: [{ id: 'msg_1', role: 'user', parts: [{ type: 'text', text: 'hello' }] }],
  agent: {
    profile: 'cad',
    execution: { kind: 'tau', model: 'openai-gpt-5.5' },
    kernel: 'replicad',
    mode: 'agent',
    toolChoice: 'auto',
    testingEnabled: true,
  },
});

const reply = (): FastifyReply => {
  const value = mockDeep<FastifyReply>();
  Object.defineProperty(value.raw, 'writableFinished', { value: false });
  value.header.mockReturnThis();
  value.status.mockReturnThis();
  value.send.mockReturnThis();
  value.raw.once.mockReturnThis();
  return value;
};
const fastifyRequest = (): FastifyRequest => {
  const value = mockDeep<FastifyRequest>();
  Object.defineProperty(value, 'query', { value: {} });
  value.raw.once.mockReturnThis();
  return value;
};

const streamResult = () =>
  ({
    state: 'streaming',
    operationId: creditOperationIdSchema.parse('operation'),
    response: new Response(
      new ReadableStream({
        start(controller) {
          controller.close();
        },
      }),
      { status: 200, headers: { 'content-type': 'text/event-stream' } },
    ),
    completion: Promise.resolve(),
  }) as const;

const harness = () => {
  const chatService = mockDeep<ChatService>();
  chatService.getBuildNameGenerator.mockResolvedValue(streamResult());
  chatService.getCommitMessageGenerator.mockResolvedValue(streamResult());
  return { controller: new ChatController(chatService), chatService };
};

describe('ChatController after the API chat plane deletion', () => {
  it('streams the project-name generator', async () => {
    const { controller, chatService } = harness();
    const response = reply();

    await controller.createChat(generatorBody('project_name'), testUserId('user_1'), fastifyRequest(), response);

    expect(chatService.getBuildNameGenerator).toHaveBeenCalledOnce();
    expect(chatService.getCommitMessageGenerator).not.toHaveBeenCalled();
    expect(response.status).toHaveBeenCalledWith(200);
    expect(response.send).toHaveBeenCalledOnce();
  });

  it('streams the commit-message generator', async () => {
    const { controller, chatService } = harness();
    const response = reply();

    await controller.createChat(generatorBody('commit_name'), testUserId('user_1'), fastifyRequest(), response);

    expect(chatService.getCommitMessageGenerator).toHaveBeenCalledOnce();
    expect(chatService.getBuildNameGenerator).not.toHaveBeenCalled();
    expect(response.status).toHaveBeenCalledWith(200);
    expect(response.send).toHaveBeenCalledOnce();
  });

  it.each([
    ['project_name', 'getBuildNameGenerator'],
    ['commit_name', 'getCommitMessageGenerator'],
  ] as const)('attributes a %s turn to its project and chat', async (profile, method) => {
    const { controller, chatService } = harness();

    await controller.createChat(generatorBody(profile), testUserId('user_1'), fastifyRequest(), reply());

    expect(chatService[method]).toHaveBeenCalledWith(
      expect.anything(),
      'user_1',
      'request_chat_1_00000000',
      { projectHint: projectId, chatHint: 'chat_1' },
      expect.anything(),
      expect.any(Function),
    );
  });

  it('refuses a turn whose project is not a project id at the boundary, before any turn runs', async () => {
    /* `projectId` was only `z.string().min(1)` on the wire, so `proj 1` reached the ledger; now the envelope refuses it. */
    await expect(
      new ChatMessagesValidationPipe().transform({ ...generatorBody('project_name'), projectId: 'proj 1' }),
    ).rejects.toMatchObject({
      status: 400,
      response: { code: 'VALIDATION_ERROR', message: 'Validation failed: projectId: Invalid input.' },
    });
  });

  it.each([
    ['tau', { kind: 'tau', model: 'openai-gpt-5.5' }],
    ['acp', { kind: 'acp', hostId: originAgentHostId, agentId: 'codex' }],
  ] as const)('refuses a %s CAD turn with a typed placement error', async (_kind, execution) => {
    const { controller, chatService } = harness();
    const request = cadBody();
    if (request.agent.profile !== 'cad') {
      throw new Error('Expected a CAD agent request');
    }
    request.agent.execution = execution;

    await expect(controller.createChat(request, testUserId('user_1'), fastifyRequest(), reply())).rejects.toMatchObject(
      {
        status: 400,
        response: { code: 'CHAT_CAD_NOT_API_PLACED' },
      },
    );
    expect(chatService.getBuildNameGenerator).not.toHaveBeenCalled();
    expect(chatService.getCommitMessageGenerator).not.toHaveBeenCalled();
  });

  it('exposes no run-directory, stream, or cancellation route', () => {
    const { controller } = harness();
    const prototype = Object.getPrototypeOf(controller) as Record<string, unknown>;
    const reflector = new Reflector();
    const methods = Object.getOwnPropertyNames(prototype).filter(
      (name) =>
        typeof prototype[name] === 'function' && reflector.get(methodMetadataKey, prototype[name]) !== undefined,
    );

    expect(methods).toEqual(['createChat']);
  });
});
