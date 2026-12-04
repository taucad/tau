/**
 * A tree write's origin rides under a `Symbol.for` name (`tree-write.ts`), which any module could spell. The design
 * keeps the key to the seam and to `apply-tree`, which sets it (STO-25 E1a, revision 8), so this test holds the name
 * to those two modules and their tests. A forged origin is refused by the `treeWrite` row check all the same; this
 * keeps a second setter from appearing unnoticed.
 *
 * ponytail: a text scan of the repository's tracked code, as `@taucad/revisions`' import boundary is a scan of its
 * source.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const repositoryRoot = fileURLToPath(new URL('../../../', import.meta.url));

/* Spelled in two parts, so this file is not a match of its own. */
const originKeyName = ['tau.fs.treeWrite', 'origin'].join('.');

const allowed = new Set([
  'packages/filesystem/src/tree-write.test.ts',
  'packages/filesystem/src/tree-write.ts',
  'packages/revisions/src/apply-tree.test.ts',
  'packages/revisions/src/apply-tree.ts',
]);

describe('the tree write origin key', () => {
  it('should be named only by the seam and apply-tree, and their tests', () => {
    const tracked = execFileSync('git', ['ls-files', '-z', '--', '*.ts', '*.tsx', '*.mts', '*.js', '*.mjs', '*.cjs'], {
      cwd: repositoryRoot,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    })
      .split('\0')
      .filter((path) => path !== '');

    const naming = tracked.filter((path) => {
      try {
        return readFileSync(join(repositoryRoot, path), 'utf8').includes(originKeyName);
      } catch {
        /* A tracked path deleted in the working tree, or a link to nothing, names nothing. */
        return false;
      }
    });

    expect(naming.filter((path) => !allowed.has(path))).toEqual([]);
    expect(naming).toContain('packages/filesystem/src/tree-write.ts');
  });
});
