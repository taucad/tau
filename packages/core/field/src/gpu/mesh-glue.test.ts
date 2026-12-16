import { parseWgsl, validate } from 'naga-wasm';
import { describe, expect, it } from 'vitest';
import { bracketRender, texturedClockRender } from '#fixtures.test-support.js';
import { createFieldMeshShader } from '#gpu/mesh-glue.js';
import { createFieldProgram } from '#render.js';

describe('createFieldMeshShader', () => {
  it.each([
    ['the bracket', bracketRender],
    ['a module with two textures and a clock', texturedClockRender],
  ])('should validate in naga with %s and keep module lines first', (_name, render) => {
    const program = createFieldProgram(render);
    const shader = createFieldMeshShader(program);
    expect(() => validate(parseWgsl(shader))).not.toThrow();
    expect(shader.startsWith(program.module.code)).toBe(true);
    for (const entry of ['tau_mesh_sample', 'tau_mesh_gradient', 'tau_mesh_material']) {
      expect(shader).toContain(`fn ${entry}(`);
    }
  });
});
