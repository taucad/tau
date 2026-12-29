/**
 * Hold every Rust crate to the proofs it states (docs/policy/formal-verification-policy.md, rule 15).
 *
 * A `proofs.json` beside each tracked `Cargo.toml` says what proves the crate (`kani`, `lean`), what is still
 * unproved (`open`) or why there is nothing to prove (`none`), how many unit tests it still has (`unitTests`), and
 * which files hold tests that tie a model to the code instead (`conformance`). This check compares that with the
 * tracked files and the workflows, so a crate without proofs, proofs that CI never runs and a unit test the file does
 * not state each fail. What the TLA+ and Lean folders prove is held by `formal:tla` and `formal:lean`.
 *
 * Usage: pnpm nx run scripts:validate-proofs
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { posix, resolve } from 'node:path';
import process from 'node:process';
import { load } from 'js-yaml';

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

type Defaults = { readonly defaults?: { readonly run?: { readonly 'working-directory'?: string } } };
type Step = { readonly run?: string; readonly 'working-directory'?: string };
type Workflow = Defaults & {
  readonly jobs?: Readonly<Record<string, Defaults & { readonly steps?: readonly Step[] }>>;
};

/** The folders where a workflow step runs `cargo kani`: the step's own, else its job's, else its workflow's. */
const kaniFolders = new Set(
  tracked('.github/workflows/*.yml').flatMap((path) => {
    const workflow = load(read(path)) as Workflow;
    return Object.values(workflow.jobs ?? {}).flatMap((job) =>
      (job.steps ?? [])
        .filter((step) => /^\s*cargo kani(?! setup\b)(?:\s|$)/mu.test(step.run ?? ''))
        .map((step) =>
          posix.normalize(
            step['working-directory'] ??
              job.defaults?.run?.['working-directory'] ??
              workflow.defaults?.run?.['working-directory'] ??
              '.',
          ),
        ),
    );
  }),
);

/** Why `formal:lean` does not check a folder, by the rules of `tools/formal.plugin.ts`. */
const leanGap = (folder: string): string | undefined => {
  const segments = folder.split('/');
  const specs = segments.indexOf('specs');
  if (specs <= 0 || !existsSync(resolve(root, ...segments.slice(0, specs), 'project.json'))) {
    return "is not below a project's specs folder";
  }
  if (!existsSync(resolve(root, folder, 'lean-toolchain'))) {
    return 'has no lean-toolchain';
  }
  const expected = resolve(root, folder, 'expected.json');
  if (!existsSync(expected)) {
    return 'has no expected.json';
  }
  return (JSON.parse(readFileSync(expected, 'utf8')) as { readonly lean?: unknown }).lean === undefined
    ? 'has an expected.json without "lean"'
    : undefined;
};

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
    if (!['kani', 'lean', 'open', 'none', 'unitTests', 'conformance'].includes(key)) {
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
    if (!kaniFolders.has(folder)) {
      report(`no workflow step runs "cargo kani" in ${folder}`);
    }
  }
  if (lean !== undefined) {
    const folder = posix.join(crate, lean);
    const gap = leanGap(folder);
    if (gap !== undefined) {
      report(`${folder} ${gap}, so formal:lean does not check it`);
    }
  }

  const named = stated['conformance'] ?? [];
  const conformance = new Set(Array.isArray(named) ? named.map((path) => posix.join(crate, String(path))) : []);
  if (!Array.isArray(named)) {
    report('"conformance" must be a list of files');
  }
  for (const path of conformance) {
    if (!own.some((source) => source.path === path && source.unitTests > 0)) {
      report(`"conformance" names ${path}, which holds no test of this crate`);
    }
  }

  const allowed = stated['unitTests'] ?? 0;
  const found = own.reduce((sum, source) => sum + (conformance.has(source.path) ? 0 : source.unitTests), 0);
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
