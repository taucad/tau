/**
 * @typedef {import('eslint').Rule.RuleModule} RuleModule
 */

import { KIND_SCHEMA_NAME, idScope, isClosedSetSchema, isKindSchemaReference } from '../utils/branded-ids.utils.js';

/** The module that declares the helper. */
const HELPER_MODULE = '@taucad/ids';

/** A type whose name says it is an id kind: it ends in `Id` or `Ids` after a lowercase letter or digit, or in `Digest`. */
const KIND_TYPE_NAME = /[\da-z](?:Id|Ids)$|Digest$/u;

/** A type alias that must be a kind or a closed set: its name ends in `Id` or `Digest`. */
const KIND_ALIAS_NAME = /[\da-z](?:Id|Digest)$/u;

/** Utility types that narrow a closed set to a closed set. */
const CLOSED_SET_UTILITIES = new Set(['Extract', 'Exclude', 'NonNullable']);

/**
 * Whether a type is a closed set: a literal, a union of closed sets, `(typeof x)[number]` or another indexed access,
 * `keyof typeof x`, or `Extract<…>`.
 *
 * @param {any} type
 * @returns {boolean}
 */
const isClosedSetType = (type) => {
  switch (type.type) {
    case 'TSLiteralType':
    case 'TSIndexedAccessType': {
      return true;
    }
    case 'TSTypeOperator': {
      return type.operator === 'keyof';
    }
    case 'TSUnionType': {
      return type.types.every(isClosedSetType);
    }
    case 'TSTypeReference': {
      return type.typeName.type === 'Identifier' && CLOSED_SET_UTILITIES.has(type.typeName.name);
    }
    default: {
      return false;
    }
  }
};

/**
 * The identifier name of a type reference, `ProjectId` for `ProjectId`, `ns.ProjectId` and `ProjectId[]`.
 *
 * @param {any} type
 * @returns {string | undefined}
 */
const referencedTypeName = (type) => {
  if (type.type === 'TSArrayType') {
    return referencedTypeName(type.elementType);
  }
  if (type.type === 'TSTypeOperator' && type.operator === 'readonly' && type.typeAnnotation !== undefined) {
    return referencedTypeName(type.typeAnnotation);
  }
  if (type.type !== 'TSTypeReference') {
    return undefined;
  }
  if (type.typeName.type === 'Identifier') {
    return type.typeName.name;
  }
  return type.typeName.type === 'TSQualifiedName' ? type.typeName.right.name : undefined;
};

/** @type {RuleModule} */
export const idDeclarationRule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Allow id kinds to be declared only through the `@taucad/ids` helper (TypeScript policy § 14): no `.brand()` ' +
        'outside it, no cast to an id, and kinds, kind schemas and names that look like kinds in their one shape.',
    },
    messages: {
      brandOutsideHelper:
        '`.brand()` makes an id kind outside `@taucad/ids`. Declare the kind with `Id<…>` and its schema with `idSchema(…)`.',
      castToId:
        "`{{type}}` is an id kind: a value gets it only by parsing with its schema or from its owner's mint, never by a cast.",
      aliasShape:
        "`Id<…>` declares a kind only as the whole of `export type Name = Id<'Name'>` (or `Id<'Name', Base>`), with the brand equal to the alias name.",
      schemaShape:
        '`idSchema(…)` makes a kind schema only as the initializer of a `const` annotated `IdSchema<Kind>`, with `Kind` declared in this module.',
      kindName:
        '`{{name}}` is named like an id kind but is not one. Declare a kind with `Id<…>` and its schema with `idSchema(…)`, or make it a closed set (`z.enum`, a literal union).',
    },
    schema: [],
  },
  create(context) {
    const scope = idScope(context.filename);
    if (scope === 'none' || scope === 'helper') {
      return {};
    }
    const { sourceCode } = context;
    const isSource = scope === 'source';
    /** Local names bound to the helper's `Id`, `IdSchema` and `idSchema`; a name bound elsewhere is not the helper's. */
    const helperNames = new Map([
      ['Id', true],
      ['IdSchema', true],
      ['idSchema', true],
    ]);
    /** Type aliases declared in this module, and the ones declared as `Id<…>`. */
    const declaredTypes = new Set();
    const declaredKinds = new Set();
    /** @type {Array<() => void>} */
    const deferred = [];

    /**
     * @param {string} name
     * @returns {boolean}
     */
    const isHelper = (name) => helperNames.get(name) === true;

    /**
     * @param {any} type
     * @returns {boolean}
     */
    const isIdReference = (type) =>
      type.type === 'TSTypeReference' &&
      type.typeName.type === 'Identifier' &&
      type.typeName.name === 'Id' &&
      isHelper('Id');

    /**
     * Whether an `idSchema(…)` call is the initializer of a `const` annotated `IdSchema<Kind>`, with `Kind` declared
     * in this module.
     *
     * @param {any} node
     * @returns {boolean}
     */
    const isShapedSchema = (node) => {
      const declarator = node.parent;
      const annotation = declarator?.id?.typeAnnotation?.typeAnnotation;
      const kind = annotation?.typeArguments?.params?.[0];
      return (
        declarator?.type === 'VariableDeclarator' &&
        declarator.init === node &&
        declarator.parent?.kind === 'const' &&
        annotation?.type === 'TSTypeReference' &&
        annotation.typeName.type === 'Identifier' &&
        annotation.typeName.name === 'IdSchema' &&
        isHelper('IdSchema') &&
        kind?.type === 'TSTypeReference' &&
        kind.typeName.type === 'Identifier' &&
        declaredTypes.has(kind.typeName.name)
      );
    };

    /** @param {any} node - A `TSAsExpression` or `TSTypeAssertion`. */
    const checkCast = (node) => {
      const name = referencedTypeName(node.typeAnnotation);
      if (name !== undefined && (declaredKinds.has(name) || KIND_TYPE_NAME.test(name))) {
        context.report({ node, messageId: 'castToId', data: { type: sourceCode.getText(node.typeAnnotation) } });
      }
    };

    return {
      ImportDeclaration(/** @type {any} */ node) {
        for (const specifier of node.specifiers) {
          if (helperNames.has(specifier.local.name)) {
            const imported = specifier.type === 'ImportSpecifier' ? specifier.imported.name : undefined;
            helperNames.set(
              specifier.local.name,
              node.source.value === HELPER_MODULE && imported === specifier.local.name,
            );
          }
        }
      },
      TSTypeAliasDeclaration(/** @type {any} */ node) {
        declaredTypes.add(node.id.name);
        if (node.id.name === 'Id' || node.id.name === 'IdSchema') {
          helperNames.set(node.id.name, false);
        }
        deferred.unshift(() => {
          if (isIdReference(node.typeAnnotation)) {
            declaredKinds.add(node.id.name);
          }
        });
        if (isSource && KIND_ALIAS_NAME.test(node.id.name)) {
          deferred.push(() => {
            if (!isIdReference(node.typeAnnotation) && !isClosedSetType(node.typeAnnotation)) {
              context.report({ node, messageId: 'kindName', data: { name: node.id.name } });
            }
          });
        }
      },
      TSInterfaceDeclaration(/** @type {any} */ node) {
        declaredTypes.add(node.id.name);
      },
      TSTypeParameter(/** @type {any} */ node) {
        const name = typeof node.name === 'string' ? node.name : node.name?.name;
        if (name === 'Id' || name === 'IdSchema') {
          helperNames.set(name, false);
        }
      },
      TSAsExpression(node) {
        deferred.push(() => {
          checkCast(node);
        });
      },
      TSTypeAssertion(node) {
        deferred.push(() => {
          checkCast(node);
        });
      },
      CallExpression(/** @type {any} */ node) {
        if (!isSource) {
          return;
        }
        const { callee } = node;
        if (
          callee.type === 'MemberExpression' &&
          !callee.computed &&
          callee.property.type === 'Identifier' &&
          callee.property.name === 'brand'
        ) {
          context.report({ node, messageId: 'brandOutsideHelper' });
          return;
        }
        if (callee.type === 'Identifier' && callee.name === 'idSchema') {
          deferred.push(() => {
            if (isHelper('idSchema') && !isShapedSchema(node)) {
              context.report({ node, messageId: 'schemaShape' });
            }
          });
        }
      },
      TSTypeReference(/** @type {any} */ node) {
        if (
          !isSource ||
          node.typeName.type !== 'Identifier' ||
          node.typeName.name !== 'Id' ||
          (node.typeArguments?.params ?? []).length === 0
        ) {
          return;
        }
        deferred.push(() => {
          if (!isHelper('Id')) {
            return;
          }
          const alias = node.parent;
          const [brand] = node.typeArguments?.params ?? [];
          const isShaped =
            alias?.type === 'TSTypeAliasDeclaration' &&
            alias.typeAnnotation === node &&
            alias.parent?.type === 'ExportNamedDeclaration' &&
            brand?.type === 'TSLiteralType' &&
            brand.literal.type === 'Literal' &&
            brand.literal.value === alias.id.name;
          if (!isShaped) {
            context.report({ node, messageId: 'aliasShape' });
          }
        });
      },
      VariableDeclarator(/** @type {any} */ node) {
        if (!isSource || node.id.type !== 'Identifier' || !KIND_SCHEMA_NAME.test(node.id.name)) {
          return;
        }
        const { init } = node;
        const isKind =
          init !== null &&
          init !== undefined &&
          ((init.type === 'CallExpression' && init.callee.type === 'Identifier' && init.callee.name === 'idSchema') ||
            isClosedSetSchema(init) ||
            isKindSchemaReference(init));
        if (!isKind) {
          context.report({ node, messageId: 'kindName', data: { name: node.id.name } });
        }
      },
      'Program:exit'() {
        for (const check of deferred) {
          check();
        }
      },
    };
  },
};
