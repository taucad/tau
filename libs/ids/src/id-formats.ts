import { z } from 'zod';
import type { IdPrefix } from '#id-prefix.js';

/**
 * The length of the body `generatePrefixedId` mints. Kept here rather than imported from the mint, so an owner that
 * bundles only a format does not import `nanoid`; `id-mint.test.ts` parses every mint with this format.
 */
const prefixedIdBodyLength = 21;

/**
 * The format of an id Tau mints and only Tau stores: `<prefix>_` and 21 letters or digits, what `generatePrefixedId`
 * mints.
 *
 * @param input - The kind's prefix, and the noun its failure message names (`'project id'`).
 * @returns A string schema that refuses any other shape with `invalid_format`.
 *
 * @public
 */
export const prefixedIdFormat = (input: { readonly prefix: IdPrefix; readonly noun: string }): z.ZodString =>
  z
    .string()
    .regex(
      new RegExp(`^${input.prefix}_[\\dA-Za-z]{${String(prefixedIdBodyLength)}}$`, 'u'),
      `Expected a ${input.noun}: ${input.prefix}_ followed by ${String(prefixedIdBodyLength)} letters or digits.`,
    );

/**
 * The format of a content digest: `sha256:` and 64 lowercase hex digits.
 *
 * @param input - The noun the failure message names (`'content digest'`).
 * @returns A string schema that refuses any other shape with `invalid_format`.
 *
 * @public
 */
export const sha256DigestFormat = (input: { readonly noun: string }): z.ZodString =>
  z.string().regex(/^sha256:[\da-f]{64}$/u, `Expected a ${input.noun}: sha256: followed by 64 lowercase hex digits.`);

/**
 * The characters each opaque alphabet admits.
 *
 * - `word`: letters, digits and `. _ : -`, never a whole `.` or `..`. For an id a client composes and Tau may name a
 *   directory or a key by, such as a chat or command id.
 * - `printable`: any character but a control character or a line or paragraph separator. For an id that embeds text
 *   Tau does not choose, such as a provider's tool-call id or a message id built from a file path, and that history
 *   already holds, so no stored row is refused for its id.
 *
 * @public
 */
export type OpaqueIdAlphabet = 'word' | 'printable';

/**
 * The format of an id whose shape Tau does not control: a correlation id a client chose, or an id another system
 * minted. It refuses empty and over-long values, and characters outside its alphabet (`word` by default, which also
 * refuses path-like values: a `/`, or a whole `.` or `..`); the kind's brand keeps it apart from every other kind.
 *
 * @param input - The noun the failure messages name, the most characters the id may have, and its alphabet.
 * @returns A string schema that refuses an empty value with `too_small`, a longer one with `too_big` and characters
 *   outside the alphabet with `invalid_format`.
 *
 * @public
 */
export const opaqueIdFormat = (input: {
  readonly noun: string;
  readonly maxLength: number;
  readonly alphabet?: OpaqueIdAlphabet | undefined;
}): z.ZodString =>
  z
    .string()
    .min(1, `Expected a ${input.noun}.`)
    .max(input.maxLength, `A ${input.noun} has at most ${String(input.maxLength)} characters.`)
    .regex(
      input.alphabet === 'printable' ? /^[^\p{Cc}\p{Zl}\p{Zp}]+$/u : /^(?!\.{1,2}$)[\w.:-]+$/u,
      `A ${input.noun} holds ${input.alphabet === 'printable' ? 'no control characters or line breaks' : 'letters, digits and . _ : - only'}.`,
    );
