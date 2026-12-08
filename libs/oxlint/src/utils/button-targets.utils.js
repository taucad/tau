/**
 * What the Button geometry rules read: which elements are Buttons, which identifiers in a file are constants, and the
 * class strings a `className` value holds once same-file constants are followed.
 *
 * Oxlint JS plugins may lack scope analysis, so constants are found by a walk of the file's `VariableDeclarator`s, not
 * the scope API. A name declared more than once in the file is not followed.
 */

/** The Button itself; `components` adds its wrappers. */
export const BUTTON = 'Button';

/** Calls whose arguments are joined class strings. */
const JOINERS = new Set(['cn', 'clsx', 'cx', 'twMerge']);

/** Calls that resolve a Button's look from an options object: only its `className` option is read. */
const BUTTON_RESOLVERS = new Set(['buttonVariants', 'nestedActionVariants']);

/** Identifiers that name the nested-action treatment string, which carries no geometry. */
const TRUSTED_IDENTIFIERS = new Set(['nestedActionClass', 'undefined']);

/**
 * Every `const`/`let`/`var` initialiser in the file by name; a name declared twice maps to `null`.
 *
 * @param {any} program - The `Program` node.
 * @returns {Map<string, any>} Name to initialiser.
 */
export const constantsOf = (program) => {
  /** @type {Map<string, any>} */
  const constants = new Map();
  const seen = new WeakSet();
  const visit = (node) => {
    if (node === null || typeof node !== 'object' || seen.has(node)) {
      return;
    }
    seen.add(node);
    if (Array.isArray(node)) {
      for (const item of node) {
        visit(item);
      }
      return;
    }
    if (node.type === 'VariableDeclarator' && node.id?.type === 'Identifier' && node.init) {
      const { name } = node.id;
      constants.set(name, constants.has(name) ? null : node.init);
    }
    for (const key of Object.keys(node)) {
      if (key !== 'parent' && key !== 'loc' && key !== 'range') {
        visit(node[key]);
      }
    }
  };
  visit(program);
  return constants;
};

/**
 * The property of an object literal by key name.
 *
 * @param {any} object - An `ObjectExpression`.
 * @param {string} name - The key.
 * @returns {any} The property's value node, or undefined.
 */
export const propertyValue = (object, name) =>
  object?.properties?.find(
    (property) =>
      property.type === 'Property' &&
      ((property.key.type === 'Identifier' && property.key.name === name) ||
        (property.key.type === 'Literal' && property.key.value === name)),
  )?.value;

/**
 * The class strings a value holds, through `cn(…)`, conditionals, arrays, templates and same-file constants, and the
 * parts that cannot be read in the file.
 *
 * @param {any} node - A `className` value or an expression inside one.
 * @param {Map<string, any>} constants - The file's constants ({@link constantsOf}).
 * @returns {{ strings: any[], unresolved: any[], forwarded: any[] }} String literals and template quasis; nodes that
 *   cannot be read (an imported identifier, an unknown call); and reads of a `className` parameter.
 */
export const resolveClasses = (node, constants) => {
  const strings = [];
  const unresolved = [];
  const forwarded = [];
  const visiting = new Set();
  const visit = (value) => {
    switch (value?.type) {
      case undefined: {
        return;
      }
      case 'Literal': {
        if (typeof value.value === 'string') {
          strings.push(value);
        }
        return;
      }
      case 'TemplateLiteral': {
        strings.push(...value.quasis);
        for (const item of value.expressions) {
          visit(item);
        }
        return;
      }
      case 'JSXExpressionContainer':
      case 'TSAsExpression':
      case 'TSSatisfiesExpression':
      case 'TSNonNullExpression':
      case 'ParenthesizedExpression': {
        visit(value.expression);
        return;
      }
      case 'ConditionalExpression': {
        visit(value.consequent);
        visit(value.alternate);
        return;
      }
      case 'LogicalExpression': {
        /* `a && 'x'` holds only `'x'`; `a ?? 'x'` and `a || 'x'` hold both. */
        if (value.operator !== '&&') {
          visit(value.left);
        }
        visit(value.right);
        return;
      }
      case 'ArrayExpression': {
        for (const item of value.elements) {
          visit(item);
        }
        return;
      }
      case 'ObjectExpression': {
        /* A props object: its `className`. */
        visit(propertyValue(value, 'className'));
        return;
      }
      case 'CallExpression': {
        const callee = value.callee.type === 'Identifier' ? value.callee.name : undefined;
        if (callee !== undefined && JOINERS.has(callee)) {
          for (const item of value.arguments) {
            visit(item);
          }
          return;
        }
        if (callee !== undefined && BUTTON_RESOLVERS.has(callee)) {
          const [options] = value.arguments;
          if (options?.type === 'ObjectExpression') {
            visit(propertyValue(options, 'className'));
          } else if (options !== undefined) {
            visit(options);
          }
          return;
        }
        unresolved.push(value);
        return;
      }
      case 'Identifier': {
        if (TRUSTED_IDENTIFIERS.has(value.name)) {
          return;
        }
        if (value.name === 'className') {
          forwarded.push(value);
          return;
        }
        const init = constants.get(value.name);
        if (init === undefined || init === null || visiting.has(value.name)) {
          unresolved.push(value);
          return;
        }
        visiting.add(value.name);
        visit(init);
        visiting.delete(value.name);
        return;
      }
      case 'MemberExpression': {
        const key = value.property.type === 'Identifier' && !value.computed ? value.property.name : undefined;
        if (
          key === 'className' &&
          value.object.type === 'Identifier' &&
          /^(?:props|properties)$/u.test(value.object.name)
        ) {
          forwarded.push(value);
          return;
        }
        if (value.object.type === 'Identifier' && key !== undefined) {
          const init = constants.get(value.object.name);
          if (init?.type === 'ObjectExpression') {
            const property = propertyValue(init, key);
            if (property !== undefined) {
              visit(property);
              return;
            }
          }
        }
        unresolved.push(value);
        return;
      }
      default: {
        unresolved.push(value);
      }
    }
  };
  visit(node);
  return { strings, unresolved, forwarded };
};

/**
 * The text of a string literal or template quasi.
 *
 * @param {any} node - A `Literal` or `TemplateElement`.
 * @returns {string} Its text.
 */
export const stringText = (node) => (node.type === 'TemplateElement' ? node.value.raw : String(node.value));

/**
 * The name of the nearest enclosing function, as written (`SidebarRowAction`, `Row`), or undefined at module scope.
 *
 * @param {any} node - Any node.
 * @returns {string | undefined} The function's name.
 */
export const enclosingFunctionName = (node) => {
  for (let current = node.parent; current; current = current.parent) {
    if (current.type === 'FunctionDeclaration' && current.id) {
      return current.id.name;
    }
    if (
      (current.type === 'ArrowFunctionExpression' || current.type === 'FunctionExpression') &&
      current.parent?.type === 'VariableDeclarator' &&
      current.parent.id.type === 'Identifier'
    ) {
      return current.parent.id.name;
    }
    if (
      (current.type === 'ArrowFunctionExpression' || current.type === 'FunctionExpression') &&
      current.parent?.type === 'CallExpression'
    ) {
      /* `memo(function Row() {})`, `forwardRef((props) => …)` assigned to a name. */
      if (current.type === 'FunctionExpression' && current.id) {
        return current.id.name;
      }
      const declarator = current.parent.parent;
      if (declarator?.type === 'VariableDeclarator' && declarator.id.type === 'Identifier') {
        return declarator.id.name;
      }
    }
  }
  return undefined;
};

/**
 * The icon names a file imports: every name from `lucide-react` or from a module whose last segment names an icon.
 *
 * @param {any} program - The `Program` node.
 * @returns {Set<string>} Local names.
 */
export const iconImportsOf = (program) => {
  const names = new Set();
  for (const statement of program.body) {
    if (statement.type !== 'ImportDeclaration') {
      continue;
    }
    const source = String(statement.source.value);
    const last = source.split('/').pop() ?? '';
    if (source === 'lucide-react' || /icon/iu.test(last)) {
      for (const specifier of statement.specifiers) {
        names.add(specifier.local.name);
      }
    }
  }
  return names;
};
