import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * V12 and I5 (face-table-v1.md § 14, charter I5): the table core imports no kernel type and no GPU type. Enforced here
 * on the source, and by the manifest's one dependency being `@taucad/scalar-core`, the kernel-neutral word program the
 * artifact validator checks with (PA-1: it imports `scalarProgramLimits` and the program and guard validators).
 */
const allowedDependency = '@taucad/scalar-core';
const root = join(import.meta.dirname, '..');
const sources = readdirSync(join(root, 'src'), {
  encoding: 'utf8',
  recursive: true,
})
  .filter((name) => name.endsWith('.ts') && !name.includes('.test'))
  .map((name) => ({
    name,
    // Comments are prose: a doc comment naming OpenCascade is not an import.
    code: readFileSync(join(root, 'src', name), 'utf8')
      .replaceAll(/\/\*[\S\s]*?\*\//g, '')
      .replaceAll(/^\s*\/\/.*$/gm, ''),
  }));

describe('import boundary (V12, I5)', () => {
  it('has no runtime or peer dependency but the scalar core', () => {
    const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as Record<string, unknown>;
    expect(manifest['dependencies'] ?? {}).toEqual({ [allowedDependency]: 'workspace:*' });
    expect(manifest['peerDependencies'] ?? {}).toEqual({});
    expect(manifest['optionalDependencies'] ?? {}).toEqual({});
  });

  it('imports only its own modules and the scalar core from library source', () => {
    expect(sources.length).toBeGreaterThan(10);
    const outside = sources.flatMap(({ name, code }) =>
      [...code.matchAll(/(?:from\s+|import\s*\(\s*|import\s+)["']([^"']+)["']/g)]
        .map((match) => match[1]!)
        .filter((specifier) => !specifier.startsWith('#') && specifier !== allowedDependency)
        .map((specifier) => `${name}: ${specifier}`),
    );
    expect(outside).toEqual([]);
  });

  it('names no kernel or GPU type', () => {
    const kernelOrGpu =
      /\b(?:GPU[A-Z]\w*|WebGPU|WebGL\w*|TopoDS\w*|BRep_\w+|Geom_\w+|OpenCascade\w*|opencascade|replicad|manifold-3d|THREE)\b/;
    const named = sources
      .filter(({ code }) => kernelOrGpu.test(code))
      .map(({ name, code }) => `${name}: ${kernelOrGpu.exec(code)![0]}`);
    expect(named).toEqual([]);
  });
});
