/**
 * @typedef {import('eslint').Rule.RuleModule} RuleModule
 * @typedef {import('estree').Node} Node
 */

/**
 * The name a selector hook is called by: `useSelector`, `useCadSelector`, `store.useSelector`.
 *
 * @param {Node} callee - The call's callee.
 * @returns {string | undefined} The hook's name, when it is a selector hook.
 */
const selectorHookName = (callee) => {
  const name =
    callee.type === 'Identifier'
      ? callee.name
      : callee.type === 'MemberExpression' && callee.property.type === 'Identifier'
        ? callee.property.name
        : undefined;
  return name !== undefined && /^use\w*Selector$/u.test(name) ? name : undefined;
};

/** Type-only wrappers that leave the value returned unchanged: `snapshot as Snapshot`, `snapshot!`. */
const typeOnlyWrappers = new Set(['TSAsExpression', 'TSSatisfiesExpression', 'TSNonNullExpression', 'TSTypeAssertion']);

/**
 * True for a function literal: an argument that can only be a function, such as an equality function.
 *
 * @param {Node | undefined} node - An argument of the call.
 * @returns {boolean} Whether it is a function literal.
 */
const isFunctionLiteral = (node) => node?.type === 'ArrowFunctionExpression' || node?.type === 'FunctionExpression';

/**
 * True for a function literal that returns its first parameter unchanged: `(snapshot) => snapshot`, also through a
 * type-only wrapper (`(snapshot) => snapshot as Snapshot`).
 *
 * @param {Node | undefined} node - An argument of the call.
 * @returns {boolean} Whether it is an identity function.
 */
const isIdentityFunction = (node) => {
  if (!isFunctionLiteral(node)) {
    return false;
  }
  const [parameter] = node.params;
  if (parameter?.type !== 'Identifier') {
    return false;
  }
  let returned = node.body;
  if (returned.type === 'BlockStatement') {
    const [only] = returned.body;
    if (returned.body.length !== 1 || only?.type !== 'ReturnStatement' || !only.argument) {
      return false;
    }
    returned = only.argument;
  }
  while (typeOnlyWrappers.has(returned.type)) {
    returned = /** @type {{ expression: Node }} */ (/** @type {unknown} */ (returned)).expression;
  }
  return returned.type === 'Identifier' && returned.name === parameter.name;
};

/** @type {RuleModule} */
export const noIdentitySelectorRule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Reject an identity selector (`(snapshot) => snapshot`) passed to a selector hook. A snapshot is a new ' +
        'object on every transition, so the reader re-renders on each one, whatever it reads from it (React ' +
        'policy 3.2, XState MC-R20). Select the facet the component reads, or pass an equality function. A selector ' +
        'held in a variable is not checked.',
    },
    messages: {
      identitySelector:
        'Identity selector passed to {{hook}}: unless an equality function compares the snapshots, the reader ' +
        're-renders on every one. Select the facet it reads, or pass the equality function inline.',
    },
    schema: [],
  },
  create(context) {
    return {
      CallExpression(node) {
        const hook = selectorHookName(node.callee);
        if (hook === undefined) {
          return;
        }
        for (const [index, argument] of node.arguments.entries()) {
          /* An inline function after the selector is its equality function, which decides when the reader re-renders. */
          const hasEquality = node.arguments.slice(index + 1).some((later) => isFunctionLiteral(later));
          if (isIdentityFunction(argument) && !hasEquality) {
            context.report({ node: argument, messageId: 'identitySelector', data: { hook } });
          }
        }
      },
    };
  },
};
