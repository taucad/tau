import { Readable } from 'node:stream';
import type { ReadableStream as WebReadableStream } from 'node:stream/web';
import type { FastifyReply, FastifyRequest } from 'fastify';

/** Send what a repository service answers, and end its work when the person goes away. */
export const relayResponse = async (
  answer: (signal: AbortSignal) => Promise<Response>,
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<void> => {
  const requestAbort = new AbortController();
  const abort = (): void => {
    requestAbort.abort();
  };
  if (request.raw.destroyed) {
    abort();
  } else {
    request.raw.once('aborted', abort);
  }

  /* An import body is still streaming after `send` returns, so the abort link lives until the reply closes. */
  reply.raw.once('close', () => {
    request.raw.off('aborted', abort);
  });

  const response = await answer(requestAbort.signal);
  void reply.status(response.status);
  for (const [name, value] of response.headers) {
    void reply.header(name, value);
  }
  void reply.send(response.body === null ? undefined : Readable.fromWeb(response.body as WebReadableStream));
};
