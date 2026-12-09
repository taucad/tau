import { describe, it } from 'vitest';
import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { noStyleCustomPropertyWriteRule } from './no-style-custom-property-write.js';

const ruleTester = new RuleTester({
  languageOptions: {
    parser: tseslint.parser,
  },
});

const sourceFile = 'apps/ui/app/components/layout/page.tsx';
const unitTest = 'apps/ui/app/components/panes/dockview.test.ts';
const browserTest = 'packages/ui/src/components/wait-indicator.browser.test.tsx';
const endToEnd = 'apps/ui-e2e/src/editor-squircle-theme.spec.ts';
const formerlyAllowlisted = 'packages/ui/src/components/collapsible.tsx';

describe('no-style-custom-property-write', () => {
  it('reports custom-property writes through setProperty and accepts ordinary properties, tests and the allowlist option', () => {
    ruleTester.run('no-style-custom-property-write', noStyleCustomPropertyWriteRule, {
      valid: [
        {
          name: 'an ordinary property is not inherited by name',
          code: "element.style.setProperty('width', widthValue);",
          filename: sourceFile,
        },
        {
          name: 'an ordinary property with a priority',
          code: "image.style.setProperty('display', 'none', 'important');",
          filename: sourceFile,
        },
        {
          name: 'a constant that resolves to an ordinary property',
          code: "const name = 'translate'; element.style.setProperty(name, value);",
          filename: sourceFile,
        },
        {
          name: 'a template literal that does not start a custom property',
          code: `element.style.setProperty(\`margin-\${side}\`, value);`,
          filename: sourceFile,
        },
        {
          name: 'a dynamic name on a receiver that is not a style declaration',
          code: 'store.setProperty(key, value);',
          filename: sourceFile,
        },
        {
          name: 'removing a custom property is a release, not a write',
          code: "element.style.removeProperty('--drawer-float');",
          filename: sourceFile,
        },
        {
          name: 'reading a custom property',
          code: "const value = element.style.getPropertyValue('--sidebar-panel-width');",
          filename: sourceFile,
        },
        {
          name: 'a React style object is rendered, not written at pointer rate',
          code: "const style = { '--sidebar-width': width };",
          filename: sourceFile,
        },
        {
          name: 'unit tests set fixture state',
          code: "tabs.style.setProperty('--scroll-fade-size', '42px');",
          filename: unitTest,
        },
        {
          name: 'browser tests set fixture state',
          code: "document.documentElement.style.setProperty('--wait-offset', offset);",
          filename: browserTest,
        },
        {
          name: 'end-to-end specs set fixture state',
          code: "probe.style.setProperty('--probe', 'round');",
          filename: endToEnd,
        },
        {
          name: 'the rule option extends the allowlist',
          code: "shell.style.setProperty('--sidebar-panel-width', widthValue);",
          filename: sourceFile,
          options: [{ allowlist: ['apps/ui/app/components/layout/**'] }],
        },
      ],
      invalid: [
        {
          name: 'a custom property literal on a style declaration',
          code: "shell.style.setProperty('--sidebar-panel-width', widthValue);",
          filename: sourceFile,
          errors: [{ messageId: 'customProperty', data: { name: '--sidebar-panel-width' } }],
        },
        {
          name: 'a custom property literal through optional chaining',
          code: "shellRef.current?.style.setProperty('--sidebar-panel-width', widthValue);",
          filename: sourceFile,
          errors: [{ messageId: 'customProperty', data: { name: '--sidebar-panel-width' } }],
        },
        {
          name: 'a custom property literal on a declaration held in a variable',
          code: "const style = element.style; style.setProperty('--x', '1');",
          filename: sourceFile,
          errors: [{ messageId: 'customProperty', data: { name: '--x' } }],
        },
        {
          name: 'a template literal that starts a custom property',
          code: `element.style.setProperty(\`--lane-\${index}\`, value);`,
          filename: sourceFile,
          errors: [{ messageId: 'customProperty', data: { name: '--lane-…' } }],
        },
        {
          name: 'a constant that resolves to a custom property',
          code: "const hueVariable = '--hue'; document.documentElement.style.setProperty(hueVariable, value);",
          filename: sourceFile,
          errors: [{ messageId: 'customProperty', data: { name: '--hue' } }],
        },
        {
          name: 'a name the rule cannot resolve, on a style declaration',
          code: "import { token } from './tokens.js'; document.documentElement.style.setProperty(token, value);",
          filename: sourceFile,
          errors: [{ messageId: 'unresolvedName' }],
        },
        {
          name: 'a computed setProperty member',
          code: "element.style['setProperty']('--x', '1');",
          filename: sourceFile,
          errors: [{ messageId: 'customProperty', data: { name: '--x' } }],
        },
        {
          name: 'a source file next to a test is not a test',
          code: "element.style.setProperty('--x', '1');",
          filename: 'apps/ui/app/lib/test-fixtures.ts',
          errors: [{ messageId: 'customProperty', data: { name: '--x' } }],
        },
        {
          name: 'no file is allowlisted by default: each write carries its own justified disable comment',
          code: "node.style.setProperty('--radix-collapsible-content-height', height);",
          filename: formerlyAllowlisted,
          errors: [{ messageId: 'customProperty', data: { name: '--radix-collapsible-content-height' } }],
        },
      ],
    });
  });
});
