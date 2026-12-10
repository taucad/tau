import { describe, it } from 'vitest';
import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { noRawTextSizeInDensityRule } from './no-raw-text-size-in-density.js';

const ruleTester = new RuleTester({
  languageOptions: {
    parser: tseslint.parser,
    parserOptions: { ecmaFeatures: { jsx: true } },
  },
});

describe('no-raw-text-size-in-density', () => {
  it('reports raw type where density sets it and accepts the tokens', () => {
    ruleTester.run('no-raw-text-size-in-density', noRawTextSizeInDensityRule, {
      valid: [
        {
          name: 'policy CORRECT: the row token inside a density reader',
          code: "function Row() { const density = useDensity(); return <span className='text-(length:--text-row)' />; }",
        },
        { name: 'a desktop-only size', code: "<SearchInput className='md:text-sm' />" },
        { name: 'a text colour', code: "<SearchInput className='text-muted-foreground' />" },
        {
          name: 'a raw size in a component that does not read density',
          code: "function Card() { return <p className='text-sm' />; }",
        },
      ],
      invalid: [
        {
          name: 'policy INCORRECT: a raw size on the search field',
          code: "<SearchInput className='h-6 text-sm' />",
          errors: [{ messageId: 'violation', data: { found: 'text-sm' } }],
        },
        {
          name: 'an arbitrary size inside a density reader',
          code: "const Label = () => { const density = useDensity(); return <label className={cn('font-medium', 'text-[15px]')} />; };",
          errors: [{ messageId: 'violation', data: { found: 'text-[15px]' } }],
        },
        {
          name: 'a phone-width raw size',
          code: "function Field() { useDensity(); return <input className='max-md:text-base' />; }",
          errors: [{ messageId: 'violation', data: { found: 'max-md:text-base' } }],
        },
      ],
    });
  });
});
