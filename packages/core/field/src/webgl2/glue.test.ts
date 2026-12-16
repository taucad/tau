import { parseWgsl, validate, writeGlsl } from 'naga-wasm';
import { describe, expect, it } from 'vitest';
import { bracketRender, texturedClockRender } from '#fixtures.test-support.js';
import { createFieldProgram } from '#render.js';
import { createFieldGlShader, glEntryPoints, glGroup } from '#webgl2/glue.js';

// The naga GLSL writer runs here in Node; the browser suite (`*.browser.test.ts`) compiles and draws its output.

describe('createFieldGlShader', () => {
  it.each([
    ['the bracket', bracketRender],
    ['a module with two textures and a clock', texturedClockRender],
  ])('should translate every entry to GLSL ES 3.00 with %s', (_name, render) => {
    const program = createFieldProgram(render);
    const shader = createFieldGlShader(program);
    expect(shader.startsWith(program.module.code)).toBe(true);
    const module = parseWgsl(shader);
    const info = validate(module);
    for (const entryPoint of glEntryPoints) {
      const { code, reflection } = writeGlsl(module, info, {
        version: '300 es',
        stage: 'fragment',
        entryPoint,
      });
      expect(code.startsWith('#version 300 es')).toBe(true);
      expect(code).toContain('precision highp float;');
      // The writer keeps only the blocks an entry reads: the sampler's own always; slots and the view (the clock) as used.
      const blocks = Object.values(reflection.uniforms).map((binding) => `${binding!.group}:${binding!.binding}`);
      expect(blocks).toContain(`${String(glGroup)}:0`);
      for (const block of blocks) {
        expect(['0:0', '0:1', `${String(glGroup)}:0`]).toContain(block);
      }
      expect(blocks.includes('0:0')).toBe(program.uniforms.members.length > 0);
      // Module textures become combined samplers in group 2; the points texture is group 1, binding 1.
      const textureBindings = Object.values(reflection.textures).map((binding) => binding.texture?.group);
      for (const group of textureBindings) {
        expect([glGroup, 2]).toContain(group);
      }
      if (program.textures) {
        expect(textureBindings).toContain(2);
      }
    }
    info.free();
    module.free();
  });
});
