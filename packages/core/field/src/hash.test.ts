/* eslint-disable @typescript-eslint/naming-convention -- object keys here are WGSL slot names. */
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { encodeBase64 } from '#base64.js';
import { computeFieldModuleHash, computeFieldTextureHash, computeFieldValuesHash } from '#hash.js';
import { decodeFieldTexels } from '#texels.js';
import { sha256Hex } from '#sha256.js';

const nodeSha256 = (data: string | Uint8Array<ArrayBuffer>): string =>
  `sha256:${createHash('sha256').update(data).digest('hex')}`;
const members = [
  { name: 'm_width', type: 'f32', offset: 0, size: 4 },
  { name: 'm_count', type: 'u32', offset: 4, size: 4 },
] as const;

describe('field hashes', () => {
  it('should compute SHA-256 like node:crypto across block boundaries', () => {
    for (const length of [0, 1, 55, 56, 63, 64, 65, 119, 120, 4096]) {
      const bytes = Uint8Array.from({ length }, (_, index) => (index * 131 + 17) % 256);
      expect(`sha256:${sha256Hex(bytes)}`).toBe(nodeSha256(bytes));
    }
  });

  it('should hash code, entries and layout as contract section 2 rule 2 writes them', () => {
    const code = 'var<private> m_width: f32;\nfn m_field(p: vec3f) -> f32 { return length(p) - m_width; }';
    const entries = { field: 'm_field', material: 'm_material' };
    const expected = nodeSha256(
      ['tau.field/0', code, '{"field":"m_field","material":"m_material"}', JSON.stringify(members)].join('\0'),
    );
    expect(computeFieldModuleHash({ code, entries, members })).toBe(expected);
  });

  it('should add the resource string only when an artifact has textures or a clock', () => {
    const code = 'fn m_field(p: vec3f) -> f32 { return 1.0; }';
    const plain = computeFieldModuleHash({ code, entries: { field: 'm_field' }, members: [] });
    const clocked = computeFieldModuleHash({
      code,
      entries: { field: 'm_field' },
      members: [],
      time: { name: 'm_time' },
    });
    const textured = computeFieldModuleHash({
      code,
      entries: { field: 'm_field' },
      members: [],
      textures: [{ name: 'noise', dimension: '3d' }],
    });
    expect(clocked).toBe(
      nodeSha256(['tau.field/0', code, '{"field":"m_field"}', '[]', '{"textures":[],"time":"m_time"}'].join('\0')),
    );
    expect(textured).toBe(
      nodeSha256(
        [
          'tau.field/0',
          code,
          '{"field":"m_field"}',
          '[]',
          '{"textures":[{"name":"noise","dimension":"3d"}],"time":null}',
        ].join('\0'),
      ),
    );
    expect(new Set([plain, clocked, textured]).size).toBe(3);
  });

  it('should keep the entry key order fixed whatever order the caller wrote', () => {
    const code = 'fn m_f(p: vec3f) -> f32 { return 1.0; }';
    expect(computeFieldModuleHash({ code, entries: { gradient: 'm_g', field: 'm_f' }, members: [] })).toBe(
      computeFieldModuleHash({ code, entries: { field: 'm_f', gradient: 'm_g' }, members: [] }),
    );
  });

  it('should hash values as canonical JSON in member order', () => {
    expect(computeFieldValuesHash({ m_width: 60, m_count: 3 })).toBe(nodeSha256('{"m_width":60,"m_count":3}'));
  });

  it('should hash a texture by format, size and texels, and round-trip its base64', () => {
    const texels = Uint8Array.from({ length: 2 * 2 * 4 }, (_, index) => index * 9);
    const texture = { format: 'rgba8unorm', size: [2, 2, 1] } as const;
    const header = Buffer.from('tau.field.texture/0\0rgba8unorm\u00002x2x1\0');
    expect(computeFieldTextureHash(texture, texels)).toBe(nodeSha256(Buffer.concat([header, texels])));
    const data = encodeBase64(texels);
    expect(data).toBe(Buffer.from(texels).toString('base64'));
    expect([...decodeFieldTexels({ ...texture, data })]).toEqual([...texels]);
    expect(() => decodeFieldTexels({ ...texture, data: data.slice(4) })).toThrow(TypeError);
  });
});
