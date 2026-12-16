/*
 * Stripe's id kinds (TypeScript policy § 14; branded ids ID7, census disposition B3). Stripe mints these ids and Tau
 * stores them in its private billing schema and compares them across webhooks, source fetches and its own rows.
 *
 * Each is opaque: Stripe documents its ids as strings of at most 255 characters and promises nothing about their
 * shape, so the format bounds only the length (255, the most Stripe documents) and accepts any character. Stripe's prefixes (`acct_`, `cus_`, `evt_`
 * and the rest) are never assumed and never constrain Tau's own prefix table (ruling OQ-B5): the brand, not the
 * prefix, keeps a Stripe account apart from a Tau account. Server-only; the page never names a Stripe id.
 */
import { idSchema, opaqueIdFormat } from '@taucad/ids';
import type { Id, IdSchema } from '@taucad/ids';

/** A Stripe webhook event, the key of Tau's event inbox. @public */
export type StripeEventId = Id<'StripeEventId'>;
/** Validates and brands a Stripe event id: 1 to 255 characters. @public */
export const stripeEventIdSchema: IdSchema<StripeEventId> = idSchema(
  opaqueIdFormat({ noun: 'Stripe event id', maxLength: 255, alphabet: 'any' }),
);
