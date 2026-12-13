/**
 * Route keys for tests: a working-copy key made from a short seed, so a suite names its copies by a readable seed and
 * still hands every seam a parsed key.
 *
 * @module
 */
import { workingCopyIdSchema } from '@taucad/project-core/project-id';
import type { WorkingCopyId } from '@taucad/project-core/project-id';

/**
 * A working-copy key for a test: `wc_` and the seed's letters and digits, cut or padded to the key's length with `0`.
 *
 * @param seed - A short readable name, such as `a` or `p1`.
 * @returns The parsed key.
 */
export const routeKeyFixture = (seed: string): WorkingCopyId =>
  workingCopyIdSchema.parse(
    `wc_${seed
      .replaceAll(/[^\dA-Za-z]/g, '')
      .slice(0, 21)
      .padEnd(21, '0')}`,
  );
