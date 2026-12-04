import { bundlePattern, workspace } from '@taucad/nx';
import { assembleBundledDeclarations } from '@taucad/nx/bundled-declarations';
import { defineConfig } from 'tsdown';
import type { UserConfig } from 'tsdown';

/*
 * Packages that must remain external from the CLI bin bundle. Bundling them
 * inlines `new URL(literal, import.meta.url)` references and breaks every
 * runtime asset/dynamic-plugin lookup at execution time. The CLI bin is a
 * thin shim that loads the runtime and its WASM-bearing deps from
 * `node_modules` at runtime so the upstream `import.meta.url` survives.
 *
 * @see docs/research/runtime-zero-config-bundling.md (R1, R9)
 */
const cliExternals: Array<RegExp | string> = [
  /^@taucad\//,
  'replicad',
  'replicad-opencascadejs',
  'libcascade',
  'manifold-3d',
  '@kittycad/lib',
  'esbuild-wasm',
  '@taulabs/openrscad-engine',
  'jszip',
  '@napi-rs/keyring',
];

const baseConfig: UserConfig = {
  entry: ['src/index.ts', 'src/geospec/index.ts'],
  sourcemap: false,
  clean: ['dist'],
  dts: { eager: true },
  minify: true,
  hooks: {
    // eslint-disable-next-line @typescript-eslint/naming-convention -- tsdown's hook API uses colon-delimited names.
    'build:done': async ({ options }) => assembleBundledDeclarations(process.cwd(), options.outDir, 'cli'),
  },
  tsconfig: 'tsconfig.build.json',
  unbundle: true,
};

const cliConfig: UserConfig = {
  entry: {
    tau: 'src/bin.ts',
    'host-runtime-child': 'src/host-runtime-child.ts',
    'compute-store-worker': 'src/compute-store.worker.ts',
    'runtime-worker': 'src/runtime.worker.ts',
    // The daemon's image-only runtime thread, which renders `screenshot` images outside the runtime child.
    'image-runtime-worker': 'src/image-runtime.worker.ts',
    // Imported by URL inside each `tau test` GeoSpec pool worker, so it must be a real file.
    'geospec-exporter': 'src/geospec/exporter-module.ts',
    // Imported by URL inside each `tau test` GeoSpec pool worker for Tau's module VM.
    'geospec-module-vm': 'src/geospec/module-vm.ts',
  },
  format: 'esm',
  outDir: 'dist/bin',
  platform: 'node',
  target: 'node24',
  clean: ['dist/bin'],
  dts: false,
  minify: false,
  sourcemap: false,
  tsconfig: 'tsconfig.build.json',
  deps: { neverBundle: cliExternals },
  banner: { js: '#!/usr/bin/env node' },
};

export default defineConfig(async () => {
  const pattern = bundlePattern(await workspace(), 'cli');
  const packageConfig: UserConfig = {
    ...baseConfig,
    format: 'esm',
    outDir: 'dist',
    deps: { alwaysBundle: [pattern], dts: { neverBundle: [pattern] } },
  };
  return [packageConfig, cliConfig];
});
