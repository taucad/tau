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

/** The variant owners Rule 8 names: each pairs `trigger-open` with its hover classes and the ring. */
const VARIANT_OWNERS = new Set(['Button', 'SidebarMenuButton', 'Toggle', 'SelectTrigger', 'PaneButton']);

/** Triggers of a menu, popover, drawer or dialog: `trigger-open` matches them, so their child keys on it. */
const OVERLAY_TRIGGER = /^(?:DropdownMenu|Popover|Drawer|Dialog|AlertDialog|Sheet|Menubar|HoverCard)Trigger$/u;

/**
 * @param {any} opening - A `JSXOpeningElement`.
 * @returns {string} Its name without a namespace (`DropdownMenu.Trigger` reads as `DropdownMenuTrigger`).
 */
const flatName = (opening) => elementName(opening).replaceAll('.', '');

/**
 * Whether a class is an open-state fill or text colour keyed on `data-state`.
 *
 * @param {string} token - One class.
 * @returns {boolean} Whether it is `data-[state=open]:bg-*` or `data-[state=open]:text-*`, under any other variants.
 */
const isOpenStateTint = (token) => {
  const { variants, utility } = splitVariants(token);
  return variants.includes('data-[state=open]') && /^(?:bg|text)-/u.test(utility);
};

/** @type {RuleModule} */
export const noOpenStateDataAttributeRule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow a `data-[state=open]:` fill or text class on an overlay trigger or a variant owner; key the open state on `trigger-open`.',
    },
    messages: {
      violation:
        '`{{found}}` keys an open trigger on `data-state`, which a tooltip on the same element owns. Use `trigger-open:` with the ring, or the variant that already does (Mobile UI Policy, Rule 8).',
    },
    schema: [],
  },
  create(context) {
    /**
     * The initializer of the `const` an identifier is lexically bound to, if any.
     *
     * @param {any} identifier - An `Identifier` in an attribute value.
     * @returns {any} The initializer, or undefined for a parameter, an import or a `let`.
     */
    const constantOf = (identifier) => {
      for (let scope = context.sourceCode.getScope(identifier); scope; scope = scope.upper) {
        const variable = scope.set.get(identifier.name);
        if (variable) {
          const [definition] = variable.defs;
          return definition?.type === 'Variable' && definition.parent?.kind === 'const'
            ? definition.node.init
            : undefined;
        }
      }
      return undefined;
    };

    /**
     * @param {any} value - A `className` attribute value.
     * @returns {any[]} Its static strings, through a `const` it names.
     */
    const stringsOf = (value) => {
      const expression = value?.type === 'JSXExpressionContainer' ? value.expression : value;
      if (expression?.type === 'Identifier') {
        return classStrings(constantOf(expression));
      }
      return classStrings(value);
    };

    /**
     * @param {any} opening - A `JSXOpeningElement` to check.
     */
    const check = (opening) => {
      for (const literal of stringsOf(attributeOf(opening, 'className')?.value)) {
        for (const { value } of classTokens(textOf(literal))) {
          if (isOpenStateTint(value)) {
            context.report({ node: literal, messageId: 'violation', data: { found: value } });
          }
        }
      }
    };

    return {
      JSXElement(element) {
        const opening = element.openingElement;
        const name = flatName(opening);
        if (VARIANT_OWNERS.has(name) || OVERLAY_TRIGGER.test(name) || attributeOf(opening, 'aria-haspopup')) {
          check(opening);
        }
        if (!OVERLAY_TRIGGER.test(name)) {
          return;
        }
        /* The element an `asChild` trigger renders as, unless it is a variant owner checked above. */
        for (const child of element.children) {
          if (child.type === 'JSXElement' && !VARIANT_OWNERS.has(flatName(child.openingElement))) {
            check(child.openingElement);
          }
        }
      },
    };
  },
};
