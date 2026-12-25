/**
 * Route keys for tests: a working copy's key made from a short seed, so a suite names its copies by a readable seed and
 * still hands every seam a parsed key.
 *
 * @module
 */
import { idPrefix } from '@taucad/ids';
import { routeIdSchema } from '@taucad/project-core/project-id';
import type { WorkingCopyId } from '@taucad/project-core/project-id';

/**
 * How a copy's row came to be: `minted` on this build (`wc_`), or `migrated` from a store older than working copies,
 * whose row keeps its project id as its key (`proj_`). A seam a route key crosses is tested with both.
 */
export const routeKeyOrigins = ['minted', 'migrated'] as const;

/** One of {@link routeKeyOrigins}. */
export type RouteKeyOrigin = (typeof routeKeyOrigins)[number];

const prefixOf: Readonly<Record<RouteKeyOrigin, string>> = {
  minted: idPrefix.workingCopy,
  migrated: idPrefix.project,
};

/* Each key the module has handed out, by the seed that made it: two seeds that reduce to one key would name one copy
 * twice in a suite, a collision no assertion would see. */
const seedsByKey = new Map<string, string>();

/**
 * A route key for a test: `wc_` (`proj_` for a migrated copy) and the seed's letters and digits, cut or padded to the
 * key's length with `0`.
 * Two different seeds that reduce to the same key (`proj_one` and `projone`, or two seeds alike in their first 21
 * letters and digits) throw rather than silently share a copy.
 *
 * @param seed - A short readable name, such as `a` or `p1`.
 * @param origin - How the copy's row came to be; `minted` unless given.
 * @returns The parsed key.
 */
export const routeKeyFixture = (seed: string, origin: RouteKeyOrigin = 'minted'): WorkingCopyId => {
  const key = routeIdSchema.parse(
    `${prefixOf[origin]}_${seed
      .replaceAll(/[^\dA-Za-z]/g, '')
      .slice(0, 21)
      .padEnd(21, '0')}`,
  );
  const holder = seedsByKey.get(key);
  if (holder !== undefined && holder !== seed) {
    throw new Error(`routeKeyFixture: seeds '${holder}' and '${seed}' both make ${key}; choose distinct seeds.`);
  }
  seedsByKey.set(key, seed);
  return key;
};
