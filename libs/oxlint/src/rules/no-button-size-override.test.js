import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { noButtonSizeOverrideRule } from './no-button-size-override.js';
import { readButtonCeilingManifest, resetButtonCeilingCaches } from '../utils/button-ceiling.utils.js';

const ruleTester = new RuleTester({
  languageOptions: {
    parser: tseslint.parser,
    parserOptions: { ecmaFeatures: { jsx: true } },
  },
});

const found = (token) => ({ messageId: 'violation', data: { found: token } });
const importButton = "import { Button, buttonVariants } from '@taucad/ui/components/button';\n";

/** A throwaway workspace project: `package.json`, a manifest and the files its lines name. */
const workspace = mkdtempSync(path.join(tmpdir(), 'no-button-size-override-'));
const project = (name, manifest, files) => {
  const root = path.join(workspace, name);
  mkdirSync(path.join(root, 'src'), { recursive: true });
  writeFileSync(path.join(root, 'package.json'), '{}');
  if (manifest !== undefined) {
    writeFileSync(path.join(root, 'button-override.ceiling.json'), manifest);
  }
  for (const file of files) {
    writeFileSync(path.join(root, file), '');
  }
  return root;
};
const held = project(
  'held',
  JSON.stringify({ 'src/held.tsx': { overrides: 2, reason: 'a fixed-width select-style trigger' } }),
  ['src/held.tsx'],
);

beforeEach(() => {
  resetButtonCeilingCaches();
});

afterAll(() => {
  rmSync(workspace, { recursive: true, force: true });
});

describe('no-button-size-override', () => {
  it('reports geometry by any route and accepts layout and state', () => {
    ruleTester.run('no-button-size-override', noButtonSizeOverrideRule, {
      valid: [
        { name: 'size only', code: "<Button size='icon-dense' />" },
        { name: 'layout width', code: "<Button className='w-full justify-start' />" },
        { name: 'fills the row', code: "<Button className='max-md:h-full' />" },
        { name: 'colour, gap, visibility', code: "<Button className='gap-2 text-muted-foreground max-md:hidden' />" },
        {
          name: "a listed wrapper's own className",
          options: [{ components: ['Row'] }],
          code: "function Row({ className }) { return <Button className={cn('shrink-0', className)} />; }",
        },
        { name: 'not a Button', code: "<div className='h-8 px-2 text-sm' />" },
        { name: 'a rest-props spread', code: 'function Row({ ...rest }) { return <Button {...rest} />; }' },
        {
          name: 'a same-file props object without geometry',
          code: "const props = { variant: 'ghost', size: 'dense', className: 'shrink-0' }; <Button {...props} />;",
        },
        { name: 'nestedActionClass alone', code: "<button className={cn(nestedActionClass, 'shrink-0')} />" },
        { name: 'a props object outside a Button file', code: "export const p = { size: 'sm', className: 'h-7' };" },
      ],
      invalid: [
        { name: 'a responsive height', code: "<Button className='md:h-9' />", errors: [found('md:h-9')] },
        {
          name: 'phone and touch sizes',
          code: "<Button className='max-md:size-(--control-size) md:pointer-coarse:size-9' />",
          errors: [found('max-md:size-(--control-size)'), found('md:pointer-coarse:size-9')],
        },
        {
          name: 'radius',
          code: "<Button className={cn('rounded-full', 'rounded-l-none', 'md:pointer-coarse:rounded-[calc(var(--spacing)*3)]')} />",
          errors: [
            found('rounded-full'),
            found('rounded-l-none'),
            found('md:pointer-coarse:rounded-[calc(var(--spacing)*3)]'),
          ],
        },
        { name: 'an svg selector', code: "<Button className='[&_svg]:size-5' />", errors: [found('[&_svg]:size-5')] },
        {
          name: 'through a same-file constant',
          code: "const c = 'size-6 shrink-0'; <Button className={c} />;",
          errors: [found('size-6')],
        },
        {
          name: "through nestedActionVariants' className",
          code: "const c = nestedActionVariants({ className: 'size-6' }); <Button className={cn(c, 'x')} />;",
          errors: [found('size-6')],
        },
        {
          name: 'beside nestedActionClass on a raw button',
          code: "<button className={cn(nestedActionClass, 'size-6')} />",
          errors: [found('size-6')],
        },
        {
          name: 'an imported constant',
          code: "import { c } from './styles.js'; <Button className={c} />;",
          errors: [{ messageId: 'unresolved' }],
        },
        {
          name: 'a spread of an imported object',
          code: "import { importedProps } from './styles.js'; <Button {...importedProps} />;",
          errors: [{ messageId: 'unresolved' }],
        },
        {
          name: 'a props object in a Button file',
          code: `${importButton}export const p = { variant: 'ghost', size: 'dense', className: 'md:pointer-coarse:h-(--control-size)' };`,
          errors: [found('md:pointer-coarse:h-(--control-size)')],
        },
        {
          name: 'an unlisted wrapper',
          code: 'function Row({ className }) { return <Button className={className} />; }',
          errors: [{ messageId: 'unlistedWrapper', data: { component: 'Row' } }],
        },
        {
          name: "buttonVariants' className and its cn siblings",
          code: "buttonVariants({ size: 'xs', className: 'pr-3' }); cn(buttonVariants(), 'h-6 p-0');",
          errors: [found('pr-3'), found('h-6'), found('p-0')],
        },
        {
          name: 'a listed wrapper',
          options: [{ components: ['SidebarRowAction'] }],
          code: "<SidebarRowAction className='size-9' />",
          errors: [found('size-9')],
        },
        {
          name: 'text size and padding',
          code: "<Button className='px-2 text-xs text-[13px] leading-5' />",
          errors: [found('px-2'), found('text-xs'), found('text-[13px]'), found('leading-5')],
        },
        {
          name: 'a disable comment excepts nothing',
          code: "// oxlint-disable-next-line tau-lint/no-button-size-override -- reason\n<Button className='h-7' />;",
          errors: [{ messageId: 'inlineDisable' }, found('h-7')],
        },
      ],
    });
  });

  it('holds a file at its ceiling and asks to lower it below', () => {
    ruleTester.run('no-button-size-override', noButtonSizeOverrideRule, {
      valid: [
        { name: 'at the ceiling', filename: path.join(held, 'src/held.tsx'), code: "<Button className='h-7 w-36' />" },
      ],
      invalid: [
        {
          name: 'over the ceiling',
          filename: path.join(held, 'src/held.tsx'),
          code: "<Button className='h-7 w-36 px-1' />",
          errors: [found('h-7'), found('w-36'), found('px-1')],
        },
        {
          name: 'under the ceiling',
          filename: path.join(held, 'src/held.tsx'),
          code: "<Button className='h-7' />",
          errors: [{ messageId: 'lowerCeiling' }],
        },
      ],
    });
  });

  it('reads a manifest and lists its problems', () => {
    const root = project('shapes', undefined, ['src/a.tsx', 'src/b.tsx']);
    const { problems } = readButtonCeilingManifest(
      JSON.stringify({
        'src/b.tsx': { overrides: 1 },
        'src/a.tsx': { overrides: 0, reason: 'short' },
        'src/gone.tsx': { glyphs: 1 },
      }),
      root,
    );
    expect(problems).toStrictEqual([
      'src/a.tsx: overrides must be a positive integer; drop it when it reaches 0',
      'src/a.tsx: a reason must name the technical constraint in at least 20 characters',
      'src/a.tsx: lines must be sorted by path',
      'src/gone.tsx: a line whose file does not exist; delete it, or carry it to the moved path',
    ]);
  });
});
