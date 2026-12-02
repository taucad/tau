import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import ts from 'typescript';
import { describe, expect, it } from 'vitest';

import { cataloguePath, exportsOf, generateCommand, renderCatalogue, variantsOf } from '#generate-ui-components.js';

const workspaceRoot = resolve(import.meta.dirname, '../..');

const source = (text: string): ts.SourceFile =>
  ts.createSourceFile('fixture.tsx', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);

describe('ui component catalogue', () => {
  it('matches the committed docs/architecture/ui-components.md', () => {
    const committed = readFileSync(resolve(workspaceRoot, cataloguePath), 'utf8');
    const generated = renderCatalogue();
    if (committed !== generated) {
      expect.fail(
        `${cataloguePath} differs from the exports and doc comments of @taucad/ui and @taucad/ui-kit. Run \`${generateCommand}\` and commit the result.`,
      );
    }
  });
});

describe('exportsOf()', () => {
  it('reads named and declared exports with the first sentence of their doc comments', () => {
    const file = source(`
      /** Render a thing. It has more to say. */
      function Thing(): null { return null; }
      /** @public */
      const helper = 1;
      /** Thing options. */
      export type ThingProps = { readonly size?: 'sm' };
      export { Thing, helper as renamed };
    `);
    expect(exportsOf(file)).toEqual([
      { name: 'ThingProps', kind: 'type', summary: 'Thing options.' },
      { name: 'Thing', kind: 'value', summary: 'Render a thing.' },
      { name: 'renamed', kind: 'value', summary: undefined },
    ]);
  });
});

describe('variantsOf()', () => {
  it('reads cva axes, values and defaults', () => {
    const file = source(`
      const toneVariants = cva('base', {
        variants: { tone: { quiet: 'a', loud: 'b' }, inset: { true: 'c', false: '' } },
        defaultVariants: { tone: 'quiet', inset: false },
      });
    `);
    expect(variantsOf(file)).toEqual([
      {
        name: 'toneVariants',
        axes: [
          { axis: 'tone', values: ['quiet', 'loud'], fallback: 'quiet' },
          { axis: 'inset', values: ['true', 'false'], fallback: 'false' },
        ],
      },
    ]);
  });
});
