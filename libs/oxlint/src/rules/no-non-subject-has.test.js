import { describe, it } from 'vitest';
import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { noNonSubjectHasRule } from './no-non-subject-has.js';

const ruleTester = new RuleTester({
  languageOptions: {
    parser: tseslint.parser,
    parserOptions: { ecmaFeatures: { jsx: true } },
  },
});

/**
 * @param {string} name - The case's name.
 * @param {string} found - The class the rule reports.
 * @param {'relational' | 'stacked' | 'combinator'} messageId - The report's kind.
 * @returns {object} A JSX `className` case that reports the class once.
 */
const jsx = (name, found, messageId) => ({
  name,
  code: `<div className='px-2 ${found}' />`,
  errors: [{ messageId, data: { found } }],
});

describe('no-non-subject-has', () => {
  it('accepts a :has() in the last compound and rejects one a combinator follows', () => {
    ruleTester.run('no-non-subject-has', noNonSubjectHasRule, {
      valid: [
        {
          name: 'S1 ladder 1: a subject has-[…]',
          code: "<div className='has-[>svg]:px-2 has-[:focus-visible]:ring-2' />",
        },
        { name: 'S1 ladder 1: a later sibling inside :has()', code: "<div className='[&:has(~[data-x])]:hidden' />" },
        { name: 'S1 ladder 1: an earlier sibling by a sibling selector', code: "<div className='[input~&]:pl-2' />" },
        {
          name: 'S1 ladder 3: a subject :has() that sets a property',
          code: "<div className='[&:has([data-x])]:[--gap:4px]' />",
        },
        { name: 'a combinator inside :has()', code: "<div className='[&:has(.a_.b)]:flex has-[>span_svg]:gap-1' />" },
        {
          name: 'a descendant variant before has-*',
          code: "<div className='[&_svg]:has-[.x]:flex *:has-[.x]:flex' />",
        },
        {
          name: 'a group or in variant after has-*',
          code: "<div className='has-[.x]:group-hover:flex has-[.x]:in-[.y]:flex' />",
        },
        { name: 'not-has-* is subject', code: "<div className='not-has-[.x]:flex has-trigger-open:bg-muted' />" },
        {
          name: 'a pseudo-element after has-*',
          code: "<div className='has-[.x]:before:block has-[.x]:placeholder:text-sm' />",
        },
        { name: 'a complex selector inside a later :not()', code: "<div className='[&:has(.x):not(.a_.b)]:flex' />" },
        { name: 'a combinator in another :is() branch', code: "<div className='[&:is(:has(.x),.y_.z)]:flex' />" },
        { name: 'an attribute operator is not a combinator', code: "<div className='[&:has(.x)[data-a~=b]]:flex' />" },
        {
          name: 'descendant variants without :has()',
          code: "<div className='[&_svg]:size-4 *:px-2 group-hover:flex peer-checked:flex in-data-[x]:flex' />",
        },
        { name: 'a CSS selector string is not a class', code: "document.querySelector('.a:has(.b) .c');" },
        { name: 'a dynamic className', code: '<div className={className} />' },
        {
          name: 'a cva with subject forms',
          code: "const v = cva('has-[>svg]:gap-2', { variants: { size: { sm: 'has-[>svg]:px-2' } } });",
        },
      ],
      invalid: [
        jsx('group-has-*', 'group-has-[:focus-visible]:opacity-100', 'relational'),
        jsx('a named group-has-*', 'group-has-data-[state=open]/row:flex', 'relational'),
        jsx('peer-has-*', 'peer-has-checked:flex', 'relational'),
        jsx('in-has-*', 'in-has-[.x]:flex', 'relational'),
        jsx('group-not-has-*', 'group-not-has-[.x]:flex', 'relational'),
        jsx('group-has-* of a custom has variant', 'group-has-trigger-open:flex', 'relational'),
        jsx('an arbitrary group with :has()', 'group-[:has(.x)]:flex', 'relational'),
        jsx('an arbitrary peer with :has()', 'peer-[:has(.x)]:flex', 'relational'),
        jsx('in-[…:has(…)]', 'in-[[data-slot=frame]:has([data-x])]:hidden', 'relational'),
        jsx('has-[…] then a descendant variant', 'has-[.x]:[&_svg]:size-4', 'stacked'),
        jsx('has-[>…] then a child variant', 'has-[>svg]:[&>span]:px-2', 'stacked'),
        jsx('[&:has(…)] then a descendant variant', '[&:has(.x)]:[&_y]:flex', 'stacked'),
        jsx('has-* then a sibling variant', 'has-trigger-open:[&~y]:flex', 'stacked'),
        jsx('has-* then *:', 'has-[.x]:*:flex', 'stacked'),
        jsx('has-* then **:', 'has-[.x]:**:flex', 'stacked'),
        jsx('has-* then a responsive and a descendant variant', 'has-[.x]:max-md:[&_y]:flex', 'stacked'),
        jsx('has-* then marker:', 'has-[.x]:marker:text-sm', 'stacked'),
        jsx('has-* on a child-selecting utility', 'has-[.x]:divide-x', 'stacked'),
        jsx('has-* on space-y', 'has-[.x]:space-y-2', 'stacked'),
        jsx('a descendant after :has()', '[&:has(.x)_y]:flex', 'combinator'),
        jsx('a child after :has()', '[&:has(.x)>y]:flex', 'combinator'),
        jsx('a frame :has() over &', '[[data-slot=workspace-frame]:has([data-x])_&]:hidden', 'combinator'),
        jsx(
          'the phone composer form',
          'max-md:[&:not(:focus-within):has(textarea:placeholder-shown)_[data-x]]:hidden',
          'combinator',
        ),
        jsx('body:has(…) over &', '[body:has(.x)_&]:pb-4', 'combinator'),
        jsx('a combinator after :has() inside :is()', '[&:is(:has(.x)_y)]:flex', 'combinator'),
        jsx('a combinator after :has() inside not-[…]', 'not-[:has(.x)_y]:flex', 'combinator'),
        {
          name: 'a cva base and variant',
          code: "const v = cva('flex has-[>svg]:[&_svg]:size-4', { variants: { tone: { muted: 'group-has-[.x]:opacity-50' } } });",
          errors: [
            { messageId: 'stacked', data: { found: 'has-[>svg]:[&_svg]:size-4' } },
            { messageId: 'relational', data: { found: 'group-has-[.x]:opacity-50' } },
          ],
        },
        {
          name: 'a cn() call outside JSX',
          code: "const classes = cn('flex', isOpen && 'group-has-[.x]:flex');",
          errors: [{ messageId: 'relational', data: { found: 'group-has-[.x]:flex' } }],
        },
        {
          name: 'a string constant',
          code: "export const rowReveal = 'opacity-0 [&:has(:focus-visible)_kbd]:opacity-100';",
          errors: [{ messageId: 'combinator', data: { found: '[&:has(:focus-visible)_kbd]:opacity-100' } }],
        },
        {
          name: 'a template literal',
          // oxlint-disable-next-line eslint/no-template-curly-in-string -- The planted source is itself a template literal.
          code: 'const classes = `flex ${tone} has-[.x]:*:px-2`;',
          errors: [{ messageId: 'stacked', data: { found: 'has-[.x]:*:px-2' } }],
        },
        {
          name: 'a test fixture string, which Tailwind scans too',
          code: "it('hides', () => { render(<Frame className='[[data-slot=workspace-frame]:has(.x)>&]:hidden' />); });",
          errors: [{ messageId: 'combinator' }],
        },
        {
          name: 'reported at the class',
          code: "const a = 'flex group-has-[.x]:flex';",
          errors: [{ messageId: 'relational', line: 1, column: 17, endColumn: 36 }],
        },
      ],
    });
  });
});
