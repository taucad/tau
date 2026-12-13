import { describe, expect, it } from 'vitest';
import { assertBundledMirror, assertNamedDependencies } from '#bundled-declarations.js';
import type { WorkspaceProject } from '#resolver.js';

const library = (targets: readonly string[]): WorkspaceProject => ({
  name: 'ids',
  root: 'libs/ids',
  tags: ['type:lib'],
  targets,
  manifest: { name: '@taucad/ids', private: true },
  configured: true,
});

describe('assertBundledMirror', () => {
  it('should refuse a library that builds but has not been built', () => {
    expect(() => {
      assertBundledMirror(library(['build', 'test']), false);
    }).toThrow(/libs\/ids has a build target but no dist/u);
  });

  it('should skip a candidate with no build of its own', () => {
    expect(assertBundledMirror(library(['test']), false)).toBe(false);
  });

  it('should mirror a built library', () => {
    expect(assertBundledMirror(library(['build']), true)).toBe(true);
  });
});

describe('assertNamedDependencies', () => {
  it('should refuse a declaration that names an undeclared dependency as undefined<…>', () => {
    expect(() => {
      assertNamedDependencies('export declare const schema: undefined<undefined>;\n', 'dist/index.d.mts');
    }).toThrow(/dist\/index\.d\.mts names `undefined<`/u);
  });

  it('should accept declarations that name undefined only as a type', () => {
    expect(() => {
      assertNamedDependencies(
        'export type Maybe<T> = T | undefined;\nexport declare const x: Array<undefined>;\n',
        'a.d.mts',
      );
    }).not.toThrow();
  });
});
