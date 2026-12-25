/*
 * The chat admission key kind (TypeScript policy § 14): the client mints one per chat run, and the turn request
 * (`chat-turn-request.schema.ts`) carries it.
 */
import { generatePrefixedId, idPrefix, idSchema, opaqueIdFormat } from '@taucad/ids';
import type { Id, IdSchema } from '@taucad/ids';

/**
 * The key a client admits one logical chat run under (`admission.idempotencyKey`): minted once for the run and re-sent
 * only when that same run is retried after a transport interruption (branded ids ID2).
 *
 * @public
 */
export type ChatAdmissionKey = Id<'ChatAdmissionKey'>;

/**
 * A chat admission key: the client chooses it, so it is opaque. Any characters, 1 to 128 of them; the admission a
 * request carries also asks for at least 16 (`chatRunAdmissionSchema`). Tau mints `cak_` keys
 * ({@link generateChatAdmissionKey}); a key an earlier client minted as a UUID, stored or re-sent on a retry, still
 * reads.
 *
 * @public
 */
export const chatAdmissionKeySchema: IdSchema<ChatAdmissionKey> = idSchema(
  opaqueIdFormat({ noun: 'chat admission key', maxLength: 128, alphabet: 'any' }),
);

/**
 * Mint a chat admission key.
 *
 * @returns A fresh key: `cak_` and 21 letters or digits.
 * @public
 */
export const generateChatAdmissionKey = (): ChatAdmissionKey =>
  chatAdmissionKeySchema.parse(generatePrefixedId(idPrefix.chatAdmission));
