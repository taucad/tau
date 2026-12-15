// @vitest-environment node
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

import { nativeDeploymentOf } from '@taucad/native-process-core/adopter';
import { parsePluginDeployment, targetKey } from '@taucad/runtime/preparation/node';
import type { ClosureLaunch, InstalledFile } from '@taucad/runtime/preparation/node';
import { describe, expect, it } from 'vitest';

import { omegaLaunchSet, omegaNative } from '#native.js';
import { omegaKernel } from '#omega.kernel.js';
import { omega } from '#omega.plugin.js';

const row = (path: string, digit: string): InstalledFile => ({
  path,
  byteLength: 1,
  sha256: digit.repeat(64),
  mode: 0o755,
});

const closure: ClosureLaunch = {
  package: '@taucad/omega',
  dependency: 'engine',
  root: '/store/closures/sha256/0123',
  closureIntegrity: 'sha256-AAAA',
  files: [
    row('bin/omega', 'a'),
    row('bin/licenses/go/LICENSE', 'b'),
    row('bin/tau-omega-sbom.cdx.json', 'c'),
    row('launch.json', 'd'),
  ],
};

describe('omegaNative', () => {
  it('should adopt the package named in its manifest', async () => {
    const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')) as {
      name: string;
    };

    expect(omegaNative).toMatchObject({ package: manifest.name, ecosystem: 'none' });
    expect(omegaNative).not.toHaveProperty('seal');
  });

  it('should map a sealed closure to the executable, its digest and the closure root', () => {
    const options = omegaNative.optionsFromClosure(closure);

    expect(options).toEqual({
      executablePath: '/store/closures/sha256/0123/bin/omega',
      executableSha256: 'a'.repeat(64),
      runtimePath: '/store/closures/sha256/0123',
    });
    expect(omegaNative.optionsSchema.parse(options)).toEqual(options);
    expect(omegaNative.optionsSchema.safeParse({ ...options, executableSha256: 'short' }).success).toBe(false);
  });

  it('should pick the Windows executable in a Windows closure', () => {
    const windows = { ...closure, files: [row('bin/omega.exe', 'e'), row('launch.json', 'd')] };

    expect(omegaNative.launchSet(windows.files)).toEqual(['bin/omega.exe']);
    expect(omegaNative.optionsFromClosure(windows).executablePath).toBe('/store/closures/sha256/0123/bin/omega.exe');
  });

  it('should launch only the executable, and only when the closure lists it', () => {
    expect(omegaLaunchSet(closure.files)).toEqual(['bin/omega']);
    expect(omegaLaunchSet([])).toEqual(['bin/omega']);
  });

  it('should refuse a closure without the executable, or with a link in its place', () => {
    const missing = { ...closure, files: [row('bin/licenses/go/LICENSE', 'b')] };
    const linked = { ...closure, files: [{ ...row('bin/omega', 'a'), symlinkTarget: '/bin/sh' }] };

    expect(() => omegaNative.optionsFromClosure(missing)).toThrow(/has no bin\/omega/u);
    expect(() => omegaNative.optionsFromClosure(linked)).toThrow(/has no bin\/omega/u);
  });
});

describe('omegaNative deployment', () => {
  const deployment = parsePluginDeployment(omegaNative.manifest, '@taucad/omega tau-plugin.json');

  it('should resolve the package root and entry from its own module', () => {
    expect(fileURLToPath(omegaNative.packageRoot)).toBe(fileURLToPath(new URL('../', import.meta.url)));
    expect(omegaNative.entry).toBe(new URL('native.ts', import.meta.url).href);
  });

  it('should import no kernel module, so a parent process prepares the kernel without loading it', async () => {
    const source = await readFile(new URL('native.ts', import.meta.url), 'utf8');
    const imports = [...source.matchAll(/from '(?<specifier>[^']+)'/gu)].map(({ groups }) => groups!['specifier']);

    expect(new Set(imports)).toEqual(
      new Set([
        '#omega.schemas.js',
        '@taucad/native-process-core/adopter',
        '@taucad/omega/tau-plugin.json',
        'node:path',
      ]),
    );
  });

  it('should launch only listed files and accept the mapped options on every golden target', async () => {
    const golden = JSON.parse(await readFile(new URL('../tau-plugin.golden.json', import.meta.url), 'utf8')) as Record<
      string,
      unknown
    >;
    const declared = new Set(
      Object.values(deployment.dependencies).flatMap((variants) => variants.map(({ target }) => targetKey(target))),
    );
    const listed = new Set(closure.files.map(({ path }) => path));

    expect(Object.keys(golden).length).toBeGreaterThan(0);
    for (const target of Object.keys(golden)) {
      expect(declared, target).toContain(target);
      expect(
        omegaNative.launchSet(closure.files).filter((path) => !listed.has(path)),
        target,
      ).toEqual([]);
      expect(
        omegaNative.optionsSchema.safeParse(omegaNative.optionsFromClosure(closure)).error,
        target,
      ).toBeUndefined();
    }
  });
});

describe('omegaKernel', () => {
  it('should carry omegaNative on every registration', () => {
    expect(nativeDeploymentOf(omegaKernel())).toBe(omegaNative);
    expect(nativeDeploymentOf(omegaKernel({ closure: omegaNative.optionsFromClosure(closure) }))).toBe(omegaNative);
  });

  it('should register one desktop kernel for .gsl with a field view', () => {
    const kernel = omegaKernel();

    expect(kernel).toMatchObject({ id: 'omega', extensions: ['gsl'] });
    expect(omega().capabilities.kernels.map(({ id }) => id)).toEqual(['omega']);
  });
});
