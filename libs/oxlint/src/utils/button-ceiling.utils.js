/**
 * The checked-in manifest shared by `no-button-size-override` and `no-button-glyph-size`: the only way to keep a
 * Button geometry override or an icon sized inside a Button. A disable comment naming either rule is itself reported.
 *
 * A project's `button-override.ceiling.json` maps a path relative to itself to
 * `{ "overrides"?: n, "glyphs"?: n, "reason"?: "..." }`. Each count is a ceiling that may only go down: over it every
 * site in the file is reported, under it the file is asked to lower the line. `overrides` is what
 * `no-button-size-override` owns, `glyphs` what `no-button-glyph-size` owns. A `reason` marks a kept override (a
 * technical constraint the size table cannot express); an entry without one is debt seeded when the rules moved to
 * the manifest.
 *
 * The manifest is searched from a linted file's directory up to its workspace project root (the first directory
 * holding a `project.json` or `package.json`).
 *
 * @typedef {{ overrides?: number, glyphs?: number, reason?: string }} ButtonCeilingEntry
 */

import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';

/** The manifest file name searched for above each linted file. */
export const BUTTON_MANIFEST_NAME = 'button-override.ceiling.json';

/** The count keys of an entry, by the rule that owns each. */
export const BUTTON_CEILING_COUNTS = /** @type {const} */ (['overrides', 'glyphs']);

/** The shortest reason a kept override may give. */
const MIN_REASON_LENGTH = 20;

const ENTRY_KEYS = new Set([...BUTTON_CEILING_COUNTS, 'reason']);

const isPositiveInteger = (value) => typeof value === 'number' && Number.isInteger(value) && value >= 1;

/** Problems with one entry's value. */
const valueProblems = (key, value) => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return [`${key}: an entry is an object of overrides and glyphs counts, with an optional reason`];
  }
  const problems = [];
  for (const name of Object.keys(value)) {
    if (!ENTRY_KEYS.has(name)) {
      problems.push(`${key}: unknown key \`${name}\`; an entry holds only overrides, glyphs and reason`);
    }
  }
  const counts = BUTTON_CEILING_COUNTS.filter((name) => value[name] !== undefined);
  if (counts.length === 0) {
    problems.push(`${key}: an entry needs an overrides or glyphs count; delete the line when both reach 0`);
  }
  for (const name of counts) {
    if (!isPositiveInteger(value[name])) {
      problems.push(`${key}: ${name} must be a positive integer; drop it when it reaches 0`);
    }
  }
  if (
    value.reason !== undefined &&
    (typeof value.reason !== 'string' || value.reason.trim().length < MIN_REASON_LENGTH)
  ) {
    problems.push(`${key}: a reason must name the technical constraint in at least ${MIN_REASON_LENGTH} characters`);
  }
  return problems;
};

/**
 * Reads a manifest and lists the problems with its shape: unsorted keys, malformed values, and lines whose file is
 * outside the manifest's directory or does not exist.
 *
 * @param {string} manifestText - The manifest's raw JSON.
 * @param {string} manifestDirectory - Absolute directory holding the manifest; keys are relative to it.
 * @returns {{ entries: Record<string, ButtonCeilingEntry>, problems: string[] }} The entries and the problems.
 */
export const readButtonCeilingManifest = (manifestText, manifestDirectory) => {
  /** @type {Record<string, ButtonCeilingEntry>} */
  let entries = {};
  try {
    entries = JSON.parse(manifestText);
  } catch (error) {
    return { entries: {}, problems: [`not valid JSON (${error instanceof Error ? error.message : String(error)})`] };
  }
  if (entries === null || typeof entries !== 'object' || Array.isArray(entries)) {
    return { entries: {}, problems: ['must be an object of path to entry'] };
  }
  const problems = [];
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

const isProjectRoot = (directory) =>
  existsSync(join(directory, 'project.json')) || existsSync(join(directory, 'package.json'));

const toPosix = (path) => path.split(sep).join('/');

/** @type {Map<string, string | null>} directory -> manifest path, or null when none is in reach. */
const manifestByDirectory = new Map();
/** @type {Map<string, { entries: Record<string, ButtonCeilingEntry>, problems: string[], reported: Set<string> }>} */
const manifests = new Map();

const findManifest = (directory) => {
  const visited = [];
  let found = null;
  for (let current = directory; ; current = dirname(current)) {
    if (manifestByDirectory.has(current)) {
      found = manifestByDirectory.get(current) ?? null;
      break;
    }
    visited.push(current);
    const candidate = join(current, BUTTON_MANIFEST_NAME);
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
 * The manifest that holds a linted file, and that file's entry in it.
 *
 * @param {string} filename - The linted file's path; a relative path (as under RuleTester) has no manifest.
 * @param {string} ruleId - The rule asking, so each rule reports a manifest's shape problems once.
 * @returns {{ name: string, entry: ButtonCeilingEntry | undefined, takeProblems: () => string[] } | undefined}
 *   The manifest's path relative to the working directory, the file's entry, and its shape problems (the first time
 *   the rule asks).
 */
export const buttonCeilingFor = (filename, ruleId) => {
  const absolute = filename.startsWith('/') || /^[A-Za-z]:[\\/]/u.test(filename);
  const manifestPath = absolute ? findManifest(dirname(filename)) : null;
  if (manifestPath === null) {
    return undefined;
  }
  let manifest = manifests.get(manifestPath);
  if (manifest === undefined) {
    manifest = {
      ...readButtonCeilingManifest(readFileSync(manifestPath, 'utf8'), dirname(manifestPath)),
      reported: new Set(),
    };
    manifests.set(manifestPath, manifest);
  }
  const key = toPosix(relative(dirname(manifestPath), filename));
  const loaded = manifest;
  return {
    name: toPosix(relative(process.cwd(), manifestPath)),
    entry: Object.hasOwn(loaded.entries, key) ? loaded.entries[key] : undefined,
    takeProblems() {
      if (loaded.reported.has(ruleId)) {
        return [];
      }
      loaded.reported.add(ruleId);
      return loaded.problems;
    },
  };
};

/** Clears the manifest caches; for tests that rewrite fixture manifests. */
export const resetButtonCeilingCaches = () => {
  manifestByDirectory.clear();
  manifests.clear();
};

/**
 * Reports a file's collected sites against its ceiling: every site when over, one "lower the line" when under.
 *
 * @param {object} options - The rule context, the program, the sites, which count the rule owns and its messages.
 * @param {any} options.context - The rule context.
 * @param {any} options.program - The `Program` node.
 * @param {Array<{ node: any, messageId: string, data: Record<string, string> }>} options.sites - The file's sites.
 * @param {'overrides' | 'glyphs'} options.count - The entry key the rule owns.
 * @param {string} options.ruleId - The full rule id.
 * @param {(comments: any[], ruleId: string) => any[]} options.disableComments - Finds disable comments naming a rule.
 */
export const reportAgainstCeiling = ({ context, program, sites, count, ruleId, disableComments }) => {
  for (const comment of disableComments(context.sourceCode.getAllComments(), ruleId)) {
    context.report({ loc: comment.loc, messageId: 'inlineDisable' });
  }
  const manifest = buttonCeilingFor(context.physicalFilename ?? context.filename, ruleId);
  if (manifest !== undefined) {
    for (const problem of manifest.takeProblems()) {
      context.report({ node: program, messageId: 'manifestProblem', data: { manifest: manifest.name, problem } });
    }
  }
  const ceiling = manifest?.entry?.[count] ?? 0;
  const found = sites.length;
  if (found > ceiling) {
    for (const site of sites) {
      context.report({ node: site.node, messageId: site.messageId, data: site.data });
    }
  } else if (found < ceiling && manifest !== undefined) {
    context.report({
      loc: { line: 1, column: 0 },
      messageId: 'lowerCeiling',
      data: { count: String(found), ceiling: String(ceiling), manifest: manifest.name, key: count },
    });
  }
};
