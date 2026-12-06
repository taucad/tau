import { describe, it } from 'vitest';
import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { noAdhocChipRule } from './no-adhoc-chip.js';

const ruleTester = new RuleTester({
  languageOptions: {
    parser: tseslint.parser,
    parserOptions: { ecmaFeatures: { jsx: true } },
  },
});

describe('no-adhoc-chip', () => {
  it('reports restyled, misplaced and hand-built chips and accepts the one Badge', () => {
    ruleTester.run('no-adhoc-chip', noAdhocChipRule, {
      valid: [
        {
          name: 'policy CORRECT: a muted Badge after the value',
          code: "<span>Medium <Badge variant='muted'>Recommended</Badge></span>",
        },
        { name: 'layout classes on a Badge', code: "<Badge variant='muted' className='shrink-0 truncate' />" },
        {
          name: 'a Badge in a row that does not spread its children',
          code: "<div className='flex items-center gap-2'><span>Name</span><Badge /></div>",
        },
        {
          name: 'a justify-between row two levels up',
          code: "<div className='flex justify-between'><span>Name <Badge /></span></div>",
        },
        { name: 'badgeVariants alone', code: "const className = badgeVariants({ variant: 'muted' });" },
        {
          name: 'a dot with a fill and a radius but no text',
          code: "<span className='size-2 rounded-full bg-primary text-xs' />",
        },
        {
          name: 'a panel with a radius and a fill at body text',
          code: "<div className='rounded-lg bg-muted p-4 text-sm'>Body</div>",
        },
        { name: 'a dynamic className', code: '<Badge className={className} />' },
      ],
      invalid: [
        {
          name: 'policy INCORRECT: a Badge resized and recoloured',
          code: "<Badge variant='secondary' className='h-5 px-1.5 text-[10px] font-normal text-muted-foreground'>Beta</Badge>",
          errors: [
            { messageId: 'restyled', data: { found: 'h-5' } },
            { messageId: 'restyled', data: { found: 'px-1.5' } },
            { messageId: 'restyled', data: { found: 'text-[10px]' } },
            { messageId: 'restyled', data: { found: 'font-normal' } },
            { messageId: 'restyled', data: { found: 'text-muted-foreground' } },
          ],
        },
        {
          name: 'a Badge radius and border colour',
          code: "<Badge className={cn('rounded-full', isNew && 'border-primary/30')} />",
          errors: [
            { messageId: 'restyled', data: { found: 'rounded-full' } },
            { messageId: 'restyled', data: { found: 'border-primary/30' } },
          ],
        },
        {
          name: 'policy INCORRECT: a Badge pushed to the row end',
          code: "<Badge className='ml-auto'>Pro</Badge>",
          errors: [{ messageId: 'placement', data: { how: '`ml-auto`' } }],
        },
        {
          name: 'a Badge inside a justify-between wrapper',
          code: "<div className='flex justify-between'><span>Navigation</span><Badge>Suggested</Badge></div>",
          errors: [{ messageId: 'placement', data: { how: 'a `justify-between` wrapper' } }],
        },
        {
          name: 'badgeVariants restyled through cn',
          code: "const className = cn(badgeVariants({ variant: 'outline' }), 'h-4 text-[10px]');",
          errors: [
            { messageId: 'restyled', data: { found: 'h-4' } },
            { messageId: 'restyled', data: { found: 'text-[10px]' } },
          ],
        },
        {
          name: 'policy INCORRECT: a hand-built chip',
          code: "<span className='rounded-md bg-secondary px-1.5 text-[11px]'>New</span>",
          errors: [{ messageId: 'handBuilt', data: { name: 'span' } }],
        },
        {
          name: 'a hand-built pill around an expression',
          code: "<div className='shape-round bg-muted text-xs'>{count}</div>",
          errors: [{ messageId: 'handBuilt', data: { name: 'div' } }],
        },
      ],
    });
  });
});
