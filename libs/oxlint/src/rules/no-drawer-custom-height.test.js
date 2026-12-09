import { describe, it } from 'vitest';
import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { noDrawerCustomHeightRule } from './no-drawer-custom-height.js';

const ruleTester = new RuleTester({
  languageOptions: {
    parser: tseslint.parser,
    parserOptions: { ecmaFeatures: { jsx: true } },
  },
});

describe('no-drawer-custom-height', () => {
  it("reports a drawer's own snaps and heights and accepts the primitive's", () => {
    ruleTester.run('no-drawer-custom-height', noDrawerCustomHeightRule, {
      valid: [
        {
          name: 'the primitive owns the snaps',
          code: '<Drawer open={isOpen}><DrawerContent placement="floating" /></Drawer>',
        },
        { name: 'opening at 50%', code: '<Drawer activeSnapPoint={0.5} />' },
        { name: 'a content-fitted choice list', code: "<DrawerContent fit='content'><DrawerList /></DrawerContent>" },
        {
          name: 'a content root that fills the box it is given',
          code: "<DrawerContent><div className='flex h-full min-h-0 flex-col' /></DrawerContent>",
        },
        { name: 'a desktop-only height', code: "<DrawerContent className='md:max-h-96' />" },
        {
          name: 'rows at the touch row height',
          code: "<DrawerContent className='[&_li]:min-h-touch-row min-h-touch-row' />",
        },
        {
          name: 'a height deeper than the content root',
          code: "<DrawerContent><DrawerBar /><div><div className='h-40' /></div></DrawerContent>",
        },
      ],
      invalid: [
        {
          name: 'snap points of its own',
          code: '<Drawer snapPoints={[0.4, 0.9]} />',
          errors: [{ messageId: 'snapPoints' }],
        },
        {
          name: 'opening at full',
          code: '<Drawer activeSnapPoint={1} />',
          errors: [{ messageId: 'activeSnapPoint' }],
        },
        {
          name: 'a controlled opening snap',
          code: '<Drawer activeSnapPoint={snap} setActiveSnapPoint={setSnap} />',
          errors: [{ messageId: 'activeSnapPoint' }],
        },
        {
          name: 'a height on DrawerContent',
          code: "<DrawerContent className={cn('h-[min(78dvh,48rem)] bg-sidebar')} />",
          errors: [{ messageId: 'heightClass', data: { found: 'h-[min(78dvh,48rem)]' } }],
        },
        {
          name: 'a max height under a vaul variant',
          code: "<DrawerContent className='data-[vaul-drawer-direction=bottom]:max-h-[90dvh]' />",
          errors: [{ messageId: 'heightClass' }],
        },
        {
          name: "an inline height on the drawer's content root",
          code: "<DrawerContent><div style={{ height: '60dvh' }} /></DrawerContent>",
          errors: [{ messageId: 'heightStyle', data: { found: 'height' } }],
        },
        {
          name: 'a max height on the content root',
          code: "<DrawerContent><section className='max-h-80 overflow-auto' /></DrawerContent>",
          errors: [{ messageId: 'heightClass', data: { found: 'max-h-80' } }],
        },
      ],
    });
  });
});
