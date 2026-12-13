import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import process from 'node:process';
import { workspace } from '@taucad/nx';
import ts from 'typescript';
import { beforeAll, describe, expect, it } from 'vitest';

/*
 * The branded-id ratchet (TypeScript policy § 14; branded-ids blueprint, OQ-B6). `tau-lint/branded-id-field`,
 * `tau-lint/branded-id-signature` and `tau-lint/id-declaration` are errors; each project whose ids are not yet kinds
 * is held at "warn" by one `.oxlintrc.json` override, and the files whose casts and hand-written kinds predate the
 * rules by one entry per owning work package. `branded-id-baseline.json` records, per project, how many warnings each
 * rule raises for each name (`branded-id-signature:projectId: 3`), so moving code within a project needs no update while
 * a new or renamed id, or one id swapped for another, fails; and it names the work package (ID1 to ID9, W2 to W9) that
 * owns each project, which a `// Debt: branded-ids <owner>` comment on every override repeats. A count may only go
 * down, and one that falls fails until its line is lowered, so the baseline always states the debt.
 * `UPDATE_BRANDED_ID_BASELINE=1` rewrites the counts and keeps the owners; it refuses to raise a count unless
 * `ALLOW_RAISE=1` is set too. `branded-id-disables.json` lists, per file, every one-off disable (`oxlint-disable` or
 * `eslint-disable`) of these rules and of `project-id-signature` and `project-id-parse-owner`, and every bare disable in
 * `apps`, `libs` and `packages`; the same switches rewrite it.
 */

const root = resolve(import.meta.dirname, '../..');
const baselinePath = resolve(import.meta.dirname, 'branded-id-baseline.json');
const rules = ['branded-id-field', 'branded-id-signature', 'id-declaration'] as const;
type Rule = (typeof rules)[number];
type Severity = 'off' | 'warn' | 'error';
type RuleSetting = Severity | readonly [Severity, ...unknown[]];
type Override = { readonly files: readonly string[]; readonly rules?: Readonly<Record<string, RuleSetting>> };
type OxlintConfig = {
  readonly ignorePatterns: readonly string[];
  readonly rules: Readonly<Record<string, RuleSetting>>;
  readonly overrides: readonly Override[];
};
type Diagnostic = {
  readonly code?: string;
  readonly severity: string;
  readonly filename: string;
  readonly message: string;
};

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

/** The baseline: each project's owning work package, and its warnings as `rule:name` counts. */
type Baseline = { readonly owners: Record<string, string>; readonly projects: Record<string, Record<string, number>> };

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

/** The project that holds a file: the longest Nx project root it sits under. */
const projectOf = (roots: readonly string[], file: string): string | undefined =>
  roots.find((rootPath) => file.startsWith(`${rootPath}/`));

/** The finding's key: its rule and the first name its message quotes (`branded-id-signature:projectId`). */
const findingKey = ({ code, message }: Diagnostic): string =>
  `${(code ?? '').slice('tau-lint('.length, -1)}:${/`([^`]*)`/u.exec(message)?.[1] ?? ''}`;

/** Each project's warnings as `rule:name` counts. */
const countByProject = (
  diagnostics: readonly Diagnostic[],
  roots: readonly string[],
): Record<string, Record<string, number>> => {
  const counts: Record<string, Record<string, number>> = {};
  for (const diagnostic of diagnostics) {
    const project = projectOf(roots, diagnostic.filename) ?? diagnostic.filename;
    const entry = counts[project] ?? {};
    const key = findingKey(diagnostic);
    entry[key] = (entry[key] ?? 0) + 1;
    counts[project] = entry;
  }
  return Object.fromEntries(
    Object.keys(counts)
      .sort()
      .map((project) => [
        project,
        Object.fromEntries(Object.entries(counts[project] ?? {}).sort(([a], [b]) => a.localeCompare(b))),
      ]),
  );
};

/** The counts in `next` above `previous`, one line each. */
const raisesOf = (previous: Baseline['projects'], next: Baseline['projects']): string[] =>
  Object.entries(next).flatMap(([project, entry]) =>
    Object.entries(entry).flatMap(([key, count]) => {
      const before = previous[project]?.[key] ?? 0;
      return count > before ? [`${project} ${key}: ${String(before)} -> ${String(count)}`] : [];
    }),
  );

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

const selfPath = relative(root, import.meta.filename);
const disablesPath = resolve(import.meta.dirname, 'branded-id-disables.json');
/** The rules whose one-off disables the inventory lists: the three branded-id rules and the two project-id rules. */
const disabledRules =
  /tau-lint\/(?:branded-id-field|branded-id-signature|id-declaration|project-id-signature|project-id-parse-owner)(?![\w-])/u;
/**
 * A disable directive: the body of a line or block comment that opens with `oxlint-disable` or `eslint-disable` (oxlint
 * honours both), and what follows it. A doc comment (`/**`), a preserved one (`/*!`) and a `///` line open with
 * another character, and oxlint does not honour them.
 */
const disableDirective = /^\s*(?:es|ox)lint-disable(?:-next-line|-line)?(?=\s|$)([\s\S]*)$/u;
/** Text that may open a bare directive, the rest of whose line names no rule. */
const bareCandidate = /(?:es|ox)lint-disable(?:-next-line|-line)?[^\S\n]*(?:\*\/[^\S\n]*)?(?:$|--)/mu;
/** The projects whose bare disables count: the ones the ratchet lints. */
const lintedRoots = /^(?:apps|libs|packages)\//u;

/** The rule list of a directive: what follows it, short of its `-- reason`. */
const ruleListOf = (rest: string): string => rest.split(/\s--\s|^--\s|\s--$/u)[0]?.trim() ?? '';

/**
 * The bodies of the comments in `text`: the trivia before each token of its syntax tree, on the token's line and after, so a directive written in a
 * string, a template literal, a regular expression or JSX text is not one. JSX text has no trivia and is skipped, as are
 * JSDoc nodes, which re-scan a doc comment's own text.
 */
const commentsIn = (file: string, text: string): string[] => {
  const kind = /\.[cm]?tsx$/u.test(file)
    ? ts.ScriptKind.TSX
    : /\.[cm]?jsx?$/u.test(file)
      ? ts.ScriptKind.JSX
      : ts.ScriptKind.TS;
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, false, kind);
  const bodies: string[] = [];
  const seen = new Set<number>();
  const visit = (node: ts.Node): void => {
    if (ts.isJSDoc(node) || (node.kind >= ts.SyntaxKind.FirstJSDocNode && node.kind <= ts.SyntaxKind.LastJSDocNode)) {
      return;
    }
    const children = node.getChildren(source);
    if (children.length > 0) {
      for (const child of children) {
        visit(child);
      }
      return;
    }
    if (node.kind === ts.SyntaxKind.JsxText || node.kind === ts.SyntaxKind.JsxTextAllWhiteSpaces) {
      return;
    }
    // The trailing ranges are the comments on the line the trivia opens on, the leading ones those after it.
    for (const range of [
      ...(ts.getTrailingCommentRanges(text, node.pos) ?? []),
      ...(ts.getLeadingCommentRanges(text, node.pos) ?? []),
    ]) {
      if (!seen.has(range.pos)) {
        seen.add(range.pos);
        bodies.push(
          text.slice(range.pos + 2, range.kind === ts.SyntaxKind.SingleLineCommentTrivia ? range.end : range.end - 2),
        );
      }
    }
  };
  visit(source);
  return bodies;
};

/**
 * How many listed disables `text` holds: each directive that names one of the rules, and in `apps`, `libs` and
 * `packages` each bare one, which names no rule and so turns these rules off too.
 */
const disablesIn = (file: string, text: string): number =>
  // Parsing every file that disables some rule takes tens of seconds: parse only a file that names one of these rules
  // or holds a directive with nothing after it on its line.
  disabledRules.test(text) || bareCandidate.test(text)
    ? commentsIn(file, text).filter((body) => {
        const match = disableDirective.exec(body);
        if (match === null) {
          return false;
        }
        const ruleList = ruleListOf(match[1] ?? '');
        return ruleList === '' ? lintedRoots.test(file) : disabledRules.test(ruleList);
      }).length
    : 0;

/** The files whose count in `next` is above `previous`, one line each. */
const disableRaisesOf = (previous: Record<string, number>, next: Record<string, number>): string[] =>
  Object.entries(next).flatMap(([file, count]) => {
    const before = previous[file] ?? 0;
    return count > before ? [`${file}: ${String(before)} -> ${String(count)}`] : [];
  });

/**
 * Every disable of a branded-id or project-id rule, and every bare disable where the ratchet lints, counted per file. The inventory is
 * `branded-id-disables.json`, so a new disable is a visible line in review rather than a comment lost in a diff.
 */
const countDisables = (): Record<string, number> => {
  const listed = spawnSync('git', ['ls-files', '-z', '--', 'apps', 'libs', 'packages', 'scripts', 'tools'], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
  });
  if (listed.error !== undefined) {
    throw listed.error;
  }
  const counts: Record<string, number> = {};
  for (const file of listed.stdout.split('\0')) {
    // The rules' own tests and this file's examples are not disables.
    if (!/\.[cm]?[jt]sx?$/u.test(file) || file.startsWith('libs/oxlint/src/rules/') || file === selfPath) {
      continue;
    }
    let text: string;
    try {
      text = readFileSync(join(root, file), 'utf8');
    } catch {
      continue;
    }
    const count = disablesIn(file, text);
    if (count > 0) {
      counts[file] = count;
    }
  }
  return Object.fromEntries(Object.entries(counts).sort(([a], [b]) => a.localeCompare(b)));
};

describe('branded-id disables inventory', () => {
  it('should count both spellings oxlint honours, in line, block and JSX comments, after code with no space', () => {
    const text = [
      '// oxlint-disable-next-line tau-lint/id-declaration -- reason',
      '// eslint-disable-next-line tau-lint/branded-id-field',
      'const a = 1; // eslint-disable-line tau-lint/branded-id-signature',
      '/* eslint-disable tau-lint/project-id-signature */',
      '/* oxlint-disable tau-lint/project-id-parse-owner, no-console */',
      '{/* eslint-disable-next-line tau-lint/branded-id-field */}',
      '  {/* oxlint-disable-next-line tau-lint/id-declaration -- reason */}',
      'foo();// eslint-disable-line tau-lint/branded-id-signature',
      'x;/* eslint-disable tau-lint/project-id-signature */',
    ].join('\n');
    expect(disablesIn('packages/a/src/a.ts', text)).toBe(9);
  });

  it('should count a bare disable that names no rule in apps, libs and packages', () => {
    const text = [
      '/* eslint-disable -- generated tables */',
      '// oxlint-disable-next-line',
      'const a = 1; // eslint-disable-line',
      '/* oxlint-disable */',
    ].join('\n');
    expect(disablesIn('apps/a/src/a.ts', text)).toBe(4);
    expect(disablesIn('libs/a/src/a.ts', text)).toBe(4);
    expect(disablesIn('packages/a/src/a.ts', text)).toBe(4);
    expect(disablesIn('scripts/src/a.ts', text)).toBe(0);
  });

  it('should not count other rules, prose or a directive written inside a string', () => {
    const text = [
      '// eslint-disable-next-line no-console',
      '// a comment that mentions `// eslint-disable` in prose',
      "const header = '/* eslint-disable -- generated */';",
      '// eslint-disable-next-line tau-lint/id-declarations',
    ].join('\n');
    expect(disablesIn('packages/a/src/a.ts', text)).toBe(0);
  });

  it('should count a directive that follows a quote, a word or an identifier with no space', () => {
    const text = [
      'const id = raw as ProjectId// eslint-disable-line tau-lint/id-declaration',
      "const q = 'a'// eslint-disable-line tau-lint/branded-id-field",
      'q// eslint-disable-line tau-lint/branded-id-signature',
      "'a'/* eslint-disable-line */",
    ].join('\n');
    expect(disablesIn('packages/a/src/a.ts', text)).toBe(4);
  });

  it('should not count a directive written inside a string, JSX text or a template literal', () => {
    expect(disablesIn('packages/a/src/a.ts', 'const s = "see // eslint-disable-line tau-lint/id-declaration";')).toBe(
      0,
    );
    expect(disablesIn('packages/a/src/a.tsx', 'const p = <p>// eslint-disable tau-lint/id-declaration</p>;')).toBe(0);
    expect(disablesIn('packages/a/src/a.tsx', 'const p = <p>/* eslint-disable */</p>;')).toBe(0);
    expect(
      disablesIn('packages/a/src/a.ts', `const t = \`\${a} // eslint-disable-line tau-lint/branded-id-field \${b}\`;`),
    ).toBe(0);
    expect(disablesIn('packages/a/src/a.ts', 'const t = `/* eslint-disable */`;')).toBe(0);
  });

  it('should not count a doc comment, a preserved comment or a triple-slash line, which oxlint does not honour', () => {
    const text = [
      '/** eslint-disable-next-line tau-lint/id-declaration */',
      '/*! eslint-disable tau-lint/id-declaration */',
      '/// eslint-disable-next-line tau-lint/id-declaration',
    ].join('\n');
    expect(disablesIn('packages/a/src/a.ts', text)).toBe(0);
  });

  it('should not count a rule whose name only starts with a listed one', () => {
    const text = [
      '// eslint-disable-next-line tau-lint/branded-id-field-x',
      '// eslint-disable-next-line tau-lint/id-declaration_x',
    ].join('\n');
    expect(disablesIn('packages/a/src/a.ts', text)).toBe(0);
  });

  it('should name each file whose count rises, so an update cannot raise one without ALLOW_RAISE', () => {
    expect(disableRaisesOf({ 'a.ts': 2, 'b.ts': 1 }, { 'a.ts': 3, 'b.ts': 1, 'c.ts': 1 })).toEqual([
      'a.ts: 2 -> 3',
      'c.ts: 0 -> 1',
    ]);
    expect(disableRaisesOf({ 'a.ts': 2 }, { 'a.ts': 1 })).toEqual([]);
  });
});

describe('branded-id ratchet (TypeScript policy § 14)', () => {
  /** Nx project roots, read once: the graph read takes seconds and must not race a test's default timeout. */
  let roots: string[] = [];
  beforeAll(async () => {
    roots = await projectRoots();
  }, 60_000);

  it('should hold each project entry to an Nx project root', () => {
    const known = new Set(roots);
    expect(projectOverrides.map(({ root: rootPath }) => rootPath).filter((rootPath) => !known.has(rootPath))).toEqual(
      [],
    );
  });

  it('should name a known owner for every entry, in the baseline and in a comment on each override', () => {
    const baseline = readBaseline();
    expect(Object.entries(baseline.owners).filter(([, owner]) => !workPackages.has(owner))).toEqual([]);
    const needed = new Set([
      ...projectOverrides.map(({ root: rootPath }) => rootPath),
      ...grandfatheredFiles.map((file) => projectOf(roots, file) ?? file),
      ...Object.keys(baseline.projects),
    ]);
    expect(Object.keys(baseline.owners).sort()).toEqual([...needed].sort());

    const commented = commentedOwners();
    expect(commented).toHaveLength(idOverrides.length);
    for (const { owner, files } of commented) {
      for (const file of files) {
        const project = file.endsWith('/**') ? file.slice(0, -'/**'.length) : projectOf(roots, file);
        expect(baseline.owners[project ?? file], `${file} is commented ${owner}`).toBe(owner);
      }
    }
  });

  it('should list every disable of a branded-id or project-id rule, so a new one shows in review', () => {
    const counts = countDisables();
    if (process.env['UPDATE_BRANDED_ID_BASELINE'] === '1') {
      const raises = disableRaisesOf(JSON.parse(readFileSync(disablesPath, 'utf8')) as Record<string, number>, counts);
      // A new disable is new debt, as a raised count is: only with the explicit second switch.
      expect(process.env['ALLOW_RAISE'] === '1' ? [] : raises, 'set ALLOW_RAISE=1 to list these disables').toEqual([]);
      writeFileSync(disablesPath, `${JSON.stringify(counts, null, 2)}\n`);
    }
    // A failure names the file whose disables changed: list it in `branded-id-disables.json` with
    // `UPDATE_BRANDED_ID_BASELINE=1`, and say in review why the id cannot be parsed instead.
    expect(counts).toEqual(JSON.parse(readFileSync(disablesPath, 'utf8')) as Record<string, number>);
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
    const overrideRoots = projectOverrides.map(({ root: rootPath }) => rootPath);
    expect(overrideRoots).toEqual([...new Set(overrideRoots)].sort());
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

      const counts = countByProject(diagnostics, roots);
      const baseline = readBaseline();
      if (process.env['UPDATE_BRANDED_ID_BASELINE'] === '1') {
        const raises = raisesOf(baseline.projects, counts);
        // Raising a count adds debt: only with the explicit second switch.
        expect(process.env['ALLOW_RAISE'] === '1' ? [] : raises, 'set ALLOW_RAISE=1 to raise these counts').toEqual([]);
        writeFileSync(baselinePath, `${JSON.stringify({ owners: baseline.owners, projects: counts }, null, 2)}\n`);
      }
      // A failure names the project and the `rule:name` whose count moved: brand the new id, or lower the line.
      expect(counts).toEqual(readBaseline().projects);

      // An override that holds no warning is stale: delete it, so the project or file is held at "error".
      for (const file of grandfatheredFiles) {
        const held = diagnostics.filter(
          ({ code, filename }) => filename === file && code === 'tau-lint(id-declaration)',
        );
        expect(held.length, `${file} holds no id-declaration warning; delete it`).toBeGreaterThan(0);
      }
      const located = diagnostics.map(({ code, filename }) => ({ code, project: projectOf(roots, filename) }));
      for (const { root: rootPath, override } of projectOverrides) {
        for (const rule of rules) {
          if (override.rules?.[ruleKey(rule)] !== undefined) {
            const code = `tau-lint(${rule})`;
            const held = located.filter((entry) => entry.code === code && entry.project === rootPath);
            expect(held.length, `${rootPath}: ${rule} holds no warning; delete it`).toBeGreaterThan(0);
          }
        }
      }
    },
  );
});
