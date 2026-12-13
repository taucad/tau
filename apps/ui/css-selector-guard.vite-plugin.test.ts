// @vitest-environment node
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { build } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
// oxlint-disable-next-line eslint/no-restricted-imports -- Vite plugin test lives outside app aliases.
import { createCssSelectorGuard, findNonSubjectHas } from './css-selector-guard.vite-plugin.js';

/** The selectors of the non-subject rules the guard reports for a sheet. */
const reported = (css: string): string[] => findNonSubjectHas(css).map((rule) => rule.selector);

describe('findNonSubjectHas', () => {
  it('accepts a subject :has(), including one followed by a pseudo-element', () => {
    expect(reported('.a:has(.b){color:red}.c:has(>.d)::before{color:red}.e:not(:has(.f)){color:red}')).toEqual([]);
  });

  it('accepts a subject :has() that looks at later siblings, and combinators inside :has()', () => {
    expect(reported('.layer:has(~ * .x,~ .x){display:none}.row:has(> .a .b + .c){color:red}')).toEqual([]);
  });

  it('accepts a :has() in the last compound of an :is() that is itself in the last compound', () => {
    expect(reported('.a :is(.b:has(.c)){color:red}.a>:where(.b .c:has(.d)){color:red}')).toEqual([]);
  });

  it('reports a :has() followed by each kind of combinator', () => {
    expect(
      reported(
        [
          '.a:has(.b) .c{color:red}',
          '.a:has(.b)>.c{color:red}',
          '.a:has(.b)+.c{color:red}',
          '.a:has(.b)~.c{color:red}',
          ':root:has(.b) .c{color:red}',
        ].join(''),
      ),
    ).toEqual(['.a:has(.b) .c', '.a:has(.b)>.c', '.a:has(.b)+.c', '.a:has(.b)~.c', ':root:has(.b) .c']);
  });

  it('reports the Tailwind group-has-* shape, inside :is() and :where()', () => {
    const css = String.raw`.group-has-\[\:focus-visible\]\/row\:opacity-100:is(:where(.group\/row):has(:focus-visible) *){opacity:1}`;
    expect(findNonSubjectHas(css)).toEqual([
      expect.objectContaining({
        selector: String.raw`.group-has-\[\:focus-visible\]\/row\:opacity-100:is(:where(.group\/row):has(:focus-visible) *)`,
        // oxlint-disable-next-line tau-lint/no-non-subject-has -- The guard's own fixture: the class it must report.
        classes: ['group-has-[:focus-visible]/row:opacity-100', 'group/row'],
      }),
    ]);
  });

  it('reports a non-subject :has() at any depth of :is(), :where() and :not()', () => {
    expect(
      reported(
        [
          '.x:not(:is(:where(.a:has(.b) .c))){color:red}',
          '.y:is(.a:has(.b)) .c{color:red}',
          '.z:where(:not(.a:has(.b))) .c{color:red}',
        ].join(''),
      ),
    ).toHaveLength(3);
  });

  it('reports the has-[…]:[&_x] and in-[…:has(…)] shapes Tailwind emits', () => {
    const css = String.raw`.has-\[\>input\]\:\[\&_svg\]\:hidden:has(>input) svg{display:none}.in-\[\:root\:has\(\.open\)\]\:hidden:where(:root:has(.open) *){display:none}`;
    expect(reported(css)).toHaveLength(2);
  });

  it('reports a :has() made non-subject by a nested rule', () => {
    expect(reported('.a:has(.b){color:red;& .c{color:blue}.d{color:green}&.e{color:pink}}')).toEqual(['& .c', '.d']);
  });

  it('reports a :has() made non-subject by a nested rule whose & sits inside :where() or :is()', () => {
    expect(reported('.a:has(.b){:where(&) .c{color:red}}.d:has(.e){:is(.x,&)>.f{color:red}}')).toHaveLength(2);
    expect(reported('.a:has(.b){:where(&).c{color:red}}')).toEqual([]);
  });

  it('reads a selector whose attribute value holds an escaped quote and a brace', () => {
    expect(reported(String.raw`.a[data-x="&\"{&"]:has(.b) .c{color:red}`)).toEqual([
      String.raw`.a[data-x="&\"{&"]:has(.b) .c`,
    ]);
  });

  it('reports rules inside @media, @supports, @layer and @container', () => {
    const css = [
      '@media (hover:hover){.a:has(.b) .c{color:red}}',
      '@supports (display:grid){.a:has(.b) .c{color:red}}',
      '@layer utilities{.a:has(.b) .c{color:red}}',
      '@container (min-width:1px){.a:has(.b) .c{color:red}}',
    ].join('');
    expect(reported(css)).toHaveLength(4);
  });

  it('reports one entry per rule, with the whole selector list and its offending members', () => {
    const [rule, ...rest] = findNonSubjectHas('.ok,.a:has(.b) .c,.d:has(.e)~.f{color:red}');
    expect(rest).toEqual([]);
    expect(rule).toMatchObject({
      selector: '.ok,.a:has(.b) .c,.d:has(.e)~.f',
      offending: ['.a:has(.b) .c', '.d:has(.e)~.f'],
      line: 1,
      column: 1,
    });
  });

  it('gives the 1-based line and column of each rule', () => {
    const [rule] = findNonSubjectHas('.q{content:"→"}\n  .a:has(.b) .c{color:red}');
    expect(rule).toMatchObject({ line: 2, column: 3 });
  });

  it('allowlists the two dockview rules by exact selector, whatever their whitespace', () => {
    const dockview = [
      '.dv-tabs-and-actions-container:has(.dv-tabs-container--wrap) > .dv-pre-actions-container,',
      '.dv-tabs-and-actions-container:has(.dv-tabs-container--wrap) > .dv-left-actions-container,',
      '.dv-tabs-and-actions-container:has(.dv-tabs-container--wrap) > .dv-right-actions-container,',
      '.dv-tabs-and-actions-container:has(.dv-tabs-container--wrap) > .dv-void-container {\n  margin: 0;\n}\n',
      '.dv-tabs-and-actions-container.dv-groupview-header-vertical:has(.dv-tabs-container--wrap) > .dv-scrollable {\n  flex: 1;\n}\n',
    ].join('\n');
    expect(findNonSubjectHas(dockview)).toEqual([]);
    expect(findNonSubjectHas(dockview.replaceAll(' > ', '>').replaceAll(',\n', ','))).toEqual([]);
  });

  it('allowlists the dockview rule that Vite minifies into one :is() list, and nothing else in that form', () => {
    const minified =
      ':is(.dv-tabs-and-actions-container:has(.dv-tabs-container--wrap)>.dv-pre-actions-container,.dv-tabs-and-actions-container:has(.dv-tabs-container--wrap)>.dv-left-actions-container,.dv-tabs-and-actions-container:has(.dv-tabs-container--wrap)>.dv-right-actions-container,.dv-tabs-and-actions-container:has(.dv-tabs-container--wrap)>.dv-void-container){margin:0}';
    expect(findNonSubjectHas(minified)).toEqual([]);
    expect(reported(':is(.a:has(.b)>.c,.d:has(.e)>.f){margin:0}')).toEqual([':is(.a:has(.b)>.c,.d:has(.e)>.f)']);
  });

  it('does not allowlist a dockview selector that gained a member', () => {
    const css =
      '.dv-tabs-and-actions-container.dv-groupview-header-vertical:has(.dv-tabs-container--wrap)>.dv-scrollable,.dv-x:has(.y) .z{flex:1}';
    expect(reported(css)).toHaveLength(1);
  });
});

describe('createCssSelectorGuard', () => {
  let root: string;

  beforeAll(() => {
    root = mkdtempSync(path.join(tmpdir(), 'tau-css-selector-guard-'));
    writeFileSync(path.join(root, 'clean.css'), '.a:has(.b){color:red}\n');
    writeFileSync(path.join(root, 'dirty.css'), '.ok{color:red}\n.frame:has(.lane) .composer{display:none}\n');
  });

  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
  });

  const buildWith = async (entry: string): Promise<void> => {
    writeFileSync(path.join(root, 'main.js'), `import './${entry}';\n`);
    await build({
      root,
      configFile: false,
      logLevel: 'silent',
      plugins: [createCssSelectorGuard()],
      build: { outDir: path.join(root, 'dist'), write: false, rollupOptions: { input: path.join(root, 'main.js') } },
    });
  };

  it('lets a build with only subject :has() through', async () => {
    await expect(buildWith('clean.css')).resolves.toBeUndefined();
  });

  it('fails the build on a non-subject :has(), naming the selector, the asset and the S1 ladder', async () => {
    const failure = buildWith('dirty.css');
    await expect(failure).rejects.toThrow('.frame:has(.lane) .composer');
    await expect(failure).rejects.toThrow(/assets\/main-[\w-]+\.css:\d+:\d+/u);
    await expect(failure).rejects.toThrow('S1');
  });
});
