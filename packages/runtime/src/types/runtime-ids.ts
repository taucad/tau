/*
 * The id kinds of the runtime protocol (TypeScript policy § 14): the correlation tokens a client and its worker, or a
 * transport between them, exchange. None is stored; a reply names the token its request carried.
 *
 * Client and worker can come from two builds, so the format is only what the wire has always held: some characters. The
 * bound is far above any token either side mints.
 */
import { generatePrefixedId, idSchema, opaqueIdFormat, prefixedIdFormat } from '@taucad/ids';
import type { Id, IdSchema } from '@taucad/ids';
import { randomUuid } from '@taucad/utils/id';

const tokenFormat = opaqueIdFormat({ noun: 'runtime protocol id', maxLength: 1024, alphabet: 'any' });

/* An operation is named after what it works on, up to three tokens and a word, so its bound holds the longest of them:
 * an id the wire admits never fails when the operation is derived from it. */
const operationFormat = opaqueIdFormat({ noun: 'runtime operation id', maxLength: 4096, alphabet: 'any' });

/** One document a client opened on a worker. @public */
export type RuntimeDocumentId = Id<'RuntimeDocumentId'>;
/** Parses a {@link RuntimeDocumentId}. @public */
export const runtimeDocumentIdSchema: IdSchema<RuntimeDocumentId> = idSchema(tokenFormat);

/** One evaluation of a document, as the worker counts them. @public */
export type RuntimeEvaluationId = Id<'RuntimeEvaluationId'>;
/** Parses a {@link RuntimeEvaluationId}. @public */
export const runtimeEvaluationIdSchema: IdSchema<RuntimeEvaluationId> = idSchema(tokenFormat);

/** One view a client subscribed to. @public */
export type RuntimeSubscriptionId = Id<'RuntimeSubscriptionId'>;
/** Parses a {@link RuntimeSubscriptionId}. @public */
export const runtimeSubscriptionIdSchema: IdSchema<RuntimeSubscriptionId> = idSchema(tokenFormat);

/** One request for a view's content: a new one each time its inputs change. @public */
export type RuntimeRequestId = Id<'RuntimeRequestId'>;
/** Parses a {@link RuntimeRequestId}. @public */
export const runtimeRequestIdSchema: IdSchema<RuntimeRequestId> = idSchema(tokenFormat);

/** One operation a client observes, aborts or reads facts of: a start, a describe, an evaluation, a render, an export or a transcode. @public */
export type RuntimeOperationId = Id<'RuntimeOperationId'>;
/** Parses a {@link RuntimeOperationId}. @public */
export const runtimeOperationIdSchema: IdSchema<RuntimeOperationId> = idSchema(operationFormat);

/** One connection of a client to a worker or a socket host. It is not a person's sign-in. @public */
export type RuntimeSessionId = Id<'RuntimeSessionId'>;
/** Parses a {@link RuntimeSessionId}. @public */
export const runtimeSessionIdSchema: IdSchema<RuntimeSessionId> = idSchema(tokenFormat);

/**
 * Mints the id of an operation a client starts.
 *
 * @internal
 * @param kind - What the operation does; it leads the id, for a person reading a trace.
 * @returns A fresh id.
 */
export const generateRuntimeOperationId = (kind: 'describe' | 'initialize' | 'transcode'): RuntimeOperationId =>
  runtimeOperationIdSchema.parse(`${kind}:${randomUuid()}`);

/**
 * The operation that evaluates a document. Client and worker both derive it, so neither sends it first.
 *
 * @internal
 * @param documentId - The document.
 * @param evaluation - The evaluation, or the client's name for one the worker has not counted yet.
 * @returns The operation's id.
 */
export const evaluateOperationId = (documentId: RuntimeDocumentId, evaluation: string): RuntimeOperationId =>
  runtimeOperationIdSchema.parse(`evaluate:${documentId}:${evaluation}`);

/**
 * The operation that renders one view request. Client and worker both derive it, so neither sends it first.
 *
 * @internal
 * @param input - The view, the request, and the evaluation it renders, when the client knows it.
 * @returns The operation's id.
 */
export const renderOperationId = (
  input: Readonly<{
    subscriptionId: RuntimeSubscriptionId;
    evaluationId: RuntimeEvaluationId | undefined;
    requestId: RuntimeRequestId;
  }>,
): RuntimeOperationId =>
  runtimeOperationIdSchema.parse(`render:${input.subscriptionId}:${input.evaluationId ?? ''}:${input.requestId}`);

/**
 * A worker log entry's id (`LogEntry.id` on the `log` and `logBatch` notifies): `log_` and 21 letters or digits, minted
 * by the worker that wrote the entry. Every runtime worker has minted this shape.
 *
 * @internal
 */
export type LogId = Id<'LogId'>;

/* The `log` prefix of `idPrefix`, named as its literal so the runtime does not ship Tau's whole prefix table;
 * `IdPrefix` checks it is one of the table's prefixes. */
const logPrefix = 'log';

/** Parses a worker log entry's id. @internal */
export const logIdSchema: IdSchema<LogId> = idSchema(prefixedIdFormat({ prefix: logPrefix, noun: 'log id' }));

/**
 * Mints a worker log entry's id.
 *
 * @internal
 * @returns A fresh log id.
 */
export const generateLogId = (): LogId => logIdSchema.parse(generatePrefixedId(logPrefix));
