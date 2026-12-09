import { describe, it } from 'vitest';
import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { noBodyPortalRule } from './no-body-portal.js';

const ruleTester = new RuleTester({
  languageOptions: {
    parser: tseslint.parser,
  },
});

describe('no-body-portal', () => {
  it('reports portals into document.body and accepts portals into a computed container', () => {
    ruleTester.run('no-body-portal', noBodyPortalRule, {
      valid: [
        { name: 'a container with a body fallback', code: 'createPortal(child, container ?? document.body);' },
        { name: 'a computed target', code: 'createPortal(child, target);' },
        { name: 'the overlay root', code: 'createPortal(child, root);' },
        { name: 'document.body outside a portal', code: 'const isBody = active === document.body;' },
        { name: 'another call with document.body', code: 'observer.observe(document.body);' },
        { name: 'a portal with one argument', code: 'createPortal(child);' },
        {
          name: 'a test file simulating a body portal',
          code: 'createPortal(child, document.body);',
          filename: 'overlay.test.tsx',
        },
      ],
      invalid: [
        {
          name: 'createPortal into document.body',
          code: 'createPortal(child, document.body);',
          errors: [{ messageId: 'bodyPortal' }],
        },
        {
          name: 'ReactDOM.createPortal into document.body',
          code: 'ReactDOM.createPortal(child, document.body);',
          errors: [{ messageId: 'bodyPortal' }],
        },
        {
          name: 'createPortal into globalThis.document.body',
          code: 'createPortal(child, globalThis.document.body);',
          errors: [{ messageId: 'bodyPortal' }],
        },
        {
          name: 'createPortal into window.document.body',
          code: 'createPortal(child, window.document.body, key);',
          errors: [{ messageId: 'bodyPortal' }],
        },
      ],
    });
  });
});
