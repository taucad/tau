import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { noRawTextFieldRule } from './no-raw-text-field.js';
import { CATALOGUE, resetRawUiManifestCaches } from '../utils/raw-ui-manifest.utils.js';

const ruleTester = new RuleTester({
  languageOptions: {
    parser: tseslint.parser,
    parserOptions: { ecmaFeatures: { jsx: true } },
  },
});

const violation = (element) => ({ messageId: 'violation', data: { element } });

const REASON = 'served before any bundle loads, so no component can render it';

/** A throwaway workspace project whose manifest holds one exception, one element-only entry and one ceiling. */
const workspace = mkdtempSync(path.join(tmpdir(), 'no-raw-text-field-'));
const root = path.join(workspace, 'project');
mkdirSync(path.join(root, 'src'), { recursive: true });
writeFileSync(path.join(root, 'package.json'), '{}');
writeFileSync(
  path.join(root, 'raw-ui-element.ceiling.json'),
  JSON.stringify({
    'src/ceiling.tsx': 2,
    'src/elements.tsx': { elements: 1, reason: REASON },
    'src/fields.tsx': { textFields: 2, reason: REASON },
  }),
);
for (const file of ['ceiling.tsx', 'elements.tsx', 'fields.tsx']) {
  writeFileSync(path.join(root, 'src', file), '');
}
const manifest = path.relative(process.cwd(), path.join(root, 'raw-ui-element.ceiling.json'));

beforeEach(() => {
  resetRawUiManifestCaches();
});

afterAll(() => {
  rmSync(workspace, { recursive: true, force: true });
});

describe('no-raw-text-field', () => {
  it('reports raw text fields and accepts primitives and untyped inputs', () => {
    ruleTester.run('no-raw-text-field', noRawTextFieldRule, {
      valid: [
        { name: 'Input primitive', code: "<Input className='text-sm' />" },
        { name: 'Textarea primitive', code: '<Textarea rows={3} />' },
        { name: 'checkbox', code: "<input type='checkbox' />" },
        { name: 'file', code: "<input type='file' className='hidden' />" },
        { name: 'range', code: "<input type='range' />" },
        { name: 'hidden', code: '<input hidden />' },
        { name: 'radio or checkbox', code: "<input type={multiple ? 'checkbox' : 'radio'} />" },
      ],
      invalid: [
        { name: 'textarea', code: '<textarea />', errors: [violation('textarea')] },
        { name: 'input with no type', code: '<input />', errors: [violation('input')] },
        { name: 'text input', code: "<input type='text' />", errors: [violation('input')] },
        { name: 'search input', code: "<input type='search' className='w-full' />", errors: [violation('input')] },
      ],
    });
  });

  it('points to the manifest, never to a disable comment', () => {
    expect(noRawTextFieldRule.meta.messages.violation).toContain('raw-ui-element.ceiling.json');
    expect(noRawTextFieldRule.meta.messages.violation).toContain(CATALOGUE);
    expect(noRawTextFieldRule.meta.messages.violation).not.toContain('disable comment');
    expect(noRawTextFieldRule.meta.schema).toEqual([]);
  });

  it('reports every disable comment naming the rule', () => {
    ruleTester.run('no-raw-text-field', noRawTextFieldRule, {
      valid: [
        {
          name: 'a disable comment for another rule',
          code: '// oxlint-disable-next-line tau-lint/no-raw-ui-element -- other rule\n<Input />',
        },
      ],
      invalid: [
        {
          name: 'a next-line disable with a reason',
          code: '<>{/* oxlint-disable-next-line tau-lint/no-raw-text-field -- the composer */}\n<textarea /></>',
          errors: [
            { messageId: 'inlineDisable', line: 1 },
            { ...violation('textarea'), line: 2 },
          ],
        },
        {
          name: 'a block disable',
          code: '/* oxlint-disable tau-lint/no-raw-text-field -- whole file */\n<Input />',
          errors: [{ messageId: 'inlineDisable' }],
        },
        {
          name: 'a disable comment on a file with an exception is still reported',
          filename: path.join(root, 'src', 'fields.tsx'),
          code: '<><input />{/* oxlint-disable-next-line tau-lint/no-raw-text-field -- reason */}\n<textarea /></>',
          errors: [{ messageId: 'inlineDisable', line: 1 }],
        },
      ],
    });
  });

  it('holds a technical exception at exactly its textFields count', () => {
    const fields = path.join(root, 'src', 'fields.tsx');
    ruleTester.run('no-raw-text-field', noRawTextFieldRule, {
      valid: [
        { name: 'exact', filename: fields, code: '<><input /><textarea /></>' },
        {
          name: 'non-text elements belong to the other rule',
          filename: fields,
          code: "<><input /><textarea /><button /><input type='checkbox' /></>",
        },
        { name: 'a file with no line and no field', filename: path.join(root, 'src', 'other.tsx'), code: '<Input />' },
      ],
      invalid: [
        {
          name: 'over the exception reports every field',
          filename: fields,
          code: '<><input /><textarea /><input /></>',
          errors: [
            {
              messageId: 'overException',
              data: { element: 'input', count: '3', allowed: '2', manifest },
            },
            { messageId: 'overException' },
            { messageId: 'overException' },
          ],
        },
        {
          name: 'under the exception asks to lower it',
          filename: fields,
          code: '<textarea />',
          errors: [{ messageId: 'lowerException', data: { count: '1', allowed: '2', manifest } }],
        },
        {
          name: 'no field at all asks to remove it',
          filename: fields,
          code: '<Input />',
          errors: [{ messageId: 'lowerException', data: { count: '0', allowed: '2', manifest } }],
        },
        {
          name: 'an entry with only an elements count allows no text field',
          filename: path.join(root, 'src', 'elements.tsx'),
          code: '<textarea />',
          errors: [violation('textarea')],
        },
        {
          name: 'a legacy ceiling holds raw UI elements, never text fields',
          filename: path.join(root, 'src', 'ceiling.tsx'),
          code: '<input />',
          errors: [violation('input')],
        },
        {
          name: 'a file with no line',
          filename: path.join(root, 'src', 'other.tsx'),
          code: '<textarea />',
          errors: [violation('textarea')],
        },
      ],
    });
  });
});
