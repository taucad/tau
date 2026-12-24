/**
 * @typedef {import('eslint').Rule.RuleModule} RuleModule
 * @typedef {import('../utils/branded-ids.utils.js').IdNameOptions} IdNameOptions
 */

import {
  createZodBindings,
  idNameOptionsSchema,
  isClosedSetSchema,
  isIdName,
  isKindSchemaReference,
  isNumericSchema,
  isZodRooted,
  ZOD_MODULE,
  observeZodImport,
  referenceName,
  stripTypeWrappers,
  suggestedKind,
  unwrapSchema,
  zodFunctionName,
} from '../utils/branded-ids.utils.js';
import { exemptionKey, exemptionOf, isReportingExemptions } from '../utils/id-exemption.utils.js';
import { adviceFor } from '../utils/id-kinds.utils.js';
import { idScope, workspacePath } from '../utils/id-scope.utils.js';

/** Zod functions whose first argument is an object's shape. */
const OBJECT_FUNCTIONS = new Set(['object', 'strictObject', 'looseObject']);

/** Methods whose first argument extends a schema's shape, on any receiver. */
const EXTEND_METHODS = new Set(['extend', 'safeExtend']);

/** The longest `found` text a report quotes. */
const MAX_FOUND_LENGTH = 60;

/**
 * The key of a non-computed property: an identifier or a string literal.
 *
 * @param {any} property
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
 * The schema a property holds: its value, or the single expression a getter returns. A method holds none.
 *
 * @param {any} property
 * @returns {any}
 */
const heldValue = (property) => {
  if (property.kind === 'get') {
    const body = property.value.body?.body ?? [];
    const returned = body.find((/** @type {any} */ statement) => statement.type === 'ReturnStatement');
    return returned?.argument ?? undefined;
  }
  return property.kind === 'init' && !property.method ? property.value : undefined;
};

/** @type {RuleModule} */
export const brandedIdFieldRule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        "Require an id field in a Zod object to use its kind's schema (TypeScript policy § 14). A field named like an " +
        'id whose value is a Zod schema built in place, or a shared schema that is not a kind, is reported: in a Zod ' +
        'object or extend call, and in any other object literal (a shape kept in a variable): values built with Zod in a ' +
        'module that imports it, and values named like a schema anywhere. A numeric field is not an id, and neither is a ' +
        "name `branded-id-exemptions.js` lists for the file's fields. A re-export of Zod is reported too.",
    },
    messages: {
      inlineId: '`{{key}}` holds an id, checked by `{{found}}`. {{advice}}',
      exempt: '`{{key}}` is exempt as {{exemption}}.',
      zodReexport:
        'Import Zod from `zod` where it is used; a re-export hides which names are Zod from the branded-id rules.',
      notAKind:
        "`{{key}}` holds an id, and `{{found}}` is not a kind's schema (one is named `…IdSchema`, `…IdsSchema` or `…DigestSchema`). {{advice}}",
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
    const bindings = createZodBindings();
    /** Local names bound to a Zod schema built in place (`const nonEmptyString = z.string().min(1)`). */
    const zodConsts = new Set();
    /** The ones of them that make a number, which is never a branded id. */
    const numericConsts = new Set();
    /** @type {any[]} */
    const properties = [];

    /**
     * Whether an object literal is the shape a Zod object or extend call takes.
     *
     * @param {any} object
     * @returns {boolean}
     */
    const isShape = (object) => {
      let child = object;
      let { parent } = object;
      while (
        parent?.type === 'TSAsExpression' ||
        parent?.type === 'TSSatisfiesExpression' ||
        parent?.type === 'TSTypeAssertion'
      ) {
        child = parent;
        ({ parent } = parent);
      }
      if (parent?.type !== 'CallExpression' || parent.arguments[0] !== child) {
        return false;
      }
      const zodName = zodFunctionName(parent, bindings);
      if (zodName !== undefined) {
        return OBJECT_FUNCTIONS.has(zodName);
      }
      return (
        parent.callee.type === 'MemberExpression' &&
        !parent.callee.computed &&
        parent.callee.property.type === 'Identifier' &&
        EXTEND_METHODS.has(parent.callee.property.name)
      );
    };

    /**
     * What an id field's value is: `inlineId` for a Zod schema built in place, `notAKind` for a reference to a
     * schema that is not a kind's, and `undefined` for a kind schema, a closed set, or a value the rule cannot judge.
     *
     * @param {any} value
     * @param {boolean} inShape
     * @returns {'inlineId' | 'notAKind' | undefined}
     */
    const classify = (value, inShape) => {
      if (
        isKindSchemaReference(value, bindings) ||
        isClosedSetSchema(value, bindings) ||
        isNumericSchema(value, bindings)
      ) {
        return undefined;
      }
      const inner = unwrapSchema(value, bindings);
      const name = referenceName(inner);
      if (name !== undefined && numericConsts.has(name)) {
        return undefined;
      }
      if (isZodRooted(value, bindings) || isZodRooted(inner, bindings)) {
        return 'inlineId';
      }
      if (name === undefined) {
        return undefined;
      }
      return inShape || zodConsts.has(name) || name.endsWith('Schema') ? 'notAKind' : undefined;
    };

    /**
     * Report a re-export of Zod: through it a module would bind Zod under names the rules cannot see.
     *
     * @param {any} node - An `ExportAllDeclaration` or `ExportNamedDeclaration`.
     */
    const reportZodReexport = (node) => {
      const source = node.source?.value;
      if (typeof source === 'string' && ZOD_MODULE.test(source)) {
        context.report({ node, messageId: 'zodReexport' });
        return;
      }
      // A local wrapper: `export const z = base` or `export { zod }` of a namespace imported from Zod.
      const isZodNamespace = (/** @type {any} */ value) =>
        bindings.importsZod && value?.type === 'Identifier' && bindings.namespaces.has(value.name);
      const declarators = node.declaration?.type === 'VariableDeclaration' ? node.declaration.declarations : [];
      if (source !== undefined) {
        return;
      }
      const viaConst = declarators.some((/** @type {any} */ declarator) => isZodNamespace(declarator.init));
      const viaSpecifier = (node.specifiers ?? []).some((/** @type {any} */ specifier) =>
        isZodNamespace(specifier.local),
      );
      if (viaConst === true || viaSpecifier === true) {
        context.report({ node, messageId: 'zodReexport' });
      }
    };

    return {
      ImportDeclaration(node) {
        observeZodImport(bindings, node);
      },
      ExportAllDeclaration(/** @type {any} */ node) {
        reportZodReexport(node);
      },
      ExportNamedDeclaration(/** @type {any} */ node) {
        reportZodReexport(node);
      },
      VariableDeclarator(/** @type {any} */ node) {
        if (node.id.type === 'Identifier' && node.init !== null && node.init !== undefined) {
          properties.push({ zodConst: node.id.name, init: node.init });
        }
      },
      Property(/** @type {any} */ property) {
        if (property.parent?.type === 'ObjectExpression') {
          properties.push({ property });
        }
      },
      'Program:exit'() {
        for (const entry of properties) {
          if (entry.zodConst !== undefined && isZodRooted(entry.init, bindings)) {
            zodConsts.add(entry.zodConst);
            if (isNumericSchema(entry.init, bindings)) {
              numericConsts.add(entry.zodConst);
            }
          }
        }
        for (const { property } of properties) {
          if (property === undefined) {
            continue;
          }
          const key = keyName(property);
          const value = heldValue(property);
          if (key === undefined || value === undefined || !isIdName(key, options)) {
            continue;
          }
          const inShape = isShape(property.parent);
          const finding = classify(value, inShape);
          // Outside a shape, a module that does not import Zod is judged only on values named like a schema.
          if (!inShape && !bindings.importsZod && finding === 'inlineId') {
            continue;
          }
          if (finding === undefined) {
            continue;
          }
          const exemption = exemptionOf({ name: key, filename: context.filename, site: 'field' });
          if (exemption !== undefined) {
            if (isReportingExemptions()) {
              context.report({
                node: property,
                messageId: 'exempt',
                data: { key, exemption: exemptionKey(exemption) },
              });
            }
            continue;
          }
          const text = sourceCode.getText(stripTypeWrappers(value));
          const found = text.length > MAX_FOUND_LENGTH ? `${text.slice(0, MAX_FOUND_LENGTH - 1)}…` : text;
          const advice = adviceFor({
            name: key,
            kindName: suggestedKind(key),
            file: workspacePath(context.filename),
            as: 'schema',
          });
          context.report({ node: property, messageId: finding, data: { key, found, advice } });
        }
      },
    };
  },
};
