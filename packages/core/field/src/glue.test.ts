import { parseWgsl, validate } from 'naga-wasm';
import { describe, expect, it } from 'vitest';
import { bracketRender, texturedClockRender } from '#fixtures.test-support.js';
import { createFieldGlue, fieldMarchCore } from '#glue.js';
import { createFieldProgram } from '#render.js';

/** The verdict of naga on a WGSL text: undefined when valid, otherwise its formatted message. */
const naga = (code: string): string | undefined => {
  try {
    validate(parseWgsl(code));
    return undefined;
  } catch (error) {
    return String((error as { formatted?: string }).formatted ?? error);
  }
};

const bracket = createFieldProgram(bracketRender);
const textured = createFieldProgram(texturedClockRender);
const sphere = createFieldProgram({
  code: 'fn m_field(p: vec3f) -> f32 { return length(p) - 10.0; }\nfn m_gradient(p: vec3f) -> vec4f { return vec4f(normalize(p), 1.0); }',
  entries: { field: 'm_field', gradient: 'm_gradient' },
  uniforms: [],
  bounds: { min: [-10, -10, -10], max: [10, 10, 10], quality: 'proven' },
  distance: { quality: 'unknown', stepScale: 0.6 },
  part: { id: 'sphere', name: 'Sphere' },
});

describe('createFieldGlue', () => {
  it.each([
    ['the bracket', bracket],
    ['a module with no slots and a gradient entry', sphere],
    ['a module with two textures and a clock', textured],
  ])('should validate in naga with %s, alone and with the reference entries', (_name, program) => {
    expect(naga(program.module.code)).toBeUndefined();
    expect(naga(program.module.code + createFieldGlue(program))).toBeUndefined();
    expect(naga(program.module.code + createFieldGlue(program, { entries: true }))).toBeUndefined();
  });

  it('should declare no slot block for a module with no slots', () => {
    const glue = createFieldGlue(sphere);
    expect(glue).not.toContain('tau_Params');
    expect(glue).toContain('fn tau_bind() {\n}');
  });

  it('should assign every slot and the clock in tau_bind', () => {
    expect(createFieldGlue(bracket)).toContain('m_width = tau_params.m_width;');
    const glue = createFieldGlue(textured, { group: 1, binding: 2, textureGroup: 3 });
    expect(glue).toContain('m_time = tau_view.time;');
    expect(glue).toContain('@group(1) @binding(2) var<uniform> tau_params');
    expect(glue).toContain('@group(1) @binding(3) var<uniform> tau_view');
    expect(glue).toContain('@group(3) @binding(0) var tau_texture_0: texture_3d<f32>;');
    expect(glue).toContain('@group(3) @binding(3) var tau_sampler_1: sampler;');
    expect(glue).toContain('m_field(p, tau_texture_0, tau_sampler_0, tau_texture_1, tau_sampler_1)');
  });

  it('should keep two textual field call sites in the march core', () => {
    expect(fieldMarchCore.match(/tau_field\(/gu)).toHaveLength(2);
  });

  it('should refuse a module that a compute stage cannot reach, through the reference entries', () => {
    const derivative = createFieldProgram({
      ...bracketRender,
      code: bracketRender.code.replace(
        'return m_subtract_sharp(body, m_hole(p));',
        'return m_subtract_sharp(body, m_hole(p)) + dpdx(p.x);',
      ),
    });
    expect(naga(derivative.module.code)).toBeUndefined();
    expect(naga(derivative.module.code + createFieldGlue(derivative, { entries: true }))).toBeDefined();
  });
});
