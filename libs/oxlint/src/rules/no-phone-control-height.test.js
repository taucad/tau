import { describe, it } from 'vitest';
import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { noPhoneControlHeightRule } from './no-phone-control-height.js';

const ruleTester = new RuleTester({
  languageOptions: {
    parser: tseslint.parser,
    parserOptions: { ecmaFeatures: { jsx: true } },
  },
});

describe('no-phone-control-height', () => {
  it('reports phone heights written on controls and accepts controlSize', () => {
    ruleTester.run('no-phone-control-height', noPhoneControlHeightRule, {
      valid: [
        {
          name: 'policy CORRECT: the control size prop',
          code: "<Button size='icon' surface='chrome' controlSize='chrome' />",
        },
        { name: 'the size read from its token', code: "<TabsList className='max-md:h-(--control-size)' />" },
        { name: 'a wrapping label released at phone width', code: "<Button className='max-md:h-auto' />" },
        { name: 'a desktop height', code: "<Button className='md:h-9' />" },
        { name: 'a phone height on a non-control', code: "<div className='max-md:h-11' />" },
        {
          name: 'a Button, which no-button-size-override owns at every width',
          code: "<Button size='icon' className='max-md:size-11' />",
        },
        {
          name: 'buttonVariants without classes',
          code: "const className = buttonVariants({ size: 'icon', controlSize: 'control' });",
        },
      ],
      invalid: [
        {
          name: 'a raw button',
          code: "<button className={cn('size-7', 'max-md:h-9')} />",
          errors: [{ messageId: 'violation', data: { found: 'max-md:h-9' } }],
        },
        {
          name: 'a search field',
          code: "<SearchInput className='max-sm:min-h-12' />",
          errors: [{ messageId: 'violation', data: { found: 'max-sm:min-h-12' } }],
        },
      ],
    });
  });
});
