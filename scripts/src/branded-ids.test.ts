import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import process from 'node:process';
import { workspace } from '@taucad/nx';
import { idExemptions } from '@taucad/oxlint/branded-id-exemptions';
import { exemptionProblems, staleExemptions } from '@taucad/oxlint/id-exemption-utils';
import ts from 'typescript';
import { beforeAll, describe, expect, it } from 'vitest';

/*
 * Every id that crosses a boundary is a kind (TypeScript policy § 14; lint policy, Branded-id rules).
 * `tau-lint/branded-id-field`, `tau-lint/branded-id-signature` and `tau-lint/id-declaration` are errors everywhere: no
 * override of `.oxlintrc.json` names one, and the workspace holds no finding.
 *
 * Names that are not ids where they stand are listed in `libs/oxlint/src/utils/branded-id-exemptions.js`, each with its
 * class and reason. The lint runs once with `TAU_ID_EXEMPTIONS=report`, in which an exempt site is reported under its
 * entry instead of skipped, so an entry that covers no site fails here.
 *
 * `branded-id-disables.json` lists, per file, every one-off disable (`oxlint-disable` or `eslint-disable`) of these rules
 * and of `project-id-signature` and `project-id-parse-owner`, and every bare disable in `apps`, `libs` and `packages`. It
 * is edited by hand, so a new disable is a line in review.
 */

const root = resolve(import.meta.dirname, '../..');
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
  readonly filename: string;
  readonly message: string;
};

const ruleKey = (rule: Rule): string => `tau-lint/${rule}`;

const readConfig = (): OxlintConfig => {
  const parsed = ts.parseConfigFileTextToJson('.oxlintrc.json', readFileSync(join(root, '.oxlintrc.json'), 'utf8'));
  if (parsed.error !== undefined) {
    throw new Error(ts.flattenDiagnosticMessageText(parsed.error.messageText, '\n'));
  }
  return parsed.config as OxlintConfig;
};

const config = readConfig();

/** A glob of `.oxlintrc.json`, anchored at the workspace root: the generated config lives outside it. */
const anchor = (glob: string): string => {
  const negated = glob.startsWith('!');
  const pattern = negated ? glob.slice(1) : glob;
  return `${negated ? '!' : ''}${pattern.startsWith('**/') ? pattern : join(root, pattern)}`;
};

/** Set to `report`, the rules report an exempt site under its entry instead of skipping it. */
const reportSwitch = 'TAU_ID_EXEMPTIONS';

/** An exempt site's report, and the part of the table it names. */
const exemptReport = /^`[^`]*` is exempt as (.+)\.$/u;

/**
 * Lint `apps`, `libs` and `packages` with only the three rules, at error.
 *
 * @returns The findings, and the part of the exemption table each exempt site names.
 */
const lintIds = (): { readonly findings: readonly Diagnostic[]; readonly exemptions: readonly string[] } => {
  const directory = mkdtempSync(join(tmpdir(), 'branded-ids-'));
  try {
    const configPath = join(directory, '.oxlintrc.json');
    writeFileSync(
      configPath,
      JSON.stringify({
        ignorePatterns: config.ignorePatterns.map(anchor),
        jsPlugins: [join(root, 'libs/oxlint/src/tau-lint.js')],
        categories: { correctness: 'off' },
        plugins: [],
        rules: Object.fromEntries(rules.map((rule) => [ruleKey(rule), 'error'])),
      }),
    );
    const result = spawnSync(
      join(root, 'node_modules/.bin/oxlint'),
      ['-c', configPath, '-f', 'json', 'apps', 'libs', 'packages'],
      {
        cwd: root,
        encoding: 'utf8',
        maxBuffer: 256 * 1024 * 1024,
        env: { ...process.env, [reportSwitch]: 'report' },
      },
    );
    if (result.error !== undefined) {
      throw result.error;
    }
    const { diagnostics } = JSON.parse(result.stdout) as { readonly diagnostics: readonly Diagnostic[] };
    const reports = diagnostics.filter(({ code }) => rules.some((rule) => code === `tau-lint(${rule})`));
    return {
      findings: reports.filter(({ message }) => !exemptReport.test(message)),
      exemptions: reports.flatMap(({ message }) => exemptReport.exec(message)?.[1] ?? []),
    };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
};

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
/** The projects whose bare disables count: the ones the rules hold. */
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

/**
 * Every disable of a branded-id or project-id rule, and every bare disable where the rules hold,
 * counted per file.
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
});

/** The ts blocks of TypeScript policy § 14, each with whether the policy labels it INCORRECT. */
const policyExamples = (): Array<{ readonly code: string; readonly isIncorrect: boolean }> => {
  const policy = readFileSync(join(root, 'docs/policy/typescript-policy.md'), 'utf8');
  const start = policy.indexOf('### 14. Branded Ids');
  const section = policy.slice(start, policy.indexOf('\n## ', start));
  return [...section.matchAll(/(INCORRECT:\n\n)?```typescript\n([\s\S]*?)```/gu)].map(([, label, code = '']) => ({
    code: `import { z } from 'zod';\n${code}`,
    isIncorrect: label !== undefined,
  }));
};

describe('the examples of TypeScript policy § 14', () => {
  it('should pass the rules, except each line labelled INCORRECT, which fails them', { timeout: 60_000 }, () => {
    const examples = policyExamples();
    expect(examples.map(({ isIncorrect }) => isIncorrect)).toEqual([false, true]);
    const directory = mkdtempSync(join(tmpdir(), 'branded-id-policy-'));
    try {
      // The rules read a file by its path from the nearest `nx.json`.
      const sources = join(directory, 'packages/example/src');
      mkdirSync(sources, { recursive: true });
      writeFileSync(join(directory, 'nx.json'), '{}');
      writeFileSync(
        join(directory, '.oxlintrc.json'),
        JSON.stringify({
          jsPlugins: [join(root, 'libs/oxlint/src/tau-lint.js')],
          categories: { correctness: 'off' },
          plugins: [],
          rules: Object.fromEntries(rules.map((rule) => [ruleKey(rule), 'error'])),
        }),
      );
      for (const [index, { code }] of examples.entries()) {
        writeFileSync(join(sources, `example-${String(index)}-id.ts`), code);
      }
      const result = spawnSync(
        join(root, 'node_modules/.bin/oxlint'),
        ['-c', join(directory, '.oxlintrc.json'), '-f', 'json', 'packages'],
        { cwd: directory, encoding: 'utf8' },
      );
      const { diagnostics } = JSON.parse(result.stdout) as {
        readonly diagnostics: ReadonlyArray<
          Diagnostic & { readonly labels: ReadonlyArray<{ readonly span: { readonly line: number } }> }
        >;
      };
      for (const [index, { code, isIncorrect }] of examples.entries()) {
        const reported = diagnostics
          .filter(({ filename }) => filename.endsWith(`example-${String(index)}-id.ts`))
          .map(({ labels, message }) => ({ line: labels[0]?.span.line, message }));
        // Every line but the import and the final newline.
        const lines = isIncorrect
          ? code.split('\n').flatMap((_text, at, all) => (at > 0 && at < all.length - 1 ? [at + 1] : []))
          : [];
        expect(
          [...new Set(reported.map(({ line }) => line))].sort((a, b) => (a ?? 0) - (b ?? 0)),
          JSON.stringify(reported),
        ).toEqual(lines);
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});

describe('branded ids (TypeScript policy § 14)', () => {
  /** Nx project roots and one lint of the workspace, read once: both outlast a test's default timeout. */
  let roots: readonly string[] = [];
  let lint: ReturnType<typeof lintIds> = { findings: [], exemptions: [] };
  beforeAll(async () => {
    const { projects } = await workspace({ fresh: true });
    roots = projects.map((project) => project.root);
    lint = lintIds();
  }, 300_000);

  it('should list each name that is not an id with its class and reason, by path and never by project', () => {
    expect(exemptionProblems(idExemptions, roots)).toEqual([]);
  });

  it('should hold no exemption that covers no site', () => {
    // Read in review, so an entry that grows with the code it covers is seen: each part, and how many sites it covers.
    const counts = new Map<string, number>();
    for (const key of lint.exemptions) {
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    console.info(
      `${String(lint.exemptions.length)} exempt sites\n${[...counts].map(([key, count]) => `  ${String(count)} ${key}`).join('\n')}`,
    );
    expect(staleExemptions(idExemptions, lint.exemptions)).toEqual([]);
  });

  it('should hold the three rules at error everywhere, with no option and no override', () => {
    for (const rule of rules) {
      // An option could exempt a name out of sight of the table.
      expect(config.rules[ruleKey(rule)], rule).toBe('error');
    }
    const overriding = config.overrides
      .filter((override) => rules.some((rule) => override.rules?.[ruleKey(rule)] !== undefined))
      .map(({ files }) => files.join(', '));
    expect(overriding, 'type the id with its kind, or list the name in branded-id-exemptions.js').toEqual([]);
  });

  it('should hold no id that is not a kind', () => {
    expect(lint.findings.map(({ code, filename, message }) => `${filename}: ${code ?? ''}: ${message}`)).toEqual([]);
  });

  it('should list every disable of a branded-id or project-id rule, so a new one shows in review', () => {
    const listed = JSON.parse(readFileSync(disablesPath, 'utf8')) as Record<string, number>;
    expect(
      countDisables(),
      'parse the id instead of disabling the rule, or list the disable in branded-id-disables.json',
    ).toEqual(listed);
  });
});
