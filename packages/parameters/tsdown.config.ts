import { bundlePattern, workspace } from '@taucad/nx';
import { assembleBundledDeclarations } from '@taucad/nx/bundled-declarations';
import { defineConfig } from 'tsdown';
import type { UserConfig } from 'tsdown';

const baseConfig: UserConfig = {
  entry: [
    'src/index.ts',
    'src/schema-admission.ts',
    'src/bounded-json.ts',
    'src/authority.ts',
    'src/authored-model.ts',
    'src/parameter-set.machine.ts',
  ],
  copy: [
    { from: '../../license', to: 'dist', rename: 'LICENSE' },
    { from: '../../docs/licensing/third-party-licenses.md', to: 'dist', rename: 'THIRD_PARTY_LICENSES.md' },
    { from: 'NOTICE', to: 'dist' },
  ],
  sourcemap: false,
  clean: true,
  dts: { eager: true },
  minify: true,
  hooks: {
    // eslint-disable-next-line @typescript-eslint/naming-convention -- tsdown's hook API uses colon-delimited names.
    'build:done': async ({ options }) => assembleBundledDeclarations(process.cwd(), options.outDir, 'parameters'),
  },
  tsconfig: 'tsconfig.build.json',
  unbundle: true,
};

export default defineConfig(async () => {
  const pattern = bundlePattern(await workspace(), 'parameters');
  return {
    ...baseConfig,
    format: 'esm',
    outDir: 'dist',
    deps: { alwaysBundle: [pattern], dts: { neverBundle: [pattern] } },
  } satisfies UserConfig;
});
