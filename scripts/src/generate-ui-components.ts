/**
 * Generate the shared UI component catalogue, `docs/architecture/ui-components.md`.
 *
 * The catalogue answers "does a shared component already exist?" in one lookup. It is read from
 * the public `exports` of `@taucad/ui` (packages/ui) and `@taucad/ui-kit` (apps/libs/ui-kit): for
 * each component and icon entry point, its import path, exported names, the first sentence of its
 * main export's doc comment and the variants and sizes its `cva` definitions expose. An export with
 * no usable doc comment is listed as undocumented rather than described.
 *
 * `generate-ui-components.test.ts` regenerates the catalogue in memory and fails when the committed
 * file differs, so an added or removed export or a changed doc comment lands with its catalogue.
 *
 * Usage:
 *   pnpm nx run scripts:generate-ui-components            # write the catalogue
 *   node scripts/src/generate-ui-components.ts --check    # exit 1 when the file is stale
 *
 * Exit codes:
 *   0  Written, or up to date with --check
 *   1  Stale with --check, or the packages could not be read
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join, posix, resolve } from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

import ts from 'typescript';

const workspaceRoot = resolve(import.meta.dirname, '../..');

/** Workspace-relative path of the generated catalogue. */
export const cataloguePath = 'docs/architecture/ui-components.md';

/** The command that rewrites the catalogue, quoted in its header and in the sync test's failure. */
export const generateCommand = 'pnpm nx run scripts:generate-ui-components';

/** The catalogued packages, by workspace-relative root. */
const packageRoots = ['packages/ui', 'apps/libs/ui-kit'] as const;

/** Export subpath prefixes that hold components; hooks, utils, styles and generated assets are left out. */
const componentPrefixes = ['./components/', './icons/'] as const;

/** The catalogue's sections, in order, with the entry basenames each holds. */
/** A catalogue section: its title, its entry basenames in order, and an optional rule the section's entries share. */
const groups: ReadonlyArray<{ readonly title: string; readonly entries: readonly string[]; readonly note?: string }> = [
  {
    title: 'Text fields and forms',
    entries: [
      'field',
      'label',
      'input',
      'input-group',
      'password-input',
      'search-input',
      'textarea',
      'input-tags',
      'select',
      'combobox',
      'combobox-responsive',
      'combobox-search',
      'checkbox',
      'radio-group',
      'switch',
      'slider',
      'slider-input',
      'calendar',
      'date-picker',
      'date-range-picker',
      'color-picker',
      'string-color-picker',
      'dropzone',
    ],
  },
  {
    title: 'Buttons and toggles',
    entries: [
      'button',
      'control-surface',
      'button-base',
      'menu-item-button',
      'more-icon',
      'close-icon',
      'button-group',
      'copy-button',
      'toggle',
      'toggle-group',
      'segmented.variants',
      'actions',
      'nested-action.variants',
      'text-link.variants',
    ],
  },
  {
    title: 'Menus and commands',
    entries: [
      'dropdown-menu',
      'context-menu',
      'command',
      'menu.variants',
      'menu-disclosure-item',
      'row-label',
      'menu-slider-item',
      'navigation-menu',
      'breadcrumb',
    ],
  },
  {
    title: 'Overlays',
    note: 'Every overlay mounts in the one persistent overlay root (`OverlayRoot`, rendered once after the application) and writes nothing at document level: no `<style>`, no `<body>` style or child, no scroll lock. `DropdownMenu` and `ContextMenu` are non-modal by default, and they and `Select` draw a transparent backdrop that only dismisses and returns focus. Keyboard, focus and screen-reader behaviour stays that of the Radix primitive (editor layout performance R1, I4 and I6).',
    entries: [
      'overlay-root',
      'dialog',
      'alert-dialog',
      'sheet',
      'drawer',
      'popover',
      'popover.variants',
      'hover-card',
      'tooltip',
      'info-tooltip',
      'coach-mark',
    ],
  },
  {
    title: 'Layout and panes',
    note: 'A box a divider resizes is never a query container (`@container`, `container-type`): in WebKit each divider step would restyle its whole subtree. Its layout owner publishes a width tier as an attribute instead, writing it only when a breakpoint is crossed, and CSS reads it through the custom variants in `@taucad/ui/styles/tokens.css`: `data-viewer-width` (`viewer-max-sm:`, `viewer-max-md:`, `viewer-lg:`, `viewer-max-xl:`, `viewer-xl:`; `@taucad/workbench-panes/shell/viewer-width`) and `data-composer-width` (`composer-compact:`; `chatComposerWidthTier` in `@taucad/chat-ui/components/chat-input-styles`). A box no divider resizes publishes from its own ResizeObserver entry (`observeViewerWidth`). A query container is fine on a small leaf no divider resizes (editor layout performance R2, I3).',
    entries: [
      'card',
      'header-bar',
      'density-context',
      'accordion',
      'collapsible',
      'tabs',
      'tab-bar.variants',
      'responsive-tabs',
      'sidebar',
      'resizable',
      'scroll-area',
      'separator',
      'carousel',
      'view-stack',
      'pane-spacing.variants',
      'pane-search',
      'pane-virtual-list',
      'omni-scroller',
      'lazy-section',
      'viewer-layer',
      'client-only',
    ],
  },
  {
    title: 'Feedback and status',
    entries: [
      'sonner',
      'progress',
      'skeleton',
      'loader',
      'spinner',
      'wait-indicator',
      'modified-indicator',
      'panel-empty-state',
      'collection-empty-state',
      'coming-soon',
    ],
  },
  {
    title: 'Data display and text',
    entries: [
      'heading',
      'heading.variants',
      'badge',
      'format-badge',
      'avatar',
      'table',
      'data-table',
      'chart',
      'highlight-text',
      'inline-code',
      'keyboard',
      'key-shortcut',
      'image-preview',
      'plan-cards',
      'payment-method',
    ],
  },
];

/** Section for icon entry points, which are grouped by their `./icons/` subpath. */
const iconGroupTitle = 'Icons and brand marks';

/** Section for an entry no group names, so a new component is visible until it is classified. */
const unclassifiedTitle = 'Unclassified (add to a group in scripts/src/generate-ui-components.ts)';

/** One exported name of an entry point. */
type CatalogueExport = {
  readonly name: string;
  readonly kind: 'value' | 'type';
  /** First sentence of the export's doc comment, or undefined when it has none. */
  readonly summary: string | undefined;
};

/** One `cva` definition: its variant axes and default values. */
type CatalogueVariants = {
  readonly name: string;
  readonly axes: ReadonlyArray<{
    readonly axis: string;
    readonly values: readonly string[];
    readonly fallback?: string;
  }>;
};

/** One public component entry point. */
type CatalogueEntry = {
  readonly packageName: string;
  /** The import specifier, for example `@taucad/ui/components/button`. */
  readonly importPath: string;
  /** Workspace-relative source file. */
  readonly source: string;
  /** Entry basename used for grouping, for example `button` or `menu.variants`. */
  readonly basename: string;
  readonly icon: boolean;
  readonly exports: readonly CatalogueExport[];
  readonly variants: readonly CatalogueVariants[];
};

type PackageManifest = {
  readonly name: string;
  readonly exports: Record<string, unknown>;
  readonly imports?: Record<string, string>;
};

const readText = (relativePath: string): string => readFileSync(join(workspaceRoot, relativePath), 'utf8');

const parse = (relativePath: string): ts.SourceFile =>
  ts.createSourceFile(relativePath, readText(relativePath), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);

/** Keep the first sentence of a doc comment's first paragraph, on one line. */
const firstSentence = (text: string): string | undefined => {
  const paragraph = text.split(/\n\s*\n|\n\s*[*-] /)[0] ?? '';
  const flat = paragraph.replaceAll(/\s+/g, ' ').trim();
  if (flat === '') {
    return undefined;
  }
  const end = /(?<!\b(?:e\.g|i\.e|etc|vs))[!.?](?=\s+[(*A-Z[`]|$)/.exec(flat);
  const sentence = end ? flat.slice(0, end.index + 1) : flat;
  return sentence.replaceAll('|', String.raw`\|`);
};

/** The description of the doc comment nearest a declaration, without its tags. */
const summaryOf = (node: ts.Node): string | undefined => {
  const comments = ts.getJSDocCommentsAndTags(node).filter((comment): comment is ts.JSDoc => ts.isJSDoc(comment));
  const nearest = comments.at(-1);
  return nearest ? firstSentence(ts.getTextOfJSDocComment(nearest.comment) ?? '') : undefined;
};

const hasExportModifier = (node: ts.Node): boolean =>
  ts.canHaveModifiers(node) &&
  (ts.getModifiers(node) ?? []).some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword);

/** The identifier names a variable statement declares. */
const variableNames = (statement: ts.VariableStatement): string[] =>
  statement.declarationList.declarations.flatMap((declaration) =>
    ts.isIdentifier(declaration.name) ? [declaration.name.text] : [],
  );

type Declaration = { readonly node: ts.Node; readonly kind: CatalogueExport['kind'] };

/** Every top-level declaration of a file by local name. */
const declarationsOf = (file: ts.SourceFile): Map<string, Declaration> => {
  const declarations = new Map<string, Declaration>();
  for (const statement of file.statements) {
    if (ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) {
      if (statement.name) {
        declarations.set(statement.name.text, { node: statement, kind: 'value' });
      }
    } else if (ts.isTypeAliasDeclaration(statement) || ts.isInterfaceDeclaration(statement)) {
      declarations.set(statement.name.text, { node: statement, kind: 'type' });
    } else if (ts.isEnumDeclaration(statement)) {
      declarations.set(statement.name.text, { node: statement, kind: 'value' });
    } else if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        if (ts.isIdentifier(declaration.name)) {
          declarations.set(declaration.name.text, { node: declaration, kind: 'value' });
        }
      }
    }
  }
  return declarations;
};

/** The names a file exports, in source order, with their doc comments. */
export const exportsOf = (file: ts.SourceFile): CatalogueExport[] => {
  const declarations = declarationsOf(file);
  const found: CatalogueExport[] = [];
  const add = (name: string, local: string, typeOnly: boolean): void => {
    if (found.some((entry) => entry.name === name)) {
      return;
    }
    const declaration = declarations.get(local);
    found.push({
      name,
      kind: typeOnly ? 'type' : (declaration?.kind ?? 'value'),
      summary: declaration ? summaryOf(declaration.node) : undefined,
    });
  };
  for (const statement of file.statements) {
    if (ts.isExportDeclaration(statement) && !statement.moduleSpecifier && statement.exportClause) {
      if (ts.isNamedExports(statement.exportClause)) {
        for (const element of statement.exportClause.elements) {
          add(
            element.name.text,
            (element.propertyName ?? element.name).getText(),
            statement.isTypeOnly || element.isTypeOnly,
          );
        }
      }
    } else if (hasExportModifier(statement)) {
      if (ts.isVariableStatement(statement)) {
        for (const name of variableNames(statement)) {
          add(name, name, false);
        }
      } else if (
        (ts.isFunctionDeclaration(statement) ||
          ts.isClassDeclaration(statement) ||
          ts.isTypeAliasDeclaration(statement) ||
          ts.isInterfaceDeclaration(statement) ||
          ts.isEnumDeclaration(statement)) &&
        statement.name
      ) {
        add(statement.name.text, statement.name.text, false);
      }
    }
  }
  return found;
};

const propertyName = (name: ts.PropertyName): string | undefined =>
  ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name) ? name.text : undefined;

const objectProperty = (object: ts.ObjectLiteralExpression, key: string): ts.Expression | undefined => {
  for (const property of object.properties) {
    if (ts.isPropertyAssignment(property) && propertyName(property.name) === key) {
      return property.initializer;
    }
  }
  return undefined;
};

const literalText = (expression: ts.Expression): string | undefined => {
  if (ts.isStringLiteralLike(expression) || ts.isNumericLiteral(expression)) {
    return expression.text;
  }
  if (expression.kind === ts.SyntaxKind.TrueKeyword) {
    return 'true';
  }
  if (expression.kind === ts.SyntaxKind.FalseKeyword) {
    return 'false';
  }
  return undefined;
};

/** The `cva(base, { variants, defaultVariants })` definitions a file declares, in source order. */
export const variantsOf = (file: ts.SourceFile): CatalogueVariants[] => {
  const found: CatalogueVariants[] = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer &&
      ts.isCallExpression(node.initializer) &&
      ts.isIdentifier(node.initializer.expression) &&
      node.initializer.expression.text === 'cva'
    ) {
      const config = node.initializer.arguments[1];
      const variants = config && ts.isObjectLiteralExpression(config) ? objectProperty(config, 'variants') : undefined;
      const defaults =
        config && ts.isObjectLiteralExpression(config) ? objectProperty(config, 'defaultVariants') : undefined;
      if (variants && ts.isObjectLiteralExpression(variants)) {
        const axes = variants.properties.flatMap((property) => {
          const axis = ts.isPropertyAssignment(property) ? propertyName(property.name) : undefined;
          if (!axis || !ts.isPropertyAssignment(property) || !ts.isObjectLiteralExpression(property.initializer)) {
            return [];
          }
          const values = property.initializer.properties.flatMap((value) => {
            const name = value.name && ts.isPropertyName(value.name) ? propertyName(value.name) : undefined;
            return name === undefined ? [] : [name];
          });
          const fallbackNode =
            defaults && ts.isObjectLiteralExpression(defaults) ? objectProperty(defaults, axis) : undefined;
          const fallback = fallbackNode ? literalText(fallbackNode) : undefined;
          return [{ axis, values, ...(fallback === undefined ? {} : { fallback }) }];
        });
        if (axes.length > 0) {
          found.push({ name: node.name.text, axes });
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
};

/** A catalogued package: its manifest, workspace-relative root and public entry sources. */
type PackageContext = {
  readonly manifest: PackageManifest;
  readonly packageRoot: string;
  readonly publicSources: ReadonlySet<string>;
};

/** Resolve a package-internal `#` import through the manifest's `imports` map. */
const resolveImport = (specifier: string, manifest: PackageManifest, packageRoot: string): string | undefined => {
  const imports = manifest.imports ?? {};
  for (const [pattern, target] of Object.entries(imports)) {
    const star = pattern.indexOf('*');
    if (star === -1) {
      if (pattern === specifier) {
        return posix.join(packageRoot, target);
      }
      continue;
    }
    const prefix = pattern.slice(0, star);
    const suffix = pattern.slice(star + 1);
    if (
      specifier.startsWith(prefix) &&
      specifier.endsWith(suffix) &&
      specifier.length >= prefix.length + suffix.length
    ) {
      const middle = specifier.slice(prefix.length, specifier.length - suffix.length);
      return posix.join(packageRoot, target.replace('*', middle));
    }
  }
  return undefined;
};

/** Private `*.variants` modules a file imports, whose `cva` definitions shape its props. */
const privateVariantSources = (
  file: ts.SourceFile,
  { manifest, packageRoot, publicSources }: PackageContext,
): string[] =>
  file.statements.flatMap((statement) => {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) {
      return [];
    }
    const specifier = statement.moduleSpecifier.text;
    if (!specifier.includes('.variants')) {
      return [];
    }
    const resolved = specifier.startsWith('#')
      ? resolveImport(specifier, manifest, packageRoot)
      : specifier.startsWith('.')
        ? posix.join(posix.dirname(file.fileName), specifier).replace(/\.js$/, '.ts')
        : undefined;
    return resolved && !publicSources.has(resolved) ? [resolved] : [];
  });

const exportTarget = (value: unknown): string | undefined => {
  if (typeof value === 'string') {
    return value;
  }
  if (value && typeof value === 'object' && 'default' in value && typeof value.default === 'string') {
    return value.default;
  }
  return undefined;
};

/**
 * Read every component and icon entry point of the catalogued packages.
 *
 * @returns The entries, in package and export order.
 */
const collectEntries = (): CatalogueEntry[] =>
  packageRoots.flatMap((packageRoot) => {
    const manifest = JSON.parse(readText(`${packageRoot}/package.json`)) as PackageManifest;
    const subpaths = Object.entries(manifest.exports).flatMap(([subpath, value]) => {
      const target = exportTarget(value);
      return componentPrefixes.some((prefix) => subpath.startsWith(prefix)) &&
        target &&
        /\.tsx?$/.test(target) &&
        !target.endsWith('.d.ts')
        ? [{ subpath, source: posix.join(packageRoot, target) }]
        : [];
    });
    const publicSources = new Set(subpaths.map(({ source }) => source));
    return subpaths.map(({ subpath, source }) => {
      const file = parse(source);
      const privateVariants = [
        ...new Set(privateVariantSources(file, { manifest, packageRoot, publicSources })),
      ].flatMap((path) => variantsOf(parse(path)));
      return {
        packageName: manifest.name,
        importPath: `${manifest.name}/${subpath.slice(2)}`,
        source,
        basename: posix.basename(subpath),
        icon: subpath.startsWith('./icons/'),
        exports: exportsOf(file),
        variants: [...variantsOf(file), ...privateVariants],
      };
    });
  });

/** PascalCase of an entry basename: `radio-group` → `RadioGroup`. */
const pascal = (basename: string): string =>
  basename
    .split(/[.-]/)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join('');

/**
 * The export whose doc comment describes the entry: its namesake component when it has one (even
 * undocumented, so another export's comment never stands in for it), else the first documented
 * component, value or type.
 */
const mainExport = (entry: CatalogueEntry): CatalogueExport | undefined => {
  const namesake = pascal(entry.basename.replace(/\.variants$/, ''));
  const isComponent = (item: CatalogueExport): boolean => item.kind === 'value' && /^[A-Z]/.test(item.name);
  return (
    entry.exports.find((item) => item.name === namesake || item.name === `${namesake}Icon`) ??
    entry.exports.find((item) => isComponent(item) && item.summary) ??
    entry.exports.find((item) => item.kind === 'value' && item.summary) ??
    entry.exports.find((item) => item.summary)
  );
};

const code = (text: string): string => `\`${text}\``;

const renderEntry = (entry: CatalogueEntry): string => {
  const main = mainExport(entry);
  const values = entry.exports.filter((item) => item.kind === 'value').map((item) => code(item.name));
  const types = entry.exports.filter((item) => item.kind === 'type').map((item) => code(item.name));
  const undocumented = entry.exports.filter((item) => !item.summary).map((item) => code(item.name));
  const lines = [`- ${code(entry.importPath)}: ${main?.summary ?? '_No doc comment._'}`];
  if (values.length > 0) {
    lines.push(`  - Exports: ${values.join(', ')}`);
  }
  if (types.length > 0) {
    lines.push(`  - Types: ${types.join(', ')}`);
  }
  for (const definition of entry.variants) {
    const axes = definition.axes.map(
      (axis) =>
        `${axis.axis} ${axis.values.map((value) => code(value)).join(', ')}${axis.fallback === undefined ? '' : ` (default ${code(axis.fallback)})`}`,
    );
    lines.push(`  - Variants (${code(definition.name)}): ${axes.join('; ')}`);
  }
  if (undocumented.length > 0) {
    lines.push(`  - No doc comment: ${undocumented.join(', ')}`);
  }
  return lines.join('\n');
};

/**
 * The exports that have no usable doc comment, by import path.
 *
 * @param entries - The collected entries.
 * @returns One `import path: name` line per undocumented export.
 */
const undocumentedExports = (entries: readonly CatalogueEntry[]): string[] =>
  entries.flatMap((entry) =>
    entry.exports.filter((item) => !item.summary).map((item) => `${entry.importPath}: ${item.name}`),
  );

/**
 * Render the catalogue Markdown.
 *
 * @param entries - The collected entries; defaults to the current packages.
 * @returns The full file text.
 */
export const renderCatalogue = (entries: readonly CatalogueEntry[] = collectEntries()): string => {
  const classified = new Set(groups.flatMap((group) => group.entries));
  const sections: Array<{ title: string; note?: string; items: CatalogueEntry[] }> = groups.map((group) => ({
    title: group.title,
    ...(group.note === undefined ? {} : { note: group.note }),
    items: group.entries.flatMap((basename) => entries.filter((entry) => !entry.icon && entry.basename === basename)),
  }));
  sections.push(
    { title: iconGroupTitle, items: entries.filter((entry) => entry.icon) },
    { title: unclassifiedTitle, items: entries.filter((entry) => !entry.icon && !classified.has(entry.basename)) },
  );
  const counts = packageRoots.map((root) => {
    const { name } = JSON.parse(readText(`${root}/package.json`)) as PackageManifest;
    return `${entries.filter((entry) => entry.packageName === name).length} from ${code(name)}`;
  });
  const header = [
    '# Shared UI Components',
    '',
    `<!-- Generated by scripts/src/generate-ui-components.ts from the package exports and doc comments of @taucad/ui and @taucad/ui-kit. Do not edit by hand; run \`${generateCommand}\`. -->`,
    '',
    'Look a control or repeated piece up here before building it. Use the shared component; if none fits, extend the shared library with a variant instead of styling a raw element ([UI Policy §5](../policy/ui-policy.md#one-component-per-repeated-piece)). The lint rule `tau-lint/no-raw-ui-element` links here; `tau-lint/no-raw-text-field` covers raw typed fields.',
    '',
    `This file is generated from the public \`exports\` of \`packages/ui\` and \`apps/libs/ui-kit\`: ${counts.join(' and ')} entry points. Each line gives the import path and the first sentence of the main export's doc comment, then its exports, types and \`cva\` variants. Run \`${generateCommand}\` after changing an export or a doc comment; \`scripts/src/generate-ui-components.test.ts\` fails while this file is stale.`,
  ].join('\n');
  const body = sections
    .filter((section) => section.items.length > 0)
    .map(
      (section) =>
        `## ${section.title}\n\n${section.note === undefined ? '' : `${section.note}\n\n`}${section.items.map((entry) => renderEntry(entry)).join('\n')}`,
    );
  return `${[header, ...body].join('\n\n')}\n`;
};

const main = (): void => {
  const target = join(workspaceRoot, cataloguePath);
  const next = renderCatalogue();
  if (process.argv.includes('--check')) {
    if (readFileSync(target, 'utf8') !== next) {
      console.error(`${cataloguePath} is stale. Run \`${generateCommand}\`.`);
      process.exit(1);
    }
    console.log(`✓ ${cataloguePath} is up to date`);
    return;
  }
  writeFileSync(target, next);
  const undocumented = undocumentedExports(collectEntries());
  console.log(`✓ wrote ${cataloguePath}; ${undocumented.length} exports have no doc comment:`);
  for (const line of undocumented) {
    console.log(`  ${line}`);
  }
};

const entryPath = process.argv[1];
if (entryPath && import.meta.url === pathToFileURL(resolve(entryPath)).href) {
  try {
    main();
  } catch (error) {
    console.error('generate-ui-components failed:', error instanceof Error ? error.message : error);
    process.exit(1);
  }
}
