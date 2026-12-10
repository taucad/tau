import { everyClassString, sourceClassTokens, splitVariants } from '../utils/class-names.utils.js';

/**
 * @typedef {import('eslint').Rule.RuleModule} RuleModule
 */

/** `group-has-*`, `peer-has-*`, `in-has-*` and their `not-` forms: the `:has()` sits on an ancestor or a sibling. */
const RELATIONAL_HAS = /^(?:group|peer|in)(?:-not)*-has(?:-|$)/u;

/** `group-[…:has(…)]`, `peer-[…:has(…)]`, `in-[…:has(…)]`: the same, written as an arbitrary selector. */
const RELATIONAL_ARBITRARY = /^(?:group|peer|in)-\[.*:has\(/u;

/** `has-*` and `not-has-*`, Tailwind's and custom (`has-trigger-open`): a `:has()` on the element itself. */
const SUBJECT_HAS = /^(?:not-)*has-/u;

/** Built-in variants that move the selector to a child or descendant. */
const DESCENDANT_VARIANTS = new Set(['*', '**', 'marker', 'selection']);

/** Utilities that style the element's children (`> :not(:last-child)`), not the element. */
const CHILD_UTILITY = /^-?(?:space-[xy]|divide)(?:-|$)/u;

/** Characters that combine two compounds. Whitespace is the descendant combinator. */
const COMBINATORS = new Set([' ', '>', '+', '~']);

/**
 * The selector inside an arbitrary variant, `[…]` or `not-[…]`, with Tailwind's `_` read as a space.
 *
 * @param {string} variant - One variant.
 * @returns {string | undefined} Its selector, or undefined for any other variant.
 */
const arbitrarySelector = (variant) => {
  const match = /^(?:not-)?\[(.*)\]$/u.exec(variant);
  if (!match || match[1].startsWith('@')) {
    return undefined;
  }
  return match[1].replaceAll(/(?<!\\)_/gu, ' ');
};

/**
 * The index just past the bracket or quote that closes the one at `start`.
 *
 * @param {string} selector - A selector.
 * @param {number} start - The index of a `(`, `[` or quote.
 * @returns {number} The index after its match, or the selector's length.
 */
const skipGroup = (selector, start) => {
  const open = selector[start];
  if (open === '"' || open === "'") {
    const end = selector.indexOf(open, start + 1);
    return end === -1 ? selector.length : end + 1;
  }
  const close = open === '(' ? ')' : ']';
  let depth = 0;
  for (let index = start; index < selector.length; index += 1) {
    const character = selector[index];
    if (character === '"' || character === "'") {
      index = skipGroup(selector, index) - 1;
      continue;
    }
    depth += Number(character === open) - Number(character === close);
    if (character === close && depth === 0) {
      return index + 1;
    }
  }
  return selector.length;
};

/**
 * Whether a combinator follows `from` in the same complex selector, at its own nesting level or any level that
 * encloses it (`:is(:has(x) y)`). A combinator inside a later pseudo-class's argument (`:has(x):not(.a .b)`), inside an
 * attribute selector, or in another branch of a selector list (`:is(:has(x), .a .b)`) does not count.
 *
 * @param {string} selector - A selector.
 * @param {number} from - The index just past the compound part to test.
 * @returns {boolean} Whether a combinator follows.
 */
const combinatorFollows = (selector, from) => {
  let isOtherBranch = false;
  for (let index = from; index < selector.length; index += 1) {
    const character = selector[index];
    switch (character) {
      case '(':
      case '[':
      case '"':
      case "'": {
        index = skipGroup(selector, index) - 1;
        break;
      }
      case ')': {
        isOtherBranch = false;
        break;
      }
      case ',': {
        isOtherBranch = true;
        break;
      }
      default: {
        if (!isOtherBranch && COMBINATORS.has(character)) {
          return true;
        }
      }
    }
  }
  return false;
};

/**
 * Whether a combinator follows any `:has(…)` in a selector.
 *
 * @param {string} selector - A selector.
 * @returns {boolean} Whether its `:has()` is not in the last compound.
 */
const isNonSubjectHas = (selector) =>
  [...selector.matchAll(/:has\(/gu)].some((match) => {
    const open = match.index + ':has'.length;
    return combinatorFollows(selector, skipGroup(selector, open));
  });

/**
 * Whether a combinator follows `&`: the variant styles an element below or beside the one it is on.
 *
 * @param {string} selector - A selector.
 * @returns {boolean} Whether the selector moves off `&`.
 */
const leavesSubject = (selector) =>
  [...selector.matchAll(/&/gu)].some((match) => combinatorFollows(selector, match.index + 1));

/**
 * Why a class's `:has()` is not in the last compound of the selector Tailwind emits for it, if it is not.
 *
 * @param {string} token - One class.
 * @returns {'relational' | 'stacked' | 'combinator' | undefined} The report's kind, or undefined for a subject class.
 */
const classify = (token) => {
  const { variants, utility } = splitVariants(token);
  let hasSubjectHas = false;
  for (const variant of variants) {
    if (RELATIONAL_HAS.test(variant) || RELATIONAL_ARBITRARY.test(variant)) {
      return 'relational';
    }
    const selector = arbitrarySelector(variant);
    const isHas = selector?.includes(':has(') ?? false;
    if (isHas && isNonSubjectHas(selector)) {
      return 'combinator';
    }
    const isDescendant =
      DESCENDANT_VARIANTS.has(variant) ||
      (selector !== undefined && variant.startsWith('[') && leavesSubject(selector));
    if (hasSubjectHas && isDescendant) {
      return 'stacked';
    }
    hasSubjectHas ||= isHas || SUBJECT_HAS.test(variant);
  }
  return hasSubjectHas && CHILD_UTILITY.test(utility) ? 'stacked' : undefined;
};

const LADDER =
  'Use a subject `:has()` on the styled element (`has-[~x]`, `[&:has(~*_x)]`, or `[x~&]` for an earlier sibling), an attribute its React owner sets (`data-*`, `group-data-*`), or a subject `:has()` on a small box that sets a custom property its descendants read (app styling performance, I7 and S1).';

/** @type {RuleModule} */
export const noNonSubjectHasRule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow a Tailwind class whose `:has()` is not in the last compound of its selector; Chromium restyles the whole subtree of a non-subject `:has()` anchor on every mutation inside it.',
    },
    messages: {
      relational: `\`{{found}}\` puts its \`:has()\` on an ancestor or a sibling (\`group-\`, \`peer-\`, \`in-\`), so Chromium restyles that anchor's whole subtree on every mutation inside it. ${LADDER}`,
      stacked: `\`{{found}}\` follows a \`:has()\` with a child or descendant selector, so Chromium restyles the element's whole subtree on every mutation inside it. ${LADDER}`,
      combinator: `\`{{found}}\` puts a combinator after \`:has(…)\`, so Chromium restyles the anchor's whole subtree on every mutation inside it. ${LADDER}`,
    },
    schema: [],
  },
  create(context) {
    return everyClassString((node, text) => {
      if (!text.includes('has')) {
        return;
      }
      for (const { value, range } of sourceClassTokens(context.sourceCode, node, text)) {
        const messageId = classify(value);
        if (messageId) {
          context.report({
            node,
            loc: {
              start: context.sourceCode.getLocFromIndex(range[0]),
              end: context.sourceCode.getLocFromIndex(range[1]),
            },
            messageId,
            data: { found: value },
          });
        }
      }
    });
  },
};
