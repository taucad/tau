import { prefixedIdBodyLength } from '#id-mint.js';
import type { IdPrefix } from '#id-prefix.js';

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
