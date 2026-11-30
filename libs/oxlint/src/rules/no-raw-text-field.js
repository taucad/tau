/**
 * @typedef {import('eslint').Rule.RuleModule} RuleModule
 */

import { takesText } from './require-coarse-pointer-field-text.js';

/*
 * A typed field is the `Input` or `Textarea` primitive, which owns its touch screen text size, focus outline and
 * tokens. A raw `<textarea>` or text-taking `<input>` is the primitive itself, or a deliberate exception that names its
 * reason in a disable comment (UI Policy, "Editable text on a touch screen").
 */

/** @type {RuleModule} */
export const noRawTextFieldRule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow raw text-taking <input> and <textarea> elements outside the Input and Textarea primitives.',
    },
    messages: {
      violation:
        'A raw `<{{element}}>` skips the field primitive and its 16px touch size. Use `Input` or `Textarea` from `@taucad/ui`, or name the exception in a disable comment (UI Policy, "Editable text on a touch screen").',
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
        if (element === 'textarea' || (element === 'input' && takesText(node))) {
          context.report({ node, messageId: 'violation', data: { element } });
        }
      },
    };
  },
};
