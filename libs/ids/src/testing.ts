import { idPrefix } from '#id-prefix.js';
import type { IdPrefix } from '#id-prefix.js';
import type { Id, IdSchema } from '#id-schema.js';
import { prefixedIdBodyLength } from '#id-mint.js';

/**
 * A well-formed, deterministic prefixed id for a test fixture: the seed, padded with `0` to the minted length. Parse it
 * with the kind's schema to get the kind. A seed is at most 21 letters or digits and does not end in `0`, so two seeds
 * never give one id.
 *
 * @param prefix - The kind's prefix from `idPrefix`.
 * @param seed - Up to 21 letters or digits that tell fixtures apart.
 * @returns An id in the format `prefixedIdFormat` accepts, e.g. `proj_a00000000000000000000` for `'a'`.
 * @throws {RangeError} When the seed holds another character, is longer than 21 or ends in `0`.
 *
 * @example <caption>A project id for a fixture</caption>
 * ```typescript
 * import { idPrefix } from '@taucad/ids';
 * import { examplePrefixedId } from '@taucad/ids/testing';
 *
 * const id = examplePrefixedId(idPrefix.project, 'a'); // 'proj_a00000000000000000000'
 * ```
 *
 * @public
 */
export const examplePrefixedId = <Prefix extends IdPrefix>(prefix: Prefix, seed: string): `${Prefix}_${string}` => {
  if (!new RegExp(`^[\\dA-Za-z]{0,${String(prefixedIdBodyLength)}}$`, 'u').test(seed) || seed.endsWith('0')) {
    throw new RangeError(
      `A fixture id seed holds at most ${String(prefixedIdBodyLength)} letters or digits and does not end in 0; got ${JSON.stringify(seed)}.`,
    );
  }
  return `${prefix}_${seed.padEnd(prefixedIdBodyLength, '0')}`;
};

/** The most a hash block reaches: the largest prime below 2^31, so a block's next value stays an exact integer. */
const hashModulus = 2_147_483_647;

/**
 * Lowercase hex digits one text always gives, and another text does not in practice: a polynomial hash per eight digits,
 * each over its own base. Not a cryptographic digest; it only tells fixtures apart, in any environment and without
 * awaiting.
 *
 * @param text - What to hash.
 * @param length - How many digits.
 * @returns The digits.
 */
const hexOf = (text: string, length: number): string => {
  let digits = '';
  for (let base = 65_599; digits.length < length; base += 2) {
    let hash = base;
    for (const character of text) {
      hash = (hash * base + (character.codePointAt(0) ?? 0)) % hashModulus;
    }
    digits += hash.toString(16).padStart(8, '0');
  }
  return digits.slice(0, length);
};

/** The letters and digits of a seed an example keeps, so a failing test still names its fixture. */
const readableLength = 8;

/**
 * The seed as {@link examplePrefixedId} takes it: itself when it can be, otherwise its first letters and digits, then
 * `x` and a hash of the whole seed, so `run-1` and `run1` give two ids.
 *
 * @param seed - Any text.
 * @returns At most 21 letters or digits that do not end in `0`.
 */
const bodySeedOf = (seed: string): string =>
  /^(?:[\dA-Za-z]{0,20}[1-9A-Za-z])?$/u.test(seed)
    ? seed
    : `${seed.replaceAll(/[^\dA-Za-z]/gu, '').slice(0, readableLength)}x${hexOf(seed, 11)}x`;

/**
 * The shapes the formats of `@taucad/ids` and the kinds built on them have, laid from a seed, readable ones first.
 *
 * @param seed - Any text.
 * @returns The candidates, the seed itself first.
 */
const candidatesOf = function* (seed: string): Generator<string> {
  yield seed;
  const body = bodySeedOf(seed);
  for (const prefix of Object.values(idPrefix)) {
    yield examplePrefixedId(prefix, body);
  }
  yield `sha256:${hexOf(seed, 64)}`;
  yield hexOf(seed, 64);
  yield hexOf(seed, 40);
  const hex = hexOf(seed, 32);
  yield `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20)}`;
  yield String(Number.parseInt(hexOf(seed, 13), 16));
};

/**
 * A well-formed, deterministic id of any kind for a test. One seed always gives one id, and two
 * readable names give two.
 *
 * The seed itself when the kind accepts it (`'chat-1'` is a chat id), otherwise the seed laid into the shape the kind
 * has: a prefixed id, a digest, a git object id, a UUID or a decimal number. A readable seed stays readable:
 * `exampleId(projectIdSchema, 'a')` is `proj_a00000000000000000000`.
 *
 * @param schema - The kind's schema, from its owner.
 * @param seed - A readable name that tells fixtures apart, such as `'run-1'`, or a whole well-formed id.
 * @returns An id of the kind.
 * @throws {RangeError} When the kind has a shape of its own that the seed does not have. Pass a whole well-formed id.
 *
 * @example <caption>Two runs of one project</caption>
 * ```typescript
 * import { idPrefix, idSchema, prefixedIdFormat } from '@taucad/ids';
 * import type { Id, IdSchema } from '@taucad/ids';
 * import { exampleId } from '@taucad/ids/testing';
 *
 * type ProjectId = Id<'ProjectId'>;
 * const projectIdSchema: IdSchema<ProjectId> = idSchema(
 *   prefixedIdFormat({ prefix: idPrefix.project, noun: 'project id' }),
 * );
 * type RunId = Id<'RunId'>;
 * const runIdSchema: IdSchema<RunId> = idSchema(prefixedIdFormat({ prefix: idPrefix.run, noun: 'run id' }));
 *
 * const projectId = exampleId(projectIdSchema, 'a');
 * const first = exampleId(runIdSchema, 'run-1');
 * const second = exampleId(runIdSchema, 'run-2');
 * ```
 *
 * @public
 */
export const exampleId = <T extends Id<string>>(schema: IdSchema<T>, seed: string): T => {
  for (const candidate of candidatesOf(seed)) {
    const parsed = schema.safeParse(candidate);
    if (parsed.success) {
      return parsed.data;
    }
  }
  const refused = schema.safeParse(seed);
  const reason = refused.success ? '' : refused.error.issues.map(({ message }) => message).join(' ');
  throw new RangeError(
    `No example of this kind can be made from ${JSON.stringify(seed)}. ${reason} Pass a whole well-formed id as the seed.`,
  );
};
