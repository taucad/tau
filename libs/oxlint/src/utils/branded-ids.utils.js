/**
 * Shared definitions for the branded-id rules: `branded-id-field`, `branded-id-signature` and `id-declaration`
 * (TypeScript policy § 14, branded-ids blueprint § Lint rules). oxlint jsPlugins see syntax, not types, so the rules
 * hold the guarantee through a closed loop of names: an id field or signature refers to a kind or kind schema, and a
 * name that looks like a kind is declared only through `@taucad/ids`.
 *
 * @typedef {import('estree').Node} Node
 * @typedef {{ notIds?: string[]; snakeCase?: boolean }} IdNameOptions
 */

import { isIndexedSchema, kindOf } from './id-kinds.utils.js';

/**
 * A camel-case id name: `id`, `ids`, `ID`, `IDs`, `_id`, or a name ending in `Id`, `Ids`, `ID` or `IDs` after a
 * lowercase letter or digit.
 */
const CAMEL_ID_NAME = /^(?:id|ids|ID|IDs|_id)$|[\da-z](?:Id|Ids|ID|IDs)$/u;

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
  // An agent catalog key (`claude`, `codex`) a person picks from, not an id minted for one entity.
  'agentId',
  // A key of a kernel's `exports` declaration (`bom`, `pnp`, `gerber`), chosen by the kernel's author: a closed set per
  // kernel (the runtime types it as the literal union `ExportIds<Kernels>`), like a kernel id, not an id minted for one
  // entity.
  'exportId',
  // A transcoder or plugin its author names in its definition: a catalog key, like `agentId`. Not `kernelId`: the apps'
  // `KernelId` is a closed set, and only the runtime, which any kernel can join, holds one as text (listed by path in
  // `branded-id-exemptions.js`).
  'transcoderId',
  'pluginId',
]);

/** A DOM element id (`labelElementId`): React's `useId` or the author picks it, and it never leaves the page. */
const DOM_ELEMENT_ID = /ElementIds?$/u;

/**
 * The singular of a plural id name (`componentIds` → `componentId`), so a not-id's plural is not an id either.
 *
 * @param {string} name
 * @returns {string}
 */
export const singularOf = (name) => name.replace(/Ids$/u, 'Id').replace(/IDs$/u, 'ID');

/**
 * The last word of an id name, as an id name of its own: `hiddenComponentIds` → `componentId`, `frameId` → `frameId`.
 *
 * @param {string} name
 * @returns {string}
 */
const lastWordOf = (name) => {
  const word = /[A-Z]?[\da-z]+(?:Id|ID)$/u.exec(singularOf(name))?.[0] ?? name;
  return `${word.charAt(0).toLowerCase()}${word.slice(1)}`;
};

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
 * @returns {boolean} `true` for an id name that names no DOM element, whose singular is not listed in {@link NOT_IDS} or
 *   the `notIds` option, and whose last word (`componentId` in `hiddenComponentIds`) is not in {@link NOT_IDS} either,
 *   unless it names a kind (`electricalComponentId`).
 */
export const isIdName = (name, options) =>
  !NOT_IDS.has(singularOf(name)) &&
  (!NOT_IDS.has(lastWordOf(name)) || kindOf(suggestedKind(name)) !== undefined) &&
  !(options.notIds ?? []).includes(name) &&
  !(options.notIds ?? []).includes(singularOf(name)) &&
  !DOM_ELEMENT_ID.test(name) &&
  (CAMEL_ID_NAME.test(name) || (options.snakeCase === true && SNAKE_ID_NAME.test(name)));

/**
 * The name of the kind an id name suggests: `projectId` → `ProjectId`, `chatIds` → `ChatId`; `id` and `ids` name
 * no kind.
 *
 * @param {string} name - An id name.
 * @returns {string | undefined} The suggested kind, or `undefined` for a generic name.
 */
export const suggestedKind = (name) => {
  if (!/^[a-z][\da-z]*[A-Z]/u.test(name)) {
    return undefined;
  }
  const singular = name.replace(/IDs?$/u, (suffix) => suffix.replace('ID', 'Id')).replace(/Ids$/u, 'Id');
  return `${singular.charAt(0).toUpperCase()}${singular.slice(1)}`;
};

/** A schema whose name ends in `IdSchema`, `IdsSchema` or `DigestSchema`: a kind's schema by convention. */
export const KIND_SCHEMA_NAME = /(?:Id|Ids|Digest)Schema$/u;

/**
 * Methods that wrap a schema without changing what it holds. A bound on how many items an array holds (`min`, `max`,
 * `length`, `nonempty`) keeps its items' kind; on a string it unwraps to the `z.string()` it bounds, which is still a
 * schema built in place.
 */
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
  'min',
  'max',
  'length',
  'nonempty',
]);

/** The wrappers that bound how many items an array holds; on any other schema they change what it accepts. */
const BOUND_METHODS = new Set(['min', 'max', 'length', 'nonempty']);

/** The stored-read helper of `@taucad/ids` that wraps the schema it takes: the field still names its kind. */
const STORED_FIELD_FUNCTION = 'absentIfRefused';

/** `z.` functions that wrap the schema they take. */
const WRAPPER_FUNCTIONS = new Set(['array', 'optional', 'nullable', 'nullish', 'readonly']);

/**
 * Whether a call wraps the schema it takes as its first argument: `z.array(x)` or `absentIfRefused(x, …)`.
 *
 * @param {any} node
 * @param {string | undefined} zodName - The Zod function the call makes, if it makes one.
 * @returns {boolean}
 */
const isWrapperCall = (node, zodName) =>
  zodName === undefined
    ? node.type === 'CallExpression' && node.callee.type === 'Identifier' && node.callee.name === STORED_FIELD_FUNCTION
    : WRAPPER_FUNCTIONS.has(zodName);

/** `z.` functions that make a closed set. */
const CLOSED_SET_FUNCTIONS = new Set(['enum', 'literal', 'nativeEnum']);

/** Modules whose exports are Zod's: `zod`, its subpaths and the workspace's `zod-latest` alias. */
export const ZOD_MODULE = /^zod(?:-latest)?(?:\/|$)/u;

/**
 * The local names a module binds to Zod. `z` is always Zod's, whatever binds it, so neither a snippet with no import
 * nor a `z` re-exported through another module escapes.
 *
 * `moduleNamespaces` holds every other module's namespace import (`import * as v from './zod'`), the only receiver
 * through which `v.z.string()` reaches Zod.
 *
 * @typedef {{
 *   namespaces: Set<string>;
 *   moduleNamespaces: Set<string>;
 *   functions: Map<string, string>;
 *   importsZod: boolean;
 * }} ZodBindings
 * @returns {ZodBindings}
 */
export const createZodBindings = () => ({
  namespaces: new Set(['z']),
  moduleNamespaces: new Set(),
  functions: new Map(),
  importsZod: false,
});

/**
 * Record a module's imports in `bindings`: `import { z } from 'zod'` (renamed or not), `import * as Z from 'zod'`,
 * `import Z from 'zod'` and named functions such as `import { string } from 'zod'`.
 *
 * @param {ZodBindings} bindings
 * @param {any} node - An `ImportDeclaration`.
 */
export const observeZodImport = (bindings, node) => {
  const isZod = typeof node.source.value === 'string' && ZOD_MODULE.test(node.source.value);
  for (const specifier of node.specifiers) {
    const local = specifier.local.name;
    if (!isZod) {
      if (specifier.type === 'ImportNamespaceSpecifier') {
        bindings.moduleNamespaces.add(local);
      }
      continue;
    }
    bindings.importsZod = true;
    const imported =
      specifier.type === 'ImportSpecifier' ? (specifier.imported.name ?? specifier.imported.value) : undefined;
    if (imported === undefined || imported === 'z' || imported === 'default') {
      bindings.namespaces.add(local);
    } else {
      bindings.functions.set(local, imported);
    }
  }
};

/**
 * The Zod function a call makes: `z.string()` and `z.coerce.string()` through a Zod namespace, or `string()` through a
 * named import.
 *
 * @param {any} node
 * @param {ZodBindings} bindings
 * @returns {string | undefined} Zod's name for the function.
 */
export const zodFunctionName = (node, bindings) => {
  if (node.type !== 'CallExpression') {
    return undefined;
  }
  const { callee } = node;
  if (callee.type === 'Identifier') {
    return bindings.functions.get(callee.name);
  }
  if (callee.type !== 'MemberExpression' || callee.computed === true || callee.property.type !== 'Identifier') {
    return undefined;
  }
  let receiver = callee.object;
  if (
    receiver.type === 'MemberExpression' &&
    !receiver.computed &&
    receiver.property.type === 'Identifier' &&
    receiver.property.name === 'coerce'
  ) {
    receiver = receiver.object;
  }
  if (receiver.type === 'Identifier') {
    return bindings.namespaces.has(receiver.name) ? callee.property.name : undefined;
  }
  // `v.z.string()`: Zod's namespace reached through a namespace import of a local wrapper (`import * as v from './zod'`)
  // or of Zod itself (`import * as zod from 'zod'`). Any other value's `.z` member is not Zod's.
  const isWrappedNamespace =
    receiver.type === 'MemberExpression' &&
    !receiver.computed &&
    receiver.object.type === 'Identifier' &&
    (bindings.moduleNamespaces.has(receiver.object.name) || bindings.namespaces.has(receiver.object.name)) &&
    receiver.property.type === 'Identifier' &&
    receiver.property.name === 'z';
  return isWrappedNamespace ? callee.property.name : undefined;
};

/**
 * Strip type-only expression wrappers: `x as T`, `x satisfies T`, `x!` and `<T>x`.
 *
 * @param {any} node
 * @returns {any}
 */
export const stripTypeWrappers = (node) => {
  let current = node;
  while (
    current.type === 'TSAsExpression' ||
    current.type === 'TSSatisfiesExpression' ||
    current.type === 'TSNonNullExpression' ||
    current.type === 'TSTypeAssertion'
  ) {
    current = current.expression;
  }
  return current;
};

/**
 * Strip the wrappers that leave a schema's contents alone: `.optional()`, `.array()`, `z.array(x)` and the rest.
 *
 * @param {any} node - A schema expression.
 * @param {ZodBindings} bindings
 * @returns {any} The innermost schema.
 */
export const unwrapSchema = (node, bindings) => {
  let current = stripTypeWrappers(node);
  for (;;) {
    const zodName = zodFunctionName(current, bindings);
    if (isWrapperCall(current, zodName)) {
      const [inner] = current.arguments;
      if (inner === undefined || inner.type === 'SpreadElement') {
        return current;
      }
      current = stripTypeWrappers(inner);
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
 * The Zod function a schema built in place starts at: `string` for `z.string().min(1)`.
 *
 * @param {any} node
 * @param {ZodBindings} bindings
 * @returns {string | undefined} `undefined` for anything but a method chain that starts at a Zod call.
 */
const zodRootName = (node, bindings) => {
  let current = stripTypeWrappers(node);
  for (;;) {
    if (current.type !== 'CallExpression') {
      return undefined;
    }
    const name = zodFunctionName(current, bindings);
    if (name !== undefined) {
      return name;
    }
    if (current.callee.type !== 'MemberExpression') {
      return undefined;
    }
    current = current.callee.object;
  }
};

/**
 * Whether an expression is a Zod schema built in place: a method chain that starts at a Zod call.
 *
 * @param {any} node
 * @param {ZodBindings} bindings
 * @returns {boolean}
 */
export const isZodRooted = (node, bindings) => zodRootName(node, bindings) !== undefined;

/** `z.` functions that make a number. A number is never a branded id: kinds are strings. */
const NUMERIC_FUNCTIONS = new Set([
  'number',
  'int',
  'int32',
  'uint32',
  'int64',
  'uint64',
  'float32',
  'float64',
  'bigint',
]);

/** Methods that check a number, or name it, and leave it one. */
const NUMERIC_METHODS = new Set([
  'int',
  'safe',
  'finite',
  'positive',
  'negative',
  'nonnegative',
  'nonpositive',
  'gt',
  'gte',
  'lt',
  'lte',
  'multipleOf',
  'step',
  'refine',
  'superRefine',
]);

/**
 * Whether `node`, unwrapped, is a numeric schema built in place: `z.number()`, `z.int().positive()`, `z.array(z.bigint())`.
 * One with any other method (`.transform(String)`, `.or(z.string())`, `.pipe(…)`) may hold text, so it is not.
 *
 * @param {any} node - A schema expression.
 * @param {ZodBindings} bindings
 * @returns {boolean}
 */
export const isNumericSchema = (node, bindings) => {
  let current = unwrapSchema(node, bindings);
  for (;;) {
    const name = zodFunctionName(current, bindings);
    if (name !== undefined) {
      return NUMERIC_FUNCTIONS.has(name);
    }
    const isNumericMethod =
      current.type === 'CallExpression' &&
      current.callee.type === 'MemberExpression' &&
      !current.callee.computed &&
      NUMERIC_METHODS.has(current.callee.property.name);
    if (!isNumericMethod) {
      return false;
    }
    current = unwrapSchema(current.callee.object, bindings);
  }
};

/**
 * The name an identifier or non-computed member reference ends in.
 *
 * @param {any} node
 * @returns {string | undefined}
 */
export const referenceName = (node) => {
  if (node.type === 'Identifier') {
    return node.name;
  }
  return node.type === 'MemberExpression' && !node.computed && node.property.type === 'Identifier'
    ? node.property.name
    : undefined;
};

/**
 * Whether `node`, unwrapped, is a reference to a kind's schema: an identifier or member named `…IdSchema`,
 * `…IdsSchema` or `…DigestSchema`, one the kind index lists under another name (`chatNameSchema`), a `z.union` of such
 * references (a value that is one of several kinds, such as a stored name that is a current id or the legacy id an
 * earlier build wrote), or any schema piped into one. A union's member may be a closed set instead: an id, or a fixed
 * word that stands for none.
 *
 * @param {any} node - A schema expression.
 * @param {ZodBindings} bindings
 * @returns {boolean}
 */
export const isKindSchemaReference = (node, bindings) => {
  const inner = unwrapSchema(node, bindings);
  if (zodFunctionName(inner, bindings) === 'union') {
    const [members] = inner.arguments;
    return (
      members?.type === 'ArrayExpression' &&
      members.elements.length > 0 &&
      members.elements.every(
        (/** @type {any} */ member) =>
          member !== null &&
          member.type !== 'SpreadElement' &&
          (isKindSchemaReference(member, bindings) || isClosedSetSchema(member, bindings)),
      ) &&
      !boundsOtherThanAnArray(node, bindings)
    );
  }
  /* `z.string().describe('…').pipe(kindSchema)`: a tool's field says to a model what it must send, and parses to the kind. */
  if (
    inner.type === 'CallExpression' &&
    inner.callee.type === 'MemberExpression' &&
    !inner.callee.computed &&
    inner.callee.property.type === 'Identifier' &&
    inner.callee.property.name === 'pipe' &&
    inner.arguments.length === 1 &&
    inner.arguments[0].type !== 'SpreadElement'
  ) {
    return isKindSchemaReference(inner.arguments[0], bindings) && !boundsOtherThanAnArray(node, bindings);
  }
  const name = referenceName(inner);
  return (
    name !== undefined &&
    (KIND_SCHEMA_NAME.test(name) || isIndexedSchema(name)) &&
    !boundsOtherThanAnArray(node, bindings)
  );
};

/**
 * The wrapper method a call makes (`x.optional()`, `x.min(1)`), if it is one.
 *
 * @param {any} node
 * @returns {string | undefined}
 */
const wrapperMethodOf = (node) =>
  node.type === 'CallExpression' &&
  node.callee.type === 'MemberExpression' &&
  !node.callee.computed &&
  node.callee.property.type === 'Identifier' &&
  WRAPPER_METHODS.has(node.callee.property.name)
    ? node.callee.property.name
    : undefined;

/**
 * Whether a schema expression is an array: `z.array(x)`, `x.array()` or a reference named `…IdsSchema`, under any
 * wrappers.
 *
 * @param {any} node
 * @param {ZodBindings} bindings
 * @returns {boolean}
 */
const isArraySchema = (node, bindings) => {
  let current = stripTypeWrappers(node);
  for (;;) {
    const name = referenceName(current);
    if (name !== undefined) {
      /* A kind's array schema (`projectIdsSchema`) bounds its length, never its ids. */
      return name.endsWith('IdsSchema');
    }
    const zodName = zodFunctionName(current, bindings);
    if (zodName !== undefined) {
      return zodName === 'array';
    }
    const method = wrapperMethodOf(current);
    if (method === undefined) {
      return false;
    }
    if (method === 'array') {
      return true;
    }
    current = current.callee.object;
  }
};

/**
 * Whether a schema expression bounds (`min`, `max`, `length`, `nonempty`) anything but an array: a bounded kind
 * schema (`messageIdSchema.max(64)`) accepts less than its kind, so it is not that kind's schema.
 *
 * @param {any} node - A schema expression.
 * @param {ZodBindings} bindings
 * @returns {boolean}
 */
const boundsOtherThanAnArray = (node, bindings) => {
  let current = stripTypeWrappers(node);
  for (;;) {
    const zodName = zodFunctionName(current, bindings);
    if (isWrapperCall(current, zodName)) {
      const [inner] = current.arguments;
      if (inner === undefined || inner.type === 'SpreadElement') {
        return false;
      }
      current = stripTypeWrappers(inner);
      continue;
    }
    const method = zodName === undefined ? wrapperMethodOf(current) : undefined;
    if (method === undefined) {
      return false;
    }
    if (BOUND_METHODS.has(method) && !isArraySchema(current.callee.object, bindings)) {
      return true;
    }
    current = current.callee.object;
  }
};

/**
 * Whether `node`, unwrapped, is a closed set: `z.enum`, `z.literal`, `z.nativeEnum` or a `z.union` of closed sets.
 *
 * @param {any} node - A schema expression.
 * @param {ZodBindings} bindings
 * @returns {boolean}
 */
export const isClosedSetSchema = (node, bindings) => {
  const inner = unwrapSchema(node, bindings);
  const name = zodFunctionName(inner, bindings);
  if (name === undefined) {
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
    members.elements.every(
      (/** @type {any} */ member) =>
        member !== null && member.type !== 'SpreadElement' && isClosedSetSchema(member, bindings),
    )
  );
};
