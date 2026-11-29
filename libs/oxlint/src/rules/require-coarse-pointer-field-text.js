/**
 * @typedef {import('eslint').Rule.RuleModule} RuleModule
 */

/*
 * iOS Safari zooms the page when a field whose text is under 16px takes focus, and the page stays zoomed after.
 * A raw `<input>` or `<textarea>` that sets a smaller text size therefore also sets `pointer-coarse:text-base` (or
 * larger), as the `Input` and `Textarea` primitives do (UI Policy, "Editable text on a touch screen").
 */

/** A text size under 16px with no variant prefix. */
const SMALL_TEXT = /(?<![\w:-])text-(?:2xs|xs|sm|\[(?:\d|1[0-5])(?:\.\d+)?px\])(?![\w-])/u;

/** A coarse pointer text size of 16px or more. */
const COARSE_TEXT = /(?<![\w-])pointer-coarse:text-(?:base|lg|[2-9]?xl)(?![\w-])/u;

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

const attribute = (node, name) =>
  node.attributes.find(
    (item) => item.type === 'JSXAttribute' && item.name.type === 'JSXIdentifier' && item.name.name === name,
  );

/** Whether an `<input>` takes typed text: no `type`, or a `type` that may be a text type. */
const takesText = (node) => {
  if (attribute(node, 'hidden') !== undefined) {
    return false;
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
        if (element !== 'textarea' && !(element === 'input' && takesText(node))) {
          return;
        }
        const classes = staticStrings(attribute(node, 'className')?.value).join(' ');
        const found = SMALL_TEXT.exec(classes)?.[0];
        if (found === undefined || COARSE_TEXT.test(classes)) {
          return;
        }
        context.report({ node, messageId: 'violation', data: { found, element } });
      },
    };
  },
};
