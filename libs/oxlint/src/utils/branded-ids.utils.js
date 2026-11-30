/**
 * Shared definitions for the branded-id rules: `branded-id-field`, `branded-id-signature` and `id-declaration`
 * (TypeScript policy § 14, branded-ids blueprint § Lint rules). oxlint jsPlugins see syntax, not types, so the rules
 * hold the guarantee through a closed loop of names: an id field or signature refers to a kind or kind schema, and a
 * name that looks like a kind is declared only through `@taucad/ids`.
 *
 * @typedef {import('estree').Node} Node
 * @typedef {{ notIds?: string[]; snakeCase?: boolean }} IdNameOptions
 */

/** A camel-case id name: `id`, `ids`, or a name ending in `Id`, `Ids` or `ID` after a lowercase letter or digit. */
const CAMEL_ID_NAME = /^(?:id|ids)$|[\da-z](?:Id|Ids|ID)$/u;

/** A snake-case id name (`tool_call_id`). Skipped unless `snakeCase` is set: these mirror third-party payloads. */
const SNAKE_ID_NAME = /^[a-z][\da-z]*(?:_[\da-z]+)*_id$/u;

/**
 * Names that look like ids but are not. Each is chosen by an author or a catalog as content, not minted by one
 * authority to name one entity (branded-ids census, "Names that are not ids"); add a name here only with that reason
 * shown for it. They live here rather than in the rules' options
 * in `.oxlintrc.json` because an oxlint override that sets only a severity drops a rule's options, and every
 * not-yet-migrated project has such an override. The `notIds` option adds to this list for one configuration.
 */
export const NOT_IDS = new Set([
  'componentId',
  'optionId',
  'materialId',
  'frameId',
  'pageId',
  'settingId',
  'promptId',
  'animationId',
  'slotId',
  'unitId',
  'canvasId',
  'filamentId',
  'queueId',
]);

/** The JSON schema of the `notIds` and `snakeCase` options rules 1 and 2 share. */
export const idNameOptionsSchema = {
  type: 'object',
  properties: {
    notIds: { type: 'array', items: { type: 'string' } },
    snakeCase: { type: 'boolean' },
  },
  additionalProperties: false,
};

/**
 * Whether `name` names an id under the rule's options.
 *
 * @param {string} name - A property, parameter or field name.
 * @param {IdNameOptions} options - The rule's options.
 * @returns {boolean} `true` for an id name not listed in {@link NOT_IDS} or the `notIds` option.
 */
export const isIdName = (name, options) =>
  !NOT_IDS.has(name) &&
  !(options.notIds ?? []).includes(name) &&
  (CAMEL_ID_NAME.test(name) || (options.snakeCase === true && SNAKE_ID_NAME.test(name)));

/**
 * The name of the kind an id name suggests: `projectId` → `ProjectId`, `chatIds` → `ChatId`; `id` and `ids` name
 * no kind.
 *
 * @param {string} name - An id name.
 * @returns {string | undefined} The suggested kind, or `undefined` for a generic name.
 */
export const suggestedKind = (name) => {
  if (name === 'id' || name === 'ids' || !/^[a-z]/u.test(name)) {
    return undefined;
  }
  const singular = name.endsWith('Ids') ? name.slice(0, -1) : name.replace(/ID$/u, 'Id');
  return `${singular.charAt(0).toUpperCase()}${singular.slice(1)}`;
};

/** A schema whose name ends in `IdSchema`, `IdsSchema` or `DigestSchema`: a kind's schema by convention. */
export const KIND_SCHEMA_NAME = /(?:Id|Ids|Digest)Schema$/u;

/** Methods that wrap a schema without changing what it holds. */
const WRAPPER_METHODS = new Set([
  'optional',
  'nullable',
  'nullish',
  'array',
  'describe',
  'default',
  'readonly',
  'meta',
  'catch',
]);

/** `z.` functions that wrap the schema they take. */
const WRAPPER_FUNCTIONS = new Set(['array', 'optional', 'nullable', 'nullish', 'readonly']);

/** `z.` functions that make a closed set. */
const CLOSED_SET_FUNCTIONS = new Set(['enum', 'literal', 'nativeEnum']);

/**
 * `z.<name>(…)`: a call of a member of the identifier `z`.
 *
 * @param {Node} node
 * @returns {string | undefined} The member's name.
 */
export const zodFunctionName = (node) =>
  node.type === 'CallExpression' &&
  node.callee.type === 'MemberExpression' &&
  !node.callee.computed &&
  node.callee.object.type === 'Identifier' &&
  node.callee.object.name === 'z' &&
  node.callee.property.type === 'Identifier'
    ? node.callee.property.name
    : undefined;

/**
 * Strip the wrappers that leave a schema's contents alone: `.optional()`, `.array()`, `z.array(x)` and the rest.
 *
 * @param {Node} node - A schema expression.
 * @returns {Node} The innermost schema.
 */
export const unwrapSchema = (node) => {
  let current = node;
  for (;;) {
    const zodName = zodFunctionName(current);
    if (current.type === 'CallExpression' && zodName !== undefined && WRAPPER_FUNCTIONS.has(zodName)) {
      const [inner] = current.arguments;
      if (inner === undefined || inner.type === 'SpreadElement') {
        return current;
      }
      current = inner;
      continue;
    }
    if (
      current.type === 'CallExpression' &&
      zodName === undefined &&
      current.callee.type === 'MemberExpression' &&
      !current.callee.computed &&
      current.callee.property.type === 'Identifier' &&
      WRAPPER_METHODS.has(current.callee.property.name)
    ) {
      current = current.callee.object;
      continue;
    }
    return current;
  }
};

/**
 * Whether `node`, unwrapped, is a reference to a kind's schema: an identifier or member named `…IdSchema`,
 * `…IdsSchema` or `…DigestSchema`.
 *
 * @param {Node} node - A schema expression.
 * @returns {boolean}
 */
export const isKindSchemaReference = (node) => {
  const inner = unwrapSchema(node);
  if (inner.type === 'Identifier') {
    return KIND_SCHEMA_NAME.test(inner.name);
  }
  return (
    inner.type === 'MemberExpression' &&
    !inner.computed &&
    inner.property.type === 'Identifier' &&
    KIND_SCHEMA_NAME.test(inner.property.name)
  );
};

/**
 * Whether `node`, unwrapped, is a closed set: `z.enum`, `z.literal`, `z.nativeEnum` or a `z.union` of closed sets.
 *
 * @param {Node} node - A schema expression.
 * @returns {boolean}
 */
export const isClosedSetSchema = (node) => {
  const inner = unwrapSchema(node);
  const name = zodFunctionName(inner);
  if (name === undefined || inner.type !== 'CallExpression') {
    return false;
  }
  if (CLOSED_SET_FUNCTIONS.has(name)) {
    return true;
  }
  const [members] = inner.arguments;
  return (
    name === 'union' &&
    members?.type === 'ArrayExpression' &&
    members.elements.length > 0 &&
    members.elements.every((member) => member !== null && member.type !== 'SpreadElement' && isClosedSetSchema(member))
  );
};

/** Files the rules leave alone except for `id-declaration`'s cast clause: tests, fixtures, scripts, e2e and generated code. */
const NON_SOURCE =
  /\.(?:test|spec|test-d|bench|stories)\.[cm]?[jt]sx?$|(?:^|\/)testing\/|(?:^|\/)scripts\/|(?:^|\/)[^/]+-e2e\/|(?:^|\/)generated\/|\.gen\.ts$/u;

/** Generated code and declaration files are never linted for ids. */
const GENERATED = /(?:^|\/)generated\/|\.gen\.ts$|\.d\.[cm]?ts$/u;

/**
 * The workspace-relative path of a file under `apps/`, `libs/` or `packages/`.
 *
 * @param {string} filename - `context.filename`, absolute or workspace-relative.
 * @returns {string | undefined} The path from `apps/`, `libs/` or `packages/`, or `undefined` outside them.
 */
export const workspacePath = (filename) =>
  /^(?:.*?\/)?((?:apps|libs|packages)\/.+)$/u.exec(filename.replaceAll('\\', '/'))?.[1];

/**
 * How the branded-id rules treat a file.
 *
 * @param {string} filename - `context.filename`.
 * @returns {'source' | 'test' | 'helper' | 'none'} `source` for a file every clause applies to, `test` for one only
 *   the cast clause applies to, `helper` for `libs/ids/src`, and `none` outside `apps/`, `libs/` and `packages/`.
 */
export const idScope = (filename) => {
  const path = workspacePath(filename);
  if (path === undefined || GENERATED.test(path)) {
    return 'none';
  }
  if (path.startsWith('libs/ids/src/')) {
    return 'helper';
  }
  return NON_SOURCE.test(path) ? 'test' : 'source';
};
