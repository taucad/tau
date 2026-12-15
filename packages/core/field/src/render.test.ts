/* eslint-disable @typescript-eslint/naming-convention -- object keys here are WGSL slot names. */
import { describe, expect, it } from 'vitest';
import { checkFieldProgram, parseFieldProgram } from '#check.js';
import { bracketRender, texturedClockRender } from '#fixtures.test-support.js';
import { fieldLimits } from '#field-program.js';
import { createFieldProgram, createFieldRender } from '#render.js';

describe('createFieldRender', () => {
  it('should return the envelope as one JSON string that parses back to the same program', () => {
    const { content } = createFieldRender(bracketRender);
    const program = parseFieldProgram(content);
    expect(program).toEqual(createFieldProgram(bracketRender));
    expect(program.version).toBe(0);
    expect(program.requires).toEqual([]);
    expect(program.uniforms.byteLength).toBe(16);
    expect(program.uniforms.values).toEqual({ m_width: 60, m_boss_height: 12, m_hole_diameter: 10, m_blend: 4 });
    expect(program.distance).toEqual({ quality: 'bound', stepScale: 1 });
    expect(Object.keys(program)).toEqual([
      'version',
      'requires',
      'module',
      'uniforms',
      'frame',
      'bounds',
      'distance',
      'parts',
    ]);
  });

  it('should keep module.hash and change uniforms.hash when only values change', () => {
    const first = createFieldProgram(bracketRender);
    const second = createFieldProgram({
      ...bracketRender,
      uniforms: bracketRender.uniforms.map((slot) => ({ ...slot, value: (slot.value as number) + 1 })),
      bounds: { min: [-50, -21, -9], max: [50, 21, 45] },
      distance: { quality: 'unknown', stepScale: 0.6 },
    });
    expect(second.module.hash).toBe(first.module.hash);
    expect(second.uniforms.hash).not.toBe(first.uniforms.hash);
  });

  it('should keep module.hash when pointers and scales differ, so emitters agree on byte-equal code', () => {
    const renamed = createFieldProgram({
      ...bracketRender,
      uniforms: bracketRender.uniforms.map((slot) => ({ ...slot, pointer: `/x${slot.pointer}`, scale: 2 })),
    });
    expect(renamed.module.hash).toBe(createFieldProgram(bracketRender).module.hash);
  });

  it('should list textures and time in requires and encode the texels', () => {
    const program = createFieldProgram(texturedClockRender);
    expect(program.requires).toEqual(['textures', 'time']);
    expect(program.textures?.map(({ name, data }) => [name, Buffer.from(data, 'base64').length])).toEqual([
      ['noise', 256],
      ['height', 64],
    ]);
    expect(program.time).toEqual({ name: 'm_time', default: 0, loop: 8 });
    expect(checkFieldProgram(program)).toEqual([]);
  });

  it('should keep module.hash across a texel change and a filter change, but not across a texture rename', () => {
    const base = createFieldProgram(texturedClockRender);
    const [noise, height] = texturedClockRender.textures!;
    const retexelled = createFieldProgram({
      ...texturedClockRender,
      textures: [{ ...noise!, texels: noise!.texels.map((byte) => 255 - byte), filter: 'nearest' }, height!],
    });
    expect(retexelled.module.hash).toBe(base.module.hash);
    expect(retexelled.textures?.[0]?.hash).not.toBe(base.textures?.[0]?.hash);
    const renamed = createFieldProgram({ ...texturedClockRender, textures: [{ ...noise!, name: 'grain' }, height!] });
    expect(renamed.module.hash).not.toBe(base.module.hash);
  });

  it.each([
    ['an entry that is not an identifier', { entries: { field: 'm-field' } }, /not a WGSL identifier/u],
    ['a reserved tau_ entry', { entries: { field: 'tau_field' } }, /reserved for host glue/u],
    [
      'a slot the module does not declare',
      { uniforms: [{ name: 'm_depth', type: 'f32', pointer: '/depth', value: 1 }] },
      /not declared as "var<private> m_depth"/u,
    ],
    ['a repeated slot', { uniforms: [bracketRender.uniforms[0]!, bracketRender.uniforms[0]!] }, /declared twice/u],
    ['an oversized module', { code: `${bracketRender.code}\n${'/'.repeat(fieldLimits.moduleBytes)}` }, /exceeds/u],
    ['a wrong value type', { uniforms: [{ ...bracketRender.uniforms[0]!, value: true }] }, /finite number/u],
  ] as const)('should throw TypeError for %s', (_name, change, message) => {
    expect(() => createFieldProgram({ ...bracketRender, ...change } as typeof bracketRender)).toThrow(message);
    expect(() => createFieldProgram({ ...bracketRender, ...change } as typeof bracketRender)).toThrow(TypeError);
  });

  it('should throw TypeError for texels that do not match their size', () => {
    const [noise, height] = texturedClockRender.textures!;
    expect(() =>
      createFieldProgram({
        ...texturedClockRender,
        textures: [{ ...noise!, texels: noise!.texels.slice(1) }, height!],
      }),
    ).toThrow(/needs 256/u);
  });

  it('should refuse more texels than the artifact cap', () => {
    const big = { ...texturedClockRender.textures![0]!, size: [256, 256, 16] as const };
    expect(() =>
      createFieldProgram({
        ...texturedClockRender,
        textures: [
          { ...big, texels: new Uint8Array(256 * 256 * 16 * 4) },
          { ...big, name: 'b', texels: new Uint8Array(256 * 256 * 16 * 4) },
        ],
      }),
    ).toThrow(/texel bytes/u);
  });
});
