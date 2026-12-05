/**
 * @typedef {import('eslint').Rule.RuleModule} RuleModule
 */

/**
 * An underline utility under any variant prefix (`underline`, `hover:underline`, `[&>a]:underline`). `no-underline`,
 * `underline-offset-*` and `decoration-*` stay legal: they tune or remove an underline the shared look draws.
 */
const UNDERLINE = /(?<![\w-])(?:[^\s'"`]*:)?underline(?![\w-])/u;

/**
 * What a link `Button`'s `size` and `tone` own: its height and padding (`h-auto`, `p-0`, `px-0`) and its text colour
 * (`text-foreground`, `hover:text-muted-foreground`, `aria-pressed:text-primary/80`).
 */
const LINK_OVERRIDE =
  /(?<![\w-])(?:(?:h-auto|p[xy]?-0)|(?:[^\s'"`]*:)?text-(?:foreground|muted-foreground|primary)(?:\/\d+)?)(?![\w-])/u;

/** Calls whose string arguments are class lists. */
const CLASS_CALLS = new Set(['cn', 'clsx', 'cva', 'twMerge']);

/** The design system draws the shared link look itself (`textLinkVariants`, `Button`, accordion, field). */
const isDesignSystem = (filename) => /[/\\]packages[/\\]ui[/\\]src[/\\]/u.test(filename);

/** The static class strings inside a `className` value, through `cn(…)`, conditionals and arrays. */
const classStrings = (node) => {
  switch (node?.type) {
    case 'Literal': {
      return typeof node.value === 'string' ? [node] : [];
    }
    case 'TemplateLiteral': {
      return node.quasis;
    }
    case 'JSXExpressionContainer': {
      return classStrings(node.expression);
    }
    case 'CallExpression': {
      return node.arguments.flatMap((argument) => classStrings(argument));
    }
    case 'ConditionalExpression': {
      return [...classStrings(node.consequent), ...classStrings(node.alternate)];
    }
    case 'LogicalExpression': {
      return [...classStrings(node.left), ...classStrings(node.right)];
    }
    case 'ArrayExpression': {
      return node.elements.flatMap((element) => classStrings(element));
    }
    default: {
      return [];
    }
  }
};

const textOf = (node) => (node.type === 'TemplateElement' ? node.value.raw : String(node.value));

const attribute = (node, name) =>
  node.attributes.find((item) => item.type === 'JSXAttribute' && item.name.name === name);

/** @type {RuleModule} */
export const noRawTextLinkRule = {
  meta: {
    type: 'suggestion',
    docs: {
      description:
        "Disallow hand-rolled text link styling; use Button variant='link' with size and tone, or textLinkVariants.",
    },
    messages: {
      underline:
        "`{{found}}` hand-rolls a text link. Use `Button variant='link'` with `size='text'` (standalone) or `size='inline'` (in a sentence) and a `tone`, or `textLinkVariants` from `@taucad/ui/components/text-link.variants` on an element that is not a Button (Page Composition Policy, Rule 9).",
      linkOverride:
        "`{{found}}` overrides a link Button's size or colour. Use `size='text'` or `size='inline'` and a `tone` (`foreground`, `muted`, `brighten`, `primary`) instead (Page Composition Policy, Rule 9).",
    },
    schema: [],
  },
  create(context) {
    if (isDesignSystem(context.filename)) {
      return {};
    }
    const checked = new WeakSet();
    const checkUnderline = (strings) => {
      for (const node of strings) {
        if (checked.has(node)) {
          continue;
        }
        checked.add(node);
        const match = UNDERLINE.exec(textOf(node));
        if (match !== null) {
          context.report({ node, messageId: 'underline', data: { found: match[0] } });
        }
      }
    };

    return {
      JSXOpeningElement(node) {
        const className = attribute(node, 'className');
        if (className === undefined) {
          return;
        }
        const strings = classStrings(className.value);
        checkUnderline(strings);
        const variant = attribute(node, 'variant');
        const isLinkButton =
          node.name.type === 'JSXIdentifier' && node.name.name === 'Button' && variant?.value?.value === 'link';
        if (!isLinkButton) {
          return;
        }
        for (const literal of strings) {
          const match = LINK_OVERRIDE.exec(textOf(literal));
          if (match !== null) {
            context.report({ node: literal, messageId: 'linkOverride', data: { found: match[0] } });
          }
        }
      },
      CallExpression(node) {
        if (node.callee.type === 'Identifier' && CLASS_CALLS.has(node.callee.name)) {
          checkUnderline(node.arguments.flatMap((argument) => classStrings(argument)));
        }
      },
    };
  },
};
