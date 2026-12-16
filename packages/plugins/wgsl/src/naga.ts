import type { Module, ModuleInfo } from 'naga-wasm';

import type { Position } from '#scan.js';

/** The naga-wasm functions the kernel uses. */
export type Naga = Readonly<{
  parseWgsl: (source: string) => Module;
  validate: (module: Module) => ModuleInfo;
}>;

/** One naga error: its first line, and the module position it names, if any. */
export type NagaProblem = Readonly<{ message: string; position: Position | undefined }>;

/**
 * Read a naga error's position from its codespan text (S-04): the header names the offending token of a parse error
 * and the enclosing function of a validation error, whose inner label (`^^^` under a source line) names the
 * expression. Only the line is taken from that label: its column is wrong on tab-indented lines.
 *
 * @param error - What naga-wasm threw.
 * @returns The message and position.
 */
export function readNagaError(error: unknown): NagaProblem {
  const failure = error as { kind?: string; formatted?: string; message?: string } | undefined;
  const formatted = String(failure?.formatted ?? failure?.message ?? error);
  const head = /wgsl:(\d+):(\d+)/u.exec(formatted);
  const header = head ? { line: Number(head[1]), column: Number(head[2]) } : undefined;
  let labelLine: number | undefined;
  if (failure?.kind === 'validation') {
    let current: { line: number; prefix: number } | undefined;
    for (const text of formatted.split('\n')) {
      const source = /^(\s*(\d+) │ )([│╭] )?/u.exec(text);
      if (source) {
        current = { line: Number(source[2]), prefix: source[1]!.length + (source[3]?.length ?? 0) };
        continue;
      }
      if (current && /^\s*│/u.test(text) && !/╰─*\^/u.test(text) && text.indexOf('^') >= current.prefix) {
        labelLine = current.line;
        break;
      }
    }
  }
  const message = String(failure?.message ?? formatted)
    .split('\n')[0]!
    .replace(/^error:\s*/u, '');
  const position = labelLine !== undefined && labelLine !== header?.line ? { line: labelLine, column: 1 } : header;
  return { message, position };
}

/**
 * Parse and validate WGSL with naga (contract section 4.5, the third source). naga reports one error per run.
 *
 * @param naga - The loaded naga-wasm module.
 * @param code - The WGSL to check.
 * @returns The error, or `undefined` when naga accepts the text.
 */
export function validateWithNaga(naga: Naga, code: string): NagaProblem | undefined {
  let module: Module | undefined;
  try {
    module = naga.parseWgsl(code);
    naga.validate(module).free();
    return undefined;
  } catch (error) {
    return readNagaError(error);
  } finally {
    module?.free();
  }
}
