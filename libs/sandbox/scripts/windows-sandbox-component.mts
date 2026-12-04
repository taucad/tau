/**
 * Purpose: The Windows sandbox component's version ledger (charter row C02): which files are the component's source,
 *   their digest, and the check that a change to them comes with a component version bump.
 * Why: The component (`tau-sandbox-component.exe`) is installed once per machine by an elevated setup, and each new
 *   version costs every machine one elevation prompt (charter D10). So every change to it must be a deliberate,
 *   visible version bump: `windows-sandbox/component-versions.json` records each version with the digest of the source
 *   it was built from, and is append-only. A source change without a new entry fails `sandbox:test:scripts`.
 * Environment: Node.js 24+; `git` for the ledger's history (the base is `NX_BASE`, else `origin/main`).
 * Usage: import { componentVersionProblems } from './windows-sandbox-component.mts'
 * Exit codes: n/a (library module).
 */

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';

import { z } from 'zod';

/** The ledger, relative to the crate. */
export const componentVersionsFile = 'component-versions.json';

/** Where the component's version is declared, relative to the crate. */
export const componentVersionSource = 'src/component/version.rs';

/**
 * Whether a crate-relative path (with `/` separators) is component source: everything the component executable is
 * compiled from. That is the manifest and lockfile and all of `src/` except the launcher's own tree; the launcher, the
 * examples, the README and the ledger itself are not.
 *
 * @param path - The path, relative to the crate, with `/` separators.
 * @returns Whether a change to it changes the component.
 */
export const isComponentSource = (path: string): boolean =>
  path === 'Cargo.toml' || path === 'Cargo.lock' || (path.startsWith('src/') && !path.startsWith('src/launcher/'));

const ledgerSchema = z.strictObject({
  $comment: z.string().optional(),
  versions: z
    .array(
      z.strictObject({
        componentVersion: z.number().int().positive(),
        sourceDigest: z.string().regex(/^sha256:[\da-f]{64}$/u),
      }),
    )
    .min(1),
});

/** The parsed ledger. */
export type ComponentLedger = z.infer<typeof ledgerSchema>;

/**
 * Parse the ledger's text.
 *
 * @param text - The JSON text.
 * @returns The ledger.
 */
export const parseComponentLedger = (text: string): ComponentLedger => ledgerSchema.parse(JSON.parse(text));

/**
 * The component source files, crate-relative with `/` separators, sorted.
 *
 * @param crateRoot - The crate.
 * @returns The files.
 */
export const componentSourceFiles = async (crateRoot: string): Promise<string[]> => {
  const entries = await readdir(join(crateRoot, 'src'), { recursive: true, withFileTypes: true });
  const sources = entries
    .filter((entry) => entry.isFile())
    .map((entry) => relative(crateRoot, join(entry.parentPath, entry.name)).split(sep).join('/'));
  // oxlint-disable-next-line no-array-sort -- sorting a fresh copy.
  return ['Cargo.toml', 'Cargo.lock', ...sources].filter((path) => isComponentSource(path)).sort();
};

/**
 * The digest of the component's source: SHA-256 over one line per file, `<path> <sha256 of its bytes>`, in path
 * order. Bytes as Git stores them (`core.autocrlf false` on Windows CI), so every host computes the same digest.
 *
 * @param crateRoot - The crate.
 * @returns `sha256:<64 lowercase hex>`.
 */
export const componentSourceDigest = async (crateRoot: string): Promise<string> => {
  const lines: string[] = [];
  for (const path of await componentSourceFiles(crateRoot)) {
    // oxlint-disable-next-line no-await-in-loop -- a few dozen small files, read in order.
    const bytes = await readFile(join(crateRoot, path));
    lines.push(`${path} ${createHash('sha256').update(bytes).digest('hex')}\n`);
  }
  return `sha256:${createHash('sha256').update(lines.join('')).digest('hex')}`;
};

/**
 * The version `version.rs` declares.
 *
 * @param text - The text of {@link componentVersionSource}.
 * @returns The version, or `undefined` when the declaration is not found exactly once.
 */
export const declaredComponentVersion = (text: string): number | undefined => {
  const found = [...text.matchAll(/^pub const COMPONENT_VERSION: u32 = (\d+);$/gmu)];
  return found.length === 1 ? Number(found[0][1]) : undefined;
};

/**
 * Why the component's source, version and ledger disagree, if they do.
 *
 * @param input - The ledger now, the ledger at the base (`undefined` when the base has none), the declared version and
 *   the digest of the source now.
 * @returns Each problem, empty when the ledger is consistent and append-only.
 */
export const componentVersionProblems = (
  input: Readonly<{
    ledger: ComponentLedger;
    base: ComponentLedger | undefined;
    declared: number | undefined;
    digest: string;
  }>,
): string[] => {
  const { ledger, base, declared, digest } = input;
  const problems: string[] = [];
  for (const [index, entry] of ledger.versions.entries()) {
    if (entry.componentVersion !== index + 1) {
      problems.push(
        `${componentVersionsFile} entry ${String(index + 1)} is version ${String(entry.componentVersion)}; versions run 1, 2, 3, … with no gap`,
      );
    }
  }
  const latest = ledger.versions.at(-1)!;
  if (declared === undefined) {
    problems.push(`${componentVersionSource} must declare \`pub const COMPONENT_VERSION: u32 = <n>;\` exactly once`);
  } else if (declared !== latest.componentVersion) {
    problems.push(
      `${componentVersionSource} declares version ${String(declared)}, but the last entry of ${componentVersionsFile} is version ${String(latest.componentVersion)}`,
    );
  }
  if (latest.sourceDigest !== digest) {
    problems.push(
      `the component's source changed (its digest is ${digest}, version ${String(latest.componentVersion)} recorded ${latest.sourceDigest}): raise COMPONENT_VERSION in ${componentVersionSource} by one and append {"componentVersion": ${String(latest.componentVersion + 1)}, "sourceDigest": "${digest}"} to ${componentVersionsFile}`,
    );
  }
  for (const [index, entry] of (base?.versions ?? []).entries()) {
    const now = ledger.versions.at(index);
    if (now?.componentVersion !== entry.componentVersion || now.sourceDigest !== entry.sourceDigest) {
      problems.push(
        `${componentVersionsFile} rewrote version ${String(entry.componentVersion)} (${entry.sourceDigest} at the base); recorded versions never change, so a source change needs a new version`,
      );
    }
  }
  return problems;
};

/**
 * The ledger at a base revision, through `git show`.
 *
 * The base is read as a tree, so a commit and a bare tree both work: a full release sweep sets `NX_BASE` to Git's
 * empty tree, which has no ledger. A revision that does not resolve still throws. The path is listed from the tree's
 * root (`--full-tree`), since `git ls-tree` otherwise reads it relative to the crate directory and finds nothing.
 *
 * @param crateRoot - The crate, inside a Git work tree.
 * @param base - The revision: a commit, or a tree such as the empty tree.
 * @returns The ledger there, `undefined` when the base has no ledger yet.
 */
export const ledgerAt = (crateRoot: string, base: string): ComponentLedger | undefined => {
  const top = execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: crateRoot, encoding: 'utf8' }).trim();
  const path = relative(top, join(crateRoot, componentVersionsFile)).split(sep).join('/');
  const tree = execFileSync('git', ['rev-parse', '--verify', `${base}^{tree}`], {
    cwd: crateRoot,
    encoding: 'utf8',
  }).trim();
  const listed = execFileSync('git', ['ls-tree', '--full-tree', '--name-only', tree, '--', path], {
    cwd: crateRoot,
    encoding: 'utf8',
  }).trim();
  if (listed === '') {
    return undefined;
  }
  return parseComponentLedger(
    execFileSync('git', ['show', `${tree}:${path}`], { cwd: crateRoot, encoding: 'utf8', maxBuffer: 1024 * 1024 }),
  );
};
