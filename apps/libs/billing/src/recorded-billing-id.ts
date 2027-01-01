/*
 * How billing reads an id it did not just receive on its own wire: off one of its rows, or off an object Stripe
 * answered with (TypeScript policy § 14; branded ids GI5).
 *
 * A row holds money. A webhook, a settlement, a refund or a balance must go through whatever the row's ids look like, so
 * this read never refuses one: an id its kind's format does not accept is kept as it is, under a kind of its own. It
 * still settles, compares and answers as it did, and only code that names no single kind can take it for another's.
 */
import { idSchema, opaqueIdFormat } from '@taucad/ids';
import type { Id, IdSchema } from '@taucad/ids';
import { z } from 'zod';

/** An id on a billing row or a Stripe object whose shape no kind has. No build writes one. @public */
export type UnrecognizedBillingId = Id<'UnrecognizedBillingId'>;
/** Validates and brands an id whose shape no kind has: anything that is not empty. @public */
export const unrecognizedBillingIdSchema: IdSchema<UnrecognizedBillingId> = idSchema(
  opaqueIdFormat({ noun: 'recorded id', maxLength: Number.MAX_SAFE_INTEGER, alphabet: 'any' }),
);

/**
 * An id as a billing row or a Stripe object holds it: of `Kind`, of a shape no kind has, or empty. Billing's own code
 * passes this, so an id of another kind is still a compile error; a wire and a mint give the plain `Kind`, which is one.
 *
 * @public
 */
export type Recorded<Kind extends string> = Kind | UnrecognizedBillingId | '';

/**
 * The schema of an id on a billing row, for a row that is parsed. Like {@link recordedBillingId}, it refuses no text; a
 * caller that must have an id adds its own check.
 *
 * @param schema - The schema of the kind the row holds.
 * @returns The schema of the recorded id.
 *
 * @public
 */
export const recordedBillingIdOf = <Kind extends string>(
  schema: z.ZodType<Kind, string>,
): z.ZodType<Recorded<Kind>, string> => z.union([schema, unrecognizedBillingIdSchema, z.literal('')]);

/**
 * Reads an id off a billing row or a Stripe object. It keeps every id as it is and refuses none.
 *
 * @param schema - The schema of the kind the column or field holds.
 * @param value - The id.
 * @returns The same text, as its kind, or as an {@link UnrecognizedBillingId} when its shape is not the kind's.
 *
 * @public
 */
export const recordedBillingId = <Kind extends string>(
  schema: z.ZodType<Kind, string>,
  value: string,
): Recorded<Kind> => {
  if (value === '') {
    return '';
  }
  const parsed = schema.safeParse(value);
  return parsed.success ? parsed.data : unrecognizedBillingIdSchema.parse(value);
};

/** What a nullable column and a provider's optional field both hold. */
const optionalTextSchema = z.string().nullish();
type OptionalText = z.infer<typeof optionalTextSchema>;

/**
 * {@link recordedBillingId} for a column or field that may hold no id.
 *
 * @param schema - The schema of the kind the column or field holds.
 * @param value - The id, or nothing.
 * @returns The recorded id, or `undefined` when there is none.
 *
 * @public
 */
export const optionalRecordedBillingId = <Kind extends string>(
  schema: z.ZodType<Kind, string>,
  value: OptionalText,
): Recorded<Kind> | undefined => (value === null || value === undefined ? undefined : recordedBillingId(schema, value));
