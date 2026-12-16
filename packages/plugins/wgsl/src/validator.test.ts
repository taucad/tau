// @vitest-environment node
import { readFileSync } from 'node:fs';

import { createTestGeometry } from '@taucad/runtime-testing';
import { defineRuntime } from '@taucad/runtime/worker';
import type { KernelIssue } from '@taucad/runtime/kernel';
import { parseWgsl, validate } from 'naga-wasm';
import { describe, expect, it, vi } from 'vitest';

import { compileModel } from '#compile.js';
import { wgslKernel } from '#naga.kernel.js';
import { compilerValidator, nagaValidator } from '#validator.js';
import type { WgslValidator } from '#validator.js';
import { createWebGpuShaderCompiler } from '#webgpu.js';
import type { WgslCompilationMessage, WgslGpu, WgslShaderCompiler } from '#webgpu.js';
import { createWgslKernel } from '#wgsl.kernel.js';

const bracket = readFileSync(new URL('fixtures/bracket.wgsl', import.meta.url), 'utf8');
const naga = nagaValidator({ parseWgsl, validate });

/** The bracket with one authored line replaced; lines are 1-based. */
const withLine = (line: number, text: string): string => {
  const lines = bracket.split('\n');
  lines[line - 1] = text;
  return lines.join('\n');
};

const compile = async (source: string, validator: WgslValidator) =>
  compileModel({
    entry: 'model.wgsl',
    files: new Map([['model.wgsl', source]]),
    parameters: {},
    readFile: async () => {
      throw new Error('no textures');
    },
    validate: validator,
  });

const issuesOf = async (source: string, validator: WgslValidator): Promise<readonly KernelIssue[]> => {
  const result = await compile(source, validator);
  if (!('issues' in result)) {
    throw new Error('expected issues');
  }
  return result.issues;
};

/** A compiler that answers each call with the next recorded list of messages, and records what it was given. */
const replay = (...answers: ReadonlyArray<readonly WgslCompilationMessage[]>) => {
  const given: string[] = [];
  const compiler: WgslShaderCompiler = async (code) => {
    given.push(code);
    return answers[given.length - 1] ?? [];
  };
  return { compiler, given };
};

const error = (message: string, line: number, column: number): WgslCompilationMessage => ({
  type: 'error',
  message,
  lineNum: line,
  linePos: column,
});

/*
 * Tint's answers for these modules, recorded from Dawn's Tint (`webgpu` 0.6.2, null backend) on the linked and lowered
 * bracket, the same text `compileModel` hands the validator. S-04 found Dawn's Tint equal to Chromium's on message,
 * line and column on all 36 of its runs, so these stand in for the desktop renderer's `getCompilationInfo`.
 */
const tint = {
  typeMismatch: error(
    "type mismatch for argument 2 in call to 'subtract_sharp', expected 'f32', got 'vec2<f32>'",
    32,
    31,
  ),
  returnTrue: error(
    "return statement type must match its function return type, returned 'bool', expected 'f32'",
    25,
    3,
  ),
  missingReturn: error('missing return at end of function', 26, 1),
};

describe('compilerValidator refusal parity with naga', () => {
  it('refuses a type error at the same authored line and column as naga', async () => {
    const source = withLine(36, '  return subtract_sharp(body, vec2f(1.0));');
    const [fromTint] = await issuesOf(source, compilerValidator(replay([tint.typeMismatch]).compiler));
    const [fromNaga] = await issuesOf(source, naga);

    expect(fromTint).toMatchObject({
      code: 'SHADER_INVALID',
      message: tint.typeMismatch.message,
      location: { fileName: 'model.wgsl', startLineNumber: 36, startColumn: 31 },
    });
    expect(fromTint?.location).toEqual(fromNaga?.location);
  });

  it('refuses a wrong return type at the same authored line as naga, at the statement column', async () => {
    const source = withLine(29, '  return true;');
    const [fromTint] = await issuesOf(source, compilerValidator(replay([tint.returnTrue]).compiler));
    const [fromNaga] = await issuesOf(source, naga);

    expect(fromTint?.location).toEqual({ fileName: 'model.wgsl', startLineNumber: 29, startColumn: 3 });
    expect(fromNaga?.location?.startLineNumber).toBe(29);
  });

  it("refuses a missing return at the function's closing brace, where naga blames its header (S-04 v05)", async () => {
    const source = withLine(29, '  let unused = 1.0;');
    const [fromTint] = await issuesOf(source, compilerValidator(replay([tint.missingReturn]).compiler));
    const [fromNaga] = await issuesOf(source, naga);

    expect(fromTint?.location).toEqual({ fileName: 'model.wgsl', startLineNumber: 30, startColumn: 1 });
    expect(fromNaga?.location?.startLineNumber).toBe(28);
  });

  it('accepts the bracket, validating the module alone and then with the reference glue', async () => {
    const { compiler, given } = replay([], []);

    expect('content' in (await compile(bracket, compilerValidator(compiler)))).toBe(true);
    expect(given).toHaveLength(2);
    expect(given[0]).toContain('fn field(');
    expect(given[1]).toContain('fn m_field(');
    expect(given[1]!.length).toBeGreaterThan(given[0]!.length);
  });

  it('maps a glue-pass error on a module line to its authored line, and one on a glue line to no line', async () => {
    const onModule = await issuesOf(bracket, compilerValidator(replay([], [error('in module', 32, 5)]).compiler));
    const onGlue = await issuesOf(bracket, compilerValidator(replay([], [error('in glue', 9999, 1)]).compiler));

    expect(onModule[0]?.location).toEqual({ fileName: 'model.wgsl', startLineNumber: 36, startColumn: 5 });
    expect(onGlue[0]).toMatchObject({ code: 'SHADER_INVALID', message: 'in glue' });
    expect(onGlue[0]?.location).toBeUndefined();
  });
});

describe('compilerValidator', () => {
  it('takes the first error and ignores warnings and info', async () => {
    const validator = compilerValidator(async () => [
      { type: 'warning', message: 'unreachable code', lineNum: 3, linePos: 1 },
      { type: 'info', message: 'note', lineNum: 4, linePos: 1 },
    ]);

    await expect(validator('fn f() {}')).resolves.toBeUndefined();
    await expect(
      compilerValidator(async () => [
        { type: 'warning', message: 'unreachable code', lineNum: 3, linePos: 1 },
        error('first', 5, 7),
        error('second', 6, 1),
      ])('fn f() {}'),
    ).resolves.toEqual({ message: 'first', position: { line: 5, column: 7 } });
  });

  it('gives an error with no position none', async () => {
    await expect(compilerValidator(async () => [error('whole module', 0, 0)])('')).resolves.toEqual({
      message: 'whole module',
      position: undefined,
    });
  });

  it('refuses, with the reason and no line, when the compiler cannot run', async () => {
    const [issue] = await issuesOf(
      bracket,
      compilerValidator(async () => {
        throw new Error('no WebGPU adapter is available');
      }),
    );

    expect(issue).toMatchObject({ code: 'SHADER_INVALID', severity: 'error' });
    expect(issue?.message).toBe('The WGSL could not be validated on this host: no WebGPU adapter is available');
    expect(issue?.location).toBeUndefined();
  });
});

describe('createWgslKernel validator selection', () => {
  const render = async (compileShader?: WgslShaderCompiler) =>
    createTestGeometry({
      runtime: defineRuntime({
        kernels: [compileShader === undefined ? wgslKernel() : createWgslKernel({ compileShader })()],
      }),
      files: { 'model.wgsl': withLine(36, '  return subtract_sharp(body, vec2f(1.0));') },
      open: { source: { path: 'model.wgsl' } },
      view: (document) => document.view('field'),
    });

  it('validates with the given compiler instead of naga', async () => {
    const compileShader = vi.fn<WgslShaderCompiler>(async () => [tint.typeMismatch]);
    const result = await render(compileShader);

    expect(compileShader).toHaveBeenCalledTimes(1);
    expect(result.success).toBe(false);
    expect(result.issues[0]).toMatchObject({
      code: 'SHADER_INVALID',
      message: tint.typeMismatch.message,
      location: { fileName: 'model.wgsl', startLineNumber: 36, startColumn: 31 },
    });
  });

  it('validates with naga in `wgslKernel`', async () => {
    const result = await render();

    expect(result.success).toBe(false);
    expect(result.issues[0]).toMatchObject({
      message: 'expected `f32`, found `vec2<f32>`',
      location: { fileName: 'model.wgsl', startLineNumber: 36 },
    });
  });
});

describe('createWebGpuShaderCompiler', () => {
  const never = new Promise<unknown>(() => {
    /* A device that is never lost. */
  });
  const device = (messages: readonly WgslCompilationMessage[], lost = never) => ({
    createShaderModule: vi.fn(() => ({ getCompilationInfo: async () => ({ messages }) })),
    lost,
  });

  it('rejects with a reason where there is no WebGPU or no adapter', async () => {
    await expect(createWebGpuShaderCompiler(undefined)('')).rejects.toThrow('WebGPU is not available in this window.');
    await expect(createWebGpuShaderCompiler({ requestAdapter: async () => null })('')).rejects.toThrow(
      'no WebGPU adapter is available',
    );
  });

  it("returns the compiler's messages, with one device for every compile", async () => {
    const extra = { offset: 9, length: 3 };
    const opened = device([{ ...error('bad', 2, 4), ...extra }]);
    const requestDevice = vi.fn(async () => opened);
    const gpu: WgslGpu = { requestAdapter: async () => ({ requestDevice }) };
    const compileShader = createWebGpuShaderCompiler(gpu);

    await expect(compileShader('a')).resolves.toEqual([{ type: 'error', message: 'bad', lineNum: 2, linePos: 4 }]);
    await compileShader('b');
    expect(requestDevice).toHaveBeenCalledTimes(1);
    expect(opened.createShaderModule).toHaveBeenLastCalledWith({ code: 'b', label: 'tau-wgsl-validate' });
  });

  it('rejects a compile its device is lost during, rather than reading no messages as valid', async () => {
    let lose: (() => void) | undefined;
    const lost = new Promise<unknown>((resolve) => {
      lose = () => {
        resolve(undefined);
      };
    });
    const hanging = {
      createShaderModule: () => ({
        getCompilationInfo: async () =>
          new Promise<{ messages: readonly WgslCompilationMessage[] }>(() => {
            /* A lost device never answers. */
          }),
      }),
      lost,
    };
    const compileShader = createWebGpuShaderCompiler({
      requestAdapter: async () => ({ requestDevice: async () => hanging }),
    });
    const pending = compileShader('a');
    await Promise.resolve();
    lose?.();

    await expect(pending).rejects.toThrow('the GPU device was lost while compiling');
  });

  it('opens a new device after the last one is lost, and after a failed request', async () => {
    let lose: (() => void) | undefined;
    const first = device(
      [],
      new Promise<unknown>((resolve) => {
        lose = () => {
          resolve(undefined);
        };
      }),
    );
    const requestDevice = vi
      .fn<() => Promise<ReturnType<typeof device>>>()
      .mockResolvedValueOnce(first)
      .mockResolvedValue(device([]));
    let adapters = 0;
    const compileShader = createWebGpuShaderCompiler({
      requestAdapter: async () => {
        adapters += 1;
        return adapters === 1 ? null : { requestDevice };
      },
    });

    await expect(compileShader('a')).rejects.toThrow('no WebGPU adapter');
    await compileShader('a');
    lose?.();
    await Promise.resolve();
    await compileShader('b');
    expect(requestDevice).toHaveBeenCalledTimes(2);
  });
});
