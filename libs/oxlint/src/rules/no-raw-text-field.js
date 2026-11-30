/**
 * @typedef {import('eslint').Rule.RuleModule} RuleModule
 */

import { takesText } from './require-coarse-pointer-field-text.js';
import { CATALOGUE, disableCommentsFor, manifestFor } from '../utils/raw-ui-manifest.utils.js';

/*
 * A typed field is the `Input` or `Textarea` primitive, which owns its touch screen text size, focus outline and
 * tokens (UI Policy, "Editable text on a touch screen"). CI always mandates it. A raw `<textarea>` or text-taking
 * `<input>` is the primitive itself (the `@taucad/ui` and ui-kit component directories, exempt in `.oxlintrc.json`) or
 * a technical exception whose `textFields` count in the project's `raw-ui-element.ceiling.json` matches the file
 * exactly. There is no in-place exception: a disable comment naming this rule is reported. Text fields have no legacy
 * ceiling, so an integer line (a `no-raw-ui-element` ceiling) allows none. The manifest's shape problems are
 * reported by `no-raw-ui-element`, which runs over the same files.
 */

const RULE_ID = 'tau-lint/no-raw-text-field';

const use = 'Use `Input` or `Textarea` from `@taucad/ui`, or add a variant to it.';
const where = ' Catalogue: ' + CATALOGUE + '.';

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
        'A raw `<{{element}}>` skips the field primitive and its 16px touch size. ' +
        use +
        ' A technical exception (never looks, spacing, size or deadline) is a reasoned `textFields` entry in the project\'s raw-ui-element.ceiling.json (UI Policy, "Editable text on a touch screen").' +
        where,
      overException:
        'A raw `<{{element}}>` skips the field primitive and its 16px touch size. ' +
        use +
        ' This file holds {{count}} raw text field(s), over the {{allowed}} its technical exception in {{manifest}} records.' +
        where,
      lowerException:
        'This file holds {{count}} raw text field(s), below the {{allowed}} its technical exception in {{manifest}} records. Set `textFields` to {{count}} (drop it, or the entry, at 0).',
      inlineDisable:
        "A disable comment cannot except `no-raw-text-field`: CI always mandates the field primitive. Use it, add a variant to it, or record a technical exception with its reason as a `textFields` entry in the project's raw-ui-element.ceiling.json." +
        where,
    },
    schema: [],
  },
  create(context) {
    /** @type {{ node: import('estree').Node, element: string }[]} */
    const sites = [];
    return {
      JSXOpeningElement(node) {
        if (node.name.type !== 'JSXIdentifier') {
          return;
        }
        const element = node.name.name;
        if (element === 'textarea' || (element === 'input' && takesText(node))) {
          sites.push({ node, element });
        }
      },
      'Program:exit'() {
        for (const comment of disableCommentsFor(context.sourceCode.getAllComments(), RULE_ID)) {
          context.report({ loc: comment.loc, messageId: 'inlineDisable' });
        }
        const manifest = manifestFor(context.physicalFilename ?? context.filename);
        const entry = manifest?.entry;
        const allowed =
          typeof entry === 'object' && entry !== null && Number.isInteger(entry.textFields) ? entry.textFields : 0;
        const count = sites.length;
        if (count > allowed) {
          for (const { node, element } of sites) {
            context.report({
              node,
              messageId: allowed === 0 ? 'violation' : 'overException',
              data: { element, count: String(count), allowed: String(allowed), manifest: manifest?.name ?? '' },
            });
          }
        } else if (count < allowed && manifest !== undefined) {
          context.report({
            loc: { line: 1, column: 0 },
            messageId: 'lowerException',
            data: { count: String(count), allowed: String(allowed), manifest: manifest.name },
          });
        }
      },
    };
  },
};
