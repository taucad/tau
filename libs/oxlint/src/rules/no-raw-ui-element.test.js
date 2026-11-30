import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { Linter, RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { noRawTextFieldRule } from './no-raw-text-field.js';
import { noRawUiElementRule } from './no-raw-ui-element.js';
import { CATALOGUE, readCeilingManifest, resetRawUiManifestCaches } from '../utils/raw-ui-manifest.utils.js';

const ruleTester = new RuleTester({
  languageOptions: {
    parser: tseslint.parser,
    parserOptions: { ecmaFeatures: { jsx: true } },
  },
});

const violation = (element, component, module) => ({
  messageId: 'violation',
  data: { element, component, module },
});

/** A throwaway workspace project: `package.json`, a manifest and the files its lines name. */
const workspace = mkdtempSync(path.join(tmpdir(), 'no-raw-ui-element-'));
const project = (name, manifest, files) => {
  const root = path.join(workspace, name);
  mkdirSync(path.join(root, 'src'), { recursive: true });
  writeFileSync(path.join(root, 'package.json'), '{}');
  if (manifest !== undefined) {
    writeFileSync(path.join(root, 'raw-ui-element.ceiling.json'), manifest);
  }
  for (const file of files) {
    writeFileSync(path.join(root, file), '');
  }
  return root;
};

const REASON = 'a third-party library owns the element';
const held = project('held', JSON.stringify({ 'src/held.tsx': 2 }), ['src/held.tsx']);
const excepted = project(
  'excepted',
  JSON.stringify({
    'src/both.tsx': { elements: 1, textFields: 1, reason: REASON },
    'src/elements.tsx': { elements: 2, reason: REASON },
    'src/fields.tsx': { textFields: 1, reason: REASON },
  }),
  ['src/both.tsx', 'src/elements.tsx', 'src/fields.tsx'],
);
const stale = project('stale', JSON.stringify({ 'src/gone.tsx': 1 }), ['src/present.tsx']);
const none = project('none', undefined, ['src/free.tsx']);
const nested = path.join(workspace, 'nested');
mkdirSync(path.join(nested, 'inner', 'src'), { recursive: true });
writeFileSync(path.join(nested, 'raw-ui-element.ceiling.json'), JSON.stringify({ 'inner/src/a.tsx': 1 }));
writeFileSync(path.join(nested, 'inner', 'package.json'), '{}');

beforeEach(() => {
  resetRawUiManifestCaches();
});

afterAll(() => {
  rmSync(workspace, { recursive: true, force: true });
});

describe('no-raw-ui-element', () => {
  it('reports each raw element and names its shared component', () => {
    ruleTester.run('no-raw-ui-element', noRawUiElementRule, {
      valid: [
        { name: 'Button component', code: '<Button>Save</Button>' },
        {
          name: 'Label, Select and Table components',
          code: '<Table><TableRow><TableCell><Label /></TableCell></TableRow></Table>',
        },
        { name: 'other member expression', code: '<SelectPrimitive.Label />' },
        {
          name: 'namespaced member that is not motion',
          code: '<Foo.button />',
        },
        {
          name: 'option inside a select counts once, as the select',
          code: '<Select><option /></Select>',
        },
        { name: 'div and span', code: '<div><span /></div>' },
        { name: 'hidden input', code: "<input type='hidden' name='id' />" },
        {
          name: 'file input',
          code: "<input type='file' className='hidden' />",
        },
        { name: 'color input', code: "<input type='color' />" },
        {
          name: 'image input',
          code: "<input type='image' src='x.png' alt='Go' />",
        },
        {
          name: 'text input hidden by its attribute',
          code: '<input hidden />',
        },
        {
          name: 'text input is no-raw-text-field',
          code: "<input type='text' />",
        },
        { name: 'untyped input is no-raw-text-field', code: '<input />' },
        { name: 'textarea is no-raw-text-field', code: '<textarea />' },
      ],
      invalid: [
        {
          name: 'button',
          code: '<button />',
          errors: [violation('button', 'Button', 'button')],
        },
        {
          name: 'select',
          code: '<select />',
          errors: [violation('select', 'Select', 'select')],
        },
        {
          name: 'label',
          code: "<label htmlFor='a' />",
          errors: [violation('label', 'Label', 'label')],
        },
        {
          name: 'checkbox',
          code: "<input type='checkbox' />",
          errors: [violation("input type='checkbox'", 'Checkbox (or Switch)', 'checkbox')],
        },
        {
          name: 'radio',
          code: "<input type='radio' />",
          errors: [violation("input type='radio'", 'RadioGroup with RadioGroupItem', 'radio-group')],
        },
        {
          name: 'range',
          code: "<input type='range' />",
          errors: [violation("input type='range'", 'Slider', 'slider')],
        },
        {
          name: 'input button',
          code: "<input type='button' />",
          errors: [violation("input type='button'", 'Button', 'button')],
        },
        {
          name: 'submit',
          code: "<input type='submit' />",
          errors: [violation("input type='submit'", "Button type='submit'", 'button')],
        },
        {
          name: 'checkbox or radio',
          code: "<input type={multiple ? 'checkbox' : 'radio'} />",
          errors: [
            violation(
              "input type='checkbox' | 'radio'",
              'Checkbox (or Switch) or RadioGroup with RadioGroupItem',
              'checkbox',
            ),
          ],
        },
        {
          name: 'input whose type the rule cannot read',
          code: '<input type={kind} />',
          errors: [violation('input', 'the primitive for its type (Input, Checkbox, RadioGroup or Slider)', 'input')],
        },
        {
          name: 'hidden checkbox is still a checkbox',
          code: "<input hidden type='checkbox' />",
          errors: [violation("input type='checkbox'", 'Checkbox (or Switch)', 'checkbox')],
        },
        {
          name: 'every table part',
          code: '<table><caption /><thead><tr><th /></tr></thead><tbody><tr><td /></tr></tbody><tfoot /></table>',
          errors: [
            violation('table', 'Table', 'table'),
            violation('caption', 'TableCaption', 'table'),
            violation('thead', 'TableHeader', 'table'),
            violation('tr', 'TableRow', 'table'),
            violation('th', 'TableHead', 'table'),
            violation('tbody', 'TableBody', 'table'),
            violation('tr', 'TableRow', 'table'),
            violation('td', 'TableCell', 'table'),
            violation('tfoot', 'TableFooter', 'table'),
          ],
        },
        {
          name: 'motion.button renders a raw button',
          code: '<motion.button />',
          errors: [violation('motion.button', 'motion.create(Button)', 'button')],
        },
      ],
    });
  });

  it('links the generated catalogue from every report', () => {
    expect(noRawUiElementRule.meta.messages.violation).toContain(CATALOGUE);
    expect(noRawUiElementRule.meta.messages.overCeiling).toContain(CATALOGUE);
    expect(noRawUiElementRule.meta.messages.overException).toContain(CATALOGUE);
    expect(noRawUiElementRule.meta.messages.inlineDisable).toContain(CATALOGUE);
    expect(noRawUiElementRule.meta.messages.violation).toContain('ButtonBase');
    expect(noRawUiElementRule.meta.messages.violation).toContain('raw-ui-element.ceiling.json');
    expect(noRawUiElementRule.meta.messages.violation).not.toContain('disable comment');
    expect(CATALOGUE).toBe('docs/architecture/ui-components.md');
  });

  it('partitions <input> exactly with no-raw-text-field', () => {
    const inputs = [
      '<input />',
      "<input type='text' />",
      "<input type='search' />",
      "<input type='number' />",
      "<input type='email' />",
      "<input type='password' />",
      "<input type='checkbox' />",
      "<input type='radio' />",
      "<input type='range' />",
      "<input type='button' />",
      "<input type='submit' />",
      "<input type='reset' />",
      "<input type={multiple ? 'checkbox' : 'radio'} />",
      "<input type={multiple ? 'checkbox' : 'text'} />",
      '<input type={kind} />',
      "<input hidden type='checkbox' />",
      '<input hidden={false} />',
    ];
    const linter = new Linter({ configType: 'flat' });
    const owners = inputs.map((code) => {
      const messages = linter.verify(code, {
        languageOptions: {
          parser: tseslint.parser,
          parserOptions: { ecmaFeatures: { jsx: true } },
        },
        plugins: {
          t: { rules: { text: noRawTextFieldRule, ui: noRawUiElementRule } },
        },
        rules: { 't/text': 'error', 't/ui': 'error' },
      });
      return { code, owners: messages.map((message) => message.ruleId) };
    });
    expect(owners.filter(({ owners: ruleIds }) => ruleIds.length !== 1)).toEqual([]);
  });

  it('reports every disable comment naming the rule, and still counts the site', () => {
    ruleTester.run('no-raw-ui-element', noRawUiElementRule, {
      valid: [],
      invalid: [
        {
          name: 'a next-line disable with a reason',
          code: '// oxlint-disable-next-line tau-lint/no-raw-ui-element -- reason\n<button />',
          errors: [
            { messageId: 'inlineDisable', line: 1 },
            { ...violation('button', 'Button', 'button'), line: 2 },
          ],
        },
        {
          name: 'a same-line disable',
          code: '<button /> // oxlint-disable-line tau-lint/no-raw-ui-element -- reason',
          errors: [violation('button', 'Button', 'button'), { messageId: 'inlineDisable' }],
        },
        {
          name: 'a disable naming this rule among others',
          code: '<><Button />{/* oxlint-disable-next-line no-console, tau-lint/no-raw-ui-element -- reason */}</>',
          errors: [{ messageId: 'inlineDisable' }],
        },
        {
          name: 'a block disable',
          code: '/* oxlint-disable tau-lint/no-raw-ui-element -- whole file */\n<div />',
          errors: [{ messageId: 'inlineDisable' }],
        },
        {
          name: 'a disable comment for another rule is not reported',
          code: '// oxlint-disable-next-line tau-lint/no-raw-text-field -- other rule\n<button />',
          errors: [violation('button', 'Button', 'button')],
        },
      ],
    });
  });

  it('has no exception option', () => {
    expect(noRawUiElementRule.meta.schema).toEqual([]);
  });
});

describe('no-raw-ui-element ceiling', () => {
  it('holds sites at the ceiling, reports over it and asks to lower it under it', () => {
    const file = path.join(held, 'src', 'held.tsx');
    const manifest = path.relative(process.cwd(), path.join(held, 'raw-ui-element.ceiling.json'));
    ruleTester.run('no-raw-ui-element', noRawUiElementRule, {
      valid: [
        {
          name: 'at the ceiling',
          filename: file,
          code: '<><button /><label /></>',
        },
        {
          name: 'a file with no line and no site',
          filename: path.join(held, 'src', 'other.tsx'),
          code: '<Button />',
        },
      ],
      invalid: [
        {
          name: 'a site under a disable comment still counts toward the ceiling',
          filename: file,
          code: '<><button /><label />{/* oxlint-disable-next-line tau-lint/no-raw-ui-element -- reason */}\n<button /></>',
          errors: [
            { messageId: 'overCeiling', line: 1 },
            { messageId: 'overCeiling', line: 1 },
            { messageId: 'inlineDisable', line: 1 },
            { messageId: 'overCeiling', line: 2 },
          ],
        },
        {
          name: 'over the ceiling reports every site',
          filename: file,
          code: '<><button /><label /><select /></>',
          errors: [
            {
              messageId: 'overCeiling',
              data: {
                element: 'button',
                component: 'Button',
                module: 'button',
                count: '3',
                ceiling: '2',
                manifest,
              },
            },
            { messageId: 'overCeiling' },
            { messageId: 'overCeiling' },
          ],
        },
        {
          name: 'under the ceiling asks to lower the line',
          filename: file,
          code: '<button />',
          errors: [
            {
              messageId: 'lowerCeiling',
              data: { count: '1', ceiling: '2', manifest },
            },
          ],
        },
        {
          name: 'no line means a ceiling of 0',
          filename: path.join(held, 'src', 'other.tsx'),
          code: '<button />',
          errors: [violation('button', 'Button', 'button')],
        },
        {
          name: 'a file in a project with no manifest',
          filename: path.join(none, 'src', 'free.tsx'),
          code: '<label />',
          errors: [violation('label', 'Label', 'label')],
        },
      ],
    });
  });

  it('stops the manifest search at the project root', () => {
    ruleTester.run('no-raw-ui-element', noRawUiElementRule, {
      valid: [],
      invalid: [
        {
          name: 'a manifest above the project root does not hold its files',
          filename: path.join(nested, 'inner', 'src', 'a.tsx'),
          code: '<button />',
          errors: [violation('button', 'Button', 'button')],
        },
      ],
    });
  });

  it('reports a stale line once, on the first file linted under the manifest', () => {
    ruleTester.run('no-raw-ui-element', noRawUiElementRule, {
      valid: [],
      invalid: [
        {
          name: 'stale line',
          filename: path.join(stale, 'src', 'present.tsx'),
          code: '<Button />',
          errors: [{ messageId: 'manifestProblem' }],
        },
      ],
    });
  });

  it('validates the manifest shape', () => {
    const directory = held;
    expect(readCeilingManifest('{"src/held.tsx": 2}', directory).problems).toEqual([]);
    expect(readCeilingManifest('{"src/held.tsx": 0}', directory).problems).toEqual([
      'src/held.tsx: a ceiling must be a positive integer (delete the line when it reaches 0), or a technical exception object',
    ]);
    expect(readCeilingManifest('{"src/held.tsx": -1}', directory).problems).toHaveLength(1);
    expect(readCeilingManifest('{"src/held.tsx": 1.5}', directory).problems).toHaveLength(1);
    expect(readCeilingManifest('{"src/held.tsx": "2"}', directory).problems).toHaveLength(1);
    expect(readCeilingManifest('{"src/held.tsx": null}', directory).problems).toHaveLength(1);
    expect(readCeilingManifest('{"src/held.tsx": [1]}', directory).problems).toHaveLength(1);
    expect(readCeilingManifest('{"src/missing.tsx": 1}', directory).problems).toEqual([
      'src/missing.tsx: a line whose file does not exist; delete it, or carry it to the moved path',
    ]);
    expect(readCeilingManifest('{"../held/src/held.tsx": 1}', directory).problems).toEqual([
      '../held/src/held.tsx: a path must be relative to the manifest and inside its directory',
    ]);
    expect(readCeilingManifest('{"src/held.tsx": 1, "src/held.tsx": 2}', directory).problems).toContain(
      'src/held.tsx: listed more than once',
    );
    writeFileSync(path.join(held, 'src', 'a.tsx'), '');
    expect(readCeilingManifest('{"src/held.tsx": 1, "src/a.tsx": 1}', directory).problems).toEqual([
      'src/a.tsx: lines must be sorted by path',
    ]);
    expect(readCeilingManifest('[]', directory).problems).toEqual([
      'must be an object of path to ceiling or technical exception',
    ]);
    expect(readCeilingManifest('{', directory).problems[0]).toMatch(/^not valid JSON/u);
  });

  it('validates technical exception entries', () => {
    const directory = held;
    const entry = (value) => JSON.stringify({ 'src/held.tsx': value });
    expect(readCeilingManifest(entry({ elements: 1, reason: REASON }), directory).problems).toEqual([]);
    expect(readCeilingManifest(entry({ textFields: 2, reason: REASON }), directory).problems).toEqual([]);
    expect(readCeilingManifest(entry({ elements: 1, textFields: 1, reason: REASON }), directory).problems).toEqual([]);
    expect(readCeilingManifest(entry({ elements: 1 }), directory).problems).toEqual([
      'src/held.tsx: a technical exception needs a reason of at least 20 characters naming the technical constraint',
    ]);
    expect(readCeilingManifest(entry({ elements: 1, reason: 'looks' }), directory).problems).toHaveLength(1);
    expect(
      readCeilingManifest(entry({ elements: 1, reason: '                         ' }), directory).problems,
    ).toHaveLength(1);
    expect(readCeilingManifest(entry({ reason: REASON }), directory).problems).toEqual([
      'src/held.tsx: a technical exception needs an elements or textFields count',
    ]);
    expect(readCeilingManifest(entry({ elements: 0, reason: REASON }), directory).problems).toEqual([
      'src/held.tsx: elements must be a positive integer; drop it when it reaches 0',
    ]);
    expect(readCeilingManifest(entry({ textFields: 1.5, reason: REASON }), directory).problems).toHaveLength(1);
    expect(readCeilingManifest(entry({ textFields: '1', reason: REASON }), directory).problems).toHaveLength(1);
    expect(readCeilingManifest(entry({ elements: 1, ceiling: 2, reason: REASON }), directory).problems).toEqual([
      'src/held.tsx: unknown key `ceiling`; a technical exception holds only elements, textFields and reason',
    ]);
    // Keys inside an entry are not top-level duplicates, and object entries keep the sort and stale checks.
    writeFileSync(path.join(held, 'src', 'b.tsx'), '');
    expect(
      readCeilingManifest(
        JSON.stringify({
          'src/b.tsx': { elements: 1, reason: REASON },
          'src/held.tsx': { elements: 1, reason: REASON },
        }),
        directory,
      ).problems,
    ).toEqual([]);
    expect(
      readCeilingManifest(
        JSON.stringify({
          'src/held.tsx': { elements: 1, reason: REASON },
          'src/b.tsx': { elements: 1, reason: REASON },
        }),
        directory,
      ).problems,
    ).toEqual(['src/b.tsx: lines must be sorted by path']);
    expect(
      readCeilingManifest(JSON.stringify({ 'src/gone.tsx': { textFields: 1, reason: REASON } }), directory).problems,
    ).toEqual(['src/gone.tsx: a line whose file does not exist; delete it, or carry it to the moved path']);
    expect(
      readCeilingManifest('{"src/held.tsx": {"elements": 1, "reason": "' + REASON + '"}, "src/held.tsx": 1}', directory)
        .problems,
    ).toContain('src/held.tsx: listed more than once');
  });

  it('holds a technical exception at exactly its elements count', () => {
    const manifest = path.relative(process.cwd(), path.join(excepted, 'raw-ui-element.ceiling.json'));
    const elements = path.join(excepted, 'src', 'elements.tsx');
    ruleTester.run('no-raw-ui-element', noRawUiElementRule, {
      valid: [
        { name: 'exact', filename: elements, code: '<><button /><label /></>' },
        {
          name: 'text fields belong to the other rule',
          filename: path.join(excepted, 'src', 'both.tsx'),
          code: '<><button /><textarea /></>',
        },
      ],
      invalid: [
        {
          name: 'over the exception reports every site',
          filename: elements,
          code: '<><button /><label /><select /></>',
          errors: [
            {
              messageId: 'overException',
              data: { element: 'button', component: 'Button', module: 'button', count: '3', allowed: '2', manifest },
            },
            { messageId: 'overException' },
            { messageId: 'overException' },
          ],
        },
        {
          name: 'under the exception asks to lower it',
          filename: elements,
          code: '<button />',
          errors: [{ messageId: 'lowerException', data: { count: '1', allowed: '2', manifest } }],
        },
        {
          name: 'an entry with no elements count allows none',
          filename: path.join(excepted, 'src', 'fields.tsx'),
          code: '<button />',
          errors: [violation('button', 'Button', 'button')],
        },
        {
          name: 'an exception does not admit a disable comment',
          filename: elements,
          code: '<><button />{/* oxlint-disable-next-line tau-lint/no-raw-ui-element -- reason */}\n<label /></>',
          errors: [{ messageId: 'inlineDisable' }],
        },
      ],
    });
  });
});
