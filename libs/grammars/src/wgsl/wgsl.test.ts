import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { LRLanguage, LanguageSupport } from '@codemirror/language';
import { TreeFragment } from '@lezer/common';
import type { Input, Tree } from '@lezer/common';
import { highlightTree } from '@lezer/highlight';
import { describe, expect, it } from 'vitest';
import { highlightLines } from '#highlight.js';
import { tauHighlighter } from '#highlighter.js';
import { wesl, weslLanguage, wgsl, wgslLanguage } from '#wgsl/index.js';
import { wgslFixtures } from '#wgsl/wgsl-fixtures.js';

type Dialect = 'wgsl' | 'wesl';

const languages: Readonly<Record<Dialect, LRLanguage>> = { wgsl: wgslLanguage, wesl: weslLanguage };
const supports: Readonly<Record<Dialect, LanguageSupport>> = { wgsl: wgsl(), wesl: wesl() };

const parse = (dialect: Dialect, source: string): Tree => languages[dialect].parser.parse(source);

const errorCount = (tree: Tree): number => {
  let errors = 0;
  tree.iterate({
    enter(node) {
      if (node.type.isError) {
        errors++;
      }
    },
  });
  return errors;
};

/** Every node of the given names, as `Name:text`, in document order. */
const nodes = (tree: Tree, source: string, names: readonly string[]): string[] => {
  const found: string[] = [];
  tree.iterate({
    enter(node) {
      if (names.includes(node.name)) {
        found.push(`${node.name}:${source.slice(node.from, node.to)}`);
      }
    },
  });
  return found;
};

const tokens = (dialect: Dialect, source: string): Array<readonly [string, string]> =>
  highlightLines(source, supports[dialect])
    .flat()
    .map((segment) => [segment.text, segment.className] as const);

/** Whether some segment class list holds every class of `className`. */
const hasClasses = (found: readonly string[], className: string): boolean =>
  found.some((classNames) => className.split(' ').every((name) => classNames.split(' ').includes(name)));

const highlightRuns = (tree: Tree): string[] => {
  const runs: string[] = [];
  highlightTree(tree, tauHighlighter, (from, to, classes) => {
    runs.push(`${String(from)}-${String(to)}:${classes}`);
  });
  return runs;
};

/** The input CodeMirror gives a parser: one chunk per line, and one per line break. */
const lineChunkInput = (source: string): Input => ({
  length: source.length,
  lineChunks: true,
  chunk(from) {
    if (source[from] === '\n') {
      return '\n';
    }
    const end = source.indexOf('\n', from);
    return source.slice(from, end === -1 ? source.length : end);
  },
  read: (from, to) => source.slice(from, to),
});

const corpusDirectory = join(import.meta.dirname, 'corpus');

type SpecExample = Readonly<{
  id: string;
  heading: string;
  scope: 'global' | 'function' | 'type';
  expectError: boolean;
  program: string;
}>;

/** The code examples of the WGSL specification; see the notice in the file. */
const specExamples = (
  JSON.parse(readFileSync(join(corpusDirectory, 'spec-examples.json'), 'utf8')) as { examples: SpecExample[] }
).examples;

/** Tau's field contract v0: the example model, its lowered modules and the `tau` library. */
const contractFiles = [
  'model.wgsl',
  'module.wgsl',
  'module-with-reference-glue.wgsl',
  ...readdirSync(join(corpusDirectory, 'contract-v0', 'lib')).map((name) => `lib/${name}`),
];

const readContract = (path: string): string => readFileSync(join(corpusDirectory, 'contract-v0', path), 'utf8');

describe('wgsl grammar', () => {
  describe.each(['wgsl', 'wesl'] as const)('%s fixture', (dialect) => {
    const fixture = wgslFixtures[dialect];
    const { parser } = languages[dialect];

    it('should parse without error nodes', () => {
      expect(errorCount(parser.parse(fixture.source))).toBe(0);
    });

    it.each(fixture.expect)('should highlight %j as %s', (text, className) => {
      const classes = tokens(dialect, fixture.source)
        .filter(([segment]) => segment === text)
        .map(([, classNames]) => classNames);
      expect(hasClasses(classes, className), `classes for ${text}: ${JSON.stringify(classes)}`).toBe(true);
    });

    it('should reparse an edit incrementally to the same highlighting as a fresh parse', () => {
      const { source } = fixture;
      const tree = parser.parse(source);
      const positions = [0, Math.floor(source.length / 3), Math.floor(source.length / 2), source.length];
      // Also edit next to every template list delimiter, where the tokenizer reads ahead.
      for (let at = source.indexOf('<'); at !== -1; at = source.indexOf('<', at + 1)) {
        positions.push(at, at + 1);
      }
      for (const at of positions) {
        for (const insert of ['x', '\n', '"', '/*', '(', '<', '>', ';']) {
          const edited = source.slice(0, at) + insert + source.slice(at);
          const fragments = TreeFragment.applyChanges(TreeFragment.addTree(tree), [
            { fromA: at, toA: at, fromB: at, toB: at + insert.length },
          ]);
          expect(highlightRuns(parser.parse(edited, fragments)), `insert ${insert} at ${String(at)}`).toEqual(
            highlightRuns(parser.parse(edited)),
          );
        }
      }
    });

    it('should keep highlighting through unterminated strings and comments', () => {
      for (const tail of ['\n"unfinished', "\n'unfinished", '\n/* unfinished', '\n(((']) {
        const lines = highlightLines(fixture.source + tail, supports[dialect]);
        expect(lines.map((line) => line.map((segment) => segment.text).join('')).join('\n')).toBe(
          fixture.source + tail,
        );
        expect(lines.flat().some((segment) => segment.className !== '')).toBe(true);
      }
    });

    it('should parse CodeMirror line chunks to the same tree as a string', () => {
      const tree = parser.parse(lineChunkInput(fixture.source));
      expect(errorCount(tree)).toBe(0);
      expect(highlightRuns(tree)).toEqual(highlightRuns(parser.parse(fixture.source)));
    });
  });

  describe('specification examples', () => {
    const valid = specExamples.filter((example) => !example.expectError);

    it('should hold every example block of the specification', () => {
      expect(specExamples).toHaveLength(126);
      expect(valid).toHaveLength(119);
    });

    it.each(valid.map((example) => [example.id, example.heading, example] as const))(
      'should parse %s (%s) without error nodes',
      (_id, _heading, example) => {
        expect(errorCount(parse('wgsl', example.program))).toBe(0);
        expect(errorCount(parse('wesl', example.program))).toBe(0);
        expect(errorCount(wgslLanguage.parser.parse(lineChunkInput(example.program)))).toBe(0);
      },
    );
  });

  describe('contract files', () => {
    it.each(contractFiles)('should parse %s without error nodes in the wesl dialect', (path) => {
      const source = readContract(path);
      expect(errorCount(parse('wesl', source))).toBe(0);
      expect(errorCount(weslLanguage.parser.parse(lineChunkInput(source)))).toBe(0);
    });

    it.each(contractFiles.filter((path) => path !== 'model.wgsl'))(
      'should parse %s as plain WGSL, since it has no imports',
      (path) => {
        expect(errorCount(parse('wgsl', readContract(path)))).toBe(0);
      },
    );

    it('should reject the imports of model.wgsl outside the wesl dialect', () => {
      expect(errorCount(parse('wgsl', readContract('model.wgsl')))).toBeGreaterThan(0);
    });

    it('should highlight the contract model', () => {
      const highlighted = tokens('wesl', readContract('model.wgsl'));
      expect(highlighted).toContainEqual(['import', 'tok-keyword']);
      expect(highlighted).toContainEqual(['tau', 'tok-type']);
      expect(highlighted).toContainEqual(['// @param min=30 max=90 step=1 unit=mm', 'tok-comment']);
      expect(highlighted).toContainEqual(['override', 'tok-keyword']);
      expect(highlighted).toContainEqual(['width', 'tok-variable']);
      expect(highlighted).toContainEqual(['vec3f', 'tok-type']);
      expect(highlighted).toContainEqual(['field', 'tok-function']);
      expect(highlighted).toContainEqual(['round_box', 'tok-function']);
      expect(highlighted).toContainEqual(['Material', 'tok-type']);
      expect(highlighted).toContainEqual(['60.0', 'tok-number']);
    });
  });

  describe('template lists', () => {
    const structure = (source: string, dialect: Dialect = 'wgsl'): string[] =>
      nodes(parse(dialect, source), source, ['TemplateArgs', 'VariableQualifier', 'BinaryExpression']);

    it.each([
      ['const x = vec3<f32>(a);', ['TemplateArgs:<f32>']],
      ['var a: array<vec4<f32>, 3>;', ['TemplateArgs:<vec4<f32>, 3>', 'TemplateArgs:<f32>']],
      ['var a: array<f32, 1 << 2>;', ['TemplateArgs:<f32, 1 << 2>', 'BinaryExpression:1 << 2']],
      ['const x = bitcast<u32>(y);', ['TemplateArgs:<u32>']],
      ['var<storage, read_write> a: array<u32>;', ['VariableQualifier:<storage, read_write>', 'TemplateArgs:<u32>']],
      ['var a: ptr<function, f32>;', ['TemplateArgs:<function, f32>']],
      ['var a: texture_2d<f32>;', ['TemplateArgs:<f32>']],
      [
        'const x = a < b || c > d;',
        ['BinaryExpression:a < b || c > d', 'BinaryExpression:a < b', 'BinaryExpression:c > d'],
      ],
      ['const x = (a < b) > c;', ['BinaryExpression:(a < b) > c', 'BinaryExpression:a < b']],
      ['const x = y >> 2;', ['BinaryExpression:y >> 2']],
      ['const x = a.b >= c.d;', ['BinaryExpression:a.b >= c.d']],
      [
        'var a: array<vec3<f32>,2>=array<vec3<f32>,2>();',
        ['TemplateArgs:<vec3<f32>,2>', 'TemplateArgs:<f32>', 'TemplateArgs:<vec3<f32>,2>', 'TemplateArgs:<f32>'],
      ],
      ['var a: array<vec3<f32>>=b;', ['TemplateArgs:<vec3<f32>>', 'TemplateArgs:<f32>']],
      // The notes of the specification's template list section.
      ['alias z = a<b<<c>;', ['TemplateArgs:<b<<c>', 'BinaryExpression:b<<c']],
      ['alias z = a<b<=c>;', ['TemplateArgs:<b<=c>', 'BinaryExpression:b<=c']],
      ['alias z = a<(b>=c)>;', ['TemplateArgs:<(b>=c)>', 'BinaryExpression:b>=c']],
      ['alias z = a<(b!=c)>;', ['TemplateArgs:<(b!=c)>', 'BinaryExpression:b!=c']],
      ['alias z = a<(b==c)>;', ['TemplateArgs:<(b==c)>', 'BinaryExpression:b==c']],
      ['const x = A ( B < C, D > ( E ) );', ['TemplateArgs:< C, D >']],
      ['var x: array<i32,select(2,3,a>b)>;', ['TemplateArgs:<i32,select(2,3,a>b)>', 'BinaryExpression:a>b']],
      ['alias z = a<1<<c<d>()>;', ['TemplateArgs:<1<<c<d>()>', 'BinaryExpression:1<<c<d>()', 'TemplateArgs:<d>']],
      ['const x = a /* < */ < /* > */ b;', ['BinaryExpression:a /* < */ < /* > */ b']],
      ['const x = array<f32, 2 /* > */>(1.0f, 2.0f);', ['TemplateArgs:<f32, 2 /* > */>']],
    ] as const)('should read %s as %j', (source, expected) => {
      const tree = parse('wgsl', source);
      expect(errorCount(tree)).toBe(0);
      expect(structure(source)).toEqual(expected);
    });

    it('should close a template list at the first `>` of its nesting depth, as the specification does', () => {
      // `a<b>c` holds the template list `<b>`, so the expression is an error; `(a < b) > c` is the comparison.
      const source = 'const x = a < b > c;';
      expect(structure(source)).toEqual(['TemplateArgs:< b >']);
      expect(errorCount(parse('wgsl', source))).toBeGreaterThan(0);
    });

    it('should not pair delimiters across an index expression', () => {
      const source = 'const x = a[b<d]>();';
      expect(structure(source)).toContain('BinaryExpression:b<d');
      expect(errorCount(parse('wgsl', source))).toBeGreaterThan(0);
    });

    it('should read a WESL path inside a template list', () => {
      const source = 'var a: array<tau::material::Material, 4>;';
      expect(errorCount(parse('wesl', source))).toBe(0);
      expect(structure(source, 'wesl')).toEqual(['TemplateArgs:<tau::material::Material, 4>']);
    });
  });

  describe('syntax', () => {
    it.each([
      ['nested block comments', '/* a /* b */ c */ const x = 1;'],
      ['an unterminated nested comment', 'const x = 1; /* a /* b */ c'],
      [
        'hex and decimal literals',
        'const a = array(0x1p3, 0X.8p-2f, 0x1.fp+4h, 0xffu, 1e-3f, .5, 5., 1f, 0i, 0x12., 3h);',
      ],
      [
        'attributes on members and parameters',
        'struct S { @location(0) @interpolate(flat, either) a: f32, @builtin(position) @invariant p: vec4f, @size(16) @align(8) b: f32 }' +
          ' @vertex fn v(@builtin(vertex_index) i: u32, @location(0) p: vec3f) -> @builtin(position) vec4f { return vec4f(p, 1); }',
      ],
      [
        'entry points and resources',
        '@compute @workgroup_size(8, 8, 1) fn c(@builtin(global_invocation_id) id: vec3u) { }' +
          ' @fragment fn fs() -> @location(0) @blend_src(1) vec4f { discard; }' +
          ' @group(0) @binding(1) var<storage, read_write> buf: array<u32>; @id(3) override k: f32 = 1.0;' +
          ' @must_use fn g() -> i32 { return 1; } @diagnostic(off, derivative_uniformity) fn h() {}',
      ],
      ['a loop with continuing and break if', 'fn f() { loop { x++; continuing { x--; break if x > 3; } } }'],
      ['const_assert at both scopes', 'const_assert 1 < 2; fn f() { const_assert(x == 1); }'],
      [
        'directives',
        'diagnostic(off, derivative_uniformity); enable f16, dual_source_blending;' +
          ' requires packed_4x8_integer_dot_product; diagnostic(warning, chromium.unreachable_code);',
      ],
      [
        'pointers',
        'fn f(p: ptr<function, f32>) { *p = 1.0; let q = &x; let r = *q; (*p) += 1; let s = &a.b[2]; *&x = 3; }',
      ],
      ['phony assignment and call statements', 'fn f() { _ = g(); _ = x; g(); }'],
      ['switch clauses', 'fn f() { switch x { case 1, 2: { } case 3 { } case default, 4 { } default: { } } }'],
      [
        'for and while',
        'fn f() { for (var i = 0; i < 4; i++) { } for (;;) { } for (let a = 1; ; a += 1) {} for (f(); a<b; g()) {} while x < 3 { } }',
      ],
      [
        'if chains with attributes',
        'fn f() { if a { } else if b { } else { } @diagnostic(off, derivative_uniformity) if c { } }',
      ],
      [
        'compound assignment',
        'fn f() { a += 1; a -= 1; a *= 2; a /= 2; a %= 2; a &= 1; a |= 1; a ^= 1; a <<= 1; a >>= 1; a++; a--; }',
      ],
      [
        'operators',
        'fn f() { let a = v.xyz.rg; let b = m[0][1]; let c = -!~x; let d = a & b & c; let e = a | b; let g = (!a && b) || c;' +
          ' let h = a + b * c - d / e % f; let i = (a + b) << c; let j = (a < b) == c; }',
      ],
      [
        'identifiers outside ASCII',
        'fn f() { let Δέλτα = 1; let réflexion = 2; let Кызыл = 3; let 𐰓𐰏𐰇 = 4; let 朝焼け = 5; let سلام = 6; let 검정 = 7; let שָׁלוֹם = 8; let गुलाबी = 9; let փիրուզ = 10; }',
      ],
      ['empty statements and declarations', ';;; fn f() {;;}'],
      ['predeclared names as declared names', 'fn f(sampler: sampler) { var array = 1; let x = sampler; }'],
    ])('should parse %s', (_name, source) => {
      expect(errorCount(parse('wgsl', source))).toBe(0);
      expect(errorCount(parse('wesl', source))).toBe(0);
    });

    it.each([
      ['a shift of a sum', 'const x = a + b << c;'],
      ['chained shifts', 'const x = a >> 2u << 1;'],
      ['chained comparisons', 'const x = a < b == c;'],
      ['&& mixed with ||', 'const x = a && b || c;'],
      ['& mixed with |', 'const x = a & b | c;'],
      ['a bitwise operator on a sum', 'const x = a + b & c;'],
      ['a directive after a declaration', 'const x = 1; enable f16;'],
      ['break if outside continuing', 'fn f() { loop { break if x; } }'],
      ['a let without a value', 'fn f() { let x: f32; }'],
    ])('should reject %s, as the specification grammar does', (_name, source) => {
      expect(errorCount(parse('wgsl', source))).toBeGreaterThan(0);
    });

    it('should mark names WGSL does not allow without breaking the parse', () => {
      const source = 'fn f() { let type = 1; let __x = 2; let a→b = 3; let ok_1 = type; }';
      const tree = parse('wgsl', source);
      expect(nodes(tree, source, ['InvalidName'])).toEqual([
        'InvalidName:type',
        'InvalidName:__x',
        'InvalidName:a→b',
        'InvalidName:type',
      ]);
      expect(tokens('wgsl', source)).toContainEqual(['type', 'tok-invalid']);
      expect(tokens('wgsl', source)).toContainEqual(['ok_1', 'tok-variable']);
    });
  });

  describe('wesl dialect', () => {
    it.each([
      [
        'imports',
        'import a::b::{c, d as e}; import package::x::y; import super::super::z; import bevy::prelude::*; import foo;' +
          ' public import a::b; @if(x) import q::r; import a::{b::{c, d}, e, *};',
      ],
      [
        'qualified names',
        'fn f() { let a = tau::sdf::round_box(p); let b: tau::material::Material = package::util::g(); var c: array<tau::Thing, 4>;' +
          ' let d = super::x; a::b(); a::b::c = 1; }',
      ],
      [
        'conditional declarations',
        '@if(textured) @group(0) @binding(0) var t: texture_2d<f32>; @if(debug) { const A: u32 = 1; fn g() {} }' +
          ' @elif(x && !y) { const A = 2; } @else const A = 3; @compute @if(feature) fn main() { } @if(a) const_assert true;',
      ],
      [
        'conditional members and statements',
        'struct Ray { position: vec4f, @if(debug_mode && raytracing_enabled) ray_steps: u32, }' +
          ' fn main() -> vec4f { @if(a || (b && c)) let result = legacy_impl(); @else let result = modern();' +
          ' @if(a) { x++; } @else { x--; } @if(q) return x; @if (feature) (x)++; switch x { @if(a) case 1 { } @else default { } } }',
      ],
      [
        'conditional directives, module attributes and visibility',
        '@if(a) enable f16; @!wildcardable; public fn dot2(a: vec2f) -> f32 { return 1; } private const x = 1;' +
          ' var<private> y: f32; fn f(private: f32) { }',
      ],
    ])('should parse %s', (_name, source) => {
      expect(errorCount(parse('wesl', source))).toBe(0);
      expect(errorCount(parse('wgsl', source))).toBeGreaterThan(0);
    });

    it('should name the parts of a path', () => {
      const source = 'import tau::sdf::{round_box as rb};\nfn f() { return tau::sdf::sphere(p, package::k); }';
      const tree = parse('wesl', source);
      expect(nodes(tree, source, ['Namespace', 'ImportName', 'VariableName'])).toEqual([
        'Namespace:tau',
        'Namespace:sdf',
        'ImportName:round_box',
        'ImportName:rb',
        'Namespace:tau',
        'Namespace:sdf',
        'VariableName:sphere',
        'VariableName:p',
        'VariableName:k',
      ]);
    });

    it('should keep `private` an address space and a name', () => {
      const source = 'var<private> a: f32; fn f(private: f32) -> f32 { return private; }';
      expect(errorCount(parse('wesl', source))).toBe(0);
      expect(tokens('wesl', source).filter(([text]) => text === 'private')).toEqual([
        ['private', 'tok-keyword'],
        ['private', 'tok-variable'],
        ['private', 'tok-variable'],
      ]);
    });
  });

  describe('incomplete code', () => {
    it('should keep highlighting after an unclosed call', () => {
      const source =
        'fn a() {\n  let x = vec3<f32>(1.0, \n}\n\nfn b(p: vec3f) -> f32 {\n  return length(p) - 1.0;\n}\n';
      expect(errorCount(parse('wesl', source))).toBeGreaterThan(0);
      const highlighted = tokens('wesl', source);
      expect(highlighted).toContainEqual(['vec3', 'tok-type']);
      expect(highlighted).toContainEqual(['b', 'tok-function']);
      expect(highlighted).toContainEqual(['vec3f', 'tok-type']);
      expect(highlighted).toContainEqual(['return', 'tok-keyword']);
      expect(highlighted).toContainEqual(['length', 'tok-function']);
      expect(highlighted).toContainEqual(['1.0', 'tok-number']);
    });

    it('should keep highlighting after a half-typed import and a member without a type', () => {
      const source =
        'import tau::sdf::{round_box, \nstruct S {\n  a: f32,\n  b: \n}\n\n@fragment\nfn main() -> @location(0) vec4f {\n  return vec4f(round_box(p));\n}\n';
      expect(errorCount(parse('wesl', source))).toBeGreaterThan(0);
      const highlighted = tokens('wesl', source);
      expect(highlighted).toContainEqual(['import', 'tok-keyword']);
      expect(highlighted).toContainEqual(['struct', 'tok-keyword']);
      expect(highlighted).toContainEqual(['S', 'tok-type']);
      expect(highlighted).toContainEqual(['b', 'tok-property']);
      expect(highlighted).toContainEqual(['fragment', 'tok-meta']);
      expect(highlighted).toContainEqual(['main', 'tok-function']);
      expect(highlighted).toContainEqual(['round_box', 'tok-function']);
    });
  });

  it('should parse a large module without error nodes', () => {
    const unit = wgslFixtures.wgsl.source.slice(wgslFixtures.wgsl.source.indexOf('// Camera'));
    const source = Array.from({ length: 80 }, () => unit).join('\n');
    expect(source.length).toBeGreaterThan(150_000);
    expect(errorCount(parse('wgsl', source))).toBe(0);
  });
});
