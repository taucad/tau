import { Injectable } from '@nestjs/common';
import type { NestMiddleware } from '@nestjs/common';
import type { FastifyRequest, FastifyReply } from 'fastify';
import { httpHeader } from '@taucad/api-core/constants/http-header';
import { resolveHttpRequestId } from '@taucad/api-core/http-request-id';

/**
 * NestJS middleware to set the `request-id` response header: the caller's well-formed id, otherwise the id Fastify
 * generated (`resolveHttpRequestId`).
 */
@Injectable()
export class RequestIdMiddleware implements NestMiddleware {
  public use(request: FastifyRequest['raw'], reply: FastifyReply['raw'], next: () => void): void {
    const requestId = resolveHttpRequestId(request.headers[httpHeader.requestId], request.id);
    if (requestId !== undefined) {
      reply.setHeader(httpHeader.requestId, requestId);
    }

    next();
  }
}
