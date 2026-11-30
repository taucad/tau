import { describe, it } from 'vitest';
import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { noRawTextFieldRule } from './no-raw-text-field.js';

const ruleTester = new RuleTester({
  languageOptions: {
    parser: tseslint.parser,
    parserOptions: { ecmaFeatures: { jsx: true } },
  },
});

const violation = (element) => ({ messageId: 'violation', data: { element } });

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
});
