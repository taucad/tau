import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import process from 'node:process';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

/*
 * The branded-id ratchet (TypeScript policy § 14; branded-ids blueprint, OQ-B6). `tau-lint/branded-id-field`,
 * `tau-lint/branded-id-signature` and `tau-lint/id-declaration` are errors; each project whose ids are not yet kinds
 * is held at "warn" by one `.oxlintrc.json` override, and the files whose casts and hand-written kinds predate the
 * rules by one more. `branded-id-baseline.json` records each such project's warnings per rule. A count may only go
 * down: a project that gains a warning fails, and one that loses warnings fails until its line is lowered, so the
 * baseline always states the debt. `UPDATE_BRANDED_ID_BASELINE=1` rewrites the file from the current counts.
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

const readConfig = (): OxlintConfig => {
  const parsed = ts.parseConfigFileTextToJson('.oxlintrc.json', readFileSync(join(root, '.oxlintrc.json'), 'utf8'));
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

/** The baseline: rules 1 and 2 per project root, and `id-declaration` per grandfathered file. */
type Baseline = { readonly projects: Record<string, Counts>; readonly files: Record<string, Counts> };

/** Count warnings per rule, keyed by the longest of `keys` that holds the file (a root, or the file itself). */
const countBy = (diagnostics: readonly Diagnostic[], keys: readonly string[]): Record<string, Counts> => {
  const byLength = [...keys].sort((a, b) => b.length - a.length);
  const counts: Record<string, Counts> = {};
  for (const { code, filename } of diagnostics) {
    const rule = rules.find((name) => code === `tau-lint(${name})`);
    const owner = byLength.find((key) => filename === key || filename.startsWith(`${key}/`));
    if (rule !== undefined && owner !== undefined) {
      const entry = counts[owner] ?? {};
      entry[rule] = (entry[rule] ?? 0) + 1;
      counts[owner] = entry;
    }
  }
  return Object.fromEntries(
    Object.keys(counts)
      .sort()
      .map((key) => [key, counts[key] ?? {}]),
  );
};

const readBaseline = (): Baseline => JSON.parse(readFileSync(baselinePath, 'utf8')) as Baseline;

describe('branded-id ratchet (TypeScript policy § 14)', () => {
  it('should hold every new project at error', () => {
    for (const rule of rules) {
      expect(severityOf(config.rules[ruleKey(rule)]), rule).toBe('error');
    }
  });

  it('should only lower the three rules to warn, per project or per grandfathered file', () => {
    expect(fileOverrides.length).toBeLessThanOrEqual(1);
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
      expect(grandfatheredFiles).toEqual([...grandfatheredFiles].sort());
    }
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

      const isDeclaration = ({ code }: Diagnostic): boolean => code === 'tau-lint(id-declaration)';
      const counts: Baseline = {
        projects: countBy(
          diagnostics.filter((diagnostic) => !isDeclaration(diagnostic)),
          projectOverrides.map(({ root: rootPath }) => rootPath),
        ),
        files: countBy(
          diagnostics.filter((diagnostic) => isDeclaration(diagnostic)),
          grandfatheredFiles,
        ),
      };
      if (process.env['UPDATE_BRANDED_ID_BASELINE'] === '1') {
        writeFileSync(baselinePath, `${JSON.stringify(counts, null, 2)}\n`);
      }
      // A failure here names the project or file and the rule whose count moved: brand the new id, or lower the line.
      expect(counts).toEqual(readBaseline());

      // An override that holds no warning is stale: delete it, so the project is held at "error".
      for (const file of grandfatheredFiles) {
        expect(
          counts.files[file]?.['id-declaration'] ?? 0,
          `${file} holds no id-declaration warning; delete it`,
        ).toBeGreaterThan(0);
      }
      for (const { root: rootPath, override } of projectOverrides) {
        for (const rule of rules) {
          if (override.rules?.[ruleKey(rule)] !== undefined) {
            expect(
              counts.projects[rootPath]?.[rule] ?? 0,
              `${rootPath}: ${rule} holds no warning; delete it`,
            ).toBeGreaterThan(0);
          }
        }
      }
    },
  );
});
