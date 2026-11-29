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

/**
 * True for a function literal that returns its first parameter unchanged: `(snapshot) => snapshot`.
 *
 * @param {Node | undefined} node - An argument of the call.
 * @returns {boolean} Whether it is an identity function.
 */
const isIdentityFunction = (node) => {
  if (node?.type !== 'ArrowFunctionExpression' && node?.type !== 'FunctionExpression') {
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
        'policy 3.2, XState MC-R20). Select the facet the component reads, or pass an equality function.',
    },
    messages: {
      identitySelector:
        'Identity selector passed to {{hook}}: the reader re-renders on every snapshot. Select the facet it reads, ' +
        'or select an object with an equality function.',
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
        for (const argument of node.arguments) {
          if (isIdentityFunction(argument)) {
            context.report({ node: argument, messageId: 'identitySelector', data: { hook } });
          }
        }
      },
    };
  },
};
