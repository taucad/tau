/*
 * The ask id kind (TypeScript policy § 14). One call that puts questions to the person: the host that records it mints
 * the id, the chat's `questions.v2.yaml` holds the ask under it, and the page files the person's answers by it in
 * `answers.v2.yaml`. It is not a question's id, which the asking agent chooses inside one ask, nor the tool call's.
 */
import { idSchema, opaqueIdFormat } from '@taucad/ids';
import type { Id, IdSchema } from '@taucad/ids';
import { randomUuid } from '@taucad/utils/id';

/** One call's questions to the person, as the chat's records name it. @public */
export type AskId = Id<'AskId'>;

/** Parses an {@link AskId}: `ask_` and 1 to 64 letters, digits, `_` and `-`. @public */
export const askIdSchema: IdSchema<AskId> = idSchema(
  opaqueIdFormat({ noun: 'ask id', maxLength: 68, alphabet: 'any' }).regex(/^ask_[A-Za-z0-9_-]{1,64}$/u),
);

/**
 * Mint an ask id.
 *
 * @returns A fresh `ask_…` id.
 * @public
 */
export const createAskId = (): AskId => askIdSchema.parse(`ask_${randomUuid().replaceAll('-', '').slice(0, 16)}`);
