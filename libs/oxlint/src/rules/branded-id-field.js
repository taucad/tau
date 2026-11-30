/**
 * @typedef {import('eslint').Rule.RuleModule} RuleModule
 * @typedef {import('estree').Node} Node
 * @typedef {import('estree').Property} Property
 * @typedef {import('../utils/branded-ids.utils.js').IdNameOptions} IdNameOptions
 */

import {
  idNameOptionsSchema,
  idScope,
  isClosedSetSchema,
  isIdName,
  isKindSchemaReference,
  unwrapSchema,
  zodFunctionName,
} from '../utils/branded-ids.utils.js';

/** Zod functions whose first argument is an object's shape. */
const OBJECT_FUNCTIONS = new Set(['object', 'strictObject', 'looseObject']);

/** Methods that extend a schema's shape. */
const EXTEND_METHODS = new Set(['extend', 'safeExtend']);

/** The longest `found` text a report quotes. */
const MAX_FOUND_LENGTH = 60;

/**
 * Whether `call` takes a Zod object shape as its first argument: `z.object({…})`, `z.strictObject({…})`,
 * `z.looseObject({…})`, or `.extend({…})` / `.safeExtend({…})` on an identifier ending in `Schema`.
 *
 * @param {Node} call
 * @returns {boolean}
 */
const takesShape = (call) => {
  if (call.type !== 'CallExpression') {
    return false;
  }
  const zodName = zodFunctionName(call);
  if (zodName !== undefined) {
    return OBJECT_FUNCTIONS.has(zodName);
  }
  return (
    call.callee.type === 'MemberExpression' &&
    !call.callee.computed &&
    call.callee.property.type === 'Identifier' &&
    EXTEND_METHODS.has(call.callee.property.name) &&
    call.callee.object.type === 'Identifier' &&
    call.callee.object.name.endsWith('Schema')
  );
};

/**
 * The key of a non-computed property: an identifier or a string literal.
 *
 * @param {Property} property
 * @returns {string | undefined}
 */
const keyName = (property) => {
  if (property.computed) {
    return undefined;
  }
  if (property.key.type === 'Identifier') {
    return property.key.name;
  }
  return property.key.type === 'Literal' && typeof property.key.value === 'string' ? property.key.value : undefined;
};

/**
 * Whether a method chain starts at a `z.` call: `z.string().min(1)`, `z.string().regex(…)`.
 *
 * @param {Node} node
 * @returns {boolean}
 */
const zodRooted = (node) => {
  let current = node;
  while (current.type === 'CallExpression' && current.callee.type === 'MemberExpression') {
    if (zodFunctionName(current) !== undefined) {
      return true;
    }
    current = current.callee.object;
  }
  return false;
};

/**
 * Whether `property` is a member of the shape a Zod object call takes.
 *
 * @param {Property} property
 * @returns {boolean}
 */
const isShapeProperty = (property) => {
  const shape = /** @type {Node} */ (property).parent;
  const call = shape?.parent;
  return (
    shape?.type === 'ObjectExpression' &&
    call !== undefined &&
    takesShape(call) &&
    call.type === 'CallExpression' &&
    call.arguments[0] === shape
  );
};

/**
 * What an id field's value is: `inlineId` for a `z.` schema, `notAKind` for a reference to a schema that is not a
 * kind's, and `undefined` for a kind schema, a closed set, or a value the rule cannot judge (a factory call).
 *
 * @param {Node} value
 * @returns {'inlineId' | 'notAKind' | undefined}
 */
const classify = (value) => {
  if (isKindSchemaReference(value) || isClosedSetSchema(value)) {
    return undefined;
  }
  const inner = unwrapSchema(value);
  if (inner.type === 'CallExpression') {
    return zodFunctionName(inner) !== undefined || zodRooted(inner) ? 'inlineId' : undefined;
  }
  return inner.type === 'Identifier' || inner.type === 'MemberExpression' ? 'notAKind' : undefined;
};

/** @type {RuleModule} */
export const brandedIdFieldRule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        "Require an id field in a Zod object to use its kind's schema (TypeScript policy § 14). A field named like an " +
        'id whose value is an inline `z.` schema or a shared schema that is not a kind is reported.',
    },
    messages: {
      inlineId:
        "`{{key}}` holds an id: use its kind's schema ({{suggestion}} from the module that owns it) instead of `{{found}}`.",
      notAKind:
        "`{{key}}` holds an id: `{{found}}` is not an id kind's schema. Use the kind's schema ({{suggestion}} from the module that owns it); a kind schema's name ends in `IdSchema`, `IdsSchema` or `DigestSchema`.",
    },
    schema: [idNameOptionsSchema],
  },
  create(context) {
    if (idScope(context.filename) !== 'source') {
      return {};
    }
    /** @type {IdNameOptions} */
    const options = context.options[0] ?? {};
    const { sourceCode } = context;

    return {
      /** @param {Property} property */
      Property(property) {
        const key = keyName(property);
        if (key === undefined || !isIdName(key, options) || !isShapeProperty(property)) {
          return;
        }
        const finding = classify(property.value);
        if (finding === undefined) {
          return;
        }
        const text = sourceCode.getText(property.value);
        const found = text.length > MAX_FOUND_LENGTH ? `${text.slice(0, MAX_FOUND_LENGTH - 1)}…` : text;
        const stem = key.endsWith('Ids') ? key.slice(0, -1) : key;
        const suggestion = key === 'id' || key === 'ids' ? 'the one' : `\`${stem}Schema\``;
        context.report({ node: property, messageId: finding, data: { key, found, suggestion } });
      },
    };
  },
};
