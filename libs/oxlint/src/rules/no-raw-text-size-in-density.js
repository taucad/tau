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

/** Components whose type comes from the `density` context. `Badge` is `no-adhoc-chip`'s. */
const DENSITY_READERS = new Set(['SearchInput']);

/** A raw text size: a theme step or an arbitrary length. The density tokens (`text-(length:--text-row)`) are not. */
const RAW_TEXT_SIZE = /^text-(?:2xs|xs|sm|base|lg|xl|[2-9]xl|\[(?:\d|\.)[^\]]*\])(?:\/|$)/u;

/** A desktop-only variant: from `md` up the density tokens do not apply. */
const DESKTOP_VARIANT = /^(?:md|lg|xl|2xl)$/u;

/** @type {RuleModule} */
export const noRawTextSizeInDensityRule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow a raw text size on a component that reads `density`, or inside one: its type comes from the `sheet` or `pane` tier.',
    },
    messages: {
      violation:
        '`{{found}}` sets type by hand where `density` sets it. Use the `--text-row` / `--text-pane` tokens through the density context (Mobile UI Policy, Rule 13; OP37).',
    },
    schema: [],
  },
  create(context) {
    /** Per function on the stack: whether it calls `useDensity()`. */
    const readsDensity = [];

    /**
     * @param {any} opening - A `JSXOpeningElement`.
     */
    const check = (opening) => {
      for (const literal of classStrings(attributeOf(opening, 'className')?.value)) {
        for (const { value } of classTokens(textOf(literal))) {
          const { variants, utility } = splitVariants(value);
          if (RAW_TEXT_SIZE.test(utility) && !variants.some((variant) => DESKTOP_VARIANT.test(variant))) {
            context.report({ node: literal, messageId: 'violation', data: { found: value } });
          }
        }
      }
    };

    /**
     * @param {any} node - A function node.
     */
    const enter = (node) => {
      const text = context.sourceCode.getText(node.body);
      readsDensity.push(/\buseDensity\(\)/u.test(text));
    };
    const exit = () => {
      readsDensity.pop();
    };

    return {
      FunctionDeclaration: enter,
      'FunctionDeclaration:exit': exit,
      FunctionExpression: enter,
      'FunctionExpression:exit': exit,
      ArrowFunctionExpression: enter,
      'ArrowFunctionExpression:exit': exit,
      JSXOpeningElement(node) {
        if (DENSITY_READERS.has(elementName(node)) || readsDensity.includes(true)) {
          check(node);
        }
      },
    };
  },
};
