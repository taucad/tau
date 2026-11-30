/**
 * @typedef {import('eslint').Rule.RuleModule} RuleModule
 * @typedef {import('eslint').AST.Token} Token
 */

import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { takesText } from './require-coarse-pointer-field-text.js';

/*
 * A control, label or table in product code is a shared `@taucad/ui` component, which owns its focus outline,
 * touch target, tokens and accessible wiring. A raw element is the primitive itself (`packages/ui/src/components/**`,
 * exempt in `.oxlintrc.json`), a site held by the file's ceiling, or a deliberate exception that names its reason in
 * a disable comment.
 *
 * `<input>` is split with `no-raw-text-field` by `takesText`: a text-taking input belongs to that rule and every
 * other input to this one, so no input is counted twice. A non-text input whose kind has no shared component
 * (`hidden`, `file`, `color`, `image`, or a text type hidden by the `hidden` attribute) is not reported.
 *
 * Existing sites are held per file in the nearest `raw-ui-element.ceiling.json` (searched from the file's directory
 * up to its workspace project root, the first directory holding a `project.json` or `package.json`). The manifest
 * maps a path relative to itself to the most sites that file may hold, and it may only go down: a file over its line
 * reports every site, a file under its line reports that the line must be lowered, and a malformed or stale manifest
 * is reported on the first file linted under it.
 */

/** The generated component catalogue that every message links. */
export const CATALOGUE = 'docs/architecture/ui-components.md';

/** The manifest file name searched for above each linted file. */
export const MANIFEST_NAME = 'raw-ui-element.ceiling.json';

/**
 * How an in-place exception may be written. This is the one place the escape hatch is defined, so tightening it is
 * one edit here (or the rule's `exceptions` option in `.oxlintrc.json`):
 * - `named`: an `oxlint-disable-next-line` or `oxlint-disable-line` comment naming this rule and a reason after `--`
 *   (`require-disable-description` already rejects a comment with no reason).
 * - `none`: no exception; such a comment is reported and its site is counted.
 * A block or file-wide disable of this rule is never an exception.
 */
export const EXCEPTION_MODES = /** @type {const} */ (['named', 'none']);

const RULE_ID = 'tau-lint/no-raw-ui-element';

/** Element name to the shared component that replaces it and its `@taucad/ui` module. */
const ELEMENTS = new Map([
  ['button', { component: 'Button', module: 'button' }],
  ['select', { component: 'Select', module: 'select' }],
  ['label', { component: 'Label', module: 'label' }],
  ['table', { component: 'Table', module: 'table' }],
  ['thead', { component: 'TableHeader', module: 'table' }],
  ['tbody', { component: 'TableBody', module: 'table' }],
  ['tfoot', { component: 'TableFooter', module: 'table' }],
  ['tr', { component: 'TableRow', module: 'table' }],
  ['th', { component: 'TableHead', module: 'table' }],
  ['td', { component: 'TableCell', module: 'table' }],
  ['caption', { component: 'TableCaption', module: 'table' }],
]);

/** Non-text input type to the shared component that replaces it. */
const INPUT_TYPES = new Map([
  ['checkbox', { component: 'Checkbox (or Switch)', module: 'checkbox' }],
  ['radio', { component: 'RadioGroup with RadioGroupItem', module: 'radio-group' }],
  ['range', { component: 'Slider', module: 'slider' }],
  ['button', { component: 'Button', module: 'button' }],
  ['submit', { component: "Button type='submit'", module: 'button' }],
  ['reset', { component: "Button type='reset'", module: 'button' }],
]);

/** Non-text input types with no shared component; a raw one is the expected markup. */
const UNMAPPED_INPUT_TYPES = new Set(['hidden', 'file', 'color', 'image']);

/** The animation factory whose `motion.<element>` renders the raw element. */
const MOTION_OBJECTS = new Set(['motion']);

const attribute = (node, name) =>
  node.attributes.find(
    (item) => item.type === 'JSXAttribute' && item.name.type === 'JSXIdentifier' && item.name.name === name,
  );

/** The static string values of `type`, or undefined when the rule cannot read them. */
const inputTypes = (node) => {
  const type = attribute(node, 'type');
  if (type === undefined) {
    return ['text'];
  }
  const value = type.value?.type === 'JSXExpressionContainer' ? type.value.expression : type.value;
  const strings = [];
  const visit = (expression) => {
    if (expression?.type === 'Literal' && typeof expression.value === 'string') {
      strings.push(expression.value);
      return true;
    }
    if (expression?.type === 'ConditionalExpression') {
      return visit(expression.consequent) && visit(expression.alternate);
    }
    return false;
  };
  return visit(value) ? strings : undefined;
};

/**
 * The replacement for a non-text `<input>`, or undefined when it has no shared component.
 * @returns {{ element: string, component: string, module: string } | undefined}
 */
const inputReplacement = (node) => {
  const types = inputTypes(node);
  if (types === undefined) {
    return {
      element: 'input',
      component: 'the primitive for its type (Input, Checkbox, RadioGroup or Slider)',
      module: 'input',
    };
  }
  const mapped = types.flatMap((type) => {
    const entry = INPUT_TYPES.get(type);
    return entry === undefined ? [] : [{ type, ...entry }];
  });
  if (mapped.length === 0) {
    // Only unmapped kinds, or a text type hidden by the `hidden` attribute (left to `no-raw-text-field`).
    return undefined;
  }
  const [first] = mapped;
  return {
    element: `input type='${mapped.map(({ type }) => type).join("' | '")}'`,
    component: [...new Set(mapped.map(({ component }) => component))].join(' or '),
    module: first.module,
  };
};

/**
 * The replacement for a JSX opening element, or undefined when it is not a raw UI element this rule owns.
 * @returns {{ element: string, component: string, module: string } | undefined}
 */
export const rawUiElement = (node) => {
  const { name } = node;
  if (name.type === 'JSXMemberExpression') {
    if (name.object.type !== 'JSXIdentifier' || !MOTION_OBJECTS.has(name.object.name)) {
      return undefined;
    }
    const element = name.property.name;
    const entry = element === 'input' ? undefined : ELEMENTS.get(element);
    return entry === undefined
      ? undefined
      : {
          element: `${name.object.name}.${element}`,
          component: `${name.object.name}.create(${entry.component})`,
          module: entry.module,
        };
  }
  if (name.type !== 'JSXIdentifier') {
    return undefined;
  }
  if (name.name === 'input') {
    return takesText(node) ? undefined : inputReplacement(node);
  }
  const entry = ELEMENTS.get(name.name);
  return entry === undefined ? undefined : { element: name.name, ...entry };
};

const LINE_DIRECTIVE = /^\s*(?:eslint|oxlint)-disable-(next-line|line)\s+(.*)$/u;
const BLOCK_DIRECTIVE = /^\s*(?:eslint|oxlint)-disable(?:\s+(.*))?$/u;

/** The rule names a directive's rule list holds. */
const directiveRules = (rest) =>
  (rest ?? '')
    .split('--')[0]
    .split(',')
    .map((rule) => rule.trim())
    .filter((rule) => rule !== '');

/**
 * The lines an in-place exception covers, and the disable comments that are not valid exceptions.
 * @param {readonly Token[]} comments
 * @param {'named' | 'none'} mode
 */
const readExceptions = (comments, mode) => {
  const lines = new Set();
  const invalid = [];
  for (const comment of comments) {
    const text = comment.value.trim();
    const line = LINE_DIRECTIVE.exec(text);
    if (line !== null) {
      if (!directiveRules(line[2]).includes(RULE_ID)) {
        continue;
      }
      if (mode === 'none') {
        invalid.push({ comment, messageId: 'exceptionNotAllowed' });
        continue;
      }
      lines.add(line[1] === 'next-line' ? comment.loc.end.line + 1 : comment.loc.start.line);
      continue;
    }
    const block = BLOCK_DIRECTIVE.exec(text);
    if (block !== null && directiveRules(block[1]).includes(RULE_ID)) {
      invalid.push({ comment, messageId: 'blockException' });
    }
  }
  return { lines, invalid };
};

/** Whether `directory` is a workspace project root, where the manifest search stops. */
const isProjectRoot = (directory) =>
  existsSync(join(directory, 'project.json')) || existsSync(join(directory, 'package.json'));

const toPosix = (path) => path.split(sep).join('/');

/** @type {Map<string, string | null>} directory -> manifest path, or null when none is in reach. */
const manifestByDirectory = new Map();

/** The nearest manifest from `directory` up to its project root, or null. */
const findManifest = (directory) => {
  const visited = [];
  let found = null;
  for (let current = directory; ; current = dirname(current)) {
    if (manifestByDirectory.has(current)) {
      found = manifestByDirectory.get(current) ?? null;
      break;
    }
    visited.push(current);
    const candidate = join(current, MANIFEST_NAME);
    if (existsSync(candidate)) {
      found = candidate;
      break;
    }
    if (isProjectRoot(current) || dirname(current) === current) {
      break;
    }
  }
  for (const entry of visited) {
    manifestByDirectory.set(entry, found);
  }
  return found;
};

/**
 * Problems with a manifest's own shape: duplicate or unsorted keys, non-positive counts, and lines whose file is
 * outside the manifest's directory or does not exist.
 *
 * @param {string} manifestText - The manifest's raw JSON.
 * @param {string} manifestDirectory - Absolute directory holding the manifest; keys are relative to it.
 * @returns {{ ceiling: Record<string, number>, problems: string[] }}
 */
export const readCeilingManifest = (manifestText, manifestDirectory) => {
  /** @type {Record<string, number>} */
  let ceiling = {};
  try {
    ceiling = JSON.parse(manifestText);
  } catch (error) {
    return {
      ceiling: {},
      problems: [`not valid JSON (${error instanceof Error ? error.message : String(error)})`],
    };
  }
  if (ceiling === null || typeof ceiling !== 'object' || Array.isArray(ceiling)) {
    return { ceiling: {}, problems: ['must be an object of path to count'] };
  }
  const problems = [];
  const seen = new Set();
  for (const match of manifestText.matchAll(/"((?:[^"\\]|\\.)*)"\s*:/gu)) {
    if (seen.has(match[1])) {
      problems.push(`${match[1]}: listed more than once`);
    }
    seen.add(match[1]);
  }
  const keys = Object.keys(ceiling);
  for (const [index, key] of keys.entries()) {
    const value = ceiling[key];
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
      problems.push(`${key}: a ceiling must be a positive integer; delete the line when it reaches 0`);
    }
    if (key.startsWith('/') || key.split('/').includes('..')) {
      problems.push(`${key}: a path must be relative to the manifest and inside its directory`);
    } else if (!existsSync(join(manifestDirectory, key))) {
      problems.push(`${key}: a line whose file does not exist; delete it, or carry it to the moved path`);
    }
    const previous = keys[index - 1];
    if (previous !== undefined && previous >= key) {
      problems.push(`${key}: lines must be sorted by path`);
    }
  }
  return { ceiling, problems };
};

/** @type {Map<string, { ceiling: Record<string, number>, problems: string[], reported: boolean }>} */
const manifests = new Map();

const loadManifest = (manifestPath) => {
  let manifest = manifests.get(manifestPath);
  if (manifest === undefined) {
    manifest = {
      ...readCeilingManifest(readFileSync(manifestPath, 'utf8'), dirname(manifestPath)),
      reported: false,
    };
    manifests.set(manifestPath, manifest);
  }
  return manifest;
};

/** Clears the manifest caches; for tests that rewrite fixture manifests. */
export const resetRawUiElementCaches = () => {
  manifestByDirectory.clear();
  manifests.clear();
};

const where = ' Catalogue: ' + CATALOGUE + '.';

/** @type {RuleModule} */
export const noRawUiElementRule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow raw <button>, non-text <input>, <select>, <label> and table elements where a shared @taucad/ui component exists.',
    },
    messages: {
      violation:
        'A raw `<{{element}}>` skips the shared component. Use `{{component}}` from `@taucad/ui/components/{{module}}`, or name the exception in a disable comment.' +
        where,
      overCeiling:
        'A raw `<{{element}}>` skips the shared component. Use `{{component}}` from `@taucad/ui/components/{{module}}`. This file holds {{count}} raw UI element(s), over its ceiling of {{ceiling}} in {{manifest}}.' +
        where,
      lowerCeiling:
        'This file holds {{count}} raw UI element(s), below its ceiling of {{ceiling}} in {{manifest}}. Lower the line to {{count}} (delete it at 0) so the ceiling only goes down.',
      manifestProblem: '{{manifest}}: {{problem}}.',
      exceptionNotAllowed:
        'In-place exceptions to `no-raw-ui-element` are turned off. Use the shared component.' + where,
      blockException:
        'Disable `no-raw-ui-element` per element with `oxlint-disable-next-line` and a reason, never for a block or file.',
    },
    schema: [
      {
        type: 'object',
        properties: { exceptions: { enum: EXCEPTION_MODES } },
        additionalProperties: false,
      },
    ],
  },
  create(context) {
    const mode = context.options[0]?.exceptions ?? 'named';
    /** @type {{ node: import('estree').Node, data: Record<string, string> }[]} */
    const sites = [];
    return {
      JSXOpeningElement(node) {
        const replacement = rawUiElement(node);
        if (replacement !== undefined) {
          sites.push({ node, data: replacement });
        }
      },
      'Program:exit'(program) {
        const { lines, invalid } = readExceptions(context.sourceCode.getAllComments(), mode);
        for (const { comment, messageId } of invalid) {
          context.report({ loc: comment.loc, messageId });
        }
        const counted = sites.filter(({ node }) => !lines.has(node.loc.start.line));
        // An excepted site is still reported, so its disable comment suppresses a real report and is never unused.
        for (const { node, data } of sites) {
          if (lines.has(node.loc.start.line)) {
            context.report({ node, messageId: 'violation', data });
          }
        }

        const filename = context.physicalFilename ?? context.filename;
        const manifestPath =
          filename.startsWith('/') || /^[A-Za-z]:[\\/]/u.test(filename) ? findManifest(dirname(filename)) : null;
        if (manifestPath === null) {
          for (const { node, data } of counted) {
            context.report({ node, messageId: 'violation', data });
          }
          return;
        }
        const manifest = loadManifest(manifestPath);
        const manifestName = toPosix(relative(process.cwd(), manifestPath));
        if (!manifest.reported) {
          manifest.reported = true;
          for (const problem of manifest.problems) {
            context.report({
              node: program,
              messageId: 'manifestProblem',
              data: { manifest: manifestName, problem },
            });
          }
        }
        const key = toPosix(relative(dirname(manifestPath), filename));
        const ceiling = Object.hasOwn(manifest.ceiling, key) ? manifest.ceiling[key] : 0;
        const count = counted.length;
        if (count > ceiling) {
          for (const { node, data } of counted) {
            context.report({
              node,
              messageId: ceiling === 0 ? 'violation' : 'overCeiling',
              data: {
                ...data,
                count: String(count),
                ceiling: String(ceiling),
                manifest: manifestName,
              },
            });
          }
        } else if (count < ceiling) {
          context.report({
            loc: { line: 1, column: 0 },
            messageId: 'lowerCeiling',
            data: {
              count: String(count),
              ceiling: String(ceiling),
              manifest: manifestName,
            },
          });
        }
      },
    };
  },
};
