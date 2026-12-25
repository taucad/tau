import { Readable } from 'node:stream';
import type { ReadableStream as NodeReadableStream } from 'node:stream/web';
import { BadRequestException, Body, Controller, Logger, Post, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import { convertToModelMessages } from 'ai';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { ChatTurnRequest } from '@taucad/chat/schemas';
import { ChatService } from '#chat.service.js';
import { AuthGuard, User } from '@taucad/api-auth';
import { ChatMessagesValidationPipe } from '#chat.dto.js';
import { ChatExceptionFilter } from '#chat-exception.filter.js';
import { Span } from '@taucad/api-observability';
import { validateImageParts } from '#utils/validate-image-parts.js';
import { assertNoQuery, invocationSignal, readHint } from '@taucad/api-llm-gateway';
import type { UserId } from '@taucad/types/user-id';
import type { Recorded } from '@taucad/billing/recorded-billing-id';
import type { CreditOperationId } from '@taucad/project-core/credit-operation-id';

/**
 * The two secondary generators are all that remain of `POST /v1/chat`.
 *
 * The Tau agent plane left with W3-CUT-2 and the external-agent plane with it:
 * a CAD turn is executed by the host that owns the run — the browser agent
 * host, or a `tau serve` daemon — and its canonical record is
 * `.tau/chats/<chatId>/events.jsonl` in that host's workspace (PH19). No CAD
 * turn reaches the API, so the run directory, the chunk stream and their tables
 * are gone; a `cad` profile is a typed refusal rather than a route that
 * silently loses a turn.
 */
@UseFilters(ChatExceptionFilter)
@UseGuards(AuthGuard)
@Controller({ path: 'chat', version: '1' })
export class ChatController {
  private readonly logger = new Logger(ChatController.name);

  public constructor(private readonly chatService: ChatService) {}

  // eslint-disable-next-line max-params-no-constructor/max-params-no-constructor -- Nest route parameters
  @Post()
  @Span()
  public async createChat(
    @Body(new ChatMessagesValidationPipe()) body: ChatTurnRequest,
    @User('id') userId: UserId,
    @Req() request: FastifyRequest,
    @Res() response: FastifyReply,
  ): Promise<void> {
    assertNoQuery(request);
    this.logger.debug(`Creating chat: ${body.id}`);
    const signal = invocationSignal(request, response);
    const onAdmitted = (operationId: Recorded<CreditOperationId>): void => {
      void response.header('x-tau-operation-id', operationId);
    };
    /* The envelope parses `projectId` as a project id and `id` as a chat id. A
     * chat id may hold characters the ledger does not take: it admits a hint
     * only as the bounded identity class.
     * Attribution is best effort, so a hint it refuses is dropped and the turn
     * still runs. */
    const hints = { projectHint: readHint(body.projectId), chatHint: readHint(body.id) };

    switch (body.agent.profile) {
      case 'project_name': {
        validateImageParts(body.messages);
        const modelMessages = await convertToModelMessages(body.messages);
        const result = await this.chatService.getBuildNameGenerator(
          modelMessages,
          userId,
          body.admission.idempotencyKey,
          hints,
          signal,
          onAdmitted,
        );
        return this.send(response, result);
      }
      case 'commit_name': {
        const modelMessages = await convertToModelMessages(body.messages);
        const result = await this.chatService.getCommitMessageGenerator(
          modelMessages,
          userId,
          body.admission.idempotencyKey,
          hints,
          signal,
          onAdmitted,
        );
        return this.send(response, result);
      }
      case 'cad': {
        throw new BadRequestException({
          code: 'CHAT_CAD_NOT_API_PLACED',
          message: 'CAD turns run on the host that owns the chat, not on the Tau API.',
        });
      }
    }
  }

  private async send(
    response: FastifyReply,
    result: Awaited<ReturnType<ChatService['getBuildNameGenerator']>>,
  ): Promise<void> {
    if (result.state !== 'streaming') {
      void response.status(202).send(result);
      return;
    }
    void response.status(result.response.status);
    void response.header('content-type', 'text/event-stream');
    void response.header('x-vercel-ai-ui-message-stream', 'v1');
    await Promise.all([
      response.send(Readable.fromWeb(result.response.body! as NodeReadableStream<Uint8Array<ArrayBuffer>>)),
      result.completion,
    ]);
  }
}
