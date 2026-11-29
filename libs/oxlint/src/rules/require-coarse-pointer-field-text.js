/**
 * @typedef {import('eslint').Rule.RuleModule} RuleModule
 */

/*
 * iOS Safari zooms the page when a field whose text is under 16px takes focus, and the page stays zoomed after.
 * A raw `<input>` or `<textarea>` that sets a smaller text size therefore also sets `pointer-coarse:text-base` (or
 * larger), as the `Input` and `Textarea` primitives do (UI Policy, "Editable text on a touch screen").
 */

/** A text size utility under 16px, as a whole class token's utility part. */
const SMALL_SIZE = /^text-(?:2xs|xs|sm|\[(?:\d|1[0-5])(?:\.\d+)?px\])$/u;

/** A text size utility of 16px or more. */
const LARGE_SIZE = /^text-(?:base|lg|[2-9]?xl)$/u;

/** The most class combinations one `className` is expanded into before its branches are merged. */
const MAX_ALTERNATIVES = 64;

/** The field primitives, which set `pointer-coarse:text-base` themselves. */
const PRIMITIVES = new Set(['Input', 'Textarea']);

/** Input types that hold no typed text, so iOS never zooms for them. */
const UNTYPED_INPUTS = new Set([
  'button',
  'checkbox',
  'color',
  'file',
  'hidden',
  'image',
  'radio',
  'range',
  'reset',
  'submit',
]);

/** The static strings inside an attribute value, through `cn(…)`, conditionals, arrays and templates. */
const staticStrings = (node) => {
  switch (node?.type) {
    case 'Literal': {
      return typeof node.value === 'string' ? [node.value] : [];
    }
    case 'TemplateLiteral': {
      return node.quasis.map((quasi) => quasi.value.cooked ?? quasi.value.raw);
    }
    case 'JSXExpressionContainer': {
      return staticStrings(node.expression);
    }
    case 'CallExpression': {
      return node.arguments.flatMap((argument) => staticStrings(argument));
    }
    case 'ConditionalExpression': {
      return [...staticStrings(node.consequent), ...staticStrings(node.alternate)];
    }
    case 'LogicalExpression': {
      return [...staticStrings(node.left), ...staticStrings(node.right)];
    }
    case 'ArrayExpression': {
      return node.elements.flatMap((element) => staticStrings(element));
    }
    default: {
      return [];
    }
  }
};

/** Every product of the alternative lists: one class list per combination, merged once it grows past the cap. */
const product = (lists) => {
  let combined = [[]];
  for (const alternatives of lists) {
    combined = combined.flatMap((head) => alternatives.map((tail) => [...head, ...tail]));
    if (combined.length > MAX_ALTERNATIVES) {
      combined = [combined.flat()];
    }
  }
  return combined;
};

/**
 * The class strings a `className` value may resolve to, one list per branch: a conditional or `&&` keeps its
 * alternatives apart, so a branch without the coarse pointer size is checked on its own.
 */
const classAlternatives = (node) => {
  switch (node?.type) {
    case 'JSXExpressionContainer': {
      return classAlternatives(node.expression);
    }
    case 'ConditionalExpression': {
      return [...classAlternatives(node.consequent), ...classAlternatives(node.alternate)];
    }
    case 'LogicalExpression': {
      /* `a && 'x'` is either nothing or `x`; `a || 'x'` is either `a` or `x`. */
      return [...(node.operator === '&&' ? [[]] : classAlternatives(node.left)), ...classAlternatives(node.right)];
    }
    case 'CallExpression': {
      return product(node.arguments.map((argument) => classAlternatives(argument)));
    }
    case 'ArrayExpression': {
      return product(node.elements.map((element) => classAlternatives(element)));
    }
    default: {
      return [staticStrings(node)];
    }
  }
};

/**
 * The class tokens of one branch, each with its variant prefix and its utility.
 *
 * @param {readonly string[]} strings - One branch's class strings.
 * @returns {Array<{ token: string, variants: string, utility: string }>} The tokens.
 */
const classTokens = (strings) =>
  strings
    .join(' ')
    .split(/\s+/u)
    .map((token) => {
      const index = token.lastIndexOf(':');
      return { token, variants: token.slice(0, Math.max(index, 0)), utility: token.slice(index + 1) };
    });

/**
 * A small size set for coarse pointers, which is always wrong.
 *
 * @param {readonly string[]} strings - One branch's class strings.
 * @returns {string | undefined} The offending token.
 */
const coarseSmallOf = (strings) =>
  classTokens(strings).find((item) => item.variants === 'pointer-coarse' && SMALL_SIZE.test(item.utility))?.token;

/**
 * The first class token that leaves the field under 16px on a coarse pointer, or `undefined`.
 *
 * @param {readonly string[]} strings - One branch's class strings.
 * @returns {string | undefined} The offending token.
 */
const smallOnCoarsePointer = (strings) => {
  const split = classTokens(strings);
  /* A small size set for coarse pointers is always wrong. */
  const coarseSmall = coarseSmallOf(strings);
  if (coarseSmall !== undefined) {
    return coarseSmall;
  }
  /* Only an unconditional small size reaches every phone; `md:text-sm` and the like are left alone. */
  const small = split.find((item) => item.variants === '' && SMALL_SIZE.test(item.utility));
  const raised = split.some((item) => item.variants === 'pointer-coarse' && LARGE_SIZE.test(item.utility));
  return small === undefined || raised ? undefined : small.token;
};

const attribute = (node, name) =>
  node.attributes.find(
    (item) => item.type === 'JSXAttribute' && item.name.type === 'JSXIdentifier' && item.name.name === name,
  );

/** Whether an `<input>` takes typed text: no `type`, or a `type` that may be a text type. */
export const takesText = (node) => {
  const hidden = attribute(node, 'hidden');
  /* A bare `hidden` or `hidden={true}` hides it; `hidden={false}` does not; a value the rule cannot read is left alone. */
  if (hidden !== undefined) {
    const value = hidden.value?.type === 'JSXExpressionContainer' ? hidden.value.expression : hidden.value;
    if (!(value?.type === 'Literal' && value.value === false)) {
      return false;
    }
  }
  const type = attribute(node, 'type');
  if (type === undefined) {
    return true;
  }
  const types = staticStrings(type.value);
  /* A type the rule cannot read is left alone; one that may be a text type is checked. */
  return types.some((value) => !UNTYPED_INPUTS.has(value));
};

/** @type {RuleModule} */
export const requireCoarsePointerFieldTextRule = {
  meta: {
    type: 'problem',
    docs: {
      description: 'Require a 16px text size on a coarse pointer for editable fields set below it.',
    },
    messages: {
      violation:
        '`{{found}}` on a `<{{element}}>` makes iOS Safari zoom the page on focus. Add `pointer-coarse:text-base`, or use the `Input` or `Textarea` primitive (UI Policy, "Editable text on a touch screen").',
    },
    schema: [],
  },
  create(context) {
    return {
      JSXOpeningElement(node) {
        if (node.name.type !== 'JSXIdentifier') {
          return;
        }
        const element = node.name.name;
        /* The primitives own the coarse pointer size; only a class that lowers it again can break them. */
        const isPrimitive = PRIMITIVES.has(element);
        if (!isPrimitive && element !== 'textarea' && !(element === 'input' && takesText(node))) {
          return;
        }
        for (const strings of classAlternatives(attribute(node, 'className')?.value)) {
          const found = isPrimitive ? coarseSmallOf(strings) : smallOnCoarsePointer(strings);
          if (found !== undefined) {
            context.report({ node, messageId: 'violation', data: { found, element } });
            return;
          }
        }
      },
    };
  },
};
