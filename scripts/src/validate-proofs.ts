/**
 * Hold every Rust crate to the proofs it states (docs/policy/formal-verification-policy.md, rule 15).
 *
 * A `proofs.json` beside each tracked `Cargo.toml` says what proves the crate (`kani`, `lean`), what is still
 * unproved (`open`) or why there is nothing to prove (`none`), and how many unit tests it still has (`unitTests`).
 * This check compares that with the tracked files and the workflows, so a crate without proofs, harnesses that CI
 * never runs and a new unit test each fail. TLA+ and Lean folders are held by `formal:tla` and `formal:lean`.
 *
 * Usage: pnpm nx run scripts:validate-proofs
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { posix, resolve } from 'node:path';
import process from 'node:process';

const root = resolve(import.meta.dirname, '../..');
const policy = 'docs/policy/formal-verification-policy.md, rule 15';

const read = (path: string): string => readFileSync(resolve(root, path), 'utf8');
const tracked = (...patterns: string[]): string[] =>
  execFileSync('git', ['ls-files', '-z', '--', ...patterns], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  })
    .split('\0')
    // A file deleted but not yet staged is still listed.
    .filter((path) => path !== '' && existsSync(resolve(root, path)));

const crates = tracked('Cargo.toml', '**/Cargo.toml').map((path) => posix.dirname(path));
const within = (path: string, folder: string): boolean => folder === '.' || path.startsWith(`${folder}/`);

/** The innermost crate that holds a file. */
const ownerOf = (path: string): string | undefined =>
  crates.filter((crate) => within(path, crate)).sort((left, right) => right.length - left.length)[0];

const sources = tracked('*.rs').map((path) => {
  const text = read(path);
  return {
    path,
    crate: ownerOf(path),
    harnesses: text.match(/^\s*#\[kani::proof\b/gmu)?.length ?? 0,
    unitTests: text.match(/^\s*#\[(?:\w+::)*test\b/gmu)?.length ?? 0,
  };
});
const workflows = tracked('.github/workflows/*.yml').map((path) => read(path));

/** Whether a workflow that runs `cargo kani` works in this folder. */
const provedInCi = (folder: string): boolean =>
  workflows.some(
    (text) =>
      /^[^#\n]*\bcargo kani (?!setup\b)/mu.test(text) &&
      text.split('\n').some((line) => line.trim() === `working-directory: ${folder}`),
  );

const issues: string[] = [];
let proved = 0;
let open = 0;

for (const crate of crates) {
  const statement = posix.join(crate, 'proofs.json');
  const report = (detail: string): void => {
    issues.push(`${statement}: ${detail}`);
  };
  const own = sources.filter((source) => source.crate === crate);

  if (!existsSync(resolve(root, statement))) {
    report('missing; say what proves this crate');
    continue;
  }
  const stated = JSON.parse(read(statement)) as Record<string, unknown>;
  const text = (key: string): string | undefined => {
    const value = stated[key];
    if (value === undefined) {
      return undefined;
    }
    if (typeof value !== 'string' || value.trim() === '') {
      report(`"${key}" must be a sentence or a folder`);
      return undefined;
    }
    return value;
  };

  for (const key of Object.keys(stated)) {
    if (!['kani', 'lean', 'open', 'none', 'unitTests'].includes(key)) {
      report(`"${key}" is not a known key`);
    }
  }
  const kani = text('kani');
  const lean = text('lean');
  const unproved = text('open');
  const nothing = text('none');

  if (kani === undefined && lean === undefined && unproved === undefined && nothing === undefined) {
    report('needs "kani", "lean", "open" or "none"');
  }
  if (nothing !== undefined && Object.keys(stated).length > 1) {
    report('"none" stands alone');
  }
  if (kani === undefined && own.some((source) => source.harnesses > 0)) {
    report('has Kani harnesses, so it needs "kani"');
  }
  if (kani !== undefined) {
    const folder = posix.join(crate, kani);
    if (!sources.some((source) => within(source.path, folder) && source.harnesses > 0)) {
      report(`${folder} holds no #[kani::proof]`);
    }
    if (!provedInCi(folder)) {
      report(`no workflow runs "cargo kani" with "working-directory: ${folder}"`);
    }
  }
  if (lean !== undefined && !existsSync(resolve(root, crate, lean, 'expected.json'))) {
    report(`${posix.join(crate, lean)} has no expected.json, so formal:lean does not check it`);
  }

  const allowed = stated['unitTests'] ?? 0;
  const found = own.reduce((sum, source) => sum + source.unitTests, 0);
  if (found !== allowed) {
    report(
      typeof allowed === 'number' && found < allowed
        ? `states ${allowed} unit tests and has ${found}; lower "unitTests"`
        : `states ${JSON.stringify(allowed)} unit tests and has ${found}; prove the new logic instead of testing it`,
    );
  }

  proved += kani === undefined && lean === undefined ? 0 : 1;
  open += unproved === undefined ? 0 : 1;
}

if (issues.length > 0) {
  console.error(`${issues.join('\n')}\nSee ${policy}.`);
  process.exit(1);
}
console.log(`✓ ${crates.length} Rust crates state their proofs: ${proved} proved, ${open} with something open`);
