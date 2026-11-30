/**
 * @typedef {import('eslint').Rule.RuleModule} RuleModule
 */

import { takesText } from './require-coarse-pointer-field-text.js';
import { CATALOGUE, disableCommentsFor, manifestFor } from '../utils/raw-ui-manifest.utils.js';

/*
 * A control, label or table in product code is a shared `@taucad/ui` component, which owns its focus outline,
 * touch target, tokens and accessible wiring. CI always mandates it. A raw element is the primitive itself (the
 * `@taucad/ui` and ui-kit component directories, exempt in `.oxlintrc.json`), a legacy site held by the file's
 * ceiling, or a technical exception recorded with its reason in the project's manifest. There is no in-place
 * exception: a disable comment naming this rule is reported, and the site it covers still counts.
 *
 * `<input>` is split with `no-raw-text-field` by `takesText`: a text-taking input belongs to that rule and every
 * other input to this one, so no input is counted twice. A non-text input whose kind has no shared component
 * (`hidden`, `file`, `color`, `image`, or a text type hidden by the `hidden` attribute) is not reported.
 *
 * The nearest `raw-ui-element.ceiling.json` (`../utils/raw-ui-manifest.utils.js`) maps a file to a legacy ceiling
 * (an integer that may only go down: over it reports every site, under it asks to lower the line) or to a technical
 * exception whose `elements` count must match exactly. A malformed or stale manifest is reported on the first file
 * linted under it.
 */

const RULE_ID = 'tau-lint/no-raw-ui-element';

/** Element name to the shared component that replaces it and its `@taucad/ui` module. */
const ELEMENTS = new Map([
  ['button', { component: 'Button', module: 'button' }],
  ['select', { component: 'Select', module: 'select' }],
  ['label', { component: 'Label', module: 'label' }],
  ['table', { component: 'Table', module: 'table' }],
  ['thead', { component: 'TableHeader', module: 'table' }],
  ['tbody', { component: 'TableBody', module: 'table' }],
  ['tfoot', { component: 'TableFooter', module: 'table' }],
  ['tr', { component: 'TableRow', module: 'table' }],
  ['th', { component: 'TableHead', module: 'table' }],
  ['td', { component: 'TableCell', module: 'table' }],
  ['caption', { component: 'TableCaption', module: 'table' }],
]);

/** Non-text input type to the shared component that replaces it. */
const INPUT_TYPES = new Map([
  ['checkbox', { component: 'Checkbox (or Switch)', module: 'checkbox' }],
  ['radio', { component: 'RadioGroup with RadioGroupItem', module: 'radio-group' }],
  ['range', { component: 'Slider', module: 'slider' }],
  ['button', { component: 'Button', module: 'button' }],
  ['submit', { component: "Button type='submit'", module: 'button' }],
  ['reset', { component: "Button type='reset'", module: 'button' }],
]);

/** Non-text input types with no shared component; a raw one is the expected markup. */
const UNMAPPED_INPUT_TYPES = new Set(['hidden', 'file', 'color', 'image']);

/** The animation factory whose `motion.<element>` renders the raw element. */
const MOTION_OBJECTS = new Set(['motion']);

const attribute = (node, name) =>
  node.attributes.find(
    (item) => item.type === 'JSXAttribute' && item.name.type === 'JSXIdentifier' && item.name.name === name,
  );

/** The static string values of `type`, or undefined when the rule cannot read them. */
const inputTypes = (node) => {
  const type = attribute(node, 'type');
  if (type === undefined) {
    return ['text'];
  }
  const value = type.value?.type === 'JSXExpressionContainer' ? type.value.expression : type.value;
  const strings = [];
  const visit = (expression) => {
    if (expression?.type === 'Literal' && typeof expression.value === 'string') {
      strings.push(expression.value);
      return true;
    }
    if (expression?.type === 'ConditionalExpression') {
      return visit(expression.consequent) && visit(expression.alternate);
    }
    return false;
  };
  return visit(value) ? strings : undefined;
};

/**
 * The replacement for a non-text `<input>`, or undefined when it has no shared component.
 * @returns {{ element: string, component: string, module: string } | undefined}
 */
const inputReplacement = (node) => {
  const types = inputTypes(node);
  if (types === undefined) {
    return {
      element: 'input',
      component: 'the primitive for its type (Input, Checkbox, RadioGroup or Slider)',
      module: 'input',
    };
  }
  const mapped = types.flatMap((type) => {
    const entry = INPUT_TYPES.get(type);
    return entry === undefined ? [] : [{ type, ...entry }];
  });
  if (mapped.length === 0) {
    // Only unmapped kinds, or a text type hidden by the `hidden` attribute (left to `no-raw-text-field`).
    return undefined;
  }
  const [first] = mapped;
  return {
    element: `input type='${mapped.map(({ type }) => type).join("' | '")}'`,
    component: [...new Set(mapped.map(({ component }) => component))].join(' or '),
    module: first.module,
  };
};

/**
 * The replacement for a JSX opening element, or undefined when it is not a raw UI element this rule owns.
 * @returns {{ element: string, component: string, module: string } | undefined}
 */
export const rawUiElement = (node) => {
  const { name } = node;
  if (name.type === 'JSXMemberExpression') {
    if (name.object.type !== 'JSXIdentifier' || !MOTION_OBJECTS.has(name.object.name)) {
      return undefined;
    }
    const element = name.property.name;
    const entry = element === 'input' ? undefined : ELEMENTS.get(element);
    return entry === undefined
      ? undefined
      : {
          element: `${name.object.name}.${element}`,
          component: `${name.object.name}.create(${entry.component})`,
          module: entry.module,
        };
  }
  if (name.type !== 'JSXIdentifier') {
    return undefined;
  }
  if (name.name === 'input') {
    return takesText(node) ? undefined : inputReplacement(node);
  }
  const entry = ELEMENTS.get(name.name);
  return entry === undefined ? undefined : { element: name.name, ...entry };
};

const where = ' Catalogue: ' + CATALOGUE + '.';
const surface =
  ' A `<button>` that is a whole surface with its own content is `ButtonBase` from `@taucad/ui/components/button-base`.';
const technical =
  " A technical exception (never looks, spacing, size or deadline) is a reasoned entry in the project's raw-ui-element.ceiling.json.";

/** @type {RuleModule} */
export const noRawUiElementRule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow raw <button>, non-text <input>, <select>, <label> and table elements where a shared @taucad/ui component exists.',
    },
    messages: {
      violation:
        'A raw `<{{element}}>` skips the shared component. Use `{{component}}` from `@taucad/ui/components/{{module}}`.' +
        surface +
        technical +
        where,
      overCeiling:
        'A raw `<{{element}}>` skips the shared component. Use `{{component}}` from `@taucad/ui/components/{{module}}`. This file holds {{count}} raw UI element(s), over its ceiling of {{ceiling}} in {{manifest}}.' +
        surface +
        where,
      lowerCeiling:
        'This file holds {{count}} raw UI element(s), below its ceiling of {{ceiling}} in {{manifest}}. Lower the line to {{count}} (delete it at 0) so the ceiling only goes down.',
      overException:
        'A raw `<{{element}}>` skips the shared component. Use `{{component}}` from `@taucad/ui/components/{{module}}`. This file holds {{count}} raw UI element(s), over the {{allowed}} its technical exception in {{manifest}} records.' +
        surface +
        where,
      lowerException:
        'This file holds {{count}} raw UI element(s), below the {{allowed}} its technical exception in {{manifest}} records. Set `elements` to {{count}} (drop it, or the entry, at 0).',
      manifestProblem: '{{manifest}}: {{problem}}.',
      inlineDisable:
        "A disable comment cannot except `no-raw-ui-element`: CI always mandates the shared component. Use it, add a variant to it, or record a technical exception with its reason in the project's raw-ui-element.ceiling.json." +
        where,
    },
    schema: [],
  },
  create(context) {
    /** @type {{ node: import('estree').Node, data: Record<string, string> }[]} */
    const sites = [];
    return {
      JSXOpeningElement(node) {
        const replacement = rawUiElement(node);
        if (replacement !== undefined) {
          sites.push({ node, data: replacement });
        }
      },
      'Program:exit'(program) {
        for (const comment of disableCommentsFor(context.sourceCode.getAllComments(), RULE_ID)) {
          context.report({ loc: comment.loc, messageId: 'inlineDisable' });
        }
        const manifest = manifestFor(context.physicalFilename ?? context.filename);
        if (manifest === undefined) {
          for (const { node, data } of sites) {
            context.report({ node, messageId: 'violation', data });
          }
          return;
        }
        for (const problem of manifest.takeProblems()) {
          context.report({ node: program, messageId: 'manifestProblem', data: { manifest: manifest.name, problem } });
        }
        const { entry } = manifest;
        const count = sites.length;
        if (typeof entry === 'object' && entry !== null) {
          const allowed = Number.isInteger(entry.elements) ? entry.elements : 0;
          const shared = { count: String(count), allowed: String(allowed), manifest: manifest.name };
          if (count > allowed) {
            for (const { node, data } of sites) {
              context.report({
                node,
                messageId: allowed === 0 ? 'violation' : 'overException',
                data: { ...data, ...shared },
              });
            }
          } else if (count < allowed) {
            context.report({ loc: { line: 1, column: 0 }, messageId: 'lowerException', data: shared });
          }
          return;
        }
        const ceiling = typeof entry === 'number' ? entry : 0;
        const shared = { count: String(count), ceiling: String(ceiling), manifest: manifest.name };
        if (count > ceiling) {
          for (const { node, data } of sites) {
            context.report({
              node,
              messageId: ceiling === 0 ? 'violation' : 'overCeiling',
              data: { ...data, ...shared },
            });
          }
        } else if (count < ceiling) {
          context.report({ loc: { line: 1, column: 0 }, messageId: 'lowerCeiling', data: shared });
        }
      },
    };
  },
};
