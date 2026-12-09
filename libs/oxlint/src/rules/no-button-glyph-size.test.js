import { describe, it } from 'vitest';
import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { noButtonGlyphSizeRule } from './no-button-glyph-size.js';

const ruleTester = new RuleTester({
  languageOptions: {
    parser: tseslint.parser,
    parserOptions: { ecmaFeatures: { jsx: true } },
  },
});

const lucide = "import { Plus, Check } from 'lucide-react';\n";
const found = (token) => ({ messageId: 'violation', data: { found: token } });

describe('no-button-glyph-size', () => {
  it('reports an icon sized inside a Button and accepts glyph and stroke', () => {
    ruleTester.run('no-button-glyph-size', noButtonGlyphSizeRule, {
      valid: [
        { name: 'glyph on the Button', code: `${lucide}<Button glyph='lg'><Plus strokeWidth={1.25} /></Button>;` },
        { name: 'a non-icon child', code: "<Button><Avatar className='size-5' /></Button>;" },
        { name: 'an icon outside a Button', code: `${lucide}<span><Plus className='size-5' /></span>;` },
        {
          name: 'layout classes on the icon',
          code: `${lucide}<Button><Plus className='shrink-0 -rotate-90' /></Button>;`,
        },
      ],
      invalid: [
        {
          name: 'a sized lucide icon',
          code: `${lucide}<Button><Plus className='size-5' /></Button>;`,
          errors: [found('size-5')],
        },
        {
          name: 'a responsive size',
          code: `${lucide}<Button><Plus className={cn('max-md:size-4.5')} /></Button>;`,
          errors: [found('max-md:size-4.5')],
        },
        {
          name: 'an *Icon under a conditional',
          code: "<Button>{busy ? <Loader className='size-3' /> : <MoreIcon className='h-4 w-4' />}</Button>;",
          errors: [found('size-3'), found('h-4'), found('w-4')],
        },
        {
          name: 'a listed wrapper',
          options: [{ components: ['SidebarRowAction'] }],
          code: `${lucide}<SidebarRowAction><Check className='size-3.5' /></SidebarRowAction>;`,
          errors: [found('size-3.5')],
        },
      ],
    });
  });
});
