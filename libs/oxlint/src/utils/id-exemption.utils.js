/**
 * How the branded-id rules read `branded-id-exemptions.js`, and what makes an entry well formed.
 *
 * @typedef {import('./branded-id-exemptions.js').IdExemption} IdExemption
 */

import process from 'node:process';
import { idExemptions } from './branded-id-exemptions.js';
import { singularOf, suggestedKind } from './branded-ids.utils.js';
import { kindOf } from './id-kinds.utils.js';
import { workspacePath } from './id-scope.utils.js';

/** The F2 classes an entry may name. */
const CLASSES = new Set(['module-local', 'opaque-handle', 'author-chosen', 'third-party-payload']);

/** Names that say nothing about what they name: too wide to exempt but in a schema file or a directory of schemas. */
const BARE_NAMES = new Set(['id', 'ids', 'ID', 'IDs', '_id']);

/**
 * Whether `file` is one an entry's path covers.
 *
 * @param {string} pattern - A file, a directory ending in `/`, or a directory and a file-name pattern with one `*`.
 * @param {string} file - A workspace-relative path.
 * @returns {boolean}
 */
export const isPathCovered = (pattern, file) => {
  if (pattern.endsWith('/')) {
    return file.startsWith(pattern);
  }
  const star = pattern.indexOf('*');
  if (star === -1) {
    return file === pattern;
  }
  const directory = pattern.slice(0, pattern.lastIndexOf('/') + 1);
  const name = file.slice(file.lastIndexOf('/') + 1);
  const before = pattern.slice(directory.length, star);
  const after = pattern.slice(star + 1);
  return (
    file.startsWith(directory) &&
    name.length >= before.length + after.length &&
    name.startsWith(before) &&
    name.endsWith(after)
  );
};

/**
 * The entry that says `name` is not an id in a file, as the name and the path that say so.
 *
 * @param {object} input
 * @param {string} input.name - A field, member or parameter name.
 * @param {string} input.filename - `context.filename`, absolute or workspace-relative.
 * @param {'signature' | 'field'} input.site - A schema's field is where a boundary is declared, so only an entry that
 *   says `fields: true` covers one.
 * @param {readonly IdExemption[]} [entries]
 * @returns {{ name: string; path: string; site: 'signature' | 'field' } | undefined}
 */
export const exemptionOf = ({ name, filename, site }, entries = idExemptions) => {
  const file = workspacePath(filename);
  if (file === undefined) {
    return undefined;
  }
  const listed = singularOf(name);
  for (const entry of entries) {
    if (site === 'field' && entry.fields !== true) {
      continue;
    }
    const matched = entry.names.find((candidate) => candidate === name || candidate === listed);
    const covered = matched === undefined ? undefined : entry.paths.find((pattern) => isPathCovered(pattern, file));
    if (matched !== undefined && covered !== undefined) {
      return { name: matched, path: covered, site };
    }
  }
  return undefined;
};

/**
 * Whether an exempt site is reported under its entry instead of skipped, so a test can find an entry that covers none.
 *
 * @returns {boolean}
 */
export const isReportingExemptions = () => process.env['TAU_ID_EXEMPTIONS'] === 'report';

/**
 * How a report names the part of the table it matched. {@link staleExemptions} reads it back.
 *
 * @param {{ name: string; path: string; site: 'signature' | 'field' }} match
 * @returns {string} Such as `requestId in packages/revisions/src/*.machine.ts (signature)`.
 */
export const exemptionKey = ({ name, path, site }) => `${name} in ${path} (${site})`;

/**
 * Every part of the table that covers no site: a name, a path, or `fields: true` on an entry with no field.
 *
 * @param {readonly IdExemption[]} entries
 * @param {readonly string[]} keys - An {@link exemptionKey} per exempt site, from a run that reports them.
 * @returns {string[]} One line per stale part.
 */
export const staleExemptions = (entries, keys) =>
  entries.flatMap((entry) => {
    const matches = entry.names.flatMap((name) =>
      entry.paths.flatMap((path) =>
        /** @type {const} */ (['signature', 'field'])
          .filter((site) => keys.includes(exemptionKey({ name, path, site })))
          .map((site) => ({ name, path, site })),
      ),
    );
    const label = `${entry.names.join(', ')} in ${entry.paths[0] ?? '(no path)'}`;
    return [
      ...entry.names
        .filter((name) => !matches.some((match) => match.name === name))
        .map((name) => `${label}: \`${name}\` is at none of its paths; delete the name`),
      ...entry.paths
        .filter((path) => !matches.some((match) => match.path === path))
        .map((path) => `${label}: \`${path}\` holds none of its names; delete the path`),
      ...(entry.fields === true && !matches.some(({ site }) => site === 'field')
        ? [`${label}: it covers no schema field; delete \`fields\``]
        : []),
    ];
  });

/**
 * Everything wrong with the table's entries, short of matching no site.
 *
 * @param {readonly IdExemption[]} entries
 * @param {readonly string[]} projectRoots - Every project's workspace-relative root.
 * @returns {string[]} One line per problem; empty for a well-formed table.
 */
export const exemptionProblems = (entries, projectRoots) => {
  const problems = [];
  const seen = new Set();
  const roots = [...projectRoots].sort((a, b) => b.length - a.length);
  for (const entry of entries) {
    const label = `${entry.names.join(', ')} in ${entry.paths[0] ?? '(no path)'}`;
    if (!CLASSES.has(entry.class)) {
      problems.push(`${label}: \`${entry.class}\` is not a class; use ${[...CLASSES].join(', ')}`);
    }
    if (entry.names.length === 0 || entry.paths.length === 0) {
      problems.push(`${label}: name at least one name and one path`);
    }
    if (entry.reason.trim().length < 40) {
      problems.push(`${label}: the reason must say who mints the value and why no other party reads it`);
    }
    if (entry.fields !== true && entry.names.some((name) => BARE_NAMES.has(name))) {
      problems.push(`${label}: a bare \`id\` is only ever reported as a schema field; set \`fields: true\``);
    }
    for (const name of entry.names) {
      const kind = suggestedKind(name);
      if (kindOf(kind) !== undefined && !entry.reason.includes(kind ?? name)) {
        problems.push(`${label}: \`${kind}\` is an id kind; the reason must say why this \`${name}\` is not one`);
      }
    }
    for (const pattern of entry.paths) {
      const directory = pattern.slice(0, pattern.lastIndexOf('/') + 1);
      const fileName = pattern.slice(directory.length);
      if (
        !/^(?:apps|libs|packages)\//u.test(pattern) ||
        directory.includes('*') ||
        fileName.split('*').length > 2 ||
        fileName === '*'
      ) {
        problems.push(
          `${label}: \`${pattern}\` must be a file, a directory ending in \`/\`, or one with a file-name pattern (\`src/*.machine.ts\`)`,
        );
      }
      const owner = roots.find((root) => directory.startsWith(`${root}/`));
      if (owner === undefined) {
        problems.push(`${label}: \`${pattern}\` is not inside one project`);
      } else if (fileName === '' && (directory === `${owner}/` || directory === `${owner}/src/`)) {
        problems.push(`${label}: \`${pattern}\` is a whole project; name the files or a directory in it`);
      }
      const isWide = fileName.includes('*') || (fileName === '' && !/\/schemas?\//u.test(directory));
      if (isWide && entry.names.some((name) => BARE_NAMES.has(name))) {
        problems.push(
          `${label}: a bare \`id\` may be listed only for a schema file or a \`schemas/\` directory, not \`${pattern}\``,
        );
      }
      for (const name of entry.names) {
        const key = `${name} in ${pattern}`;
        if (seen.has(key)) {
          problems.push(`${label}: ${key} is listed twice`);
        }
        seen.add(key);
      }
    }
  }
  const firsts = entries.map((entry) => entry.paths[0] ?? '');
  const unsorted = firsts.find((first, index) => index > 0 && first < (firsts[index - 1] ?? ''));
  if (unsorted !== undefined) {
    problems.push(`entries are sorted by their first path; move the one for \`${unsorted}\``);
  }
  return problems;
};
