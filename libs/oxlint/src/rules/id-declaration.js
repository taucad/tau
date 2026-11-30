/**
 * @typedef {import('eslint').Rule.RuleModule} RuleModule
 */

import {
  KIND_SCHEMA_NAME,
  createZodBindings,
  idScope,
  isClosedSetSchema,
  isKindSchemaReference,
  observeZodImport,
  stripTypeWrappers,
  zodFunctionName,
} from '../utils/branded-ids.utils.js';

/** The module that declares the helper. */
const HELPER_MODULE = '@taucad/ids';

/** The helper's exports that make a kind; imported by name, never renamed. */
const HELPER_EXPORTS = new Set(['Id', 'IdSchema', 'idSchema']);

/** A type whose name says it is an id kind: it ends in `Id` or `Ids` after a lowercase letter or digit, or in `Digest`. */
const KIND_TYPE_NAME = /[\da-z](?:Id|Ids)$|Digest$/u;

/** A type alias or interface that must be a kind or a closed set: its name ends in `Id` or `Digest`. */
const KIND_ALIAS_NAME = /[\da-z](?:Id|Digest)$/u;

/** Utility types whose result can be a string only when their first argument can. */
const FIRST_ARGUMENT_UTILITIES = new Set([
  'Readonly',
  'Omit',
  'Pick',
  'Partial',
  'Required',
  'NonNullable',
  'Exclude',
  'Uppercase',
  'Lowercase',
  'Capitalize',
  'Uncapitalize',
]);

/** Zod schema types whose first type argument is the schema's output. */
const ZOD_SCHEMA_TYPES = new Set(['ZodType', 'ZodSchema', 'Schema', 'ZodTypeAny', 'ZodCustom', 'ZodBranded']);

/** Zod type helpers that read a schema's output or input. */
const ZOD_OUTPUT_TYPES = new Set(['infer', 'output', 'input', 'TypeOf']);

/**
 * The name a type reference ends in: `ProjectId` for `ProjectId` and `ns.ProjectId`.
 *
 * @param {any} type - A `TSTypeReference`.
 * @returns {string | undefined}
 */
const typeReferenceName = (type) => {
  if (type.typeName.type === 'Identifier') {
    return type.typeName.name;
  }
  return type.typeName.type === 'TSQualifiedName' ? type.typeName.right.name : undefined;
};

/**
 * The type nodes directly under `node`.
 *
 * @param {any} node
 * @returns {any[]}
 */
const childNodes = (node) =>
  Object.entries(node).flatMap(([key, value]) => {
    if (key === 'parent' || value === null || typeof value !== 'object') {
      return [];
    }
    const values = Array.isArray(value) ? value : [value];
    return values.filter((/** @type {any} */ child) => child !== null && typeof child?.type === 'string');
  });

/**
 * The type parameters and `infer` names a type alias or interface declares.
 *
 * @param {any} declaration
 * @returns {Set<string>}
 */
const declaredTypeParameters = (declaration) => {
  const names = new Set();
  const visit = (/** @type {any} */ node) => {
    if (node.type === 'TSTypeParameter') {
      names.add(typeof node.name === 'string' ? node.name : node.name.name);
    }
    for (const child of childNodes(node)) {
      visit(child);
    }
  };
  visit(declaration);
  return names;
};

/**
 * Whether a closed set is read off a value: `keyof typeof x`, or an indexed access into `typeof x` (possibly
 * repeated, `(typeof x)[number]['id']`) by `number`, a literal or `keyof typeof x`.
 *
 * @param {any} type
 * @returns {boolean}
 */
const isValueKeyed = (type) => {
  if (type.type === 'TSTypeOperator') {
    return type.operator === 'keyof' && type.typeAnnotation?.type === 'TSTypeQuery';
  }
  if (type.type !== 'TSIndexedAccessType') {
    return false;
  }
  const { objectType, indexType } = type;
  const fromValue = objectType.type === 'TSTypeQuery' || isValueKeyed(objectType);
  return (
    fromValue && (indexType.type === 'TSNumberKeyword' || indexType.type === 'TSLiteralType' || isValueKeyed(indexType))
  );
};

/**
 * Whether a type can be a string that is not one of a closed set: `string`, a template literal, `String`, an
 * intersection or union with one, or an indexed access or `keyof` that may produce one. Literals, object, mapped,
 * function and tuple types, type parameters and `infer` names, and references to other named types cannot.
 *
 * @param {any} type
 * @param {Set<string>} parameters - The type parameters and `infer` names in scope.
 * @returns {boolean}
 */
const canBeString = (type, parameters) => {
  switch (type.type) {
    case 'TSStringKeyword':
    case 'TSTemplateLiteralType': {
      return true;
    }
    case 'TSUnionType':
    case 'TSIntersectionType': {
      return type.types.some((/** @type {any} */ member) => canBeString(member, parameters));
    }
    case 'TSConditionalType': {
      return canBeString(type.trueType, parameters) || canBeString(type.falseType, parameters);
    }
    case 'TSIndexedAccessType':
    case 'TSTypeOperator': {
      return canKeyBeString(type, parameters);
    }
    case 'TSTypeReference': {
      return canReferenceBeString(type, parameters);
    }
    default: {
      return false;
    }
  }
};

/**
 * Whether an indexed access or type operator can be a string: one not read off a value, nor off a type parameter;
 * `readonly T` when `T` can.
 *
 * @param {any} type - A `TSIndexedAccessType` or `TSTypeOperator`.
 * @param {Set<string>} parameters
 * @returns {boolean}
 */
const canKeyBeString = (type, parameters) => {
  if (type.type === 'TSTypeOperator' && type.operator !== 'keyof') {
    return type.typeAnnotation !== undefined && canBeString(type.typeAnnotation, parameters);
  }
  const target = type.type === 'TSIndexedAccessType' ? type.objectType : type.typeAnnotation;
  const isParameter = target?.type === 'TSTypeReference' && parameters.has(typeReferenceName(target));
  return !isValueKeyed(type) && !isParameter;
};

/**
 * Whether a type reference can be a string: `String`, or a utility type over a type that can.
 *
 * @param {any} type - A `TSTypeReference`.
 * @param {Set<string>} parameters
 * @returns {boolean}
 */
const canReferenceBeString = (type, parameters) => {
  const name = typeReferenceName(type);
  const [first, second] = type.typeArguments?.params ?? [];
  if (name === 'String') {
    return true;
  }
  if (first === undefined || name === undefined) {
    return false;
  }
  if (name === 'Extract') {
    return second !== undefined && canBeString(first, parameters) && canBeString(second, parameters);
  }
  return FIRST_ARGUMENT_UTILITIES.has(name) && canBeString(first, parameters);
};

/** @type {RuleModule} */
export const idDeclarationRule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Allow id kinds to be declared only through the `@taucad/ids` helper (TypeScript policy § 14): no `.brand()` ' +
        'outside it, no cast, type guard or Zod schema type that makes an id, and kinds, kind schemas and names that ' +
        'look like kinds in their one shape.',
    },
    messages: {
      brandOutsideHelper:
        '`.brand()` makes an id kind outside `@taucad/ids`. Declare the kind with `Id<…>` and its schema with `idSchema(…)`.',
      castToId:
        "`{{type}}` holds an id kind: a value gets it only by parsing with its schema or from its owner's mint, never by a cast.",
      guardToId:
        "A type guard that narrows to `{{type}}` makes an id kind without parsing. Use the kind's schema (`safeParse`).",
      zodKind:
        "`{{type}}` makes a Zod schema of an id kind outside `idSchema(…)`. Declare the kind's schema with `idSchema` in its owner and import it.",
      helperImport:
        'Import `Id`, `IdSchema` and `idSchema` from `@taucad/ids` by name, unrenamed, so the rules can see every kind made.',
      aliasShape:
        "`Id<…>` declares a kind only as the whole of `export type Name = Id<'Name'>` (or `Id<'Name', Base>`), with the brand equal to the alias name.",
      schemaShape:
        '`idSchema(…)` makes a kind schema only as the initializer of a `const` annotated `IdSchema<Kind>`, with `Kind` declared in this module as `Id<…>`.',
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
    const zod = createZodBindings();
    /** Local names bound to the helper's `Id`, `IdSchema` and `idSchema`; a name bound elsewhere is not the helper's. */
    const helperNames = new Map([
      ['Id', true],
      ['IdSchema', true],
      ['idSchema', true],
    ]);
    /** Type aliases declared in this module as `Id<…>`. */
    const declaredKinds = new Set();
    /** Values that are kind schemas: named like one, or made by `idSchema`. */
    const kindSchemas = new Set();
    /** @type {Array<() => void>} */
    const deferred = [];

    /**
     * @param {string} name
     * @returns {boolean}
     */
    const isHelper = (name) => helperNames.get(name) === true;

    /**
     * Whether a type is the helper's `Id<…>`.
     *
     * @param {any} type
     * @returns {boolean}
     */
    const isIdReference = (type) =>
      type.type === 'TSTypeReference' &&
      type.typeName.type === 'Identifier' &&
      type.typeName.name === 'Id' &&
      isHelper('Id') &&
      (type.typeArguments?.params ?? []).length > 0;

    /**
     * The first type under `type` (itself included) that holds an id kind: a kind's name, the helper's `Id` or
     * `IdSchema`, or a Zod output type of a kind schema.
     *
     * @param {any} type
     * @returns {boolean}
     */
    const holdsKind = (type) => {
      if (type.type === 'TSTypeReference') {
        const name = typeReferenceName(type);
        if (name !== undefined && (declaredKinds.has(name) || KIND_TYPE_NAME.test(name))) {
          return true;
        }
        if ((name === 'Id' || name === 'IdSchema') && type.typeName.type === 'Identifier' && isHelper(name)) {
          return true;
        }
        const [first] = type.typeArguments?.params ?? [];
        if (name !== undefined && ZOD_OUTPUT_TYPES.has(name) && first?.type === 'TSTypeQuery') {
          const queried = first.exprName.type === 'Identifier' ? first.exprName.name : first.exprName.right?.name;
          if (queried !== undefined && (kindSchemas.has(queried) || KIND_SCHEMA_NAME.test(queried))) {
            return true;
          }
        }
      }
      return childNodes(type).some((child) => holdsKind(child));
    };

    /**
     * @param {any} node
     * @param {any} type
     */
    const reportCast = (node, type) => {
      context.report({ node, messageId: 'castToId', data: { type: sourceCode.getText(type) } });
    };

    /** @param {any} node - A `TSAsExpression` or `TSTypeAssertion`. */
    const checkCast = (node) => {
      if (holdsKind(node.typeAnnotation)) {
        reportCast(node, node.typeAnnotation);
        return;
      }
      // `value as never` (or `any`, `unknown`) initialising a binding typed with a kind.
      const erased = ['TSNeverKeyword', 'TSAnyKeyword', 'TSUnknownKeyword'].includes(node.typeAnnotation.type);
      const declarator = node.parent;
      const annotation =
        declarator?.type === 'VariableDeclarator' ? declarator.id.typeAnnotation?.typeAnnotation : undefined;
      if (erased && declarator.init === node && annotation !== undefined && holdsKind(annotation)) {
        reportCast(node, annotation);
      }
    };

    /**
     * Whether an `idSchema(…)` call is the initializer of a `const` annotated `IdSchema<Kind>`, with `Kind` declared
     * in this module as `Id<…>`.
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
        declaredKinds.has(kind.typeName.name)
      );
    };

    /**
     * @param {any} node
     * @param {string} name
     */
    const reportKindName = (node, name) => {
      context.report({ node, messageId: 'kindName', data: { name } });
    };

    /**
     * Report bindings of a destructuring pattern named like a kind schema.
     *
     * @param {any} pattern
     */
    const checkPattern = (pattern) => {
      if (pattern.type === 'Identifier') {
        if (KIND_SCHEMA_NAME.test(pattern.name)) {
          reportKindName(pattern, pattern.name);
        }
        return;
      }
      const parts =
        pattern.type === 'ObjectPattern'
          ? pattern.properties.map((/** @type {any} */ property) =>
              property.type === 'RestElement' ? property.argument : property.value,
            )
          : pattern.type === 'ArrayPattern'
            ? pattern.elements
            : pattern.type === 'AssignmentPattern'
              ? [pattern.left]
              : pattern.type === 'RestElement'
                ? [pattern.argument]
                : [];
      for (const part of parts) {
        if (part !== null && part !== undefined) {
          checkPattern(part);
        }
      }
    };

    /**
     * Record a binding that holds a kind schema: named like one, annotated `IdSchema<…>` or made by `idSchema`.
     *
     * @param {any} node - A `VariableDeclarator`.
     */
    const recordKindSchema = (node) => {
      if (node.id.type !== 'Identifier') {
        return;
      }
      const init = node.init === null || node.init === undefined ? undefined : stripTypeWrappers(node.init);
      const madeByHelper =
        init?.type === 'CallExpression' && init.callee.type === 'Identifier' && init.callee.name === 'idSchema';
      const annotation = node.id.typeAnnotation?.typeAnnotation;
      if (madeByHelper || annotation?.typeName?.name === 'IdSchema' || KIND_SCHEMA_NAME.test(node.id.name)) {
        kindSchemas.add(node.id.name);
      }
    };

    /**
     * Whether a binding named like a kind schema is initialised as one: `idSchema(…)`, a closed set, or another kind
     * schema with wrappers.
     *
     * @param {any} init
     * @returns {boolean}
     */
    const isKindInitializer = (init) =>
      init !== null &&
      init !== undefined &&
      ((init.type === 'CallExpression' && init.callee.type === 'Identifier' && init.callee.name === 'idSchema') ||
        isClosedSetSchema(init, zod) ||
        isKindSchemaReference(init, zod));

    return {
      ImportDeclaration(/** @type {any} */ node) {
        observeZodImport(zod, node);
        const fromHelper = node.source.value === HELPER_MODULE;
        for (const specifier of node.specifiers) {
          const local = specifier.local.name;
          const imported =
            specifier.type === 'ImportSpecifier' ? (specifier.imported.name ?? specifier.imported.value) : undefined;
          if (fromHelper && imported === undefined) {
            context.report({ node: specifier, messageId: 'helperImport' });
          } else if (fromHelper && HELPER_EXPORTS.has(imported) && imported !== local) {
            context.report({ node: specifier, messageId: 'helperImport' });
          }
          if (helperNames.has(local)) {
            helperNames.set(local, fromHelper && imported === local);
          }
          if (isSource && KIND_SCHEMA_NAME.test(local) && imported !== local) {
            reportKindName(specifier, local);
          }
          if (KIND_SCHEMA_NAME.test(local)) {
            kindSchemas.add(local);
          }
        }
      },
      ExportSpecifier(/** @type {any} */ node) {
        const exported = node.exported.name ?? node.exported.value;
        const local = node.local.name ?? node.local.value;
        if (isSource && KIND_SCHEMA_NAME.test(exported) && exported !== local) {
          reportKindName(node, exported);
        }
      },
      TSTypeAliasDeclaration(/** @type {any} */ node) {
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
            if (!isIdReference(node.typeAnnotation) && canBeString(node.typeAnnotation, declaredTypeParameters(node))) {
              reportKindName(node, node.id.name);
            }
          });
        }
      },
      TSInterfaceDeclaration(/** @type {any} */ node) {
        const isOpen = node.body.body.length === 0 || (node.extends ?? []).length > 0;
        if (isSource && KIND_ALIAS_NAME.test(node.id.name) && isOpen) {
          reportKindName(node, node.id.name);
        }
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
      TSTypePredicate(/** @type {any} */ node) {
        const type = node.typeAnnotation?.typeAnnotation;
        if (isSource && type !== undefined && type !== null) {
          deferred.push(() => {
            if (holdsKind(type)) {
              context.report({ node, messageId: 'guardToId', data: { type: sourceCode.getText(type) } });
            }
          });
        }
      },
      CallExpression(/** @type {any} */ node) {
        if (!isSource) {
          return;
        }
        const { callee } = node;
        const isBrand =
          callee.type === 'MemberExpression' &&
          ((!callee.computed && callee.property.type === 'Identifier' && callee.property.name === 'brand') ||
            (callee.computed && callee.property.type === 'Literal' && callee.property.value === 'brand'));
        if (isBrand) {
          context.report({ node, messageId: 'brandOutsideHelper' });
          return;
        }
        if (callee.type === 'Identifier' && callee.name === 'idSchema') {
          deferred.push(() => {
            if (isHelper('idSchema') && !isShapedSchema(node)) {
              context.report({ node, messageId: 'schemaShape' });
            }
          });
          return;
        }
        const typeArguments = node.typeArguments?.params ?? [];
        if (typeArguments.length > 0) {
          deferred.push(() => {
            if (
              zodFunctionName(node, zod) !== undefined &&
              typeArguments.some((/** @type {any} */ type) => holdsKind(type))
            ) {
              context.report({ node, messageId: 'zodKind', data: { type: sourceCode.getText(node.callee) } });
            }
          });
        }
      },
      TSTypeReference(/** @type {any} */ node) {
        if (!isSource) {
          return;
        }
        const name = typeReferenceName(node);
        const typeArguments = node.typeArguments?.params ?? [];
        if (name === 'Id' && typeArguments.length > 0) {
          deferred.push(() => {
            const isQualified = node.typeName.type !== 'Identifier';
            if (!isQualified && !isHelper('Id')) {
              return;
            }
            const alias = node.parent;
            const [brand] = typeArguments;
            const isShaped =
              !isQualified &&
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
          return;
        }
        const isZodSchemaType =
          name !== undefined &&
          ZOD_SCHEMA_TYPES.has(name) &&
          (node.typeName.type === 'TSQualifiedName'
            ? node.typeName.left.type === 'Identifier' && zod.namespaces.has(node.typeName.left.name)
            : zod.functions.get(node.typeName.name) === name);
        if (isZodSchemaType && typeArguments.length > 0) {
          deferred.push(() => {
            if (holdsKind(typeArguments[0])) {
              context.report({ node, messageId: 'zodKind', data: { type: sourceCode.getText(node) } });
            }
          });
        }
      },
      VariableDeclarator(/** @type {any} */ node) {
        recordKindSchema(node);
        if (!isSource) {
          return;
        }
        if (node.id.type !== 'Identifier') {
          checkPattern(node.id);
        } else if (KIND_SCHEMA_NAME.test(node.id.name) && !isKindInitializer(node.init)) {
          reportKindName(node, node.id.name);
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
