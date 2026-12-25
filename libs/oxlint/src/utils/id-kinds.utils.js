/**
 * The workspace's id kinds as the branded-id rules know them, and what a report tells its reader to type.
 *
 * `../id-kinds.gen.js` lists every `Id<'Name'>` and every union of kinds; `pnpm nx run scripts:check-id-kinds` fails
 * when it is stale and names the command that rewrites it. A rule sees one file at a time, so without the index a message
 * could only guess a kind's name, and named kinds that do not exist.
 *
 * @typedef {import('../id-kinds.gen.js').IdKind} IdKind
 */

import { idKinds } from '../id-kinds.gen.js';

/** @type {ReadonlyMap<string, IdKind>} */
const kinds = new Map(Object.entries(idKinds));

/** Where a name that is not an id is listed. */
const EXEMPTIONS = '`libs/oxlint/src/utils/branded-id-exemptions.js`';

/**
 * The kind of a name, if there is one.
 *
 * @param {string | undefined} name - A type name, such as `ProjectId`.
 * @returns {IdKind | undefined}
 */
export const kindOf = (name) => (name === undefined ? undefined : kinds.get(name));

/** The schemas the index lists, for the kinds not named `…Id`: `chatNameSchema`, `revisionBranchNameSchema`. */
const kindSchemas = new Set([...kinds.values()].flatMap(({ schema }) => (schema === undefined ? [] : [schema])));

/**
 * Whether a schema's name is one the index lists.
 *
 * @param {string} name - A schema's name, such as `chatNameSchema`.
 * @returns {boolean}
 */
export const isIndexedSchema = (name) => kindSchemas.has(name);

/**
 * The longest kind name a type name ends in, on a word's edge: `AfterTerminalRunId` → `RunId`.
 *
 * @param {string} name
 * @returns {string | undefined} `undefined` when it ends in no kind's name but its own.
 */
const kindEnding = (name) =>
  [...name.matchAll(/[A-Z][\da-z]*/gu)]
    .slice(1)
    .map(({ index }) => name.slice(index))
    .find((ending) => kinds.has(ending));

/** The most of a kind's summary a message carries. */
const SUMMARY_LENGTH = 110;

/**
 * What a kind names, short enough for a message: its first sentence, cut at a clause when it runs on.
 *
 * @param {IdKind} kind
 * @returns {string} With a leading space, or nothing for a kind with no doc comment.
 */
const aboutOf = ({ summary }) => {
  if (summary === undefined) {
    return '';
  }
  const clause = summary.length > SUMMARY_LENGTH ? /^.{20,109}(?=[,;:]\s)/u.exec(summary)?.[0] : undefined;
  return ` ${clause === undefined ? summary : `${clause}.`}`;
};

/**
 * Whether `file` may import from a kind's project: a package never names an app's kind, nor does a library.
 *
 * @param {IdKind} kind
 * @param {string | undefined} file
 * @returns {boolean}
 */
const isWithinReach = (kind, file) => !kind.project.startsWith('apps/') || file?.startsWith('apps/') !== false;

/**
 * How a kind is named and imported from `file`: its specifier, or its file inside its own project and where its package
 * does not export it.
 *
 * @param {object} input
 * @param {string} input.name
 * @param {IdKind} input.kind
 * @param {string | undefined} input.file - The workspace-relative path being linted.
 * @param {'type' | 'schema'} input.as
 * @returns {string}
 */
const importOf = ({ name, kind, file, as }) => {
  const imported = as === 'schema' ? (kind.schema ?? name) : name;
  const specifier = as === 'schema' && kind.schema !== undefined ? (kind.schemaImport ?? kind.import) : kind.import;
  const isLocal = file?.startsWith(`${kind.project}/`) === true;
  if (!isWithinReach(kind, file)) {
    return `\`${imported}\`, which only apps can import from \`${kind.project}\`: move the kind to the lowest project that names it`;
  }
  return specifier === undefined || specifier === false || isLocal
    ? `\`${imported}\` (\`${kind.file}\`)`
    : `\`${imported}\` (\`import ${as === 'schema' ? '' : 'type '}{ ${imported} } from '${specifier}'\`)`;
};

/**
 * How a value of a kind is made without a cast.
 *
 * @param {string | undefined} name - The kind.
 * @param {string | undefined} file - The workspace-relative path being linted.
 * @param {boolean} isTest - Whether the site is a test or a fixture.
 * @returns {string} A sentence with a leading space, or nothing for a kind the index does not hold.
 */
export const parseAdviceFor = (name, file, isTest) => {
  const kind = kindOf(name);
  if (name === undefined || kind?.schema === undefined) {
    return '';
  }
  const schema = importOf({ name, kind, file, as: 'schema' });
  return isTest
    ? ` Make one with \`exampleId(${kind.schema}, 'a')\` from \`@taucad/ids/testing\` and ${schema}.`
    : ` Parse it with ${schema}.`;
};

/**
 * What to type for an id of the kind its name suggests.
 *
 * @param {object} input
 * @param {string} input.name - The field, member or parameter as written.
 * @param {string | undefined} input.kindName - The kind the name suggests (`ProjectId`), or `undefined` for a bare `id`.
 * @param {string | undefined} input.file - The workspace-relative path being linted.
 * @param {'type' | 'schema'} input.as - Whether the site takes a type or a schema.
 * @returns {string} One to four sentences, each a thing to do.
 */
export const adviceFor = ({ name, kindName, file, as }) => {
  const verb = as === 'schema' ? 'Use' : 'Type it';
  const choose = as === 'schema' ? 'Use the schema of the kind' : 'Type it with the kind';
  const list = `if it is not an id, list it in ${EXEMPTIONS} with its class${as === 'schema' ? ' and `fields: true`' : ''}`;

  // One name can mean two entities (`tabId`: a filesystem tab or a browser pane's), so even the kind of the very name is
  // offered, never asserted.
  const ending = kindName === undefined || kindOf(kindName) !== undefined ? kindName : kindEnding(kindName);
  const endingKind = kindOf(ending);
  if (ending !== undefined && endingKind !== undefined) {
    return `If it is a \`${ending}\`, ${verb.toLowerCase()} ${importOf({ name: ending, kind: endingKind, file, as })}.${aboutOf(endingKind)} Otherwise give it its own kind, or, ${list}.`;
  }

  const closedSet = as === 'schema' ? ' A closed set is `z.enum`.' : '';
  if (kindName === undefined) {
    return `${choose} of what \`${name}\` names here; or, ${list}.${closedSet} TypeScript policy § 14 has the three tests.`;
  }
  return `No kind \`${kindName}\` exists. ${choose} of what it names; or declare \`${kindName}\` in its owner's kind module; or, ${list}.${closedSet} TypeScript policy § 14 has the three tests.`;
};
