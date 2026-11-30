/**
 * Check the workspace's id kinds (TypeScript policy § 14): every brand name is declared once, and no two kinds share a
 * prefix of Tau's prefix table.
 *
 * A lint rule sees one file at a time, so these two workspace-wide facts are checked here. A brand name is the literal
 * of an `Id<'Name'>` type alias; a kind's prefix is the `idPrefix` entry each of its `idSchema(prefixedIdFormat({ prefix
 * }))` schemas names, exported or not (one kind may have several schemas; two kinds may not share a prefix). Only Tau's own table is considered: an id another system mints (Stripe's `acct_`) is a
 * kind with `opaqueIdFormat`, kept apart by its brand, and its prefix never constrains the table (operator ruling
 * OQ-B5, 2026-11-30). Tests, fixtures and generated code are not scanned. See docs/research/branded-ids-blueprint.md.
 *
 * Usage: pnpm nx run scripts:check-id-kinds
 * Exit codes: 0 every kind is unique; 1 a brand is declared twice, a prefix is shared, or the table cannot be read.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';

/** Where Tau's prefix table is declared. */
export const prefixTablePath = 'libs/ids/src/id-prefix.ts';

/** A declaration found in one file. */
export type Site = { readonly file: string; readonly line: number };

/** The id kinds one file declares. */
export type FileKinds = {
  /** Brand names of `Id<'Name'>` aliases, with their sites. */
  readonly brands: ReadonlyArray<{ readonly name: string } & Site>;
  /** Prefixed kind schemas, exported or not: the kind and the prefix entry (`idPrefix.<key>`) or literal it names. */
  readonly prefixedKinds: ReadonlyArray<{ readonly kind: string; readonly prefix: PrefixReference } & Site>;
};

/** A prefix as a kind schema names it: an `idPrefix` entry, or a literal prefix. */
export type PrefixReference = { readonly entry: string } | { readonly literal: string };

/** Sources the check reads: TypeScript under `apps/`, `libs/` and `packages/`, minus tests, fixtures and generated code. */
const scannedSource = /^(?:apps|libs|packages)\/.+\.(?:ts|tsx|mts|cts)$/u;
const unscannedSource =
  /\.d\.[cm]?ts$|\.(?:test|spec|test-d|bench|stories)\.[cm]?tsx?$|(?:^|\/)(?:testing|scripts|generated|fixtures)\/|(?:^|\/)[^/]+-e2e\/|\.gen\.ts$/u;

/**
 * Whether the check reads `path`.
 *
 * @param path - A workspace-relative path.
 * @returns `true` for a scanned source.
 */
export const isScanned = (path: string): boolean => scannedSource.test(path) && !unscannedSource.test(path);

const lineOf = (source: ts.SourceFile, node: ts.Node): number =>
  source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;

/** The prefix a `prefixedIdFormat({ prefix })` call names, if `call` is one. */
const prefixOf = (call: ts.Expression): PrefixReference | undefined => {
  if (!ts.isCallExpression(call) || !ts.isIdentifier(call.expression) || call.expression.text !== 'prefixedIdFormat') {
    return undefined;
  }
  const [input] = call.arguments;
  if (input === undefined || !ts.isObjectLiteralExpression(input)) {
    return undefined;
  }
  for (const property of input.properties) {
    if (ts.isPropertyAssignment(property) && ts.isIdentifier(property.name) && property.name.text === 'prefix') {
      const { initializer } = property;
      if (ts.isPropertyAccessExpression(initializer) && ts.isIdentifier(initializer.expression)) {
        return initializer.expression.text === 'idPrefix' ? { entry: initializer.name.text } : undefined;
      }
      return ts.isStringLiteral(initializer) ? { literal: initializer.text } : undefined;
    }
  }
  return undefined;
};

/**
 * The id kinds a source file declares.
 *
 * @param file - The workspace-relative path, for reporting.
 * @param text - The file's text.
 * @returns Its `Id<'Name'>` brands (plain or qualified) and its prefixed kind schemas, exported or not, with a format
 *   written in place or kept in a same-file const.
 */
export const kindsOf = (file: string, text: string): FileKinds => {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const brands: Array<FileKinds['brands'][number]> = [];
  const prefixedKinds: Array<FileKinds['prefixedKinds'][number]> = [];
  const isIdName = (name: ts.EntityName): boolean =>
    ts.isIdentifier(name) ? name.text === 'Id' : name.right.text === 'Id';
  const visit = (node: ts.Node): void => {
    if (ts.isTypeAliasDeclaration(node) && ts.isTypeReferenceNode(node.type) && isIdName(node.type.typeName)) {
      const [brand] = node.type.typeArguments ?? [];
      if (brand !== undefined && ts.isLiteralTypeNode(brand) && ts.isStringLiteral(brand.literal)) {
        brands.push({ name: brand.literal.text, file, line: lineOf(source, node) });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);

  const variables = source.statements
    .filter((statement) => ts.isVariableStatement(statement))
    .flatMap((statement) => [...statement.declarationList.declarations]);
  // Formats kept in a same-file const: `const projectFormat = prefixedIdFormat({ … })`.
  const formats = new Map<string, PrefixReference>();
  for (const { name, initializer } of variables) {
    const prefix = initializer === undefined ? undefined : prefixOf(initializer);
    if (ts.isIdentifier(name) && prefix !== undefined) {
      formats.set(name.text, prefix);
    }
  }
  // Every kind schema, exported or not: a private schema still gives its kind a prefix.
  for (const declaration of variables) {
    const { initializer, type } = declaration;
    if (
      initializer === undefined ||
      !ts.isCallExpression(initializer) ||
      !ts.isIdentifier(initializer.expression) ||
      initializer.expression.text !== 'idSchema' ||
      type === undefined ||
      !ts.isTypeReferenceNode(type)
    ) {
      continue;
    }
    const [kind] = type.typeArguments ?? [];
    const [format] = initializer.arguments;
    const prefix =
      format === undefined ? undefined : ts.isIdentifier(format) ? formats.get(format.text) : prefixOf(format);
    if (kind !== undefined && ts.isTypeReferenceNode(kind) && prefix !== undefined) {
      prefixedKinds.push({ kind: kind.typeName.getText(source), prefix, file, line: lineOf(source, declaration) });
    }
  }
  return { brands, prefixedKinds };
};

/**
 * Tau's prefix table, read from its declaration.
 *
 * @param text - The text of `libs/ids/src/id-prefix.ts`.
 * @returns Each entry's key and prefix.
 */
export const readPrefixTable = (text: string): ReadonlyMap<string, string> => {
  const source = ts.createSourceFile(prefixTablePath, text, ts.ScriptTarget.Latest, true);
  for (const statement of source.statements) {
    if (!ts.isVariableStatement(statement)) {
      continue;
    }
    for (const declaration of statement.declarationList.declarations) {
      if (!ts.isIdentifier(declaration.name) || declaration.name.text !== 'idPrefix') {
        continue;
      }
      let { initializer } = declaration;
      while (initializer !== undefined && (ts.isSatisfiesExpression(initializer) || ts.isAsExpression(initializer))) {
        initializer = initializer.expression;
      }
      if (initializer === undefined || !ts.isObjectLiteralExpression(initializer)) {
        break;
      }
      return new Map(
        initializer.properties.flatMap((property) =>
          ts.isPropertyAssignment(property) &&
          ts.isIdentifier(property.name) &&
          ts.isStringLiteral(property.initializer)
            ? [[property.name.text, property.initializer.text] as const]
            : [],
        ),
      );
    }
  }
  throw new Error(`${prefixTablePath}: no \`idPrefix\` object literal`);
};

const site = ({ file, line }: Site): string => `${file}:${String(line)}`;

/**
 * Every way the workspace's kinds fail to be unique.
 *
 * @param table - Tau's prefix table.
 * @param files - The kinds each scanned file declares.
 * @returns One line per problem, sorted; empty when every kind is unique.
 */
export const findProblems = (table: ReadonlyMap<string, string>, files: readonly FileKinds[]): string[] => {
  const problems: string[] = [];

  const entriesByPrefix = new Map<string, string[]>();
  for (const [entry, prefix] of table) {
    entriesByPrefix.set(prefix, [...(entriesByPrefix.get(prefix) ?? []), entry]);
  }
  for (const [prefix, entries] of entriesByPrefix) {
    if (entries.length > 1) {
      problems.push(`prefix \`${prefix}\` is shared by table entries ${entries.join(', ')} (${prefixTablePath})`);
    }
  }

  const brandSites = new Map<string, Site[]>();
  for (const { name, file, line } of files.flatMap(({ brands }) => brands)) {
    brandSites.set(name, [...(brandSites.get(name) ?? []), { file, line }]);
  }
  for (const [name, sites] of brandSites) {
    if (sites.length > 1) {
      problems.push(
        `brand \`${name}\` is declared ${String(sites.length)} times: ${sites.map((entry) => site(entry)).join(', ')}`,
      );
    }
  }

  const kindsByPrefix = new Map<string, Array<{ readonly kind: string } & Site>>();
  for (const { kind, prefix, file, line } of files.flatMap(({ prefixedKinds }) => prefixedKinds)) {
    const value = 'entry' in prefix ? table.get(prefix.entry) : prefix.literal;
    if (value === undefined) {
      const entry = 'entry' in prefix ? prefix.entry : '';
      problems.push(
        `kind \`${kind}\` names \`idPrefix.${entry}\`, which the table does not hold (${site({ file, line })})`,
      );
      continue;
    }
    kindsByPrefix.set(value, [...(kindsByPrefix.get(value) ?? []), { kind, file, line }]);
  }
  for (const [prefix, kinds] of kindsByPrefix) {
    const names = [...new Set(kinds.map(({ kind }) => kind))];
    if (names.length > 1) {
      problems.push(
        `prefix \`${prefix}\` is shared by kinds ${kinds.map(({ kind, ...rest }) => `${kind} (${site(rest)})`).join(', ')}`,
      );
    }
  }

  return problems.toSorted();
};

/**
 * The workspace-relative paths of tracked and untracked, not ignored, files.
 *
 * @param workspaceRoot - The absolute workspace root.
 * @returns Workspace-relative paths.
 */
const workspaceFiles = (workspaceRoot: string): string[] =>
  execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
    cwd: workspaceRoot,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  })
    .split('\0')
    .filter((path) => path !== '');

/**
 * Check the workspace at `workspaceRoot`.
 *
 * @param workspaceRoot - The absolute workspace root.
 * @returns The problems, and how many brands and prefixed kinds were read.
 */
export const checkIdKinds = (
  workspaceRoot: string,
): { readonly problems: string[]; readonly brands: number; readonly prefixedKinds: number } => {
  const table = readPrefixTable(readFileSync(join(workspaceRoot, prefixTablePath), 'utf8'));
  const files = [...new Set(workspaceFiles(workspaceRoot))]
    .filter((path) => isScanned(path))
    .flatMap((path) => {
      let text: string;
      try {
        text = readFileSync(join(workspaceRoot, path), 'utf8');
      } catch {
        // A path git still lists but the working tree deleted.
        return [];
      }
      return text.includes('Id<') || text.includes('idSchema(') ? [kindsOf(path, text)] : [];
    });
  return {
    problems: findProblems(table, files),
    brands: files.reduce((count, { brands }) => count + brands.length, 0),
    prefixedKinds: files.reduce((count, { prefixedKinds }) => count + prefixedKinds.length, 0),
  };
};

const main = (): void => {
  const { problems, brands, prefixedKinds } = checkIdKinds(resolve(import.meta.dirname, '../..'));
  if (problems.length > 0) {
    throw new Error(
      `Id kinds are not unique (TypeScript policy § 14):\n${problems.map((line) => `  - ${line}`).join('\n')}`,
    );
  }
  console.log(`✓ ${String(brands)} id brands declared once; ${String(prefixedKinds)} prefixed kinds, one per prefix`);
};

const entryPath = process.argv[1];
if (entryPath && import.meta.url === pathToFileURL(resolve(entryPath)).href) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
}
