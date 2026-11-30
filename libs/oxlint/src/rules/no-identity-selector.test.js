import { describe, it } from 'vitest';
import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { noIdentitySelectorRule } from './no-identity-selector.js';

const ruleTester = new RuleTester({
  languageOptions: {
    parser: tseslint.parser,
  },
});

describe('no-identity-selector', () => {
  it('reports an identity selector and accepts a facet selector', () => {
    ruleTester.run('no-identity-selector', noIdentitySelectorRule, {
      valid: [
        { name: 'facet selector', code: 'useSelector(actor, (snapshot) => snapshot.value);' },
        { name: 'hoisted selector', code: 'useSelector(actor, selectFocus);' },
        { name: 'equality function', code: 'useSelector(actor, (s) => s.context, (a, b) => a === b);' },
        { name: 'not a selector hook', code: 'items.map((item) => item);' },
        { name: 'returns another name', code: 'useSelector(actor, (snapshot) => other);' },
        { name: 'destructured parameter', code: 'useSelector(actor, ({ context }) => context);' },
        {
          name: 'identity with an inline equality function',
          code: 'useSelector(actor, (s) => s, (a, b) => a.context === b.context);',
        },
      ],
      invalid: [
        {
          name: 'arrow identity',
          code: 'useSelector(focus, (snapshot) => snapshot);',
          errors: [{ messageId: 'identitySelector', data: { hook: 'useSelector' } }],
        },
        {
          name: 'typed arrow identity on another selector hook',
          code: 'useCadSelector((state: CadSnapshot) => state, undefined);',
          errors: [{ messageId: 'identitySelector', data: { hook: 'useCadSelector' } }],
        },
        {
          name: 'function identity on a member hook',
          code: 'store.useSelector(function (state) { return state; });',
          errors: [{ messageId: 'identitySelector', data: { hook: 'useSelector' } }],
        },
        {
          name: 'identity through a type assertion',
          code: 'useSelector(actor, (s) => s as Snapshot);',
          errors: [{ messageId: 'identitySelector', data: { hook: 'useSelector' } }],
        },
        {
          name: 'identity through a non-null assertion in a block',
          code: 'useSelector(actor, (s) => { return s!; });',
          errors: [{ messageId: 'identitySelector', data: { hook: 'useSelector' } }],
        },
      ],
    });
  });
});
