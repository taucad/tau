import { describe, it } from 'vitest';
import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { noOpenStateDataAttributeRule } from './no-open-state-data-attribute.js';

const ruleTester = new RuleTester({
  languageOptions: {
    parser: tseslint.parser,
    parserOptions: { ecmaFeatures: { jsx: true } },
  },
});

describe('no-open-state-data-attribute', () => {
  it('reports data-state open tints on triggers and accepts expanded sections', () => {
    ruleTester.run('no-open-state-data-attribute', noOpenStateDataAttributeRule, {
      valid: [
        {
          name: 'policy CORRECT: trigger-open with the ring',
          code: "<Button className='hover:bg-accent trigger-open:bg-accent trigger-open:inset-ring-[1.5px] trigger-open:inset-ring-(--trigger-open-ring)' />",
        },
        {
          name: 'review A6: a right-clicked row inside a ContextMenuTrigger',
          code: "<ContextMenuTrigger asChild><div className='data-[state=open]:bg-sidebar-accent' /></ContextMenuTrigger>",
        },
        {
          name: 'review A6: a collapsible parameter group card',
          code: "<Collapsible className='data-[state=open]:border-border data-[state=open]:bg-background' />",
        },
        {
          name: "review A6: a pane's expanded header",
          code: "<div className='data-[state=open]:bg-card data-[state=open]:hover:bg-sidebar-accent' />",
        },
        {
          name: 'review A6: a navigation-menu trigger',
          code: "<NavigationMenuTrigger className='data-[state=open]:bg-accent/50 data-[state=open]:text-accent-foreground' />",
        },
        { name: 'a collapsible trigger', code: "<CollapsibleTrigger className='data-[state=open]:bg-accent' />" },
        {
          name: 'an open-state border on a trigger is not a tint',
          code: "<Button className='data-[state=open]:rounded-b-none' />",
        },
        { name: 'a dynamic className', code: '<Button className={className} />' },
        {
          name: "another function's constant of the same name",
          code: "function A() { const classes = 'data-[state=open]:bg-accent'; return classes; }\nfunction B({ classes }) { return <Button className={classes} />; }",
        },
      ],
      invalid: [
        {
          name: 'policy INCORRECT: data-state fill on a Button',
          code: "<Button className='hover:bg-accent data-[state=open]:bg-accent' />",
          errors: [{ messageId: 'violation', data: { found: 'data-[state=open]:bg-accent' } }],
        },
        {
          name: 'policy INCORRECT: gated on hover',
          code: "<SidebarMenuButton className='data-[state=open]:hover:bg-sidebar-accent' />",
          errors: [{ messageId: 'violation', data: { found: 'data-[state=open]:hover:bg-sidebar-accent' } }],
        },
        {
          name: 'the child of a menu trigger',
          code: "<DropdownMenuTrigger asChild><button className={cn('px-2', 'data-[state=open]:text-foreground')} /></DropdownMenuTrigger>",
          errors: [{ messageId: 'violation', data: { found: 'data-[state=open]:text-foreground' } }],
        },
        {
          name: 'an element that declares a popup',
          code: "<span aria-haspopup='menu' className='max-md:data-[state=open]:bg-muted' />",
          errors: [{ messageId: 'violation' }],
        },
        {
          name: 'through a same-file constant',
          code: "const triggerClassName = 'gap-1 data-[state=open]:bg-accent';\nconst x = <Button className={triggerClassName} />;",
          errors: [{ messageId: 'violation', data: { found: 'data-[state=open]:bg-accent' } }],
        },
        {
          name: 'through a constant declared below the component',
          code: "function Bar() { return <Button className={triggerClassName} />; }\nconst triggerClassName = 'data-[state=open]:bg-muted';",
          errors: [{ messageId: 'violation', data: { found: 'data-[state=open]:bg-muted' } }],
        },
      ],
    });
  });
});
