#!/usr/bin/env node

/**
 * Purpose: Charter row C02: fail when the Windows sandbox component's source changes without a component version bump.
 * Why: Each component version costs every Windows machine one elevation prompt (charter D10), so a change to the
 *   component must never slip in unversioned, and a recorded version must never be rewritten to fit new source.
 * Environment: Node.js 24+ and `git`. The ledger's history is read at `NX_BASE` (what CI's affected lanes set), else at
 *   `origin/main`; a base that cannot be read fails the check rather than skipping it.
 * Usage: node --import @oxc-node/core/register --test libs/sandbox/scripts/windows-sandbox-component.test.mts
 * Exit codes: 0 when every check passes; non-zero on regression.
 */

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { test } from 'node:test';

/* oxlint-disable no-restricted-imports -- Operational scripts are outside the library's # source alias. */
import {
  componentSourceDigest,
  componentSourceFiles,
  componentVersionProblems,
  componentVersionSource,
  componentVersionsFile,
  declaredComponentVersion,
  isComponentSource,
  ledgerAt,
  parseComponentLedger,
} from './windows-sandbox-component.mjs';
import type { ComponentLedger } from './windows-sandbox-component.mjs';
/* oxlint-enable no-restricted-imports -- End operational script import exception. */

const crateRoot = resolve(import.meta.dirname, '../windows-sandbox');
const digestA = `sha256:${'a'.repeat(64)}`;
const digestB = `sha256:${'b'.repeat(64)}`;
const ledgerOf = (...digests: readonly string[]): ComponentLedger => ({
  versions: digests.map((sourceDigest, index) => ({ componentVersion: index + 1, sourceDigest })),
});

await test('C02: the component source is everything the component is compiled from, and nothing of the launcher', async () => {
  for (const path of ['Cargo.toml', 'Cargo.lock', 'src/lib.rs', 'src/win/util.rs', 'src/component/win/setup.rs']) {
    assert.equal(isComponentSource(path), true, path);
  }
  for (const path of ['src/launcher/main.rs', 'src/launcher/win/launch.rs', 'README.md', componentVersionsFile]) {
    assert.equal(isComponentSource(path), false, path);
  }
  const files = await componentSourceFiles(crateRoot);
  assert.ok(files.includes('src/component/main.rs') && files.includes(componentVersionSource), files.join(', '));
  assert.equal(
    files.some((path) => path.startsWith('src/launcher/')),
    false,
  );
});

await test('C02: a source change without a version bump fails; a bump that appends a version passes', () => {
  /* Unchanged: the source still has version 1's digest. */
  assert.deepEqual(
    componentVersionProblems({ ledger: ledgerOf(digestA), base: ledgerOf(digestA), declared: 1, digest: digestA }),
    [],
  );
  /* Source changed, nothing else: the digest no longer matches version 1. */
  const unbumped = componentVersionProblems({
    ledger: ledgerOf(digestA),
    base: ledgerOf(digestA),
    declared: 1,
    digest: digestB,
  });
  assert.equal(unbumped.length, 1);
  assert.match(unbumped[0], /source changed.*raise COMPONENT_VERSION/u);
  /* Source changed and version 1's digest rewritten to fit: the history says version 1 was other source. */
  const rewritten = componentVersionProblems({
    ledger: ledgerOf(digestB),
    base: ledgerOf(digestA),
    declared: 1,
    digest: digestB,
  });
  assert.equal(rewritten.length, 1);
  assert.match(rewritten[0], /rewrote version 1/u);
  /* A new entry without raising the declared version, and the declared version without a new entry. */
  assert.match(
    componentVersionProblems({
      ledger: ledgerOf(digestA, digestB),
      base: ledgerOf(digestA),
      declared: 1,
      digest: digestB,
    }).join('\n'),
    /declares version 1, but the last entry .* is version 2/u,
  );
  assert.notDeepEqual(
    componentVersionProblems({ ledger: ledgerOf(digestA), base: ledgerOf(digestA), declared: 2, digest: digestB }),
    [],
  );
  /* The bump: version 2 appended with the new digest and declared. */
  assert.deepEqual(
    componentVersionProblems({
      ledger: ledgerOf(digestA, digestB),
      base: ledgerOf(digestA),
      declared: 2,
      digest: digestB,
    }),
    [],
  );
  /* Versions run 1, 2, 3 with no gap, and the declaration must be found. */
  assert.match(
    componentVersionProblems({
      ledger: { versions: [{ componentVersion: 2, sourceDigest: digestA }] },
      base: undefined,
      declared: 2,
      digest: digestA,
    }).join('\n'),
    /no gap/u,
  );
  assert.equal(declaredComponentVersion('pub const COMPONENT_VERSION: u32 = 7;\n'), 7);
  assert.equal(declaredComponentVersion('const COMPONENT_VERSION: u32 = 7;\n'), undefined);
  assert.throws(() => parseComponentLedger('{"versions":[]}'));
  assert.throws(() => parseComponentLedger('{"versions":[{"componentVersion":1,"sourceDigest":"sha256:x"}]}'));
});

await test('C02: the ledger is read at a commit or a tree, none is at the empty tree, and an unknown base throws', () => {
  /* A full release sweep sets NX_BASE to Git's empty tree, which is a tree, not a commit. */
  const emptyTree = execFileSync('git', ['hash-object', '-t', 'tree', '--stdin'], {
    input: '',
    encoding: 'utf8',
  }).trim();
  assert.equal(ledgerAt(crateRoot, emptyTree), undefined);
  assert.deepEqual(ledgerAt(crateRoot, 'HEAD'), ledgerAt(crateRoot, 'HEAD^{tree}'));
  assert.notEqual(ledgerAt(crateRoot, 'HEAD'), undefined);
  assert.throws(() => ledgerAt(crateRoot, `refs/heads/no-such-base-${'0'.repeat(8)}`));
});

await test('C02: the component in this checkout matches its ledger, and the ledger only grew since the base', async () => {
  const ledger = parseComponentLedger(await readFile(resolve(crateRoot, componentVersionsFile), 'utf8'));
  const declared = declaredComponentVersion(await readFile(resolve(crateRoot, componentVersionSource), 'utf8'));
  const digest = await componentSourceDigest(crateRoot);
  const base = process.env.NX_BASE ?? 'origin/main';
  let atBase: ComponentLedger | undefined;
  try {
    atBase = ledgerAt(crateRoot, base);
  } catch (error) {
    assert.fail(
      `the ledger's history cannot be read at ${base} (set NX_BASE to a revision this checkout has): ${String(error)}`,
    );
  }
  assert.deepEqual(componentVersionProblems({ ledger, base: atBase, declared, digest }), []);
});
