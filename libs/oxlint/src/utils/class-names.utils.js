/**
 * Helpers for rules that read Tailwind classes: from JSX `className` values, or from every string in a module.
 */

/**
 * The static class strings inside a `className` value, through `cn(…)`, conditionals, arrays and template literals.
 *
 * @param {any} node - A JSX attribute value or an expression inside one.
 * @returns {any[]} String literals and template quasis.
 */
export const classStrings = (node) => {
  switch (node?.type) {
    case 'Literal': {
      return typeof node.value === 'string' ? [node] : [];
    }
    case 'TemplateLiteral': {
      return [...node.quasis, ...node.expressions.flatMap((expression) => classStrings(expression))];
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

/**
 * The text of a string literal or template quasi.
 *
 * @param {any} node - A `Literal` or `TemplateElement`.
 * @returns {string} Its text.
 */
export const textOf = (node) => (node.type === 'TemplateElement' ? node.value.raw : String(node.value));

/**
 * The opening element's attribute of that name, if any.
 *
 * @param {any} opening - A `JSXOpeningElement`.
 * @param {string} name - The attribute's name.
 * @returns {any} The `JSXAttribute`, or undefined.
 */
export const attributeOf = (opening, name) =>
  opening.attributes.find((item) => item.type === 'JSXAttribute' && item.name.name === name);

/**
 * The element's name as written: `Button`, `button`, `Tooltip.Trigger`.
 *
 * @param {any} opening - A `JSXOpeningElement`.
 * @returns {string} Its name.
 */
export const elementName = (opening) => {
  const read = (name) => {
    switch (name.type) {
      case 'JSXIdentifier': {
        return name.name;
      }
      case 'JSXMemberExpression': {
        return `${read(name.object)}.${read(name.property)}`;
      }
      case 'JSXNamespacedName': {
        return `${name.namespace.name}:${name.name.name}`;
      }
      default: {
        return '';
      }
    }
  };
  return read(opening.name);
};

/**
 * Each whitespace-separated class in a string, with its offset in the string's source text.
 *
 * @param {string} text - A class string.
 * @returns {Array<{ value: string, index: number }>} The classes.
 */
export const classTokens = (text) =>
  [...text.matchAll(/[^\s]+/gu)].map((match) => ({ value: match[0], index: match.index }));

/**
 * A class's variants and its utility: `md:hover:bg-accent` is `['md', 'hover']` and `bg-accent`. A colon inside
 * brackets or parentheses does not split.
 *
 * @param {string} token - One class.
 * @returns {{ variants: string[], utility: string }} Its parts.
 */
export const splitVariants = (token) => {
  const parts = [];
  let depth = 0;
  let start = 0;
  for (let index = 0; index < token.length; index += 1) {
    const character = token[index];
    if (character === '[' || character === '(') {
      depth += 1;
    } else if (character === ']' || character === ')') {
      depth -= 1;
    } else if (character === ':' && depth === 0) {
      parts.push(token.slice(start, index));
      start = index + 1;
    }
  }
  const utility = token.slice(start).replaceAll(/^!|!$/gu, '');
  return { variants: parts, utility };
};

/**
 * A visitor that hands every static string in a module to `check`: string literals wherever they sit (a JSX attribute,
 * `cn(…)`, `cva(…)`'s base and variants, a constant, a test fixture) and template quasis. Tailwind's scanner reads every
 * string in a source file as a candidate class, so a rule about the CSS Tailwind emits reads them all, not only
 * `className` values.
 *
 * @param {(node: any, text: string) => void} check - Called with each `Literal` or `TemplateElement` and its text.
 * @returns {Record<string, (node: any) => void>} The visitor.
 */
export const everyClassString = (check) => ({
  Literal(node) {
    if (typeof node.value === 'string') {
      check(node, node.value);
    }
  },
  TemplateElement(node) {
    check(node, node.value.raw);
  },
});

/**
 * Each class in a string node with its source range, for a report at the class rather than the whole string. A class
 * written with an escape sequence is not found in the source and takes its node's range.
 *
 * @param {any} sourceCode - The rule context's `sourceCode`.
 * @param {any} node - A `Literal` or `TemplateElement`.
 * @param {string} text - The node's text.
 * @returns {Array<{ value: string, range: [number, number] }>} The classes.
 */
export const sourceClassTokens = (sourceCode, node, text) => {
  const source = String(sourceCode.getText(node));
  /** @type {[number, number]} */
  const nodeRange = [Number(node.range[0]), Number(node.range[1])];
  const [base] = nodeRange;
  let cursor = 0;
  return classTokens(text).map(({ value }) => {
    const at = source.indexOf(value, cursor);
    if (at === -1) {
      return { value, range: nodeRange };
    }
    cursor = at + value.length;
    return { value, range: [base + at, base + at + value.length] };
  });
};
