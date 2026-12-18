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

/** A 16-byte container prefix: `magic`, then prefix version `version`, then zeros. */
const prefix = (magic: string, version = 1): Uint8Array<ArrayBuffer> => {
  const bytes = new Uint8Array(16);
  bytes.set(new TextEncoder().encode(magic));
  bytes[4] = version;
  return bytes;
};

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

  it('narrows a BRep table by its prefix, keeping its bytes, without reading the rest of the container', () => {
    for (const magic of ['TFT1', 'TPA0']) {
      const bytes = prefix(magic);
      const known = asKnownArtifact({ mimeType: brepTableMediaType, content: bytes });
      expect(known).toEqual({ mimeType: brepTableMediaType, content: bytes });
      expect(known?.content).toBe(bytes);
    }
  });

  it.each([
    ['a TFT0 table', prefix('TFT0'), 'TABLE_VERSION_UNSUPPORTED'],
    ['another family number', prefix('TPA1'), 'TABLE_VERSION_UNSUPPORTED'],
    ['prefix version 2', prefix('TFT1', 2), 'TABLE_VERSION_UNSUPPORTED'],
    ['a GLB', prefix('glTF'), 'TABLE_MAGIC_INVALID'],
    ['fewer than 16 bytes', prefix('TFT1').subarray(0, 15), 'TABLE_MAGIC_INVALID'],
    ['no bytes', new Uint8Array(), 'TABLE_MAGIC_INVALID'],
    ['text', 'TFT1', 'TABLE_MAGIC_INVALID'],
  ] as const)('refuses %s with the V1 code in its message', (_name, content, code) => {
    expect(() => asKnownArtifact({ mimeType: brepTableMediaType, content })).toThrow(
      new TypeError(`BRep table content must start with a version 1 TFT1 or TPA0 prefix (${code}).`),
    );
  });

  it('reports a bad table under its own issue code', () => {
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
    const table = asKnownArtifact({ mimeType: brepTableMediaType, content: prefix('TFT1') })!;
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
