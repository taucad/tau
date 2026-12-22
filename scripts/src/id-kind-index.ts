/*
 * The index of id kinds that the branded-id lint rules read (TypeScript policy § 14), so a report names a kind that
 * exists, where to import it from and what it is. `check-id-kinds.ts` writes it and refuses a stale one.
 */
import { posix } from 'node:path';
import ts from 'typescript';

/** The generated index of kinds the branded-id lint rules read. */
export const kindIndexPath = 'libs/oxlint/src/id-kinds.gen.js';

/** One kind, as the lint rules' messages name it. */
export type IndexedKind = {
  readonly file: string;
  readonly project: string;
  readonly import?: string;
  readonly schema?: string;
  /** Where its schema is exported when that is not `import`, or `false` when its package does not export it. */
  readonly schemaImport?: string | false;
  readonly summary?: string;
  readonly of?: readonly string[];
};

/** The first sentence of a declaration's doc comment, as plain text. */
const summaryOf = (node: ts.Node): string | undefined => {
  const comment = ts
    .getJSDocCommentsAndTags(node)
    .filter((entry) => ts.isJSDoc(entry))
    .map((entry) => ts.getTextOfJSDocComment(entry.comment))
    .at(-1);
  const text = comment
    ?.replaceAll(/\{@link\s+([^}|\s]+)[^}]*\}/gu, '`$1`')
    .replaceAll(/\s+/gu, ' ')
    .trim();
  if (text === undefined || text === '') {
    return undefined;
  }
  const sentence = /^.*?\.(?=\s|$)/u.exec(text)?.[0] ?? text;
  return sentence.endsWith('.') ? sentence : `${sentence}.`;
};

/** The names a union or alias type refers to, or `undefined` when it holds anything but plain type names. */
const referencedNames = (type: ts.TypeNode): readonly string[] | undefined => {
  const members = ts.isUnionTypeNode(type) ? [...type.types] : [type];
  const names = members.flatMap((member) =>
    ts.isTypeReferenceNode(member) && ts.isIdentifier(member.typeName) && member.typeArguments === undefined
      ? [member.typeName.text]
      : [],
  );
  return names.length === members.length ? names : undefined;
};

/** The modules of the workspace, read as the index needs them. */
export type SourceReader = (path: string) => string | undefined;

/** The files a specifier of `importer` may mean, inside its own package: `#x.js` or `./x.js`. */
const candidatesFor = (packageRoot: string, importer: string, specifier: string): readonly string[] => {
  const base = specifier.startsWith('#')
    ? `${packageRoot}/src/${specifier.slice(1)}`
    : specifier.startsWith('.')
      ? posix.join(posix.dirname(importer), specifier)
      : undefined;
  return base === undefined ? [] : [base.replace(/\.js$/u, '.ts'), base.replace(/\.js$/u, '.tsx')];
};

/** How many re-exports lead from `entry` to the declaration of `name` in `target`, or `undefined` when none do. */
const exportDistance = (input: {
  readonly read: SourceReader;
  readonly packageRoot: string;
  readonly entry: string;
  readonly target: string;
  readonly name: string;
}): number | undefined => {
  const seen = new Set<string>();
  let frontier = [input.entry];
  for (let distance = 0; frontier.length > 0; distance += 1) {
    if (frontier.includes(input.target)) {
      return distance;
    }
    const next: string[] = [];
    for (const file of frontier) {
      seen.add(file);
      const text = input.read(file) ?? '';
      for (const match of text.matchAll(/export\s+(?:type\s+)?(\*|\{[^}]*\})\s+from\s+'([^']+)'/gu)) {
        const [, names = '', specifier = ''] = match;
        if (names === '*' || new RegExp(`\\b${input.name}\\b`, 'u').test(names)) {
          next.push(
            ...candidatesFor(input.packageRoot, file, specifier).filter(
              (path) => !seen.has(path) && input.read(path) !== undefined,
            ),
          );
        }
      }
    }
    frontier = next;
  }
  return undefined;
};

/** The specifier a package exports `name` under: the nearest its declaration, a subpath before the root, the shortest. */
const importOf = (input: {
  readonly read: SourceReader;
  readonly packageRoot: string;
  readonly target: string;
  readonly name: string;
}): string | undefined => {
  const { read, packageRoot, target, name } = input;
  const manifest = JSON.parse(read(`${packageRoot}/package.json`) ?? '{}') as {
    readonly name?: string;
    readonly exports?: Readonly<Record<string, unknown>>;
  };
  const found = Object.entries(manifest.exports ?? {}).flatMap(([subpath, entry]) => {
    if (typeof entry !== 'string' || !/\.tsx?$/u.test(entry)) {
      return [];
    }
    const file = posix.join(packageRoot, entry);
    const distance = exportDistance({ read, packageRoot, entry: file, target, name });
    return distance === undefined
      ? []
      : [{ specifier: posix.join(manifest.name ?? '', subpath), distance, isRoot: subpath === '.' }];
  });
  return found.toSorted(
    (a, b) => a.distance - b.distance || Number(a.isRoot) - Number(b.isRoot) || a.specifier.length - b.specifier.length,
  )[0]?.specifier;
};

/** The root of the package that holds `file`: the nearest directory above it with a `package.json`. */
const packageRootOf = (read: SourceReader, file: string): string => {
  let directory = posix.dirname(file);
  while (directory !== '.' && read(`${directory}/package.json`) === undefined) {
    directory = posix.dirname(directory);
  }
  return directory;
};

/**
 * The kind index: every brand, and every exported name for one kind or a union of kinds (`StoredRunId`), with where to
 * import it from and what it names.
 *
 * @param paths - The scanned files.
 * @param read - Reads a file by its workspace-relative path.
 * @returns The kinds by name.
 */
export const indexKinds = (paths: readonly string[], read: SourceReader): ReadonlyMap<string, IndexedKind> => {
  const kinds = new Map<string, IndexedKind>();
  const add = (file: string, declaration: ts.TypeAliasDeclaration, of?: readonly string[]): void => {
    const name = declaration.name.text;
    const source = declaration.getSourceFile();
    const conventional = `${name.charAt(0).toLowerCase()}${name.slice(1)}Schema`;
    const schemas = source.statements
      .filter((statement) => ts.isVariableStatement(statement))
      .flatMap((statement) => [...statement.declarationList.declarations])
      .filter(
        ({ name: id, type }) =>
          id.getText() === conventional ||
          new RegExp(`^(?:IdSchema|z\\.ZodType)<${name}[,>]`, 'u').test(type?.getText() ?? ''),
      )
      .map(({ name: id }) => id.getText());
    const project = packageRootOf(read, file);
    const specifier = importOf({ read, packageRoot: project, target: file, name });
    const schema = schemas.includes(conventional) ? conventional : schemas[0];
    // A module's text names an exported schema as `export const x` or in an `export { x }`; a private one it does not.
    const isSchemaExported =
      schema !== undefined &&
      new RegExp(`export\\s+(?:const\\s+${schema}\\b|\\{[^}]*\\b${schema}\\b)`, 'u').test(source.text);
    const schemaSpecifier = isSchemaExported
      ? importOf({ read, packageRoot: project, target: file, name: schema })
      : undefined;
    const summary = summaryOf(declaration);
    kinds.set(name, {
      file,
      project,
      ...(specifier === undefined ? {} : { import: specifier }),
      ...(schema === undefined ? {} : { schema }),
      ...(schema === undefined || schemaSpecifier === specifier ? {} : { schemaImport: schemaSpecifier ?? false }),
      ...(summary === undefined ? {} : { summary }),
      ...(of === undefined ? {} : { of }),
    });
  };
  const aliasesIn = (file: string, text: string): readonly ts.TypeAliasDeclaration[] =>
    ts
      .createSourceFile(file, text, ts.ScriptTarget.Latest, true)
      .statements.filter((statement) => ts.isTypeAliasDeclaration(statement));

  for (const file of paths) {
    const text = read(file) ?? '';
    for (const alias of text.includes('Id<') ? aliasesIn(file, text) : []) {
      const { type } = alias;
      const [brand] =
        ts.isTypeReferenceNode(type) && type.typeName.getText() === 'Id' ? (type.typeArguments ?? []) : [];
      if (brand !== undefined && ts.isLiteralTypeNode(brand)) {
        add(file, alias);
      }
    }
  }

  // Names for kinds, until a pass finds none: one may name another.
  for (let previous = -1; previous !== kinds.size; ) {
    previous = kinds.size;
    const named = new RegExp(`export type \\w+ =\\s*(?:\\|\\s*)?(?:${[...kinds.keys()].join('|')})\\b`, 'u');
    for (const file of paths) {
      const text = read(file) ?? '';
      for (const alias of kinds.size > 0 && named.test(text) ? aliasesIn(file, text) : []) {
        const names = referencedNames(alias.type);
        if (names?.every((name) => kinds.has(name)) === true && !kinds.has(alias.name.text)) {
          add(file, alias, names);
        }
      }
    }
  }
  return kinds;
};

/**
 * The index as its module holds it: one line a kind, so two branches that add kinds rarely touch the same line.
 *
 * @param kinds - The kinds by name.
 * @returns The module's text.
 */
export const renderIndex = (kinds: ReadonlyMap<string, IndexedKind>): string =>
  [
    '// Generated by `node scripts/src/check-id-kinds.ts --write`. Do not edit; after a merge, run it again.',
    '',
    "/** Every id kind, for the branded-id rules' messages (`utils/id-kinds.utils.js`). */",
    'export const idKinds = {',
    ...[...kinds].toSorted(([a], [b]) => (a < b ? -1 : 1)).map(([name, kind]) => `  ${name}: ${JSON.stringify(kind)},`),
    '};',
    '',
  ].join('\n');
