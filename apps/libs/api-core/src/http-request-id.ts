/*
 * The id the API names each HTTP request by (ID9c): Fastify mints one per request (`genReqId`, `req_` and 21 letters or
 * digits), a caller may send its own in the `request-id` header to trace a request across services, and the response
 * echoes it. Logs, Sentry tags (`request_id`), error bodies and the runtime telemetry events carry it.
 *
 * Its format is the one the API has always propagated a caller's id under: 1 to 64 letters, digits, `_` or `-`, which
 * covers the minted ids and the usual UUID and ULID forms. A caller's id is client-chosen, so the format is bounded
 * opaque (branded-ids blueprint F2), never the strict `req_<21>`. An inbound header that does not fit never fails a
 * request: it is replaced by the minted id ({@link resolveHttpRequestId}), as it always was.
 *
 * App-private: no published package names it.
 */
import { generatePrefixedId, idPrefix, idSchema, opaqueIdFormat } from '@taucad/ids';
import type { Id, IdSchema } from '@taucad/ids';

/**
 * The shape an HTTP request id must have: no separators, no whitespace and a 64-character cap, so a caller cannot place
 * arbitrary text in response headers, logs and traces.
 */
export const httpRequestIdPattern = /^[\w-]{1,64}$/u;

/** The id of one HTTP request the API answers. */
export type HttpRequestId = Id<'HttpRequestId'>;

/** Validates and brands an HTTP request id: {@link httpRequestIdPattern}, and nothing else. */
export const httpRequestIdSchema: IdSchema<HttpRequestId> = idSchema(
  opaqueIdFormat({ noun: 'HTTP request id', maxLength: 64 }).regex(
    httpRequestIdPattern,
    'An HTTP request id holds letters, digits, _ and - only.',
  ),
);

/**
 * Mints the id of a request the caller named none for: Fastify's `genReqId`.
 *
 * @returns `req_` and 21 letters or digits.
 */
export const generateHttpRequestId = (): HttpRequestId =>
  httpRequestIdSchema.parse(generatePrefixedId(idPrefix.request));

/**
 * A value read as an HTTP request id, parsed on its own and never thrown: a header, or the id a request carries.
 *
 * @param value - The raw value (a repeated header arrives as an array, which is not one).
 * @returns The id, or `undefined` for anything else.
 */
export const readHttpRequestId = (value: unknown): HttpRequestId | undefined => {
  const parsed = httpRequestIdSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
};

/**
 * The request id to report for a request: the caller's own id when it is a single value of the accepted shape (tracing
 * across services), otherwise the id Fastify generated. A malformed header is replaced, never refused.
 *
 * @param headerValue - The raw inbound `request-id` header (a repeated header arrives as an array).
 * @param generatedId - The id Fastify generated for the request.
 * @returns The id to echo and log, or `undefined` when neither is one.
 */
export const resolveHttpRequestId = (headerValue: unknown, generatedId: unknown): HttpRequestId | undefined =>
  readHttpRequestId(headerValue) ?? readHttpRequestId(generatedId);
