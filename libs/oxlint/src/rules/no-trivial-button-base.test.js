import { describe, it } from 'vitest';
import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { noTrivialButtonBaseRule } from './no-trivial-button-base.js';

const ruleTester = new RuleTester({
  languageOptions: {
    parser: tseslint.parser,
    parserOptions: { ecmaFeatures: { jsx: true } },
  },
});

const violation = { messageId: 'violation' };

describe('no-trivial-button-base', () => {
  it('reports a ButtonBase holding only a label or a lone icon', () => {
    ruleTester.run('no-trivial-button-base', noTrivialButtonBaseRule, {
      valid: [
        { name: 'Button with a label', code: '<Button>Save</Button>' },
        {
          name: 'a whole surface with its own content',
          code: '<ButtonBase><Thumbnail src={src} /><span>{name}</span></ButtonBase>',
        },
        { name: 'icon and label', code: '<ButtonBase><Icon /> Save</ButtonBase>' },
        { name: 'two icons', code: '<ButtonBase><Icon /><Chevron /></ButtonBase>' },
        { name: 'a lone element with children', code: '<ButtonBase><Card>{body}</Card></ButtonBase>' },
        { name: 'a computed child', code: '<ButtonBase>{renderPreview(item)}</ButtonBase>' },
        { name: 'asChild', code: '<ButtonBase asChild><a href="/x">Open</a></ButtonBase>' },
        { name: 'asChild with text', code: '<ButtonBase asChild>Open</ButtonBase>' },
        { name: 'no children', code: '<ButtonBase />' },
        { name: 'a lone element that is not an icon', code: '<ButtonBase><ContextChip item={item} /></ButtonBase>' },
        { name: 'a namespaced ButtonBase is not the component', code: '<Ui.ButtonBase>Save</Ui.ButtonBase>' },
      ],
      invalid: [
        { name: 'a text label', code: '<ButtonBase>Save</ButtonBase>', errors: [violation] },
        {
          name: 'a lone lucide glyph',
          code: "import { X } from 'lucide-react';\nconst a = <ButtonBase><X /></ButtonBase>;",
          errors: [violation],
        },
        { name: 'a string expression', code: "<ButtonBase>{'Save'}</ButtonBase>", errors: [violation] },
        { name: 'a label variable', code: '<ButtonBase>{label}</ButtonBase>', errors: [violation] },
        { name: 'a template literal', code: `<ButtonBase>{\`Save \${name}\`}</ButtonBase>`, errors: [violation] },
        { name: 'text and an expression', code: '<ButtonBase>Save {name}</ButtonBase>', errors: [violation] },
        { name: 'a lone icon', code: '<ButtonBase>\n  <Icon name="x" />\n</ButtonBase>', errors: [violation] },
        {
          name: 'a lone icon beside a comment',
          code: '<ButtonBase onClick={close}>{/* close */}<XIcon /></ButtonBase>',
          errors: [violation],
        },
      ],
    });
  });
});
