/**
 * @typedef {import('eslint').Rule.RuleModule} RuleModule
 */

import { classTokens, splitVariants } from '../utils/class-names.utils.js';
import { disableCommentsFor } from '../utils/raw-ui-manifest.utils.js';
import { reportAgainstCeiling } from '../utils/button-ceiling.utils.js';
import { BUTTON, constantsOf, iconImportsOf, resolveClasses, stringText } from '../utils/button-targets.utils.js';

/*
 * A Button sizes its icon: the size table gives each size a default glyph and `glyph` (`xs` 12, `sm` 14, `md` 16,
 * `lg` 20) is the optical exception. An icon inside a Button (or a wrapper named in `components`) that sizes itself
 * with `size-*`, `h-*` or `w-*`, under any variant, is reported. An icon is a name imported from `lucide-react` or
 * from a module whose last segment names an icon, any name ending in `Icon`, and `Loader`. `strokeWidth` stays an
 * optical choice on the icon. The only exception is the project's `button-override.ceiling.json` (`glyphs`).
 */

const RULE_ID = 'tau-lint/no-button-glyph-size';

const GLYPH_SIZE = /^(?:size|h|w|min-h|min-w|max-h|max-w)-/u;

/** @type {RuleModule} */
export const noButtonGlyphSizeRule = {
  meta: {
    type: 'problem',
    docs: {
      description: "Disallow sizing an icon inside a Button; set the Button's `glyph`.",
    },
    messages: {
      violation:
        "`{{found}}` sizes an icon inside a Button. Set `glyph` on the Button (`xs` 12px, `sm` 14px, `md` 16px, `lg` 20px), or leave the size's default (Page Composition Policy, Rule 9).",
      lowerCeiling:
        'This file holds {{count}} sized icon(s) in Buttons, below its ceiling of {{ceiling}} in {{manifest}}. Lower `{{key}}` to {{count}} (drop it at 0) so the ceiling only goes down.',
      manifestProblem: '{{manifest}}: {{problem}}.',
      inlineDisable:
        "A disable comment cannot except `no-button-glyph-size`. Set the Button's `glyph`, or record the icon in the project's button-override.ceiling.json.",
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
    let icons = new Set();
    let constants = new Map();

    const isIcon = (name) => {
      if (icons.has(name)) {
        return true;
      }
      return name === 'Loader' || name.endsWith('Icon');
    };

    /** Reports each sizing class on an icon element's `className`. */
    const checkIcon = (opening) => {
      const className = opening.attributes.find(
        (attribute) => attribute.type === 'JSXAttribute' && attribute.name.name === 'className',
      );
      if (!className) {
        return;
      }
      for (const literal of resolveClasses(className.value, constants).strings) {
        for (const { value } of classTokens(stringText(literal))) {
          if (GLYPH_SIZE.test(splitVariants(value).utility)) {
            sites.push({ node: literal, messageId: 'violation', data: { found: value } });
          }
        }
      }
    };

    /** Walks a Button's children for icons, stopping at a nested Button (checked on its own). */
    const visit = (node) => {
      switch (node?.type) {
        case 'JSXElement': {
          const { name } = node.openingElement;
          const tag = name.type === 'JSXIdentifier' ? name.name : '';
          if (targets.has(tag)) {
            return;
          }
          if (isIcon(tag)) {
            checkIcon(node.openingElement);
          }
          for (const item of node.children) {
            visit(item);
          }
          return;
        }
        case 'JSXFragment': {
          for (const item of node.children) {
            visit(item);
          }
          return;
        }
        case 'JSXExpressionContainer': {
          visit(node.expression);
          return;
        }
        case 'ConditionalExpression': {
          visit(node.consequent);
          visit(node.alternate);
          return;
        }
        case 'LogicalExpression': {
          visit(node.right);
          return;
        }
        case 'ArrayExpression': {
          for (const item of node.elements) {
            visit(item);
          }
          break;
        }
        default:
      }
    };

    return {
      Program(program) {
        icons = iconImportsOf(program);
        constants = constantsOf(program);
      },
      JSXElement(node) {
        const { name } = node.openingElement;
        if (name.type === 'JSXIdentifier' && targets.has(name.name)) {
          for (const item of node.children) {
            visit(item);
          }
        }
      },
      'Program:exit'(program) {
        reportAgainstCeiling({
          context,
          program,
          sites,
          count: 'glyphs',
          ruleId: RULE_ID,
          disableComments: disableCommentsFor,
        });
      },
    };
  },
};
