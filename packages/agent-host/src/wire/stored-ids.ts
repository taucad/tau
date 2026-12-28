/*
 * Ids as a stored record carries them (branded ids GI3). A chat's log, a lease and a gateway receipt outlive the build
 * that wrote them, and other devices' builds write them too, so a field that names a kind today may hold text the kind
 * refuses: a run named before run ids had a prefix, a checkout or a revision named by an earlier build. Refusing it
 * would hide the row, and with it a person's chat. Each schema here reads the kind when the text is one and otherwise
 * keeps the text as it was written, under {@link LegacyStoredId}. The text is never changed, so a parsed record writes
 * back, compares and digests as it was read.
 */
import { idSchema, opaqueIdFormat } from '@taucad/ids';
import type { Id, IdSchema } from '@taucad/ids';
import { leasedRunIdSchema, turnIdSchema } from '@taucad/project-core/chat-history-id';
import type { LeasedRunName, TurnId } from '@taucad/project-core/chat-history-id';
import { chatIdSchema } from '@taucad/project-core/chat-id';
import type { ChatId } from '@taucad/project-core/chat-id';
import { checkoutIdSchema, treeIdSchema } from '@taucad/project-core/checkout-id';
import type { CheckoutId, TreeId } from '@taucad/project-core/checkout-id';
import { creditOperationIdSchema } from '@taucad/project-core/credit-operation-id';
import type { CreditOperationId } from '@taucad/project-core/credit-operation-id';
import { modelRouteIdSchema } from '@taucad/project-core/model-route-id';
import type { ModelRouteId } from '@taucad/project-core/model-route-id';
import type { ProjectId } from '@taucad/project-core/project-id';
import { projectIdSchema } from '@taucad/project-core/project-id';
import { revisionIdSchema } from '@taucad/project-core/revision-id';
import type { RevisionId } from '@taucad/project-core/revision-id';
import { z } from 'zod';

import { commandIdSchema } from '#wire/ids.js';
import type { CommandId } from '#wire/ids.js';

/**
 * The text a stored record holds where this build names an id kind, when that text is not one. Nothing current is named
 * by one.
 *
 * @public
 */
export type LegacyStoredId = Id<'LegacyStoredId'>;

/**
 * A legacy stored id: any text that is not empty. No bound in practice: one refused would lose the record.
 *
 * @public
 */
export const legacyStoredIdSchema: IdSchema<LegacyStoredId> = idSchema(
  opaqueIdFormat({ noun: 'stored id', maxLength: Number.MAX_SAFE_INTEGER, alphabet: 'any' }),
);

/**
 * An id as a stored record carries it: the kind the field names, or the {@link LegacyStoredId} an earlier build wrote
 * there. Parse it with the kind's own schema before giving it to anything that takes the kind alone.
 *
 * One legacy kind serves every field, so the compiler does not tell a legacy run from a legacy checkout: the field's
 * name does.
 *
 * @public
 */
export type Stored<Kind extends string> = Kind | LegacyStoredId;

/**
 * The run a stored record names: a run id, the legacy run id whose lease still settles, or any other text.
 *
 * Work that is no run travels under it too, as text no run id equals: a connected MCP folder's calls
 * (`mcp:<folder>`) and a runtime warmed before any run asks for it (`prewarm:<uuid>`).
 *
 * @public
 */
export type StoredRunId = Stored<LeasedRunName>;

/**
 * Parses a {@link StoredRunId}.
 *
 * @public
 */
export const storedRunIdSchema: z.ZodType<StoredRunId, string> = z.union([leasedRunIdSchema, legacyStoredIdSchema]);

/**
 * A {@link Stored} ChatId.
 *
 * @internal
 */
export const storedChatIdSchema: z.ZodType<Stored<ChatId>, string> = z.union([chatIdSchema, legacyStoredIdSchema]);

/**
 * A {@link Stored} CheckoutId.
 *
 * @internal
 */
export const storedCheckoutIdSchema: z.ZodType<Stored<CheckoutId>, string> = z.union([
  checkoutIdSchema,
  legacyStoredIdSchema,
]);

/**
 * A {@link Stored} CommandId.
 *
 * @internal
 */
export const storedCommandIdSchema: z.ZodType<Stored<CommandId>, string> = z.union([
  commandIdSchema,
  legacyStoredIdSchema,
]);

/**
 * A {@link Stored} CreditOperationId.
 *
 * @internal
 */
export const storedCreditOperationIdSchema: z.ZodType<Stored<CreditOperationId>, string> = z.union([
  creditOperationIdSchema,
  legacyStoredIdSchema,
]);

/**
 * A {@link Stored} ModelRouteId.
 *
 * @internal
 */
export const storedModelRouteIdSchema: z.ZodType<Stored<ModelRouteId>, string> = z.union([
  modelRouteIdSchema,
  legacyStoredIdSchema,
]);

/**
 * A {@link Stored} ProjectId.
 *
 * @internal
 */
export const storedProjectIdSchema: z.ZodType<Stored<ProjectId>, string> = z.union([
  projectIdSchema,
  legacyStoredIdSchema,
]);

/**
 * A {@link Stored} RevisionId.
 *
 * @internal
 */
export const storedRevisionIdSchema: z.ZodType<Stored<RevisionId>, string> = z.union([
  revisionIdSchema,
  legacyStoredIdSchema,
]);

/**
 * A {@link Stored} TreeId.
 *
 * @internal
 */
export const storedTreeIdSchema: z.ZodType<Stored<TreeId>, string> = z.union([treeIdSchema, legacyStoredIdSchema]);

/**
 * A {@link Stored} TurnId.
 *
 * @internal
 */
export const storedTurnIdSchema: z.ZodType<Stored<TurnId>, string> = z.union([turnIdSchema, legacyStoredIdSchema]);
