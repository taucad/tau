import { describe, expect, it } from 'vitest';
import { FieldProgramError, createFieldRender } from '@taucad/field-core';
import {
  artifactContentIssueCode,
  asKnownArtifact,
  isGpuPresentedArtifact,
  readFieldProgram,
} from '#types/runtime-artifact.js';
import type { FieldArtifact } from '#types/runtime-artifact.js';

const field = createFieldRender({
  code: 'var<private> m_radius: f32;\nfn m_field(p: vec3f) -> f32 { return length(p) - m_radius; }',
  entries: { field: 'm_field' },
  uniforms: [{ name: 'm_radius', type: 'f32', pointer: '/radius', value: 10 }],
  bounds: { min: [-20, -20, -20], max: [20, 20, 20] },
  part: { id: 'sphere', name: 'Sphere' },
});
const fieldMimeType = 'model/vnd.tau.field+json';
const brepTableMediaType = 'model/vnd.tau.brep-table';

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

  it('narrows a BRep table by its magic, keeping its bytes, without reading the rest of the container', () => {
    const bytes = new Uint8Array([0x54, 0x46, 0x54, 0x31, 0, 0, 0, 0]);
    const known = asKnownArtifact({ mimeType: brepTableMediaType, content: bytes });
    expect(known).toEqual({ mimeType: brepTableMediaType, content: bytes });
    expect(known?.content).toBe(bytes);
    // The magic is the only check: the table's rules belong to `@taucad/brep-table-core`, not the runtime.
    const artifact = new Uint8Array([0x54, 0x50, 0x41, 0x30, 0xff]);
    expect(asKnownArtifact({ mimeType: brepTableMediaType, content: artifact })?.mimeType).toBe(brepTableMediaType);
  });

  it('refuses a BRep table whose content is not bytes with its magic, under its own issue code', () => {
    expect(() => asKnownArtifact({ mimeType: brepTableMediaType, content: 'TFT1' })).toThrow(TypeError);
    expect(() => asKnownArtifact({ mimeType: brepTableMediaType, content: new Uint8Array() })).toThrow(TypeError);
    for (const magic of ['TFT0', 'TFT', 'GLTF', 'tft1']) {
      const content = new TextEncoder().encode(magic);
      expect(() => asKnownArtifact({ mimeType: brepTableMediaType, content })).toThrow(TypeError);
    }
    expect(artifactContentIssueCode(brepTableMediaType)).toBe('BREP_TABLE_INVALID');
    expect(artifactContentIssueCode(fieldMimeType)).toBe('FIELD_PROGRAM_INVALID');
    expect(artifactContentIssueCode('model/gltf-binary')).toBe('GLTF_BYTES_INVALID');
    expect(artifactContentIssueCode('image/svg+xml')).toBe('SVG_DOCUMENT_INVALID');
  });
});

describe('GPU-presented kinds', () => {
  it.each([
    [fieldMimeType, true],
    [brepTableMediaType, true],
    ['model/gltf-binary', false],
    ['image/svg+xml', false],
    ['application/x-cad', false],
    ['model/vnd.tau.brep', false],
    ['', false],
  ] as const)('answers %j: %s', (mimeType, expected) => {
    expect(isGpuPresentedArtifact({ mimeType })).toBe(expected);
  });

  it('answers the same for a narrowed artifact and for the view offer that carries its media type', () => {
    const field_ = asKnownArtifact({ mimeType: fieldMimeType, content: field.content })!;
    const table = asKnownArtifact({ mimeType: brepTableMediaType, content: new Uint8Array([0x54, 0x46, 0x54, 0x31]) })!;
    const glb = asKnownArtifact({ mimeType: 'model/gltf-binary', content: new Uint8Array([1]) })!;
    expect([field_, table, glb].map((artifact) => isGpuPresentedArtifact(artifact))).toEqual([true, true, false]);
    expect(
      [
        { id: 'field', mimeType: fieldMimeType },
        { id: 'brep', mimeType: brepTableMediaType },
        { id: 'model', mimeType: 'model/gltf-binary' },
      ].map((offer) => isGpuPresentedArtifact(offer)),
    ).toEqual([true, true, false]);
  });
});
