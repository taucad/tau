import { describe, expect, it, vi } from 'vitest';
import { FieldProgramError, checkFieldProgram, checkFieldProgramHashes, parseFieldProgram } from '#check.js';
import { bracketRender, texturedClockRender } from '#fixtures.test-support.js';
import { fieldLimits } from '#field-program.js';
import type { FieldProgram } from '#field-program.js';
import { createFieldProgram } from '#render.js';

const bracket = createFieldProgram(bracketRender);
const textured = createFieldProgram(texturedClockRender);
const absent = Symbol('absent');

/** Paths of every issue after setting (or, with `absent`, deleting) the member at a JSON pointer of a copy. */
const issuesAfter = (program: FieldProgram, pointer: string, value: unknown): string[] => {
  const copy = structuredClone(program) as Record<string, unknown>;
  const keys = pointer.split('/').slice(1);
  const last = keys.pop()!;
  let parent = copy;
  for (const key of keys) {
    parent = parent[key] as Record<string, unknown>;
  }
  if (value === absent) {
    Reflect.deleteProperty(parent, last);
  } else {
    parent[last] = value;
  }
  return checkFieldProgram(copy).map(({ path }) => path);
};

describe('checkFieldProgram', () => {
  it('should accept the generated programs', () => {
    expect(checkFieldProgram(bracket)).toEqual([]);
    expect(checkFieldProgram(textured)).toEqual([]);
  });

  it.each<Readonly<{ name: string; program: FieldProgram; pointer: string; value: unknown; path: string }>>([
    { name: 'another version', program: bracket, pointer: '/version', value: 1, path: '/version' },
    { name: 'a reserved feature', program: bracket, pointer: '/requires', value: ['march'], path: '/requires' },
    { name: 'an unknown feature', program: bracket, pointer: '/requires', value: ['wobble'], path: '/requires' },
    {
      name: 'textures required but absent',
      program: bracket,
      pointer: '/requires',
      value: ['textures'],
      path: '/textures',
    },
    {
      name: 'a clock present but not required',
      program: textured,
      pointer: '/requires',
      value: ['textures'],
      path: '/time',
    },
    { name: 'a module that is not text', program: bracket, pointer: '/module/code', value: 7, path: '/module/code' },
    { name: 'a malformed hash', program: bracket, pointer: '/module/hash', value: 'md5:00', path: '/module/hash' },
    {
      name: 'an entry that is not an identifier',
      program: bracket,
      pointer: '/module/entries/field',
      value: '1x',
      path: '/module/entries/field',
    },
    {
      name: 'a slot offset that breaks the layout',
      program: bracket,
      pointer: '/uniforms/members/1/offset',
      value: 8,
      path: '/uniforms/members/1',
    },
    {
      name: 'a wrong block size',
      program: bracket,
      pointer: '/uniforms/byteLength',
      value: 32,
      path: '/uniforms/byteLength',
    },
    {
      name: 'a value of the wrong type',
      program: bracket,
      pointer: '/uniforms/values/m_width',
      value: 'wide',
      path: '/uniforms/values/m_width',
    },
    {
      name: 'a missing value',
      program: bracket,
      pointer: '/uniforms/values/m_blend',
      value: absent,
      path: '/uniforms/values',
    },
    {
      name: 'a pointer that is not a pointer',
      program: bracket,
      pointer: '/uniforms/members/0/pointer',
      value: 'width',
      path: '/uniforms/members/0/pointer',
    },
    { name: 'another frame', program: bracket, pointer: '/frame', value: { length: 'm', up: '+z' }, path: '/frame' },
    {
      name: 'an inverted box',
      program: bracket,
      pointer: '/bounds',
      value: { min: [1, 0, 0], max: [0, 1, 1] },
      path: '/bounds',
    },
    {
      name: 'a step scale of 0',
      program: bracket,
      pointer: '/distance/stepScale',
      value: 0,
      path: '/distance/stepScale',
    },
    {
      name: 'two parts',
      program: bracket,
      pointer: '/parts',
      value: [
        { id: 'a', name: 'A' },
        { id: 'b', name: 'B' },
      ],
      path: '/parts',
    },
    {
      name: 'texels that do not match the size, before decoding',
      program: textured,
      pointer: '/textures/0/data',
      value: 'AAAA',
      path: '/textures/0/data',
    },
    {
      name: 'a 2d texture with depth',
      program: textured,
      pointer: '/textures/1/size',
      value: [8, 8, 2],
      path: '/textures/1/size',
    },
    {
      name: 'a 3d texture over 256 a side',
      program: textured,
      pointer: '/textures/0/size',
      value: [512, 1, 1],
      path: '/textures/0/size',
    },
    {
      name: 'a clock named like a slot',
      program: textured,
      pointer: '/time/name',
      value: 'm_width',
      path: '/time/name',
    },
    { name: 'a negative clock default', program: textured, pointer: '/time/default', value: -1, path: '/time/default' },
    {
      name: 'a malformed source span',
      program: bracket,
      pointer: '/sources',
      value: [{ file: 'model.wgsl', at: 0, line: 1, count: 1 }],
      path: '/sources/0',
    },
  ])('should refuse $name', ({ program, pointer, value, path }) => {
    expect(issuesAfter(program, pointer, value)).toContain(path);
  });
});

describe('parseFieldProgram', () => {
  it('should refuse text that is not JSON with FieldProgramError, a TypeError', () => {
    expect(() => parseFieldProgram('{')).toThrow(FieldProgramError);
    expect(() => parseFieldProgram('{')).toThrow(TypeError);
  });

  it('should refuse an envelope over the size cap before parsing it', () => {
    const parse = vi.spyOn(JSON, 'parse');
    const oversized = `${' '.repeat(fieldLimits.envelopeCharacters)}{}`;
    try {
      expect(() => parseFieldProgram(oversized)).toThrow(/must be at most 8388608 characters/);
      expect(parse).not.toHaveBeenCalled();
    } finally {
      parse.mockRestore();
    }
    // At the cap itself the text is parsed, and refused only for what it says.
    expect(() => parseFieldProgram(' '.repeat(fieldLimits.envelopeCharacters - 2) + '{}')).toThrow(FieldProgramError);
  });

  it('should take a program whose hashes match its content', () => {
    expect(parseFieldProgram(JSON.stringify(bracket))).toEqual(bracket);
    expect(parseFieldProgram(JSON.stringify(textured))).toEqual(textured);
    expect(checkFieldProgramHashes(textured)).toEqual([]);
  });

  it('should refuse a stale module, values or texture hash (stage-1 review, bug B6)', () => {
    // An emitter that changed the code, the values or the texels and kept the old hashes.
    const code = { ...textured, module: { ...textured.module, code: `${textured.module.code}\n` } };
    const values = {
      ...textured,
      // eslint-disable-next-line @typescript-eslint/naming-convention -- a WGSL slot name.
      uniforms: { ...textured.uniforms, values: { ...textured.uniforms.values, m_width: 1 } },
    };
    const [first, ...rest] = textured.textures!;
    const texels = { ...textured, textures: [{ ...first!, hash: bracket.module.hash }, ...rest] };
    const paths = (program: FieldProgram): string[] => {
      try {
        parseFieldProgram(JSON.stringify(program));
        return [];
      } catch (error) {
        return (error as FieldProgramError).issues.map(({ path }) => path);
      }
    };

    expect(paths(code)).toEqual(['/module/hash']);
    expect(paths(values)).toEqual(['/uniforms/hash']);
    expect(paths(texels)).toEqual(['/textures/0/hash']);
  });

  it('should list every issue on the error', () => {
    try {
      parseFieldProgram(JSON.stringify({ ...bracket, frame: null, parts: [] }));
      expect.unreachable();
    } catch (error) {
      expect((error as FieldProgramError).issues.map(({ path }) => path)).toEqual(['/frame', '/parts']);
    }
  });
});
