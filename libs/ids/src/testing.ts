import { prefixedIdBodyLength } from '#id-mint.js';
import type { IdPrefix } from '#id-prefix.js';

/**
 * A well-formed, deterministic prefixed id for a test fixture: the seed's letters and digits, padded with `0` to the
 * minted length. Parse it with the kind's schema to get the kind.
 *
 * @param prefix - The kind's prefix from `idPrefix`.
 * @param seed - Letters and digits that tell fixtures apart; other characters are dropped and the rest is cut at 21.
 * @returns An id in the format `prefixedIdFormat` accepts, e.g. `proj_a00000000000000000000` for `'a'`.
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
export const examplePrefixedId = <Prefix extends IdPrefix>(prefix: Prefix, seed: string): `${Prefix}_${string}` =>
  `${prefix}_${seed
    .replaceAll(/[^\dA-Za-z]/gu, '')
    .slice(0, prefixedIdBodyLength)
    .padEnd(prefixedIdBodyLength, '0')}`;
