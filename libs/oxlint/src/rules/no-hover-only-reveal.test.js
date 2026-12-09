import { describe, it } from 'vitest';
import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { noHoverOnlyRevealRule } from './no-hover-only-reveal.js';

const ruleTester = new RuleTester({
  languageOptions: {
    parser: tseslint.parser,
    parserOptions: { ecmaFeatures: { jsx: true } },
  },
});

describe('no-hover-only-reveal', () => {
  it('reports hover-only reveals and accepts focus and coarse-pointer parity', () => {
    ruleTester.run('no-hover-only-reveal', noHoverOnlyRevealRule, {
      valid: [
        {
          name: 'policy CORRECT: hover, focus and a coarse pointer reveal it',
          code: "<Button className='opacity-0 group-hover/row:opacity-100 group-focus-within/row:opacity-100 pointer-coarse:opacity-100' />",
        },
        {
          name: 'an open trigger stays shown',
          code: "<Button className='opacity-0 group-hover:opacity-100 focus-visible:opacity-100 trigger-open:opacity-100' />",
        },
        { name: 'always shown, brighter on hover', code: "<span className='opacity-60 group-hover:opacity-100' />" },
        { name: 'hidden on hover, not revealed', code: "<span className='group-hover:opacity-0' />" },
        { name: 'a dynamic className', code: '<span className={className} />' },
      ],
      invalid: [
        {
          name: 'policy INCORRECT: revealed on hover alone',
          code: "<Button className='opacity-0 group-hover:opacity-100' />",
          errors: [{ messageId: 'violation', data: { found: 'group-hover:opacity-100' } }],
        },
        {
          name: 'focus parity without a coarse pointer',
          code: "<Button className={cn('invisible', 'group-hover/row:visible focus-visible:visible')} />",
          errors: [{ messageId: 'violation', data: { found: 'group-hover/row:visible' } }],
        },
        {
          name: 'a coarse pointer without focus parity',
          code: "<span className='hidden group-hover/pin:block pointer-coarse:block' />",
          errors: [{ messageId: 'violation', data: { found: 'group-hover/pin:block' } }],
        },
      ],
    });
  });
});
