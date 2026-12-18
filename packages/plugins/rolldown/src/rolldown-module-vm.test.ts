import { describe, expect, it, vi } from 'vitest';

import type { BundlerFileSystem } from '@taucad/bundler-core';
import { describeBundlerConformance } from '@taucad/runtime-testing';

import {
  loadRolldown,
  NativeRolldownCapabilityError,
  RolldownModuleVm,
  createRolldownModuleVm,
} from '#rolldown-module-vm.js';
import type { RolldownApi } from '#rolldown-module-vm.js';
import type { KernelSourceTransform } from '@taucad/runtime/bundler';

const fileSystem = (initial: Readonly<Record<string, string>>): BundlerFileSystem => {
  const files = new Map(Object.entries(initial));
  const encoder = new TextEncoder();
  async function readFile(path: string, encoding: 'utf8'): Promise<string>;
  async function readFile(path: string): Promise<Uint8Array<ArrayBuffer>>;
  async function readFile(path: string, encoding?: 'utf8'): Promise<string | Uint8Array<ArrayBuffer>> {
    const value = files.get(path);
    if (value === undefined) {
      throw new Error(`ENOENT: ${path}`);
    }
    return encoding === 'utf8' ? value : encoder.encode(value);
  }
  return {
    exists: async (path) => files.has(path),
    readFile,
    writeFile: async (path, content) => {
      files.set(path, typeof content === 'string' ? content : new TextDecoder().decode(content));
    },
    ensureDir: async () => undefined,
  };
};

// Same fixture and expectation as esbuild's lock test: both bundlers must produce identical exports.
const lockedProject = (dependencies: Readonly<Record<string, string>>): Record<string, string> => {
  const packages: Record<string, string> = {
    'node_modules/esm-pkg/package.json': JSON.stringify({
      name: 'esm-pkg',
      version: '1.0.0',
      type: 'module',
      exports: { '.': './dist/index.js', './sub': './dist/sub.js' },
    }),
    'node_modules/esm-pkg/dist/index.js': "import { helper } from './helper';\nexport const esm = helper + 1;",
    'node_modules/esm-pkg/dist/helper.js': 'export const helper = 10;',
    'node_modules/esm-pkg/dist/sub.js': "export const sub = 'sub';",
    'node_modules/cjs-pkg/package.json': JSON.stringify({ name: 'cjs-pkg', version: '2.0.0', main: 'lib/main.js' }),
    'node_modules/cjs-pkg/lib/main.js': "module.exports = { cjs: require('./util').value, dup: require('dup') };",
    'node_modules/cjs-pkg/lib/util.js': 'exports.value = 2;',
    'node_modules/cjs-pkg/node_modules/dup/package.json': JSON.stringify({ name: 'dup', version: '2.0.0' }),
    'node_modules/cjs-pkg/node_modules/dup/index.js': "module.exports = '2.0.0';",
    'node_modules/dup/package.json': JSON.stringify({ name: 'dup', version: '1.0.0' }),
    'node_modules/dup/index.js': "module.exports = '1.0.0';",
  };
  const rows = Object.fromEntries(
    Object.entries(packages)
      .filter(([path]) => path.endsWith('/package.json'))
      .map(([path, text]) => [path.slice(0, -'/package.json'.length), { version: JSON.parse(text).version as string }]),
  );
  return {
    ...packages,
    'package.json': JSON.stringify({ name: 'model', dependencies }),
    'package-lock.json': JSON.stringify({
      lockfileVersion: 3,
      requires: true,
      packages: { '': { name: 'model', dependencies }, ...rows },
    }),
    'main.ts': [
      "import { esm } from 'esm-pkg';",
      "import { sub } from 'esm-pkg/sub';",
      "import cjs from 'cjs-pkg';",
      "import dup from 'dup';",
      'export const result = { esm, sub, cjs: cjs.cjs, nestedDup: cjs.dup, rootDup: dup };',
    ].join('\n'),
  };
};

describe('Rolldown over a locked node_modules tree', () => {
  const dependencies = { 'cjs-pkg': '^2.0.0', dup: '^1.0.0', 'esm-pkg': '^1.0.0' };

  it('bundles ESM, CJS, subpath and nested duplicate packages', async () => {
    const vm = await createRolldownModuleVm({ filesystem: fileSystem(lockedProject(dependencies)) });
    const bundled = await vm.bundle('main.ts');
    expect(bundled).toMatchObject({ success: true, issues: [] });
    await expect(vm.execute<{ result: unknown }>(bundled.code)).resolves.toMatchObject({
      success: true,
      value: { result: { esm: 11, sub: 'sub', cjs: 2, nestedDup: '2.0.0', rootDup: '1.0.0' } },
    });
    vm.dispose();
  });

  it('fails a missing package with its stable code', async () => {
    const vm = await createRolldownModuleVm({
      filesystem: fileSystem({
        ...lockedProject({ ...dependencies, absent: '^1.0.0' }),
        'main.ts': "import 'absent';",
      }),
    });
    const bundled = await vm.bundle('main.ts');
    expect(bundled).toMatchObject({
      success: false,
      issues: [{ code: 'BUNDLER_FAILED', details: { code: 'package-not-installed', name: 'absent' } }],
    });
    expect(bundled.issues[0]?.message).toContain("package-not-installed: Package 'absent' is not installed");
    vm.dispose();
  });

  it('warns package-not-locked for a CDN import in a project without a lock', async () => {
    vi.stubGlobal('fetch', async () => new Response('/* is-number@7.0.0 */ export default () => true;'));
    try {
      const vm = await createRolldownModuleVm({
        filesystem: fileSystem({ 'main.ts': "import isNumber from 'is-number'; export const ok = isNumber(1);" }),
      });
      const bundled = await vm.bundle('main.ts');
      expect(bundled).toMatchObject({
        success: true,
        issues: [{ severity: 'warning', details: { code: 'package-not-locked', name: 'is-number' } }],
      });
      vm.dispose();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('refuses an unlocked import with package-not-locked and no request under the locked profile', async () => {
    const fetchMock = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', fetchMock);
    try {
      const vm = await createRolldownModuleVm({
        filesystem: fileSystem({ 'main.ts': "import isNumber from 'is-number'; export const ok = isNumber(1);" }),
        acquisition: 'locked',
      });
      const bundled = await vm.bundle('main.ts');
      expect(bundled).toMatchObject({
        success: false,
        issues: [{ code: 'BUNDLER_FAILED', details: { code: 'package-not-locked', name: 'is-number' } }],
      });
      expect(fetchMock).not.toHaveBeenCalled();
      vm.dispose();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describeBundlerConformance({
  name: 'native Rolldown',
  create: async (filesystem, options) =>
    createRolldownModuleVm({
      filesystem,
      autoExportNames: ['main', 'defaultParams', 'getParameterDefinitions'],
      ...options,
    }),
});

describe('static asset imports', () => {
  it('evaluates a model import to its project path, never its bytes, as esbuild does', async () => {
    const vm = await createRolldownModuleVm({
      filesystem: fileSystem({
        'boards/main.ts': "import model from '../models/part.stl';\nexport default model;",
        'models/part.stl': 'solid part\nendsolid part\n',
      }),
    });
    const bundled = await vm.bundle('boards/main.ts');

    expect(bundled).toMatchObject({ success: true, referencedPaths: ['models/part.stl'] });
    expect(bundled.code).not.toContain('solid part');
    await expect(vm.execute(bundled.code)).resolves.toMatchObject({ value: { default: '/models/part.stl' } });
    vm.dispose();
  });
});

describe('native Rolldown lifecycle', () => {
  it('selects native Rolldown when browser globals are present', async () => {
    vi.stubGlobal('crossOriginIsolated', false);
    try {
      await expect(
        createRolldownModuleVm({ filesystem: fileSystem({ 'main.ts': 'export default 42;' }) }),
      ).resolves.toBeInstanceOf(RolldownModuleVm);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('shares concurrent engine initialization and reinitializes VMs', async () => {
    const [leftApi, rightApi] = await Promise.all([loadRolldown(), loadRolldown()]);
    expect(leftApi).toBe(rightApi);

    const run = async (): Promise<void> => {
      const vm = await createRolldownModuleVm({ filesystem: fileSystem({ 'main.ts': 'export default 42;' }) });
      await expect(vm.bundle('main.ts')).resolves.toMatchObject({ success: true });
      vm.dispose();
    };
    await run();
    await run();
  });

  it('closes every created build after success and failure', async () => {
    const close = vi.fn(async () => undefined);
    let generation = 0;
    const generate = vi.fn(async () => {
      generation += 1;
      if (generation === 2) {
        throw new Error('generation failed');
      }
      return { output: [] };
    });
    const api = { rolldown: vi.fn(async () => ({ close, generate })) } as unknown as RolldownApi;
    const vm = new RolldownModuleVm({ filesystem: fileSystem({ 'main.ts': 'export default 1;' }) }, api);
    try {
      await expect(vm.detectImports('main.ts')).resolves.toMatchObject({ detectedModules: [] });
      await expect(vm.detectImports('main.ts')).rejects.toThrow('generation failed');
      expect(close).toHaveBeenCalledTimes(2);
    } finally {
      vm.dispose();
    }
  });

  it('binds a builtin global name only from its registry expression', async () => {
    vi.stubGlobal('__rolldownBuiltinScopeA', { token: 'A' });
    try {
      const vm = await createRolldownModuleVm({
        filesystem: fileSystem({
          'main.ts': 'export const result = { scoped: scopedBuiltin.token, unbound: typeof unboundBuiltin };',
        }),
      });
      vm.registerModule('scoped-builtin', {
        version: '1.0.0',
        code: 'export default globalThis.__rolldownBuiltinScopeA;',
        globalName: 'scopedBuiltin',
        registryExpression: 'globalThis.__rolldownBuiltinScopeA',
      });
      vm.registerModule('unbound-builtin', {
        version: '1.0.0',
        code: 'export default {};',
        globalName: 'unboundBuiltin',
      });

      const bundled = await vm.bundle('main.ts');
      expect(bundled.success).toBe(true);
      // Rolldown may inline the banner binding, so assert what the bundle reads, not how it spells it.
      expect(bundled.code).not.toContain('unboundBuiltin =');
      expect(bundled.code).not.toContain('__KERNEL_MODULES__');
      await expect(vm.execute<{ result: unknown }>(bundled.code)).resolves.toMatchObject({
        success: true,
        value: { result: { scoped: 'A', unbound: 'undefined' } },
      });
      vm.dispose();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('binds only the named globals, in name order, whatever else was registered first', async () => {
    const builtin = (globalName: string) => ({
      version: '1.0.0',
      code: 'export default {};',
      globalName,
      registryExpression: `globalThis.__rolldownKeyHistory_${globalName}`,
    });
    const source = { 'main.ts': 'export const result = [typeof alpha, typeof beta, typeof other];' };
    const fresh = await createRolldownModuleVm({ filesystem: fileSystem(source) });
    fresh.registerModule('beta-lib', builtin('beta'));
    fresh.registerModule('alpha-lib', builtin('alpha'));
    const warm = await createRolldownModuleVm({ filesystem: fileSystem(source) });
    warm.registerModule('other-lib', builtin('other'));
    warm.registerModule('alpha-lib', builtin('alpha'));
    warm.registerModule('beta-lib', builtin('beta'));
    try {
      const globals = ['alpha-lib', 'beta-lib'];
      const [freshBundle, warmBundle] = await Promise.all([
        fresh.bundle('main.ts', undefined, { globals }),
        warm.bundle('main.ts', undefined, { globals }),
      ]);
      expect(freshBundle.success).toBe(true);
      expect(warmBundle.code).toBe(freshBundle.code);
      expect(warmBundle.code).not.toContain('__rolldownKeyHistory_other');
    } finally {
      fresh.dispose();
      warm.dispose();
    }
  });

  it('provides an actionable stable native capability error', () => {
    const error = new NativeRolldownCapabilityError(new Error('missing binding'));
    expect(error).toMatchObject({
      name: 'NativeRolldownCapabilityError',
      code: 'ROLLDOWN_NATIVE_UNAVAILABLE',
    });
    expect(error.message).toContain('optional dependencies');
  });
});

describe('Rolldown with a kernel source transform', () => {
  it('rewrites project modules with the engine parser and leaves packages and builtins alone', async () => {
    const vm = await createRolldownModuleVm({
      filesystem: fileSystem({
        'project/model.ts': [
          "import { scale } from 'kernel';",
          "import { half } from './half';",
          'type Size = { width: number };',
          'export const value = (size: Size): number => scale(half(size.width));',
        ].join('\n'),
        'project/half.js': 'export const half = (value) => value / 2;',
      }),
    });
    vm.registerModule('kernel', { version: '0.0.0-test', code: 'export const scale = (value) => value * 10 / 2;' });
    const seen: Array<{ path: string; lang: string; program: string }> = [];
    const transform: KernelSourceTransform = {
      name: 'test-transform',
      transform(module) {
        seen.push({ path: module.path, lang: module.lang, program: module.parse(module.code).type });
        return module.code.replaceAll('/ 2', '* 4');
      },
    };
    const transformed = await vm.bundle('project/model.ts', undefined, { transform });
    expect(transformed.success).toBe(true);
    expect(seen.toSorted((a, b) => a.path.localeCompare(b.path))).toEqual([
      { path: 'project/half.js', lang: 'js', program: 'Program' },
      { path: 'project/model.ts', lang: 'ts', program: 'Program' },
    ]);
    const rewritten = await vm.execute<{ value: (size: { width: number }) => number }>(transformed.code);
    // The project's half gives 3 * 4 = 12; the builtin still halves: 12 * 10 / 2 = 60.
    expect(rewritten.success && rewritten.value.value({ width: 3 })).toBe(60);
    const plain = await vm.bundle('project/model.ts');
    const original = await vm.execute<{ value: (size: { width: number }) => number }>(plain.code);
    expect(original.success && original.value.value({ width: 3 })).toBe(7.5);
  });
});
