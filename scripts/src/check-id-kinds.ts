/**
 * Check the workspace's id kinds (TypeScript policy § 14): every brand name is declared once, no two kinds share a
 * prefix of Tau's prefix table, each kind is minted in one place, a kind is declared in a kind module, and the index the
 * lint rules read (`libs/oxlint/src/id-kinds.gen.js`) is fresh.
 *
 * A lint rule sees one file at a time, so these workspace-wide facts are checked here. A brand name is the literal
 * of an `Id<'Name'>` type alias; a kind's prefix is the `idPrefix` entry each of its `idSchema(prefixedIdFormat({ prefix
 * }))` schemas names, exported or not (one kind may have several schemas; two kinds may not share a prefix). Only Tau's own table is considered: an id another system mints (Stripe's `acct_`) is a
 * kind with `opaqueIdFormat`, kept apart by its brand, and its prefix never constrains the table (operator ruling
 * OQ-B5, 2026-11-30). Tests, fixtures and generated code are not scanned. See docs/research/branded-ids-blueprint.md.
 *
 * A mint is a call of `generatePrefixedId`, whether it names its prefix by entry, by literal or by a const of its file.
 * The one a kind owns is the call in a function declared to return that kind (`generateProjectId = (): ProjectId`);
 * another call with that kind's prefix mints an id its owner never parsed. A prefix no kind claims is not checked.
 *
 * Usage: pnpm nx run scripts:check-id-kinds
 *        node scripts/src/check-id-kinds.ts --write   # rewrite the kind index after adding, moving or removing a kind
 * Exit codes: 0 every check holds; 1 one does not, or the table cannot be read.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import { isKindModuleName } from '@taucad/oxlint/id-kind-module';
import { idScope } from '@taucad/oxlint/id-scope';
import ts from 'typescript';
import { indexKinds, kindIndexPath, renderIndex } from '#id-kind-index.js';
import type { SourceReader } from '#id-kind-index.js';

/** Where Tau's prefix table is declared. */
export const prefixTablePath = 'libs/ids/src/id-prefix.ts';

/**
 * Files that declare a kind among other code, from before kinds had modules of their own. The list only shrinks: move
 * the kind to a kind module and delete its line. Never add one.
 */
export const kindModuleStrays: readonly string[] = [
  'apps/libs/project-library/src/types/pending-project-operation.types.ts',
  'apps/ui/app/workers/agent-host.contract.ts',
  'libs/chat/src/schemas/chat-turn-request.schema.ts',
  'libs/chat/src/schemas/tools/parameter.tool.schema.ts',
  'packages/electrical/src/types.ts',
  'packages/filesystem/src/backend/node/entry-identity.ts',
  'packages/revisions/src/chat-name.ts',
  'packages/revisions/src/native-git-adapter.ts',
  'packages/revisions/src/revision-authority.ts',
  'packages/runtime/src/types/runtime-wire-common.schemas.ts',
  'packages/viewer/src/graphics/metadata/issue-marker.ts',
];

/**
 * Files that mint with a prefix only known when they run. Better Auth asks one function for the id of any of its
 * tables' rows, by the table's name.
 */
const dynamicPrefixFiles = new Set(['apps/libs/api-auth/src/config/better-auth.config.ts']);

/** A declaration found in one file. */
export type Site = { readonly file: string; readonly line: number };

/** The id kinds one file declares. */
export type FileKinds = {
  /** Brand names of `Id<'Name'>` aliases, with their sites. */
  readonly brands: ReadonlyArray<{ readonly name: string } & Site>;
  /** Prefixed kind schemas, exported or not: the kind and the prefix entry (`idPrefix.<key>`) or literal it names. */
  readonly prefixedKinds: ReadonlyArray<{ readonly kind: string; readonly prefix: PrefixReference } & Site>;
  /** Calls of `generatePrefixedId`, with the function each is in when that function is declared to return a type. */
  readonly mints: ReadonlyArray<
    {
      /** The prefix, or `undefined` for one only known when it runs. */
      readonly prefix: PrefixReference | undefined;
      /** The return type of the function around the call, by name. */
      readonly returns: string | undefined;
      /** That function's name. */
      readonly mint: string | undefined;
    } & Site
  >;
};

/** A prefix as a kind schema names it: an `idPrefix` entry, or a literal prefix. */
export type PrefixReference = { readonly entry: string } | { readonly literal: string };

/** Sources the check reads: TypeScript under `apps/`, `libs/` and `packages/`, minus tests, fixtures and generated code. */
const scannedSource = /^(?:apps|libs|packages)\/.+\.(?:ts|tsx|mts|cts)$/u;

/**
 * Whether the check reads `path`: the files the branded-id lint rules hold in full, but none under `fixtures/`, whose
 * kinds are another kind's stand-ins.
 *
 * @param path - A workspace-relative path.
 * @returns `true` for a scanned source.
 */
export const isScanned = (path: string): boolean =>
  scannedSource.test(path) && !path.includes('/fixtures/') && idScope(path) === 'source';

const lineOf = (source: ts.SourceFile, node: ts.Node): number =>
  source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;

/** Each string a file's top-level `const` holds, by name: `const logPrefix = 'log'`. */
const stringConstsOf = (source: ts.SourceFile): ReadonlyMap<string, string> =>
  new Map(
    source.statements
      .filter((statement) => ts.isVariableStatement(statement))
      .flatMap((statement) => [...statement.declarationList.declarations])
      .flatMap(({ name, initializer }) =>
        ts.isIdentifier(name) && initializer !== undefined && ts.isStringLiteral(initializer)
          ? [[name.text, initializer.text] as const]
          : [],
      ),
  );

/** A prefix as an expression names it: `idPrefix.<entry>`, a literal, or a const of the file that holds one. */
const referenceOf = (
  expression: ts.Expression | undefined,
  consts: ReadonlyMap<string, string>,
): PrefixReference | undefined => {
  if (expression === undefined) {
    return undefined;
  }
  if (ts.isPropertyAccessExpression(expression) && ts.isIdentifier(expression.expression)) {
    return expression.expression.text === 'idPrefix' ? { entry: expression.name.text } : undefined;
  }
  const literal = ts.isIdentifier(expression)
    ? consts.get(expression.text)
    : ts.isStringLiteral(expression)
      ? expression.text
      : undefined;
  return literal === undefined ? undefined : { literal };
};

/** The prefix a `prefixedIdFormat({ prefix })` call names, if `format` is one, narrowed (`.refine(…)`) or not. */
const prefixOf = (format: ts.Expression, consts: ReadonlyMap<string, string>): PrefixReference | undefined => {
  let call = format;
  while (ts.isCallExpression(call) && ts.isPropertyAccessExpression(call.expression)) {
    call = call.expression.expression;
  }
  if (!ts.isCallExpression(call) || !ts.isIdentifier(call.expression) || call.expression.text !== 'prefixedIdFormat') {
    return undefined;
  }
  const [input] = call.arguments;
  if (input === undefined || !ts.isObjectLiteralExpression(input)) {
    return undefined;
  }
  for (const property of input.properties) {
    if (ts.isPropertyAssignment(property) && ts.isIdentifier(property.name) && property.name.text === 'prefix') {
      return referenceOf(property.initializer, consts);
    }
  }
  return undefined;
};

/** The nearest function around `node`, with the name it is declared or assigned under. */
const functionAround = (node: ts.Node): { readonly returns?: string; readonly mint?: string } => {
  for (let { parent } = node; !ts.isSourceFile(parent); { parent } = parent) {
    if (ts.isArrowFunction(parent) || ts.isFunctionDeclaration(parent) || ts.isFunctionExpression(parent)) {
      const named = ts.isVariableDeclaration(parent.parent) ? parent.parent.name : parent.name;
      return {
        ...(parent.type !== undefined && ts.isTypeReferenceNode(parent.type)
          ? { returns: parent.type.typeName.getText() }
          : {}),
        ...(named !== undefined && ts.isIdentifier(named) ? { mint: named.text } : {}),
      };
    }
  }
  return {};
};

/**
 * The id kinds a source file declares.
 *
 * @param file - The workspace-relative path, for reporting.
 * @param text - The file's text.
 * @returns Its `Id<'Name'>` brands (plain or qualified) and its prefixed kind schemas, exported or not, with a format
 *   written in place or kept in a same-file const, and its mints.
 */
export const kindsOf = (file: string, text: string): FileKinds => {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const brands: Array<FileKinds['brands'][number]> = [];
  const prefixedKinds: Array<FileKinds['prefixedKinds'][number]> = [];
  const mints: Array<FileKinds['mints'][number]> = [];
  const consts = stringConstsOf(source);
  const isIdName = (name: ts.EntityName): boolean =>
    ts.isIdentifier(name) ? name.text === 'Id' : name.right.text === 'Id';
  const visit = (node: ts.Node): void => {
    if (ts.isTypeAliasDeclaration(node) && ts.isTypeReferenceNode(node.type) && isIdName(node.type.typeName)) {
      const [brand] = node.type.typeArguments ?? [];
      if (brand !== undefined && ts.isLiteralTypeNode(brand) && ts.isStringLiteral(brand.literal)) {
        brands.push({ name: brand.literal.text, file, line: lineOf(source, node) });
      }
    }
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === 'generatePrefixedId'
    ) {
      const { returns, mint } = functionAround(node);
      mints.push({ prefix: referenceOf(node.arguments[0], consts), returns, mint, file, line: lineOf(source, node) });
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
    const prefix = initializer === undefined ? undefined : prefixOf(initializer, consts);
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
      format === undefined ? undefined : ts.isIdentifier(format) ? formats.get(format.text) : prefixOf(format, consts);
    if (kind !== undefined && ts.isTypeReferenceNode(kind) && prefix !== undefined) {
      prefixedKinds.push({ kind: kind.typeName.getText(source), prefix, file, line: lineOf(source, declaration) });
    }
  }
  return { brands, prefixedKinds, mints };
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

/** The prefix a reference names, or `undefined` for an entry the table does not hold. */
const valueOf = (table: ReadonlyMap<string, string>, prefix: PrefixReference): string | undefined =>
  'entry' in prefix ? table.get(prefix.entry) : prefix.literal;

/**
 * Every mint outside its kind's owner.
 *
 * @param table - Tau's prefix table.
 * @param files - The kinds each scanned file declares.
 * @returns One line per problem.
 */
const mintProblems = (table: ReadonlyMap<string, string>, files: readonly FileKinds[]): string[] => {
  const brands = new Set(files.flatMap((file) => file.brands.map(({ name }) => name)));
  const problems: string[] = [];
  const kindByPrefix = new Map<string, string>();
  const prefixedKinds = new Set<string>();
  for (const { kind, prefix } of files.flatMap(({ prefixedKinds }) => prefixedKinds)) {
    const value = valueOf(table, prefix);
    if (value !== undefined) {
      kindByPrefix.set(value, kind);
      prefixedKinds.add(kind);
    }
  }
  const owners = new Map<string, Array<FileKinds['mints'][number]>>();
  const strays: Array<{ readonly value: string; readonly call: FileKinds['mints'][number] }> = [];
  for (const call of files.flatMap(({ mints }) => mints)) {
    const value = call.prefix === undefined ? undefined : valueOf(table, call.prefix);
    if (value === undefined) {
      if (!dynamicPrefixFiles.has(call.file)) {
        problems.push(
          `${site(call)} mints with a prefix this check cannot read; name it as \`idPrefix.<entry>\` or a literal`,
        );
      }
    } else if (
      call.returns !== undefined &&
      brands.has(call.returns) &&
      (kindByPrefix.get(value) ?? (prefixedKinds.has(call.returns) ? undefined : call.returns)) === call.returns
    ) {
      // A kind whose format is not the prefix's (a chat id is opaque) still claims it by minting with it. A call with
      // another kind's prefix, or one the returned kind's own format refuses, is not that kind's mint.
      kindByPrefix.set(value, call.returns);
      owners.set(call.returns, [...(owners.get(call.returns) ?? []), call]);
    } else {
      strays.push({ value, call });
    }
  }
  for (const [kind, calls] of owners) {
    if (calls.length > 1) {
      problems.push(
        `kind \`${kind}\` is minted in ${String(calls.length)} places: ${calls.map((call) => site(call)).join(', ')}`,
      );
    }
  }
  for (const { value, call } of strays) {
    const kind = kindByPrefix.get(value);
    if (kind !== undefined) {
      const owner = owners.get(kind)?.[0];
      problems.push(
        owner === undefined
          ? `${site(call)} mints a \`${value}_\` id, and \`${kind}\` has no mint; declare one that returns \`${kind}\` in its kind module`
          : `${site(call)} mints a \`${value}_\` id itself; call \`${owner.mint ?? kind}\` (${owner.file})`,
      );
    }
  }
  return problems;
};

/**
 * Every kind declared outside a kind module, and every listed stray that no longer is one.
 *
 * @param files - The kinds each scanned file declares.
 * @param strays - The files allowed to, from before the rule.
 * @returns One line per problem.
 */
export const kindModuleProblems = (files: readonly FileKinds[], strays: readonly string[]): string[] => {
  const declaring = new Set(
    files.flatMap(({ brands }) => brands.map(({ file }) => file)).filter((file) => !isKindModuleName(file)),
  );
  return [
    ...[...declaring]
      .filter((file) => !strays.includes(file))
      .map(
        (file) =>
          `${file} declares an id kind; move it to a kind module of its own (\`<name>-id.ts\`, \`<name>-ids.ts\`) that holds only kinds, their schemas and mints`,
      ),
    ...strays
      .filter((file) => !declaring.has(file))
      .map((file) => `${file} declares no kind any more; delete it from \`kindModuleStrays\``),
  ];
};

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
    const value = valueOf(table, prefix);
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

  return [...problems, ...mintProblems(table, files)].toSorted();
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
 * @param strays - Files that may declare a kind outside a kind module.
 * @returns The problems, how many brands and prefixed kinds were read, and the index as it should be.
 */
export const checkIdKinds = (
  workspaceRoot: string,
  strays: readonly string[] = kindModuleStrays,
): {
  readonly problems: string[];
  readonly brands: number;
  readonly prefixedKinds: number;
  readonly index: string;
} => {
  const texts = new Map<string, string | undefined>();
  const read: SourceReader = (path) => {
    if (!texts.has(path)) {
      let text: string | undefined;
      try {
        text = readFileSync(join(workspaceRoot, path), 'utf8');
      } catch {
        // A path git still lists but the working tree deleted, or one that was never there.
      }
      texts.set(path, text);
    }
    return texts.get(path);
  };
  const table = readPrefixTable(readFileSync(join(workspaceRoot, prefixTablePath), 'utf8'));
  const paths = [...new Set(workspaceFiles(workspaceRoot))].filter((path) => isScanned(path));
  const files = paths.flatMap((path) => {
    const text = read(path) ?? '';
    return /Id<|idSchema\(|generatePrefixedId\(/u.test(text) ? [kindsOf(path, text)] : [];
  });
  return {
    problems: [...findProblems(table, files), ...kindModuleProblems(files, strays)],
    brands: files.reduce((count, { brands }) => count + brands.length, 0),
    prefixedKinds: files.reduce((count, { prefixedKinds }) => count + prefixedKinds.length, 0),
    index: renderIndex(indexKinds(paths, read)),
  };
};

const main = (): void => {
  const root = resolve(import.meta.dirname, '../..');
  const { problems, brands, prefixedKinds, index } = checkIdKinds(root);
  if (process.argv.includes('--write')) {
    writeFileSync(join(root, kindIndexPath), index);
  } else if (readFileSync(join(root, kindIndexPath), 'utf8') !== index) {
    problems.push(`${kindIndexPath} is stale; run \`node scripts/src/check-id-kinds.ts --write\``);
  }
  if (problems.length > 0) {
    throw new Error(
      `Id kinds are not in order (TypeScript policy § 14):\n${problems.map((line) => `  - ${line}`).join('\n')}`,
    );
  }
  console.log(
    `✓ ${String(brands)} id brands declared once, each minted by its owner; ${String(prefixedKinds)} prefixed kinds, one per prefix`,
  );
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
