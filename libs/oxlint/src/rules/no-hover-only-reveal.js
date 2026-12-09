import { attributeOf, classStrings, classTokens, splitVariants, textOf } from '../utils/class-names.utils.js';

/**
 * @typedef {import('eslint').Rule.RuleModule} RuleModule
 */

/** What hides an element at rest. */
const HIDDEN = new Set(['opacity-0', 'invisible', 'hidden']);

/** What shows it again. */
const SHOWN = new Set(['opacity-100', 'visible', 'flex', 'block', 'inline-flex', 'inline-block', 'grid', 'inline']);

/** A hover variant: `hover`, `group-hover`, `group-hover/name`, `peer-hover`. */
const HOVER = /^(?:group-|peer-)?hover(?:\/[\w-]+)?$/u;

/** A focus variant: `focus`, `focus-visible`, `focus-within`, and their group and peer forms; `has-focus…`. */
const FOCUS = /^(?:(?:group|peer)-)?focus(?:-visible|-within)?(?:\/[\w-]+)?$|^(?:group-)?has-\[:focus/u;

/** A coarse-pointer variant, or an open or selected state that shows it without hover. */
const COARSE = /^pointer-coarse$|^any-pointer-coarse$|^(?:group-|has-)?trigger-open|^max-md$/u;

/**
 * @param {string[]} variants - A class's variants.
 * @param {RegExp} kind - The variant kind to find.
 * @returns {boolean} Whether one of them is of that kind.
 */
const has = (variants, kind) => variants.some((variant) => kind.test(variant));

/** @type {RuleModule} */
export const noHoverOnlyRevealRule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow an element hidden at rest and revealed on hover alone; it also reveals on focus and under a coarse pointer.',
    },
    messages: {
      violation:
        '`{{found}}` reveals this element on hover only. Reveal it on focus too (`focus-visible:` or `group-focus-within:`) and under a coarse pointer (`pointer-coarse:`), which has no hover (Mobile UI Policy, Rule 10; MEA R11).',
    },
    schema: [],
  },
  create(context) {
    return {
      JSXOpeningElement(node) {
        const literals = classStrings(attributeOf(node, 'className')?.value);
        const classes = literals.flatMap((literal) =>
          classTokens(textOf(literal)).map(({ value }) => ({ literal, value, ...splitVariants(value) })),
        );
        const isHiddenAtRest = classes.some(
          (item) => HIDDEN.has(item.utility) && !has(item.variants, HOVER) && !has(item.variants, FOCUS),
        );
        if (!isHiddenAtRest) {
          return;
        }
        const reveals = classes.filter((item) => SHOWN.has(item.utility));
        const hoverReveal = reveals.find((item) => has(item.variants, HOVER));
        if (!hoverReveal) {
          return;
        }
        const hasFocus = reveals.some((item) => has(item.variants, FOCUS));
        const hasCoarse = reveals.some((item) => has(item.variants, COARSE));
        if (!hasFocus || !hasCoarse) {
          context.report({ node: hoverReveal.literal, messageId: 'violation', data: { found: hoverReveal.value } });
        }
      },
    };
  },
};
