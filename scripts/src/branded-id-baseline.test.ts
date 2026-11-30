import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { workspace } from '@taucad/nx';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

/*
 * The branded-id ratchet (TypeScript policy § 14; branded-ids blueprint, OQ-B6). `tau-lint/branded-id-field`,
 * `tau-lint/branded-id-signature` and `tau-lint/id-declaration` are errors; each project whose ids are not yet kinds
 * is held at "warn" by one `.oxlintrc.json` override, and the files whose casts and hand-written kinds predate the
 * rules by one entry per owning work package. `branded-id-baseline.json` records each file's warnings per rule, so a
 * warning moved from one file to another fails too, and the work package (ID1 to ID9, W2 to W9) that owns each
 * project; every override carries a `// Debt: branded-ids <owner>` comment naming the same owner. A count may only go
 * down: a file that gains a warning fails, and one that loses warnings fails until its line is lowered, so the baseline
 * always states the debt. `UPDATE_BRANDED_ID_BASELINE=1` rewrites the counts and keeps the owners.
 */

const root = resolve(import.meta.dirname, '../..');
const baselinePath = resolve(import.meta.dirname, 'branded-id-baseline.json');
const rules = ['branded-id-field', 'branded-id-signature', 'id-declaration'] as const;
type Rule = (typeof rules)[number];
type Counts = Partial<Record<Rule, number>>;
type Severity = 'off' | 'warn' | 'error';
type RuleSetting = Severity | readonly [Severity, ...unknown[]];
type Override = { readonly files: readonly string[]; readonly rules?: Readonly<Record<string, RuleSetting>> };
type OxlintConfig = {
  readonly ignorePatterns: readonly string[];
  readonly rules: Readonly<Record<string, RuleSetting>>;
  readonly overrides: readonly Override[];
};
type Diagnostic = { readonly code?: string; readonly severity: string; readonly filename: string };

const ruleKey = (rule: Rule): string => `tau-lint/${rule}`;
const severityOf = (setting: RuleSetting | undefined): Severity | undefined =>
  typeof setting === 'string' ? setting : setting?.[0];

const configText = readFileSync(join(root, '.oxlintrc.json'), 'utf8');

const readConfig = (): OxlintConfig => {
  const parsed = ts.parseConfigFileTextToJson('.oxlintrc.json', configText);
  if (parsed.error !== undefined) {
    throw new Error(ts.flattenDiagnosticMessageText(parsed.error.messageText, '\n'));
  }
  return parsed.config as OxlintConfig;
};

const config = readConfig();
const idOverrides = config.overrides.filter((override) =>
  rules.some((rule) => override.rules?.[ruleKey(rule)] !== undefined),
);
/** A per-project entry: one `<root>/**` glob. Any other entry is the grandfathered-file list. */
const projectRoot = (override: Override): string | undefined =>
  override.files.length === 1 && override.files[0]?.endsWith('/**') === true
    ? override.files[0].slice(0, -'/**'.length)
    : undefined;
const projectOverrides = idOverrides.flatMap((override) => {
  const rootPath = projectRoot(override);
  return rootPath === undefined ? [] : [{ root: rootPath, override }];
});
const fileOverrides = idOverrides.filter((override) => projectRoot(override) === undefined);
const grandfatheredFiles = fileOverrides.flatMap((override) => override.files);

/** A glob of `.oxlintrc.json`, anchored at the workspace root: the generated config lives outside it. */
const anchor = (glob: string): string => {
  const negated = glob.startsWith('!');
  const pattern = negated ? glob.slice(1) : glob;
  return `${negated ? '!' : ''}${pattern.startsWith('**/') ? pattern : join(root, pattern)}`;
};

/** Lint `apps`, `libs` and `packages` with only the three rules, as `.oxlintrc.json` configures them. */
const lintIds = (): Diagnostic[] => {
  const directory = mkdtempSync(join(tmpdir(), 'branded-id-baseline-'));
  try {
    const configPath = join(directory, '.oxlintrc.json');
    writeFileSync(
      configPath,
      JSON.stringify({
        ignorePatterns: config.ignorePatterns.map(anchor),
        jsPlugins: [join(root, 'libs/oxlint/src/tau-lint.js')],
        categories: { correctness: 'off' },
        plugins: [],
        rules: Object.fromEntries(rules.map((rule) => [ruleKey(rule), config.rules[ruleKey(rule)]])),
        overrides: idOverrides.map((override) => ({
          files: override.files.map(anchor),
          rules: Object.fromEntries(
            rules.flatMap((rule) => {
              const setting = override.rules?.[ruleKey(rule)];
              return setting === undefined ? [] : [[ruleKey(rule), setting]];
            }),
          ),
        })),
      }),
    );
    const result = spawnSync(
      join(root, 'node_modules/.bin/oxlint'),
      ['-c', configPath, '-f', 'json', 'apps', 'libs', 'packages'],
      { cwd: root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 },
    );
    if (result.error !== undefined) {
      throw result.error;
    }
    const { diagnostics } = JSON.parse(result.stdout) as { readonly diagnostics: readonly Diagnostic[] };
    return diagnostics.filter(({ code }) => rules.some((rule) => code === `tau-lint(${rule})`));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
};

/** The baseline: each project's owning work package, and each file's warnings per rule. */
type Baseline = { readonly owners: Record<string, string>; readonly files: Record<string, Counts> };

/** The work packages that own branded-id debt (branded-ids blueprint, Rollout; working-copies W2 to W9). */
const workPackages = new Set([
  'W2',
  'W3',
  'W4',
  'W5',
  'W6',
  'W7',
  'W8',
  'W9',
  'ID1',
  'ID2',
  'ID3',
  'ID4',
  'ID5',
  'ID6',
  'ID7',
  'ID8',
  'ID9',
]);

/** The root of every Nx project, longest first so a nested project wins. */
const projectRoots = async (): Promise<string[]> => {
  const { projects } = await workspace({ fresh: true });
  return projects.map((project) => project.root).sort((a, b) => b.length - a.length);
};

/** Each file's warnings per rule. */
const countByFile = (diagnostics: readonly Diagnostic[]): Record<string, Counts> => {
  const counts: Record<string, Counts> = {};
  for (const { code, filename } of diagnostics) {
    const rule = rules.find((name) => code === `tau-lint(${name})`);
    if (rule !== undefined) {
      const entry = counts[filename] ?? {};
      entry[rule] = (entry[rule] ?? 0) + 1;
      counts[filename] = entry;
    }
  }
  return Object.fromEntries(
    Object.keys(counts)
      .sort()
      .map((file) => [
        file,
        Object.fromEntries(rules.flatMap((rule) => (counts[file]?.[rule] ? [[rule, counts[file][rule]]] : []))),
      ]),
  );
};

/**
 * The owner each `// Debt: branded-ids <owner>` comment names, keyed by the files of the override that follows it.
 *
 * @returns One entry per commented override, in file order.
 */
const commentedOwners = (): Array<{ readonly owner: string; readonly files: readonly string[] }> => {
  const entries: Array<{ owner: string; files: string[] }> = [];
  const comment = /\/\/ Debt: branded-ids (\w+)\n\s*\{\s*"files": \[([^\]]*)\]/gu;
  for (const match of configText.matchAll(comment)) {
    entries.push({
      owner: match[1] ?? '',
      files: [...(match[2] ?? '').matchAll(/"([^"]+)"/gu)].map((file) => file[1] ?? ''),
    });
  }
  return entries;
};

const readBaseline = (): Baseline => JSON.parse(readFileSync(baselinePath, 'utf8')) as Baseline;

describe('branded-id ratchet (TypeScript policy § 14)', () => {
  it('should hold each project entry to an Nx project root', async () => {
    const roots = new Set(await projectRoots());
    expect(projectOverrides.map(({ root: rootPath }) => rootPath).filter((rootPath) => !roots.has(rootPath))).toEqual(
      [],
    );
  });

  it('should name a known owner for every entry, in the baseline and in a comment on each override', async () => {
    const baseline = readBaseline();
    const roots = await projectRoots();
    const projectOf = (file: string): string | undefined => roots.find((rootPath) => file.startsWith(`${rootPath}/`));
    expect(Object.entries(baseline.owners).filter(([, owner]) => !workPackages.has(owner))).toEqual([]);
    const needed = new Set([
      ...projectOverrides.map(({ root: rootPath }) => rootPath),
      ...Object.keys(baseline.files).map((file) => projectOf(file) ?? file),
    ]);
    expect(Object.keys(baseline.owners).sort()).toEqual([...needed].sort());

    const commented = commentedOwners();
    expect(commented).toHaveLength(idOverrides.length);
    for (const { owner, files } of commented) {
      for (const file of files) {
        const project = file.endsWith('/**') ? file.slice(0, -'/**'.length) : projectOf(file);
        expect(baseline.owners[project ?? file], `${file} is commented ${owner}`).toBe(owner);
      }
    }
  });

  it('should hold every new project at error', () => {
    for (const rule of rules) {
      expect(severityOf(config.rules[ruleKey(rule)]), rule).toBe('error');
    }
  });

  it('should only lower the three rules to warn, per project or per grandfathered file', () => {
    for (const override of idOverrides) {
      for (const rule of rules) {
        const setting = override.rules?.[ruleKey(rule)];
        if (setting !== undefined) {
          expect(severityOf(setting), `${override.files.join(', ')}: ${rule}`).toBe('warn');
        }
      }
    }
    for (const override of fileOverrides) {
      expect(Object.keys(override.rules ?? {})).toEqual([ruleKey('id-declaration')]);
      expect(override.files).toEqual([...override.files].sort());
    }
    expect(grandfatheredFiles).toEqual([...new Set(grandfatheredFiles)]);
    const roots = projectOverrides.map(({ root: rootPath }) => rootPath);
    expect(roots).toEqual([...new Set(roots)].sort());
  });

  it(
    'should report warnings only where an override holds them, never more than the baseline and never fewer',
    { timeout: 300_000 },
    () => {
      const diagnostics = lintIds();
      expect(
        diagnostics
          .filter(({ severity }) => severity !== 'warning')
          .map(({ code, filename }) => `${filename}: ${code ?? ''}`),
      ).toEqual([]);

      const counts = countByFile(diagnostics);
      const baseline = readBaseline();
      if (process.env['UPDATE_BRANDED_ID_BASELINE'] === '1') {
        writeFileSync(baselinePath, `${JSON.stringify({ owners: baseline.owners, files: counts }, null, 2)}\n`);
      }
      // A failure here names the file and the rule whose count moved: brand the new id, or lower the line.
      expect(counts).toEqual(readBaseline().files);

      // An override that holds no warning is stale: delete it, so the project or file is held at "error".
      const projectOf = (file: string): string | undefined =>
        projectOverrides
          .map(({ root: rootPath }) => rootPath)
          .sort((a, b) => b.length - a.length)
          .find((rootPath) => file.startsWith(`${rootPath}/`));
      for (const file of grandfatheredFiles) {
        expect(
          counts[file]?.['id-declaration'] ?? 0,
          `${file} holds no id-declaration warning; delete it`,
        ).toBeGreaterThan(0);
      }
      for (const { root: rootPath, override } of projectOverrides) {
        for (const rule of rules) {
          if (override.rules?.[ruleKey(rule)] !== undefined) {
            const held = Object.entries(counts)
              .filter(([file]) => projectOf(file) === rootPath)
              .reduce((sum, [, entry]) => sum + (entry[rule] ?? 0), 0);
            expect(held, `${rootPath}: ${rule} holds no warning; delete it`).toBeGreaterThan(0);
          }
        }
      }
    },
  );
});
