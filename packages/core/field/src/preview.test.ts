/* eslint-disable @typescript-eslint/naming-convention -- object keys here are WGSL slot names. */
import { describe, expect, it } from 'vitest';
import { bracketRender } from '#fixtures.test-support.js';
import { planFieldPreview } from '#preview.js';
import { createFieldProgram } from '#render.js';
import { locateFieldSource } from '#sources.js';
import { writeFieldUniforms } from '#uniforms.js';

const bracket = createFieldProgram(bracketRender);
const mixed = createFieldProgram({
  code: 'var<private> m_scale: f32;\nvar<private> m_count: u32;\nvar<private> m_round: bool;\nvar<private> m_offset: vec3f;\nfn m_field(p: vec3f) -> f32 { return length(p) - m_scale; }',
  entries: { field: 'm_field' },
  uniforms: [
    { name: 'm_scale', type: 'f32', pointer: '/scale', scale: 10, value: 20 },
    { name: 'm_count', type: 'u32', pointer: '/count', value: 3 },
    { name: 'm_round', type: 'bool', pointer: '/round', value: true },
    { name: 'm_offset', type: 'vec3f', pointer: '/offset', value: [1, 2, 3] },
  ],
  bounds: { min: [-1, -1, -1], max: [1, 1, 1] },
  part: { id: 'p', name: 'P' },
  sources: [{ file: 'model.wgsl', at: 2, line: 10, count: 3 }],
});

describe('planFieldPreview', () => {
  it('should write the uniform block when every changed pointer has a slot', () => {
    expect(planFieldPreview(bracket, { '/width': 72 })).toEqual({
      lane: 'uniforms',
      values: { m_width: 72, m_boss_height: 12, m_hole_diameter: 10, m_blend: 4 },
    });
  });

  it('should apply the slot scale and accept booleans, integers and vectors', () => {
    expect(planFieldPreview(mixed, { '/scale': 2.5, '/count': 4, '/round': false, '/offset': [0, 0, 1] })).toEqual({
      lane: 'uniforms',
      values: { m_scale: 25, m_count: 4, m_round: false, m_offset: [0, 0, 1] },
    });
  });

  it.each([
    ['a parameter with no slot', { '/holes': 3 }, ['/holes']],
    ['unit-bearing text', { '/width': '20 in' }, ['/width']],
    ['a fraction for an integer slot', { '/count': 2.5 }, ['/count']],
    ['a negative value for a u32 slot', { '/count': -1 }, ['/count']],
    ['a number for a bool slot', { '/round': 1 }, ['/round']],
    ['a non-finite number', { '/scale': Number.NaN }, ['/scale']],
  ])('should take the evaluate lane for %s', (_name, parameters, structural) => {
    expect(planFieldPreview(mixed, { '/scale': 1, ...parameters })).toEqual({ lane: 'evaluate', structural });
  });
});

describe('writeFieldUniforms', () => {
  it('should write little-endian values at their offsets, with a bool as a u32', () => {
    const view = new DataView(writeFieldUniforms(mixed));
    expect(view.byteLength).toBe(32);
    expect(view.getFloat32(0, true)).toBe(20);
    expect(view.getUint32(4, true)).toBe(3);
    expect(view.getUint32(8, true)).toBe(1);
    expect([view.getFloat32(16, true), view.getFloat32(20, true), view.getFloat32(24, true)]).toEqual([1, 2, 3]);
  });

  it('should write preview values into a caller buffer', () => {
    const target = new ArrayBuffer(16);
    writeFieldUniforms(bracket, { m_width: 72, m_boss_height: 12, m_hole_diameter: 10, m_blend: 0 }, target);
    expect(new DataView(target).getFloat32(0, true)).toBe(72);
    expect(new DataView(target).getFloat32(12, true)).toBe(0);
    expect(() => writeFieldUniforms(bracket, bracket.uniforms.values, new ArrayBuffer(8))).toThrow(RangeError);
  });
});

describe('locateFieldSource', () => {
  it('should map a module line through its span and leave generated lines unmapped', () => {
    expect(locateFieldSource(mixed, { line: 3, column: 7 })).toEqual({ file: 'model.wgsl', line: 11, column: 7 });
    expect(locateFieldSource(mixed, { line: 5, column: 1 })).toBeUndefined();
    expect(locateFieldSource(bracket, { line: 1, column: 1 })).toBeUndefined();
  });
});
