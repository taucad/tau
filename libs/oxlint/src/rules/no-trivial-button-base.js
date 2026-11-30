/**
 * @typedef {import('eslint').Rule.RuleModule} RuleModule
 */

/*
 * `ButtonBase` is the unstyled button for a whole surface with its own content (a card, a tile, a row). A text label
 * or a single icon is the `Button` component, which owns the variants, sizes and icon spacing. A `ButtonBase` whose
 * children, ignoring whitespace, are only text or string expressions, or one lone self-closing icon, is reported.
 * An icon is an element named `svg`, `Icon` or `*Icon`, or one imported from `lucide-react` or an `icons` module;
 * any other lone element (a chip, a thumbnail) is the surface's own content. `asChild` hands the rendering to its child, so it is left alone. The primitives under
 * `packages/ui/src/components/**` are exempt in `.oxlintrc.json`.
 */

const isTextExpression = (expression) =>
  (expression.type === 'Literal' && typeof expression.value === 'string') ||
  expression.type === 'TemplateLiteral' ||
  // An identifier or member read is a label value such as `{label}` or `{t.save}`.
  expression.type === 'Identifier' ||
  expression.type === 'MemberExpression';

const ICON_NAME = /(?:^svg$|Icon$)/u;
const ICON_SOURCE = /(?:^lucide-react$|(?:^|\/)icons?(?:\/|$))/u;

/** The kind of a child that counts, or undefined for whitespace and empty expressions. */
const childKind = (child, iconImports) => {
  if (child.type === 'JSXText') {
    return child.value.trim() === '' ? undefined : 'text';
  }
  if (child.type === 'JSXExpressionContainer') {
    if (child.expression.type === 'JSXEmptyExpression') {
      return undefined;
    }
    return isTextExpression(child.expression) ? 'text' : 'other';
  }
  if (child.type === 'JSXElement' && child.openingElement.selfClosing) {
    const { name } = child.openingElement;
    const isIcon = name.type === 'JSXIdentifier' && (ICON_NAME.test(name.name) || iconImports.has(name.name));
    return isIcon ? 'icon' : 'other';
  }
  return 'other';
};

const hasAsChild = (opening) =>
  opening.attributes.some(
    (item) => item.type === 'JSXAttribute' && item.name.type === 'JSXIdentifier' && item.name.name === 'asChild',
  );

/** @type {RuleModule} */
export const noTrivialButtonBaseRule = {
  meta: {
    type: 'suggestion',
    docs: {
      description: 'Disallow a ButtonBase whose content is only a text label or a single icon.',
    },
    messages: {
      violation:
        '`ButtonBase` is for a button that is a whole surface with its own content; a text label or a single icon is `Button` from `@taucad/ui/components/button`.',
    },
    schema: [],
  },
  create(context) {
    /** @type {Set<string>} */
    const iconImports = new Set();
    return {
      ImportDeclaration(node) {
        if (typeof node.source.value === 'string' && ICON_SOURCE.test(node.source.value)) {
          for (const specifier of node.specifiers) {
            iconImports.add(specifier.local.name);
          }
        }
      },
      JSXElement(node) {
        const opening = node.openingElement;
        if (opening.name.type !== 'JSXIdentifier' || opening.name.name !== 'ButtonBase' || hasAsChild(opening)) {
          return;
        }
        const kinds = node.children.map((child) => childKind(child, iconImports)).filter((kind) => kind !== undefined);
        if (kinds.length === 0 || kinds.includes('other')) {
          return;
        }
        const icons = kinds.filter((kind) => kind === 'icon').length;
        // Only text, or exactly one lone icon and nothing else.
        if (icons === 0 || (icons === 1 && kinds.length === 1)) {
          context.report({ node: opening, messageId: 'violation' });
        }
      },
    };
  },
};
