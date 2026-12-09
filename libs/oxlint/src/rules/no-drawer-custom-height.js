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

/** The drawer roots whose snaps the primitive owns. */
const DRAWER_ROOTS = new Set(['Drawer', 'DrawerPrimitive.Root']);

/** A height utility: `h-*`, `max-h-*`, `min-h-*` or `size-*`. */
const HEIGHT_UTILITY = /^(?:max-h|min-h|h|size)-/u;

/** Utilities that fill or release the box the primitive gave, rather than sizing it. */
const LAYOUT_HEIGHTS = new Set(['h-full', 'h-auto', 'size-full', 'min-h-0', 'min-h-touch-row', 'max-h-none']);

/** The inline style keys that size a box's height. */
const HEIGHT_STYLE_KEYS = new Set(['height', 'maxHeight', 'minHeight', 'blockSize', 'maxBlockSize']);

/** @type {RuleModule} */
export const noDrawerCustomHeightRule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        "Disallow a bottom drawer's own snap points, opening snap or height outside `@taucad/ui`; the primitive owns them.",
    },
    messages: {
      snapPoints:
        "`snapPoints` sets a drawer's own heights. Every drawer has closed, 50% and full, which `DrawerContent` owns (Mobile UI Policy, Rule 5; OP48).",
      activeSnapPoint:
        'A drawer opens at 50% (OP49). Leave `activeSnapPoint` to the primitive, or start it at `0.5` (Mobile UI Policy, Rule 5).',
      heightClass:
        "`{{found}}` sizes a drawer by hand. `DrawerContent` owns its height and snaps; use `fit='content'` for a short choice list (Mobile UI Policy, Rule 5).",
      heightStyle:
        'An inline `{{found}}` sizes a drawer by hand. `DrawerContent` owns its height and snaps (Mobile UI Policy, Rule 5).',
    },
    schema: [],
  },
  create(context) {
    /**
     * @param {any} opening - A `JSXOpeningElement` that is a drawer's content or its root child.
     */
    const checkHeight = (opening) => {
      for (const literal of classStrings(attributeOf(opening, 'className')?.value)) {
        for (const { value } of classTokens(textOf(literal))) {
          const { variants, utility } = splitVariants(value);
          /* A desktop-only height (`md:`) does not size the bottom drawer. */
          if (
            HEIGHT_UTILITY.test(utility) &&
            !LAYOUT_HEIGHTS.has(utility) &&
            !variants.some((variant) => /^(?:sm|md|lg|xl|2xl)$/u.test(variant))
          ) {
            context.report({ node: literal, messageId: 'heightClass', data: { found: value } });
          }
        }
      }
      const style = attributeOf(opening, 'style')?.value;
      const object = style?.type === 'JSXExpressionContainer' ? style.expression : undefined;
      if (object?.type !== 'ObjectExpression') {
        return;
      }
      for (const property of object.properties) {
        const key = property.type === 'Property' ? (property.key.name ?? property.key.value) : undefined;
        if (HEIGHT_STYLE_KEYS.has(key)) {
          context.report({ node: property, messageId: 'heightStyle', data: { found: key } });
        }
      }
    };

    return {
      JSXElement(element) {
        const opening = element.openingElement;
        const name = elementName(opening);
        if (DRAWER_ROOTS.has(name)) {
          const snapPoints = attributeOf(opening, 'snapPoints');
          if (snapPoints) {
            context.report({ node: snapPoints, messageId: 'snapPoints' });
          }
          const active = attributeOf(opening, 'activeSnapPoint');
          const value = active?.value?.type === 'JSXExpressionContainer' ? active.value.expression : undefined;
          if (active && !(value?.type === 'Literal' && value.value === 0.5)) {
            context.report({ node: active, messageId: 'activeSnapPoint' });
          }
          return;
        }
        if (name !== 'DrawerContent') {
          return;
        }
        checkHeight(opening);
        const root = element.children.find((child) => child.type === 'JSXElement');
        if (root && element.children.filter((child) => child.type === 'JSXElement').length === 1) {
          checkHeight(root.openingElement);
        }
      },
    };
  },
};
