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

/** What the one `Badge` owns: colour, size, weight, height, padding and radius. */
const BADGE_OWNED =
  /^(?:bg-|text-|border-(?!(?:[trblxyse]-)?\d|(?:[trblxyse]-)?$|solid|dashed|dotted|none)|font-|h-|min-h-|size-|leading-|p[xytrblse]?-|rounded(?:-|$))/u;

/** Small text: a chip's type. */
const SMALL_TEXT = /^text-(?:2xs|xs|\[(?:\d|1[0-2])px\])$/u;

/** A fill. Transparent, inherit and current are not one. */
const FILL =
  /^bg-(?!transparent$|inherit$|current$|none$|clip-|origin-|repeat|no-repeat|cover$|contain$|fixed$|local$|scroll$|center$|top$|bottom$|left$|right$|linear-|radial-|conic-|gradient-|blend-)/u;

/** A radius, including the round shape. */
const RADIUS = /^(?:rounded(?:-(?!none$)|$)|shape-round$)/u;

/**
 * @param {any} opening - A `JSXOpeningElement`.
 * @returns {Array<{ literal: any, value: string, utility: string }>} Its static classes.
 */
const classesOf = (opening) =>
  classStrings(attributeOf(opening, 'className')?.value).flatMap((literal) =>
    classTokens(textOf(literal)).map(({ value }) => ({ literal, value, ...splitVariants(value) })),
  );

/** @type {RuleModule} */
export const noAdhocChipRule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow a restyled `Badge`, a `Badge` pushed to the row end, and a chip built by hand; one `Badge` owns every chip.',
    },
    messages: {
      restyled:
        '`{{found}}` restyles the `Badge`, which owns its colour, size, weight, height, padding and radius. Pick its `variant` (Mobile UI Policy, Rule 5; OP46).',
      placement:
        'A `Badge` sits right after the option or value it qualifies, never pushed to the row end with {{how}} (OP47).',
      handBuilt:
        'This `<{{name}}>` is a chip built by hand (a radius, a fill and small text). Use `Badge` from `@taucad/ui` (OP46).',
    },
    schema: [],
  },
  create(context) {
    /** Open elements whose classes justify their children apart. */
    const spread = [];

    return {
      JSXElement(element) {
        const opening = element.openingElement;
        const name = elementName(opening);
        const classes = classesOf(opening);
        spread.push(classes.some((item) => item.utility === 'justify-between' && item.variants.length === 0));

        if (name === 'Badge') {
          for (const item of classes) {
            if (BADGE_OWNED.test(item.utility)) {
              context.report({ node: item.literal, messageId: 'restyled', data: { found: item.value } });
            }
            if (item.utility === 'ml-auto' || item.utility === 'ms-auto') {
              context.report({ node: item.literal, messageId: 'placement', data: { how: `\`${item.value}\`` } });
            }
          }
          if (spread.at(-2)) {
            context.report({ node: opening, messageId: 'placement', data: { how: 'a `justify-between` wrapper' } });
          }
          return;
        }

        if (name !== 'span' && name !== 'div') {
          return;
        }
        const utilities = classes.filter((item) => item.variants.length === 0).map((item) => item.utility);
        if (
          utilities.some((utility) => RADIUS.test(utility)) &&
          utilities.some((utility) => FILL.test(utility)) &&
          utilities.some((utility) => SMALL_TEXT.test(utility)) &&
          element.children.some((child) =>
            child.type === 'JSXText' ? child.value.trim() !== '' : child.type === 'JSXExpressionContainer',
          )
        ) {
          context.report({ node: opening, messageId: 'handBuilt', data: { name } });
        }
      },
      'JSXElement:exit'() {
        spread.pop();
      },
      CallExpression(node) {
        if (node.callee.type !== 'Identifier' || node.callee.name !== 'badgeVariants') {
          return;
        }
        /* `cn(badgeVariants(…), '…')` restyles it as surely as `className` does. */
        const parent = node.parent;
        if (parent?.type !== 'CallExpression' || parent.callee.type !== 'Identifier' || parent.callee.name !== 'cn') {
          return;
        }
        for (const literal of parent.arguments
          .filter((argument) => argument !== node)
          .flatMap((argument) => classStrings(argument))) {
          for (const { value } of classTokens(textOf(literal))) {
            if (BADGE_OWNED.test(splitVariants(value).utility)) {
              context.report({ node: literal, messageId: 'restyled', data: { found: value } });
            }
          }
        }
      },
    };
  },
};
