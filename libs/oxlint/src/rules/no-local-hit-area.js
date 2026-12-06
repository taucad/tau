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

/** Tailwind's breakpoints, in px. */
const BREAKPOINTS = { sm: 640, md: 768, lg: 1024, xl: 1280, '2xl': 1536 };

/**
 * The viewport widths a class applies at, from its breakpoint variants.
 *
 * @param {string[]} variants - The class's variants.
 * @returns {{ min: number, max: number }} The range, `max` exclusive.
 */
const widthRange = (variants) => {
  let min = 0;
  let max = Number.POSITIVE_INFINITY;
  for (const variant of variants) {
    const named = /^(max-)?(sm|md|lg|xl|2xl)$/u.exec(variant);
    const arbitrary = /^(min|max)-\[(\d+(?:\.\d+)?)px\]$/u.exec(variant);
    const isMax = named ? Boolean(named[1]) : arbitrary?.[1] === 'max';
    const width = named ? BREAKPOINTS[/** @type {keyof typeof BREAKPOINTS} */ (named[2])] : Number(arbitrary?.[2]);
    if (!named && !arbitrary) {
      continue;
    }
    if (isMax) {
      max = Math.min(max, width);
    } else {
      min = Math.max(min, width);
    }
  }
  return { min, max };
};

/**
 * @param {string[]} first - One class's variants.
 * @param {string[]} second - The other's.
 * @returns {boolean} Whether some viewport width applies both.
 */
const widthsOverlap = (first, second) => {
  const a = widthRange(first);
  const b = widthRange(second);
  return Math.max(a.min, b.min) < Math.min(a.max, b.max);
};

/**
 * The axes a `touch-gap-*` or `touch-reach-*` utility sets: `x` along a row, `y` along a column.
 *
 * @param {string} utility - The utility.
 * @returns {Array<'x' | 'y'>} Its axes; none when it is neither.
 */
const axesOf = (utility) => {
  const match = /^touch-(gap|reach)-(?:([xy])-)?/u.exec(utility);
  if (!match) {
    return [];
  }
  if (match[2]) {
    return [/** @type {'x' | 'y'} */ (match[2])];
  }
  /* A bare `touch-gap-*` is a row's inline gap; a bare `touch-reach-*` reaches on both axes. */
  return match[1] === 'gap' ? ['x'] : ['x', 'y'];
};

/** The props a second touch mechanism goes by. */
const TOUCH_PROPS = new Set(['isTouch', 'enableTouchTargets']);

/** Native interactive elements. */
const NATIVE_CONTROLS = new Set(['button', 'a', 'input', 'select', 'summary', 'label']);

/** A component that renders a control: `Button`, `IconButton`, `DialogTrigger`, `Link`, `TabsTrigger`, `Toggle`. */
const CONTROL_COMPONENT = /(?:^|\.)[A-Z]\w*(?:Button|Trigger|Link|Toggle)$|(?:^|\.)(?:Button|Link|Toggle)$/u;

/** ARIA roles of interactive widgets; a structural role (`group`, `toolbar`, `list`) is not a control. */
const INTERACTIVE_ROLES = new Set([
  'button',
  'link',
  'checkbox',
  'radio',
  'switch',
  'tab',
  'option',
  'menuitem',
  'menuitemcheckbox',
  'menuitemradio',
  'combobox',
  'slider',
  'spinbutton',
  'treeitem',
  'searchbox',
  'textbox',
]);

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
    INTERACTIVE_ROLES.has(attributeOf(opening, 'role')?.value?.value)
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

        const gaps = classes.filter((item) => item.utility.startsWith('touch-gap-'));
        if (gaps.length === 0) {
          return;
        }
        for (const child of childElements(element)) {
          const childOpening = child.openingElement;
          const childClasses = classesOf(childOpening);
          if (isControl(childOpening)) {
            for (const item of childClasses) {
              const reachAxes = item.utility.startsWith('touch-reach-') ? axesOf(item.utility) : [];
              /* Reach the bar's gap owns, at a width where both apply. */
              const isOwned = gaps.some(
                (gap) =>
                  axesOf(gap.utility).some((axis) => reachAxes.includes(axis)) &&
                  widthsOverlap(gap.variants, item.variants),
              );
              if (isOwned) {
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
