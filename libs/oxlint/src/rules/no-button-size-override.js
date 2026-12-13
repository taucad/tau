/**
 * @typedef {import('eslint').Rule.RuleModule} RuleModule
 */

import { classTokens, splitVariants } from '../utils/class-names.utils.js';
import { disableCommentsFor } from '../utils/raw-ui-manifest.utils.js';
import { reportAgainstCeiling } from '../utils/button-ceiling.utils.js';
import {
  BUTTON,
  constantsOf,
  enclosingFunctionName,
  propertyValue,
  resolveClasses,
  stringText,
} from '../utils/button-targets.utils.js';

/*
 * A Button's geometry is its `size` (one row of the size table: height, padding, text size, glyph and radius), its
 * `glyph`, `shape`, `controlSize` and `grow`. `className` is for layout and state. This rule reads every route a class
 * reaches a Button by in one file: `<Button className>` and the wrappers named in `components`; a JSX spread of a
 * same-file props object; `buttonVariants({ className })` and `cn(buttonVariants(…), …)`; `cn(nestedActionClass, …)`;
 * and a props object with a `className` beside a `size` or `variant` in a file that imports the Button. Identifiers
 * are followed to their same-file constant. A value the file cannot read (an imported constant, an unknown call, a
 * spread of an imported object) is reported as unresolved, except the component's own `className` parameter and
 * rest props; a component that forwards its `className` to a Button must be listed in `components`, so its call
 * sites are checked.
 *
 * Utilities are judged under any variant stack (`md:`, `max-md:`, `pointer-coarse:`, `[&_svg]:`). The only exception
 * is a reasoned entry, or a seeded ceiling that may only go down, in the project's `button-override.ceiling.json`
 * (`../utils/button-ceiling.utils.js`); a disable comment naming this rule is reported and excepts nothing.
 */

const RULE_ID = 'tau-lint/no-button-size-override';

/**
 * What the size table owns: height, size, numeric width, padding, text size, line height, radius and shape, and the
 * Button's own custom properties. Filling the row (`h-full`) and layout widths stay legal.
 */
const GEOMETRY =
  /^-?(?:(?:h|min-h|max-h|size|p|px|py|pl|pr|ps|pe|pt|pb|leading)-|w-(?!full$|auto$|fit$|min$|max$)|text-(?:2xs|xs|sm|base|lg|[2-9]?xl|\[(?:length:)?[\d.]|\(length:)|rounded(?:-|$)|shape-round$|corner-|\[--button-)/u;

/** Legal geometry words that `GEOMETRY` would otherwise match. */
const ALLOWED = new Set(['h-full']);

/** The sizes and variants that mark a props object as a Button's. */
const PROPS_KEYS = ['size', 'variant'];

/** Whether a module path is the Button's. */
const isButtonModule = (source) => /(?:^|\/)button(?:\.js|\.tsx?)?$/u.test(source);

/** The names of every binding in a function's parameters. */
const parameterNames = (functionNode) => {
  const names = new Set();
  const visit = (pattern) => {
    switch (pattern?.type) {
      case 'Identifier': {
        names.add(pattern.name);
        break;
      }
      case 'ObjectPattern': {
        for (const property of pattern.properties) {
          visit(property.type === 'RestElement' ? property.argument : property.value);
        }
        break;
      }
      case 'ArrayPattern': {
        for (const element of pattern.elements) {
          visit(element);
        }
        break;
      }
      case 'RestElement': {
        visit(pattern.argument);
        break;
      }
      case 'AssignmentPattern': {
        visit(pattern.left);
        break;
      }
      case 'TSParameterProperty': {
        visit(pattern.parameter);
        break;
      }
      default:
    }
  };
  for (const parameter of functionNode?.params ?? []) {
    visit(parameter);
  }
  return names;
};

/** The nearest enclosing function node. */
const enclosingFunction = (node) => {
  for (let current = node.parent; current; current = current.parent) {
    if (/Function/u.test(current.type)) {
      return current;
    }
  }
  return undefined;
};

/** @type {RuleModule} */
export const noButtonSizeOverrideRule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        "Disallow geometry (height, size, width, padding, text size, radius) reaching a Button's className by any route.",
    },
    messages: {
      violation:
        "`{{found}}` overrides the Button's `size`, which owns its height, padding, text size, glyph and radius. Pick the `size` that fits, or `glyph`, `shape`, `controlSize` or `grow` (Page Composition Policy, Rule 9). A kept override is a reasoned entry in the project's button-override.ceiling.json.",
      unresolved:
        "This class value reaches a Button but cannot be read in this file. Write the classes here, or make the shared look a component that fixes the Button's props (Page Composition Policy, Rule 9).",
      unlistedWrapper:
        "`{{component}}` forwards its `className` to a Button. List it in the rule's `components` option so its call sites are checked.",
      lowerCeiling:
        'This file holds {{count}} Button override(s), below its ceiling of {{ceiling}} in {{manifest}}. Lower `{{key}}` to {{count}} (drop it at 0) so the ceiling only goes down.',
      manifestProblem: '{{manifest}}: {{problem}}.',
      inlineDisable:
        "A disable comment cannot except `no-button-size-override`. Use the size table, or record the override in the project's button-override.ceiling.json.",
    },
    schema: [
      {
        type: 'object',
        properties: { components: { type: 'array', items: { type: 'string' } } },
        additionalProperties: false,
      },
    ],
  },
  create(context) {
    const targets = new Set([BUTTON, ...(context.options[0]?.components ?? [])]);
    /** @type {Array<{ node: any, messageId: string, data: Record<string, string> }>} */
    const sites = [];
    const seen = new Set();
    /** @type {Map<string, any>} */
    let constants = new Map();
    let importsButton = false;

    const add = (node, messageId, data) => {
      const key = `${String(node.range?.[0] ?? node.start)}:${messageId}:${data.found ?? data.component ?? ''}`;
      if (!seen.has(key)) {
        seen.add(key);
        sites.push({ node, messageId, data });
      }
    };

    /**
     * Checks one class value that reaches a Button.
     *
     * @param {any} value - The value node.
     * @param {any} at - The node the value belongs to, for its enclosing component.
     */
    const check = (value, at) => {
      const { strings, unresolved, forwarded } = resolveClasses(value, constants);
      for (const literal of strings) {
        for (const { value: token } of classTokens(stringText(literal))) {
          const { utility } = splitVariants(token);
          if (GEOMETRY.test(utility) && !ALLOWED.has(utility)) {
            add(literal, 'violation', { found: token });
          }
        }
      }
      const parameters = parameterNames(enclosingFunction(at));
      for (const node of unresolved) {
        /* A parameter of the component (rest props, a props object) is the component's own input. */
        if (node.type === 'Identifier' && parameters.has(node.name)) {
          continue;
        }
        add(node, 'unresolved', {});
      }
      if (forwarded.length > 0) {
        const component = enclosingFunctionName(at);
        if (component !== undefined && /^[A-Z]/u.test(component) && !targets.has(component)) {
          add(forwarded[0], 'unlistedWrapper', { component });
        }
      }
    };

    /** Whether a call is `buttonVariants(…)`. */
    const isButtonVariants = (node) =>
      node?.type === 'CallExpression' && node.callee.type === 'Identifier' && node.callee.name === 'buttonVariants';

    return {
      Program(program) {
        constants = constantsOf(program);
        importsButton = program.body.some(
          (statement) =>
            statement.type === 'ImportDeclaration' &&
            isButtonModule(String(statement.source.value)) &&
            statement.specifiers.some((specifier) => ['Button', 'buttonVariants'].includes(specifier.local.name)),
        );
      },
      JSXOpeningElement(node) {
        if (node.name.type !== 'JSXIdentifier' || !targets.has(node.name.name)) {
          return;
        }
        for (const attribute of node.attributes) {
          if (attribute.type === 'JSXAttribute' && attribute.name.name === 'className') {
            check(attribute.value, node);
          } else if (attribute.type === 'JSXSpreadAttribute') {
            check(attribute.argument, node);
          }
        }
      },
      CallExpression(node) {
        if (node.callee.type !== 'Identifier') {
          return;
        }
        if (isButtonVariants(node)) {
          const [options] = node.arguments;
          if (options?.type === 'ObjectExpression') {
            check(propertyValue(options, 'className'), node);
          }
          return;
        }
        if (['cn', 'clsx', 'cx'].includes(node.callee.name)) {
          const anchor = node.arguments.find(
            (argument) =>
              isButtonVariants(argument) || (argument.type === 'Identifier' && argument.name === 'nestedActionClass'),
          );
          if (anchor !== undefined) {
            for (const argument of node.arguments) {
              if (argument !== anchor && !isButtonVariants(argument)) {
                check(argument, node);
              }
            }
          }
        }
      },
      ObjectExpression(node) {
        if (
          !importsButton ||
          node.parent?.type === 'CallExpression' ||
          node.parent?.type === 'JSXExpressionContainer'
        ) {
          return;
        }
        const className = propertyValue(node, 'className');
        if (className === undefined || !PROPS_KEYS.some((key) => propertyValue(node, key) !== undefined)) {
          return;
        }
        check(className, node);
      },
      'Program:exit'(program) {
        reportAgainstCeiling({
          context,
          program,
          sites,
          count: 'overrides',
          ruleId: RULE_ID,
          disableComments: disableCommentsFor,
        });
      },
    };
  },
};
