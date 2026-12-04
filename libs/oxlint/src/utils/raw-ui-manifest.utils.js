/**
 * The checked-in manifest shared by `no-raw-ui-element` and `no-raw-text-field`, and the disable-comment scan both
 * rules use to reject in-place exceptions.
 *
 * A project's `raw-ui-element.ceiling.json` maps a path relative to itself to one of:
 * - a positive integer: a legacy ceiling of raw UI elements (`no-raw-ui-element`) that may only go down;
 * - an object recording a permanent technical exception, `{ "elements"?: n, "textFields"?: n, "reason": "..." }`,
 *   with at least one count and a reason. Each count must match the file exactly: `elements` is what
 *   `no-raw-ui-element` owns, `textFields` what `no-raw-text-field` owns.
 *
 * The manifest is searched from a linted file's directory up to its workspace project root (the first directory
 * holding a `project.json` or `package.json`). Its owner reviews every entry through CODEOWNERS; there is no other
 * exception, so a disable comment naming either rule is itself reported.
 *
 * @typedef {import('eslint').AST.Token} Token
 * @typedef {{ elements?: number, textFields?: number, reason: string }} TechnicalException
 * @typedef {number | TechnicalException} ManifestEntry
 */

import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';

/** The generated component catalogue that every message links. */
export const CATALOGUE = 'docs/architecture/ui-components.md';

/** The manifest file name searched for above each linted file. */
export const MANIFEST_NAME = 'raw-ui-element.ceiling.json';

/** The shortest reason a technical exception may give. */
export const MIN_REASON_LENGTH = 20;

/** The count keys of a technical exception, by the rule that owns each. */
export const EXCEPTION_COUNTS = /** @type {const} */ (['elements', 'textFields']);

const EXCEPTION_KEYS = new Set([...EXCEPTION_COUNTS, 'reason']);

const LINE_DIRECTIVE = /^\s*(?:eslint|oxlint)-disable-(?:next-line|line)\s+(.*)$/u;
const BLOCK_DIRECTIVE = /^\s*(?:eslint|oxlint)-disable(?:\s+(.*))?$/u;

/** The rule names a directive's rule list holds. */
const directiveRules = (rest) =>
  (rest ?? '')
    .split('--')[0]
    .split(',')
    .map((rule) => rule.trim())
    .filter((rule) => rule !== '');

/**
 * The disable comments that name `ruleId`, line-level or block. Every one is an in-place exception, which the
 * ruling forbids.
 * @param {readonly Token[]} comments
 * @param {string} ruleId - The full rule id, such as `tau-lint/no-raw-ui-element`.
 * @returns {Token[]}
 */
export const disableCommentsFor = (comments, ruleId) =>
  comments.filter((comment) => {
    const text = comment.value.trim();
    const match = LINE_DIRECTIVE.exec(text) ?? BLOCK_DIRECTIVE.exec(text);
    return match !== null && directiveRules(match[1]).includes(ruleId);
  });

const isPositiveInteger = (value) => typeof value === 'number' && Number.isInteger(value) && value >= 1;

/** Problems with one entry's value. */
const valueProblems = (key, value) => {
  if (typeof value === 'number' || typeof value !== 'object' || value === null || Array.isArray(value)) {
    return isPositiveInteger(value)
      ? []
      : [
          `${key}: a ceiling must be a positive integer (delete the line when it reaches 0), or a technical exception object`,
        ];
  }
  const problems = [];
  for (const name of Object.keys(value)) {
    if (!EXCEPTION_KEYS.has(name)) {
      problems.push(
        `${key}: unknown key \`${name}\`; a technical exception holds only elements, textFields and reason`,
      );
    }
  }
  const counts = EXCEPTION_COUNTS.filter((name) => value[name] !== undefined);
  if (counts.length === 0) {
    problems.push(`${key}: a technical exception needs an elements or textFields count`);
  }
  for (const name of counts) {
    if (!isPositiveInteger(value[name])) {
      problems.push(`${key}: ${name} must be a positive integer; drop it when it reaches 0`);
    }
  }
  if (typeof value.reason !== 'string' || value.reason.trim().length < MIN_REASON_LENGTH) {
    problems.push(
      `${key}: a technical exception needs a reason of at least ${MIN_REASON_LENGTH} characters naming the technical constraint`,
    );
  }
  return problems;
};

/**
 * Reads a manifest and lists the problems with its shape: duplicate or unsorted keys, malformed values, and lines
 * whose file is outside the manifest's directory or does not exist.
 *
 * @param {string} manifestText - The manifest's raw JSON.
 * @param {string} manifestDirectory - Absolute directory holding the manifest; keys are relative to it.
 * @returns {{ entries: Record<string, ManifestEntry>, problems: string[] }}
 */
export const readCeilingManifest = (manifestText, manifestDirectory) => {
  /** @type {Record<string, ManifestEntry>} */
  let entries = {};
  try {
    entries = JSON.parse(manifestText);
  } catch (error) {
    return {
      entries: {},
      problems: [`not valid JSON (${error instanceof Error ? error.message : String(error)})`],
    };
  }
  if (entries === null || typeof entries !== 'object' || Array.isArray(entries)) {
    return { entries: {}, problems: ['must be an object of path to ceiling or technical exception'] };
  }
  const problems = [];
  const seen = new Set();
  // Only top-level keys: a key's quote follows `{` or `,` (and whitespace) at depth 1.
  let depth = 0;
  for (const match of manifestText.matchAll(/"((?:[^"\\]|\\.)*)"(\s*:)?|[{}]/gu)) {
    if (match[0] === '{') {
      depth += 1;
    } else if (match[0] === '}') {
      depth -= 1;
    } else if (depth === 1 && match[2] !== undefined) {
      if (seen.has(match[1])) {
        problems.push(`${match[1]}: listed more than once`);
      }
      seen.add(match[1]);
    }
  }
  const keys = Object.keys(entries);
  for (const [index, key] of keys.entries()) {
    problems.push(...valueProblems(key, entries[key]));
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
  return { entries, problems };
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

/** @type {Map<string, { entries: Record<string, ManifestEntry>, problems: string[], reported: boolean }>} */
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

/**
 * The manifest that holds a linted file, and that file's entry in it.
 * @param {string} filename - The linted file's path; a relative path (as under RuleTester) has no manifest.
 * @returns {{ name: string, entry: ManifestEntry | undefined, takeProblems: () => string[] } | undefined}
 *   `name` is the manifest's path relative to the working directory; `takeProblems` returns its shape problems the
 *   first time it is called for that manifest and an empty list after.
 */
export const manifestFor = (filename) => {
  const absolute = filename.startsWith('/') || /^[A-Za-z]:[\\/]/u.test(filename);
  const manifestPath = absolute ? findManifest(dirname(filename)) : null;
  if (manifestPath === null) {
    return undefined;
  }
  const manifest = loadManifest(manifestPath);
  const key = toPosix(relative(dirname(manifestPath), filename));
  return {
    name: toPosix(relative(process.cwd(), manifestPath)),
    entry: Object.hasOwn(manifest.entries, key) ? manifest.entries[key] : undefined,
    takeProblems() {
      if (manifest.reported) {
        return [];
      }
      manifest.reported = true;
      return manifest.problems;
    },
  };
};

/** Clears the manifest caches; for tests that rewrite fixture manifests. */
export const resetRawUiManifestCaches = () => {
  manifestByDirectory.clear();
  manifests.clear();
};
