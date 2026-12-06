import {
  attributeOf,
  classStrings,
  classTokens,
  elementName,
  splitVariants,
  textOf,
} from '../utils/class-names.utils.js';

/**
 * @typedef {import('eslint').Rule.RuleModule} RuleModule
 */

/** Button-like controls whose phone height `controlSize` (or a surface) owns. */
const CONTROLS = new Set(['Button', 'button', 'InputGroup', 'SearchInput', 'ToggleGroup', 'TabsList']);

/** A phone-width variant: `max-md`, `max-sm` or an arbitrary `max-[…]` width. */
const PHONE_VARIANT = /^max-(?:sm|md|\[)/u;

/**
 * A drawn height: `h-*`, `min-h-*` or `size-*`. Filling or releasing the box is not one, nor is either of the two sizes
 * read from its token (`h-(--control-size)`, `size-(--chrome-size)`).
 */
const HEIGHT = /^(?:h|min-h|size)-(?!full$|auto$|fit$|0$|\(--(?:control|chrome)-size\)$)/u;

/** @type {RuleModule} */
export const noPhoneControlHeightRule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow a height written at phone width on a button-like control; its `controlSize` (or its surface) draws one of the two sizes.',
    },
    messages: {
      violation:
        "`{{found}}` draws a phone height by hand. Pass `controlSize='chrome'` (44) or `'control'` (36), or let the surface or slot set it (Mobile UI Policy, Rule 2; OP28).",
    },
    schema: [],
  },
  create(context) {
    /**
     * @param {any[]} literals - Class strings to read.
     */
    const check = (literals) => {
      for (const literal of literals) {
        for (const { value } of classTokens(textOf(literal))) {
          const { variants, utility } = splitVariants(value);
          if (variants.some((variant) => PHONE_VARIANT.test(variant)) && HEIGHT.test(utility)) {
            context.report({ node: literal, messageId: 'violation', data: { found: value } });
          }
        }
      }
    };

    return {
      JSXOpeningElement(node) {
        if (CONTROLS.has(elementName(node))) {
          check(classStrings(attributeOf(node, 'className')?.value));
        }
      },
      CallExpression(node) {
        if (node.callee.type !== 'Identifier' || node.callee.name !== 'buttonVariants') {
          return;
        }
        const { parent } = node;
        if (parent?.type === 'CallExpression' && parent.callee.type === 'Identifier' && parent.callee.name === 'cn') {
          check(parent.arguments.filter((argument) => argument !== node).flatMap((argument) => classStrings(argument)));
        }
        /* `buttonVariants({ …, className: '…' })` */
        const [options] = node.arguments;
        if (options?.type === 'ObjectExpression') {
          for (const property of options.properties) {
            if (
              property.type === 'Property' &&
              property.key.type === 'Identifier' &&
              property.key.name === 'className'
            ) {
              check(classStrings(property.value));
            }
          }
        }
      },
    };
  },
};
