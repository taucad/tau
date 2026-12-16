// @vitest-environment node
/* eslint-disable @typescript-eslint/naming-convention -- WGSL names (`boss_height`, `m_width`) are snake_case. */
import { readFileSync } from 'node:fs';

import { checkFieldProgram, parseFieldProgram } from '@taucad/field-core';
import type { FieldProgram } from '@taucad/field-core';
import type { KernelIssue } from '@taucad/runtime/kernel';
import { parseWgsl, validate } from 'naga-wasm';
import { describe, expect, it } from 'vitest';

import { compileModel } from '#compile.js';
import { nagaValidator } from '#validator.js';
import type { CompileInput } from '#compile.js';

const naga = nagaValidator({ parseWgsl, validate });
const bracket = readFileSync(new URL('fixtures/bracket.wgsl', import.meta.url), 'utf8');
const terrain = readFileSync(new URL('fixtures/terrain.wgsl', import.meta.url), 'utf8');
/** The 4 x 4 x 4 `r8` texture `terrain.wgsl` samples. */
const noise = new Uint8Array(64).map((_, index) => (index * 37) % 256);

const compile = async (
  files: Readonly<Record<string, string>>,
  options: Readonly<{
    entry?: string;
    parameters?: Record<string, unknown>;
    binary?: Record<string, Uint8Array<ArrayBuffer>>;
  }> = {},
) =>
  compileModel({
    entry: options.entry ?? 'model.wgsl',
    files: new Map(Object.entries(files)),
    parameters: options.parameters ?? {},
    readFile: async (path) => {
      const bytes = options.binary?.[path];
      if (!bytes) {
        throw new Error(`missing ${path}`);
      }
      return new Uint8Array(bytes);
    },
    validate: naga,
  });

const program = async (...input: Parameters<typeof compile>): Promise<FieldProgram> => {
  const result = await compile(...input);
  if ('issues' in result) {
    throw new Error(result.issues.map((issue) => issue.message).join('\n'));
  }
  return parseFieldProgram(result.content);
};

const issues = async (...input: Parameters<typeof compile>): Promise<readonly KernelIssue[]> => {
  const result = await compile(...input);
  if (!('issues' in result)) {
    throw new Error('expected issues');
  }
  return result.issues;
};

/** An entry whose field comes from `other.wgsl`. */
const importsOther = [
  'import package::other::g;',
  'const bounds_min = vec3f(-1.0, -1.0, -1.0);',
  'const bounds_max = vec3f(1.0, 1.0, 1.0);',
  'fn field(p: vec3f) -> f32 { return g(p); }',
].join('\n');

/** The bracket with one authored line replaced; lines are 1-based. */
const withLine = (line: number, text: string): string => {
  const lines = bracket.split('\n');
  lines[line - 1] = text;
  return lines.join('\n');
};

describe('compileModel', () => {
  it('turns the contract bracket into a checked field envelope with prefixed names and slots', async () => {
    const result = await program({ 'model.wgsl': bracket }, { parameters: { width: 72 } });

    expect(checkFieldProgram(result)).toEqual([]);
    expect(result.module.entries).toEqual({ field: 'm_field', material: 'm_material' });
    expect(result.uniforms.members.map(({ name, pointer, type }) => ({ name, pointer, type }))).toEqual([
      { name: 'm_width', pointer: '/width', type: 'f32' },
      { name: 'm_boss_height', pointer: '/boss_height', type: 'f32' },
      { name: 'm_hole_diameter', pointer: '/hole_diameter', type: 'f32' },
      { name: 'm_blend', pointer: '/blend', type: 'f32' },
    ]);
    expect(result.uniforms.values).toEqual({ m_width: 72, m_boss_height: 12, m_hole_diameter: 10, m_blend: 4 });
    expect(result.bounds).toEqual({ min: [-46, -21, -9], max: [46, 21, 39], quality: 'declared' });
    expect(result.distance).toEqual({ quality: 'bound', stepScale: 1 });
    expect(result.module.code).toContain('var<private> m_width: f32;');
    expect(result.module.code).toContain('fn m_round_box(');
    expect(result.module.code).toContain('mix(a.color, b.color, t)');
    expect(result.module.code).not.toMatch(/\bfn field\(/u);
    expect(result.module.code).not.toContain('override');
  });

  it('maps every module line of the model back to its authored line', async () => {
    const result = await program({ 'model.wgsl': bracket });
    const lines = result.module.code.split('\n');
    const fieldLine = lines.findIndex((text) => text.startsWith('fn m_field(')) + 1;
    const span = result.sources?.find(({ at, count }) => fieldLine >= at && fieldLine < at + count);

    expect(span?.file).toBe('model.wgsl');
    expect(span!.line + (fieldLine - span!.at)).toBe(
      bracket.split('\n').findIndex((text) => text.startsWith('fn field(')) + 1,
    );
  });

  it('keeps the module hash across parameter values and changes the values hash', async () => {
    const first = await program({ 'model.wgsl': bracket });
    const second = await program({ 'model.wgsl': bracket }, { parameters: { width: 80 } });

    expect(second.module.hash).toBe(first.module.hash);
    expect(second.uniforms.hash).not.toBe(first.uniforms.hash);
  });

  it('links a project file through a package import', async () => {
    const result = await program(
      {
        'parts/main.wgsl': [
          'import package::shapes::ball;',
          'const bounds_min = vec3f(-2.0, -2.0, -2.0);',
          'const bounds_max = vec3f(2.0, 2.0, 2.0);',
          'fn field(p: vec3f) -> f32 { return ball(p); }',
        ].join('\n'),
        'parts/shapes.wgsl': 'fn ball(p: vec3f) -> f32 {\n  return length(p) - 1.0;\n}\n',
      },
      { entry: 'parts/main.wgsl' },
    );

    expect(result.module.code).toContain('fn m_ball(');
    expect(result.sources?.map(({ file }) => file)).toEqual(
      expect.arrayContaining(['parts/main.wgsl', 'parts/shapes.wgsl']),
    );
  });

  it('reports a syntax error from the linker at the authored line', async () => {
    const [issue] = await issues({ 'model.wgsl': withLine(36, '  return subtract_sharp(body hole(p));') });

    expect(issue).toMatchObject({
      code: 'SHADER_INVALID',
      location: { fileName: 'model.wgsl', startLineNumber: 36, startColumn: 30 },
    });
  });

  it('reports an unknown name at its authored line and column', async () => {
    const [issue] = await issues({ 'model.wgsl': withLine(29, '  return cylinder_z(p, 0.5 * hole_diamter);') });

    expect(issue?.message).toContain('hole_diamter');
    expect(issue?.location).toMatchObject({ fileName: 'model.wgsl', startLineNumber: 29, startColumn: 30 });
  });

  it('reports a type error from naga at its authored line', async () => {
    const [issue] = await issues({ 'model.wgsl': withLine(36, '  return subtract_sharp(body, vec2f(1.0));') });

    expect(issue).toMatchObject({ code: 'SHADER_INVALID', location: { fileName: 'model.wgsl', startLineNumber: 36 } });
  });

  it.each([
    { name: 'an entry point', line: 28, text: '@fragment fn hole(p: vec3f) -> f32 {', words: 'entry point' },
    { name: 'a binding', line: 27, text: '@group(0) @binding(0) var<uniform> extra: vec4f;', words: 'binding' },
    {
      name: 'discard',
      line: 29,
      text: '  if (p.x > 0.0) { discard; } return cylinder_z(p, 0.5 * hole_diameter);',
      words: 'discard',
    },
    { name: 'a derivative', line: 29, text: '  return cylinder_z(p, 0.5 * hole_diameter) + dpdx(p.x);', words: 'dpdx' },
    {
      name: 'a reserved name',
      line: 26,
      text: 'const tau_bounds = vec3f(46.0, 21.0, 39.0); const bounds_max = vec3f(46.0, 21.0, 39.0);',
      words: 'tau_',
    },
    {
      name: 'a module variable',
      line: 26,
      text: 'var<private> state: f32; const bounds_max = vec3f(46.0, 21.0, 39.0);',
      words: 'module-scope variable',
    },
    { name: 'an enable directive', line: 7, text: 'enable f16;', words: 'enable' },
  ])('refuses $name at its authored line', async ({ line, text, words }) => {
    const found = await issues({ 'model.wgsl': withLine(line, text) });

    expect(found[0]?.message).toContain(words);
    expect(found[0]?.location?.startLineNumber).toBe(line);
  });

  it('refuses an entry with the wrong signature', async () => {
    const [issue] = await issues({ 'model.wgsl': withLine(32, 'fn field(p: vec2f) -> f32 {') });

    expect(issue?.message).toContain('"field" takes (p: vec3f)');
    expect(issue?.location?.startLineNumber).toBe(32);
  });

  it('refuses a model with no bounds', async () => {
    const found = await issues({ 'model.wgsl': withLine(25, '') });

    expect(found[0]?.message).toContain('bounds_min');
  });

  it('refuses a parameter without a literal default and one with a vector type', async () => {
    const found = await issues({
      'model.wgsl': withLine(10, 'override width: f32;').replace(
        'override blend: f32 = 4.0;',
        'override blend: vec3f = 4.0;',
      ),
    });

    expect(found.map((issue) => issue.location?.startLineNumber)).toEqual([10, 22]);
  });

  it('refuses an override in an imported file', async () => {
    const found = await issues(
      {
        'main.wgsl': importsOther,
        'other.wgsl': 'override k: f32 = 1.0;\nfn g(p: vec3f) -> f32 { return length(p) - k; }',
      },
      { entry: 'main.wgsl' },
    );

    expect(
      found.some((issue) => issue.location?.fileName === 'other.wgsl' && issue.message.includes('imported file')),
    ).toBe(true);
  });

  it('checks the `.wesl` file an import reads when a `.wgsl` file of the same name sits beside it', async () => {
    const found = await issues(
      {
        'main.wgsl': importsOther,
        'other.wesl': 'fn unused() {}\n\noverride k: f32 = 1.0;\nfn g(p: vec3f) -> f32 { return length(p) - k; }',
        'other.wgsl': 'fn g(p: vec3f) -> f32 { return length(p); }',
      },
      { entry: 'main.wgsl' },
    );

    expect(found.map(({ location }) => [location?.fileName, location?.startLineNumber])).toEqual([['other.wesl', 3]]);
  });

  it('compiles each of two sibling models with parameters, neither refusing the other', async () => {
    const files = { 'models/bracket.wgsl': bracket, 'models/terrain.wgsl': terrain };

    const first = await program(files, { entry: 'models/bracket.wgsl' });
    const second = await program(files, { entry: 'models/terrain.wgsl', binary: { 'models/noise.r8': noise } });

    expect(first.uniforms.members.map(({ pointer }) => pointer)).toContain('/width');
    expect(second.uniforms.members.map(({ pointer }) => pointer)).toEqual(['/radius']);
  });

  it('refuses an override in a file the entry imports, and only there, beside a sibling model', async () => {
    const found = await issues(
      {
        'main.wgsl': importsOther,
        'other.wgsl': 'fn unused() {}\noverride k: f32 = 1.0;\nfn g(p: vec3f) -> f32 { return length(p) - k; }',
        'sibling.wgsl': bracket,
      },
      { entry: 'main.wgsl' },
    );

    expect(found.map(({ location }) => [location?.fileName, location?.startLineNumber])).toEqual([['other.wgsl', 2]]);
  });
});

describe('compileModel textures and time', () => {
  it('carries a 3D texture and the clock, and validates the textured entries with the glue', async () => {
    const result = await program({ 'model.wgsl': terrain }, { binary: { 'noise.r8': noise } });

    expect(result.requires).toEqual(['textures', 'time']);
    expect(result.textures?.[0]).toMatchObject({ name: 'noise', dimension: '3d', format: 'r8unorm', size: [4, 4, 4] });
    expect(result.time).toEqual({ name: 'm_time', default: 0, loop: 8 });
    expect(result.distance.stepScale).toBe(0.7);
    expect(result.uniforms.members.map(({ pointer }) => pointer)).toEqual(['/radius']);
  });

  it('refuses textureSample, which the march loop and compute stage cannot run', async () => {
    const found = await issues(
      {
        'model.wgsl': terrain.replace(
          'textureSampleLevel(noise, noise_sampler, p / 64.0 + drift, 0.0)',
          'textureSample(noise, noise_sampler, p / 64.0 + drift)',
        ),
      },
      { binary: { 'noise.r8': noise } },
    );

    expect(found[0]?.message).toContain('textureSample');
  });

  it('checks the entry takes each declared texture and its sampler', async () => {
    const found = await issues(
      {
        'model.wgsl': terrain.replace(
          'fn field(p: vec3f, noise: texture_3d<f32>, noise_sampler: sampler)',
          'fn field(p: vec3f, noise_sampler: sampler, noise: texture_3d<f32>)',
        ),
      },
      { binary: { 'noise.r8': noise } },
    );

    expect(found[0]?.message).toContain('noise: texture_3d<f32>');
  });

  it.each([
    ['an escape from the project', '../noise.r8', 'outside the project'],
    ['a URL', 'https://example.com/noise.r8', 'relative to this file'],
    ['a missing file', 'absent.r8', 'not found'],
  ])('refuses %s at the @texture line', async (_name, file, words) => {
    const found = await issues(
      { 'model.wgsl': terrain.replace('file=noise.r8', `file=${file}`) },
      { binary: { 'noise.r8': noise } },
    );

    expect(found[0]?.message).toContain(words);
    expect(found[0]?.location?.startLineNumber).toBe(2);
  });

  it('refuses raw texels whose length does not match their size', async () => {
    const found = await issues({ 'model.wgsl': terrain }, { binary: { 'noise.r8': noise.subarray(0, 60) } });

    expect(found[0]?.message).toContain('needs 64');
  });

  it('refuses a texture over the side limit as RESOURCE_LIMIT', async () => {
    const found = await issues(
      { 'model.wgsl': terrain.replace('size=4x4x4', 'size=512x4x4') },
      { binary: { 'noise.r8': noise } },
    );

    expect(found[0]?.code).toBe('RESOURCE_LIMIT');
  });

  it('refuses a non-finite half-float texel', async () => {
    const halves = new Uint8Array(4 * 4 * 4 * 2);
    halves[10] = 0x00;
    halves[11] = 0x7c;
    const found = await issues(
      { 'model.wgsl': terrain.replace('format=r8unorm', 'format=r16float').replace('noise.r8', 'noise.r16') },
      { binary: { 'noise.r16': halves } },
    );

    expect(found[0]?.message).toContain('non-finite');
  });
});

describe('compileModel spans', () => {
  /** A tracer that records each span's name, start attributes and end attributes in start order. */
  const recordingTracer = () => {
    const spans: Array<{ name: string; start?: Record<string, unknown>; end?: Record<string, unknown> }> = [];
    const tracer: NonNullable<CompileInput['tracer']> = {
      startSpan(name, attributes) {
        const span: (typeof spans)[number] = { name, start: attributes };
        spans.push(span);
        return {
          end(attributes_) {
            span.end = attributes_;
          },
        };
      },
    };
    return { spans, tracer };
  };

  const compileTraced = async (source: string, tracer: NonNullable<CompileInput['tracer']>) =>
    compileModel({
      entry: 'model.wgsl',
      files: new Map([['model.wgsl', source]]),
      parameters: {},
      readFile: async () => {
        throw new Error('no textures');
      },
      validate: naga,
      tracer,
    });

  it('times the link and both naga passes of a model that compiles, each span ended', async () => {
    const { spans, tracer } = recordingTracer();

    expect('content' in (await compileTraced(bracket, tracer))).toBe(true);
    expect(spans).toEqual([
      { name: 'wgsl.link', start: { files: 1 }, end: { ok: true } },
      { name: 'wgsl.validate', start: { pass: 'module' }, end: { ok: true } },
      { name: 'wgsl.validate', start: { pass: 'glue' }, end: { ok: true } },
    ]);
  });

  it('ends the validation span as failed when naga refuses the module', async () => {
    const { spans, tracer } = recordingTracer();
    const broken = withLine(bracket.split('\n').findIndex((line) => line.includes('return')) + 1, '  return true;');

    expect('issues' in (await compileTraced(broken, tracer))).toBe(true);
    expect(spans.map(({ name, end }) => ({ name, end }))).toEqual([
      { name: 'wgsl.link', end: { ok: true } },
      { name: 'wgsl.validate', end: { ok: false } },
    ]);
  });
});
