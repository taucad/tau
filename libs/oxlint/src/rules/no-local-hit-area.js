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

/** A negative `after:` offset: a pseudo-element grown past the control's box by hand. */
const NEGATIVE_AFTER_OFFSET = /^-(?:inset(?:-[xy])?|top|right|bottom|left|start|end|m[xytrblse]?)-/u;

/** A breakpoint variant: `sm` … `2xl`, their `max-` twins and arbitrary `min-[…]` / `max-[…]` widths. */
const WIDTH_VARIANT = /^(?:max-)?(?:sm|md|lg|xl|2xl)$|^(?:min|max)-\[/u;

/** A bar's inline gap: `touch-gap-*`, not the block-axis `touch-gap-y-*`. */
const INLINE_TOUCH_GAP = /^touch-gap-(?!y-)/u;

/** A reach along a bar's axis: `touch-reach-x-*` or the two-axis `touch-reach-*`. */
const INLINE_REACH = /^touch-reach-(?!y-)/u;

/** The props a second touch mechanism goes by. */
const TOUCH_PROPS = new Set(['isTouch', 'enableTouchTargets']);

/** Native interactive elements. */
const NATIVE_CONTROLS = new Set(['button', 'a', 'input', 'select', 'summary', 'label']);

/** A component that renders a control: `Button`, `IconButton`, `DialogTrigger`, `Link`, `TabsTrigger`, `Toggle`. */
const CONTROL_COMPONENT = /(?:^|\.)[A-Z]\w*(?:Button|Trigger|Link|Toggle)$|(?:^|\.)(?:Button|Link|Toggle)$/u;

/** Plain wrappers that give their children no reach. */
const PLAIN_WRAPPERS = new Set(['div', 'span']);

/**
 * @param {any} opening - A `JSXOpeningElement`.
 * @returns {boolean} Whether the element is a control a hand-grown hit area would sit on.
 */
const isControl = (opening) => {
  const name = elementName(opening);
  return (
    NATIVE_CONTROLS.has(name) ||
    CONTROL_COMPONENT.test(name) ||
    Boolean(attributeOf(opening, 'onClick')) ||
    Boolean(attributeOf(opening, 'role'))
  );
};

/**
 * @param {any} opening - A `JSXOpeningElement`.
 * @returns {Array<{ literal: any, value: string, variants: string[], utility: string }>} Its static classes.
 */
const classesOf = (opening) =>
  classStrings(attributeOf(opening, 'className')?.value).flatMap((literal) =>
    classTokens(textOf(literal)).map(({ value }) => ({ literal, value, ...splitVariants(value) })),
  );

/**
 * @param {any} element - A `JSXElement`.
 * @returns {any[]} Its direct element children, through fragments and `{cond && <X/>}` / `{cond ? <X/> : <Y/>}`.
 */
const childElements = (element) =>
  element.children.flatMap(function unwrap(child) {
    if (child.type === 'JSXElement') {
      return [child];
    }
    if (child.type === 'JSXFragment') {
      return child.children.flatMap(unwrap);
    }
    if (child.type === 'JSXExpressionContainer') {
      const { expression } = child;
      if (expression.type === 'LogicalExpression') {
        return unwrap({ type: 'JSXExpressionContainer', expression: expression.right });
      }
      if (expression.type === 'ConditionalExpression') {
        return [expression.consequent, expression.alternate].flatMap((branch) =>
          unwrap({ type: 'JSXExpressionContainer', expression: branch }),
        );
      }
      return expression.type === 'JSXElement' || expression.type === 'JSXFragment' ? unwrap(expression) : [];
    }
    return [];
  });

/**
 * @param {any} element - A `JSXElement`.
 * @returns {boolean} Whether a control renders anywhere inside it.
 */
const holdsControl = (element) =>
  childElements(element).some((child) => isControl(child.openingElement) || holdsControl(child));

/**
 * @param {any} node - A `TSPropertySignature`.
 * @returns {boolean} Whether it declares a component prop: a member of a type or interface named `…Props`.
 */
const isPropsType = (node) => {
  for (let current = node.parent; current; current = current.parent) {
    if (current.type === 'TSInterfaceDeclaration' || current.type === 'TSTypeAliasDeclaration') {
      return /Prop(?:ertie)?s$/u.test(current.id.name);
    }
  }
  return false;
};

/** @type {RuleModule} */
export const noLocalHitAreaRule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow hit areas grown by hand: an `after:` outset, a touch prop, reach beside a gap, a width-prefixed `rounded-full`, or a control wrapped inside a `touch-gap` bar.',
    },
    messages: {
      afterOutset:
        "`{{found}}` grows a hit area by hand. Use `touch-target` with the bar's `touch-gap-*` or a `touch-reach-*` (Mobile UI Policy, Rule 1).",
      touchProp:
        '`{{name}}` is a second touch mechanism. The hit area comes from `touch-target` under a coarse pointer (Mobile UI Policy, Rule 1).',
      reachBesideGap:
        "`{{found}}` writes reach by hand beside the bar's `touch-gap-*`, which already sets it (Mobile UI Policy, Rule 1).",
      widthRoundedFull:
        "`{{found}}` rounds a control at one width only. Use `shape='round'` or a `surface`, which draw `shape-round` (Mobile UI Policy, Rule 3).",
      wrappedInBar:
        'This `<{{name}}>` sits in a `touch-gap-*` bar, so the control inside it gets no reach. Make the wrapper a bar itself (`touch-gap-*`) or remove it (Mobile UI Policy, Rule 1).',
    },
    schema: [],
  },
  create(context) {
    return {
      JSXAttribute(node) {
        if (node.name.type === 'JSXIdentifier' && TOUCH_PROPS.has(node.name.name)) {
          context.report({ node, messageId: 'touchProp', data: { name: node.name.name } });
        }
      },
      TSPropertySignature(node) {
        if (node.key?.type === 'Identifier' && TOUCH_PROPS.has(node.key.name) && isPropsType(node)) {
          context.report({ node, messageId: 'touchProp', data: { name: node.key.name } });
        }
      },
      JSXElement(element) {
        const opening = element.openingElement;
        const classes = classesOf(opening);

        for (const item of classes) {
          if (item.utility === 'rounded-full' && item.variants.some((variant) => WIDTH_VARIANT.test(variant))) {
            context.report({ node: item.literal, messageId: 'widthRoundedFull', data: { found: item.value } });
          }
        }

        if (isControl(opening)) {
          for (const item of classes) {
            if (item.variants.includes('after') && NEGATIVE_AFTER_OFFSET.test(item.utility)) {
              context.report({ node: item.literal, messageId: 'afterOutset', data: { found: item.value } });
            }
          }
        }

        if (!classes.some((item) => INLINE_TOUCH_GAP.test(item.utility))) {
          return;
        }
        for (const child of childElements(element)) {
          const childOpening = child.openingElement;
          const childClasses = classesOf(childOpening);
          if (isControl(childOpening)) {
            for (const item of childClasses) {
              if (INLINE_REACH.test(item.utility)) {
                context.report({ node: item.literal, messageId: 'reachBesideGap', data: { found: item.value } });
              }
            }
            continue;
          }
          const name = elementName(childOpening);
          const isBar = childClasses.some((item) => item.utility.startsWith('touch-gap-'));
          if (PLAIN_WRAPPERS.has(name) && !isBar && holdsControl(child)) {
            context.report({ node: childOpening, messageId: 'wrappedInBar', data: { name } });
          }
        }
      },
    };
  },
};
