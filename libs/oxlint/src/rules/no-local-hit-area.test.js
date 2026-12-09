import { describe, it } from 'vitest';
import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { noLocalHitAreaRule } from './no-local-hit-area.js';

const ruleTester = new RuleTester({
  languageOptions: {
    parser: tseslint.parser,
    parserOptions: { ecmaFeatures: { jsx: true } },
  },
});

describe('no-local-hit-area', () => {
  it('reports hand-grown hit areas and accepts the shared mechanism', () => {
    ruleTester.run('no-local-hit-area', noLocalHitAreaRule, {
      valid: [
        {
          name: 'policy CORRECT: a bar owns its gap and reach',
          code: "<div className='flex touch-gap-1 max-md:touch-gap-2 md:pointer-coarse:touch-gap-4'><Button size='icon' /><Button size='icon' /></div>",
        },
        { name: 'a lone control declares its own reach', code: "<button className='touch-target touch-reach-2' />" },
        {
          name: 'a cover link stretched over its card (inset-0, not an outset)',
          code: "<Link className='after:absolute after:inset-0' to='/' />",
        },
        {
          name: 'a decorative after: outset on a non-control',
          code: "<div className='after:absolute after:-inset-1 after:bg-muted' />",
        },
        { name: 'rounded-full at every width', code: "<span className='size-2 rounded-full bg-primary' />" },
        { name: 'shape-round at phone width', code: "<Button className='max-md:shape-round' />" },
        {
          name: 'block-axis reach beside an inline gap',
          code: "<div className='flex touch-gap-2'><Button className='touch-reach-y-2' /></div>",
        },
        {
          name: 'reach on a control in a block-axis bar',
          code: "<div className='flex flex-col touch-gap-y-2'><Button className='touch-reach-x-2' /></div>",
        },
        {
          name: 'a wrapper that is itself a bar',
          code: "<div className='flex touch-gap-2'><div className='flex touch-gap-1'><Button /><Button /></div></div>",
        },
        {
          name: 'a plain wrapper holding no control',
          code: "<div className='flex touch-gap-2'><span className='truncate'>Title</span><Button /></div>",
        },
        { name: 'isTouch outside a component prop type', code: 'type Press = { isTouch: boolean };' },
        {
          name: 'a gap and a reach at disjoint widths',
          code: "<div className='flex md:touch-gap-2'><Button className='max-md:touch-reach-2' /></div>",
        },
        { name: 'a dynamic className', code: '<Button className={className} />' },
      ],
      invalid: [
        {
          name: 'policy INCORRECT: an after: outset on a control',
          code: "<button className={cn('relative size-7', 'after:absolute after:-inset-2')} />",
          errors: [{ messageId: 'afterOutset', data: { found: 'after:-inset-2' } }],
        },
        {
          name: 'a coarse-pointer outset on a Button',
          code: "<Button className='pointer-coarse:after:-inset-x-3' />",
          errors: [{ messageId: 'afterOutset', data: { found: 'pointer-coarse:after:-inset-x-3' } }],
        },
        {
          name: 'an outset on an element with a click handler',
          code: "<span onClick={go} className='after:-top-2' />",
          errors: [{ messageId: 'afterOutset' }],
        },
        {
          name: 'policy INCORRECT: an isTouch prop',
          code: '<Toolbar isTouch />',
          errors: [{ messageId: 'touchProp', data: { name: 'isTouch' } }],
        },
        {
          name: 'an enableTouchTargets prop declared',
          code: 'type BarProps = { enableTouchTargets?: boolean };',
          errors: [{ messageId: 'touchProp', data: { name: 'enableTouchTargets' } }],
        },
        {
          name: 'policy INCORRECT: reach written beside a gap',
          code: "<div className='flex touch-gap-2'><Button className='touch-reach-x-3' /></div>",
          errors: [{ messageId: 'reachBesideGap', data: { found: 'touch-reach-x-3' } }],
        },
        {
          name: 'two-axis reach beside a gap, in a conditional child',
          code: "<div className='flex touch-gap-2'>{isOpen && <Button className='touch-reach-2' />}</div>",
          errors: [{ messageId: 'reachBesideGap', data: { found: 'touch-reach-2' } }],
        },
        {
          name: 'a width-prefixed rounded-full',
          code: "<Button className='max-md:rounded-full' />",
          errors: [{ messageId: 'widthRoundedFull', data: { found: 'max-md:rounded-full' } }],
        },
        {
          name: 'an arbitrary-width rounded-full',
          code: "<div className='min-[480px]:rounded-full' />",
          errors: [{ messageId: 'widthRoundedFull' }],
        },
        {
          name: 'block-axis reach along a column bar',
          code: "<div className='flex flex-col touch-gap-y-2'><Button className='touch-reach-y-3' /></div>",
          errors: [{ messageId: 'reachBesideGap', data: { found: 'touch-reach-y-3' } }],
        },
        {
          name: 'an outset inside a template-literal conditional',
          code: `<Button className={\`relative \${isActive ? 'after:-inset-2' : ''}\`} />`,
          errors: [{ messageId: 'afterOutset', data: { found: 'after:-inset-2' } }],
        },
        {
          name: 'a control under a structural role, wrapped in a touch-gap bar',
          code: "<div className='flex touch-gap-2'><div role='group'><Button /></div></div>",
          errors: [{ messageId: 'wrappedInBar', data: { name: 'div' } }],
        },
        {
          name: 'a control wrapped inside a plain element in a touch-gap bar',
          code: "<div className='flex touch-gap-2'><div className='flex'><Tooltip><TooltipTrigger asChild><Button /></TooltipTrigger></Tooltip></div><Button /></div>",
          errors: [{ messageId: 'wrappedInBar', data: { name: 'div' } }],
        },
      ],
    });
  });
});
