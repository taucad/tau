import { describe, it } from 'vitest';
import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { requireCoarsePointerFieldTextRule } from './require-coarse-pointer-field-text.js';

const ruleTester = new RuleTester({
  languageOptions: {
    parser: tseslint.parser,
    parserOptions: { ecmaFeatures: { jsx: true } },
  },
});

const violation = (found, element) => ({ messageId: 'violation', data: { found, element } });

describe('require-coarse-pointer-field-text', () => {
  it('reports small field text without a coarse pointer size and accepts valid code', () => {
    ruleTester.run('require-coarse-pointer-field-text', requireCoarsePointerFieldTextRule, {
      valid: [
        { name: 'coarse size on a textarea', code: "<textarea className='p-2 text-sm pointer-coarse:text-base' />" },
        { name: 'coarse size through cn', code: "<input className={cn('text-xs', 'pointer-coarse:text-base')} />" },
        { name: 'larger coarse size', code: "<input type='search' className='text-sm pointer-coarse:text-lg' />" },
        { name: 'base text already', code: "<textarea className='text-base' />" },
        { name: 'no text size', code: "<input className='w-full' />" },
        { name: 'responsive small text only', code: "<input className='md:text-sm' />" },
        { name: 'checkbox', code: "<input type='checkbox' className='text-sm' />" },
        { name: 'checkbox or radio', code: "<input type={multiple ? 'checkbox' : 'radio'} className='text-xs' />" },
        { name: 'file input', code: "<input type='file' className='hidden text-sm' />" },
        { name: 'hidden attribute', code: "<input hidden className='text-sm' />" },
        { name: 'unknown type', code: "<input type={type} className='text-sm' />" },
        { name: 'primitive owns it', code: "<Input className='text-sm' />" },
        { name: 'primitive raised further', code: "<Textarea className='pointer-coarse:text-lg' />" },
        { name: 'not a field', code: "<div className='text-sm' />" },
        { name: '16px arbitrary', code: "<input className='text-[16px]' />" },
        { name: 'hidden true', code: "<input hidden={true} className='text-sm' />" },
        {
          name: 'both branches raised',
          code: "<textarea className={cn('pointer-coarse:text-base', large ? 'text-lg' : 'text-sm')} />",
        },
      ],
      invalid: [
        { name: 'textarea', code: "<textarea className='p-2 text-sm' />", errors: [violation('text-sm', 'textarea')] },
        { name: 'input with no type', code: "<input className='text-xs' />", errors: [violation('text-xs', 'input')] },
        {
          name: 'text input through cn',
          code: "<input type='text' className={cn('px-1', isActive && 'text-sm')} />",
          errors: [violation('text-sm', 'input')],
        },
        {
          name: 'a dynamic type that may be text',
          code: "<input type={secret ? 'password' : 'text'} className='text-sm' />",
          errors: [violation('text-sm', 'input')],
        },
        {
          name: 'arbitrary small px',
          code: "<input className='text-[13px]' />",
          errors: [violation('text-[13px]', 'input')],
        },
        {
          name: 'coarse size below 16px',
          code: "<input className='text-xs pointer-coarse:text-sm' />",
          errors: [violation('pointer-coarse:text-sm', 'input')],
        },
        {
          name: 'small size for coarse pointers only',
          code: "<textarea className='pointer-coarse:text-sm' />",
          errors: [violation('pointer-coarse:text-sm', 'textarea')],
        },
        {
          name: 'raise limited to a breakpoint',
          code: "<input className='text-sm md:pointer-coarse:text-base' />",
          errors: [violation('text-sm', 'input')],
        },
        {
          name: 'a branch without the raise',
          code: "<textarea className={large ? 'pointer-coarse:text-base' : 'text-sm'} />",
          errors: [violation('text-sm', 'textarea')],
        },
        {
          name: 'an && branch without the raise',
          code: "<textarea className={cn(isCompact && 'text-sm', isRaised && 'pointer-coarse:text-base')} />",
          errors: [violation('text-sm', 'textarea')],
        },
        {
          name: 'a primitive lowered on coarse pointers',
          code: "<Input className='pointer-coarse:text-sm' />",
          errors: [violation('pointer-coarse:text-sm', 'Input')],
        },
        {
          name: 'hidden false',
          code: "<input hidden={false} className='text-sm' />",
          errors: [violation('text-sm', 'input')],
        },
      ],
    });
  });
});
