import { describe, expect, it } from 'vitest';
import { FieldProgramError, createFieldRender } from '@taucad/field-core';
import { asKnownArtifact, readFieldProgram } from '#types/runtime-artifact.js';
import type { FieldArtifact } from '#types/runtime-artifact.js';

const field = createFieldRender({
  code: 'var<private> m_radius: f32;\nfn m_field(p: vec3f) -> f32 { return length(p) - m_radius; }',
  entries: { field: 'm_field' },
  uniforms: [{ name: 'm_radius', type: 'f32', pointer: '/radius', value: 10 }],
  bounds: { min: [-20, -20, -20], max: [20, 20, 20] },
  part: { id: 'sphere', name: 'Sphere' },
});
const fieldMimeType = 'model/vnd.tau.field+json';

describe('known artifact admission', () => {
  it('validates and narrows complete SVG and nonempty GLB content', () => {
    expect(asKnownArtifact({ mimeType: 'image/svg+xml', content: ' <svg></svg> ' })).toEqual({
      mimeType: 'image/svg+xml',
      content: '<svg></svg>',
    });
    expect(
      asKnownArtifact({ mimeType: 'image/svg+xml', content: '<svg xmlns="http://www.w3.org/2000/svg"/>' })?.content,
    ).toBe('<svg xmlns="http://www.w3.org/2000/svg"/>');
    expect(
      asKnownArtifact({ mimeType: 'image/svg+xml', content: '<?xml version="1.0"?><svg><path/></svg>' })?.content,
    ).toBe('<?xml version="1.0"?><svg><path/></svg>');
    const bytes = new Uint8Array([1]);
    expect(asKnownArtifact({ mimeType: 'model/gltf-binary', content: bytes })?.content).toBe(bytes);
  });

  it('rejects malformed known media and leaves unknown media opaque', () => {
    expect(() => asKnownArtifact({ mimeType: 'image/svg+xml', content: new Uint8Array([1]) })).toThrow(TypeError);
    expect(() => asKnownArtifact({ mimeType: 'image/svg+xml', content: '<svg>' })).toThrow(TypeError);
    expect(() => asKnownArtifact({ mimeType: 'image/svg+xml', content: '<svgx/>' })).toThrow(TypeError);
    expect(() => asKnownArtifact({ mimeType: 'model/gltf-binary', content: 'glb' })).toThrow(TypeError);
    expect(() => asKnownArtifact({ mimeType: 'model/gltf-binary', content: new Uint8Array() })).toThrow(TypeError);
    expect(asKnownArtifact({ mimeType: 'application/x-cad', content: 'opaque' })).toBeUndefined();
  });

  it('narrows a field artifact after checking its envelope, keeping the content text unchanged', () => {
    const known = asKnownArtifact({ mimeType: fieldMimeType, content: field.content });
    expect(known).toEqual({ mimeType: fieldMimeType, content: field.content });
    const program = readFieldProgram(known as FieldArtifact);
    expect(program.module.entries.field).toBe('m_field');
    expect(readFieldProgram(known as FieldArtifact)).toBe(program);
  });

  it('refuses a field artifact that is not a valid version 0 envelope', () => {
    expect(() => asKnownArtifact({ mimeType: fieldMimeType, content: new Uint8Array([123]) })).toThrow(TypeError);
    expect(() => asKnownArtifact({ mimeType: fieldMimeType, content: '{' })).toThrow(FieldProgramError);
    const reserved = JSON.stringify({ ...JSON.parse(field.content), requires: ['march'] });
    expect(() => asKnownArtifact({ mimeType: fieldMimeType, content: reserved })).toThrow(/reserved/u);
  });
});
