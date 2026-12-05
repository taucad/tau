import { describe, it } from 'vitest';
import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { noRawTextLinkRule } from './no-raw-text-link.js';

const ruleTester = new RuleTester({
  languageOptions: {
    parser: tseslint.parser,
    parserOptions: { ecmaFeatures: { jsx: true } },
  },
});

describe('no-raw-text-link', () => {
  it('reports hand-rolled text links and accepts the shared link look', () => {
    ruleTester.run('no-raw-text-link', noRawTextLinkRule, {
      valid: [
        {
          name: 'a link Button with a size and tone',
          code: "<Button variant='link' size='text' tone='foreground' className='self-start'>View all</Button>",
        },
        {
          name: 'an anchor with textLinkVariants',
          code: "<a className={cn('text-xs', textLinkVariants({ tone: 'muted' }))} href='/'>Back</a>",
        },
        {
          name: 'no-underline and underline offsets tune the shared look',
          code: "<AccordionTrigger className='py-2 hover:no-underline underline-offset-4 decoration-current'>Row</AccordionTrigger>",
        },
        {
          name: 'a non-link Button may set its text colour (no-button-size-override owns its size)',
          code: "<Button variant='ghost' className='text-muted-foreground'>All slots</Button>",
        },
        {
          name: 'the design system draws the look itself',
          code: "const look = cn('hover:underline');",
          filename: '/repo/packages/ui/src/components/accordion.tsx',
        },
        {
          name: 'a string outside a class list is not a class',
          code: "const style = { textDecoration: 'underline' };",
        },
      ],
      invalid: [
        {
          name: 'an anchor that underlines itself',
          code: "<a className='underline underline-offset-4' href='/'>Sign in</a>",
          errors: [{ messageId: 'underline', data: { found: 'underline' } }],
        },
        {
          name: 'a hover underline through cn',
          code: "<span className={cn('truncate', 'hover:underline', isError && 'text-feature')} />",
          errors: [{ messageId: 'underline', data: { found: 'hover:underline' } }],
        },
        {
          name: 'a child-link underline in a class constant',
          code: "const field = cn('[&>a]:underline');",
          errors: [{ messageId: 'underline', data: { found: '[&>a]:underline' } }],
        },
        {
          name: 'a link Button padded away by className',
          code: "<Button variant='link' className='h-auto p-0'>Retry</Button>",
          errors: [{ messageId: 'linkOverride', data: { found: 'h-auto' } }],
        },
        {
          name: 'a link Button coloured by className',
          code: "<Button variant='link' size='inline' className='aria-pressed:text-foreground'>Show</Button>",
          errors: [{ messageId: 'linkOverride', data: { found: 'aria-pressed:text-foreground' } }],
        },
      ],
    });
  });
});
