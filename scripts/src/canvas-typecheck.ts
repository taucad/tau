/**
 * Typecheck one canvas's entry graph with the same module map the canvas Vite runner uses.
 *
 * Usage: TAU_CANVAS_PATH=docs/research/artifacts/<subject>/canvas node scripts/src/canvas-typecheck.ts
 * Writes a generated tsconfig under out/research/canvas-typecheck/ and runs tsgo --noEmit.
 * Only diagnostics inside the canvas directory fail the check; app and package files keep their own typecheck.
 * Exit codes: 0 clean, 1 canvas diagnostics or setup error.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, parse, relative, resolve } from 'node:path';
import process from 'node:process';

import { beforeSpecifierPrefix, resolveBeforeRoot, resolveCanvasRoot } from '#canvas-vite.config.js';

const repoRoot = resolve(import.meta.dirname, '../..');
const canvasRoot = resolveCanvasRoot();
const subject = basename(dirname(canvasRoot));

// Mirrors the aliases in canvas-vite.config.ts; `paths` in an extending tsconfig replaces the base map, so the app's entries are restated.
const paths: Record<string, string[]> = {
  '@taucad/billing': [resolve(repoRoot, 'apps/libs/billing/src/index.ts')],
  '@taucad/billing/hooks/*': [
    resolve(repoRoot, 'apps/libs/billing/src/hooks/*.ts'),
    resolve(repoRoot, 'apps/libs/billing/src/hooks/*.tsx'),
  ],
  '@codemirror/*': [resolve(repoRoot, 'apps/ui/node_modules/@codemirror/*')],
  '@tanstack/*': [resolve(repoRoot, 'apps/ui/node_modules/@tanstack/*')],
  '@taucad/ui/*': [resolve(repoRoot, 'packages/ui/src/*')],
  // Packages the app imports whose exports map to source; the Vite runner resolves them from the app root.
  '@taucad/types': [resolve(repoRoot, 'libs/types/src/types/index.ts')],
  '@taucad/parameters': [resolve(repoRoot, 'packages/parameters/src/index.ts')],
  '@taucad/workbench-panes/*': [resolve(repoRoot, 'packages/workbench-panes/src/*')],
  '@taucad/viewer/*': [resolve(repoRoot, 'packages/viewer/src/*')],
  '@taucad/grammars': [resolve(repoRoot, 'libs/grammars/src/index.ts')],
  '@tau/api-guide': [resolve(repoRoot, 'scripts/canvas/api-guide.tsx')],
  '#index.js': [resolve(repoRoot, 'packages/runtime/src/index.ts')],
  '#*': [resolve(repoRoot, 'packages/ui/src/*'), resolve(repoRoot, 'apps/ui/app/*')],
};
// `@tau-before/<specifier>` (TAU_CANVAS_BEFORE_ROOT): the same map, restated inside the pinned checkout, and its
// bare packages from the pinned app's dependencies, as the Vite runner resolves them.
const readPackageName = (manifest: string): string | undefined => {
  const { name } = JSON.parse(readFileSync(manifest, 'utf8')) as { name?: unknown };
  return typeof name === 'string' ? name : undefined;
};
const beforeRoot = resolveBeforeRoot();
if (beforeRoot !== undefined) {
  for (const [specifier, targets] of Object.entries(paths)) {
    paths[`${beforeSpecifierPrefix}${specifier}`] = targets.map((target) =>
      resolve(beforeRoot, relative(repoRoot, target)),
    );
  }
  // Workspace packages export their source by subpath; dependencies come from the pinned app's install.
  for (const workspace of ['apps/libs', 'packages', 'packages/core', 'packages/plugins', 'libs']) {
    const directory = resolve(beforeRoot, workspace);
    for (const entry of existsSync(directory) ? readdirSync(directory, { withFileTypes: true }) : []) {
      const manifest = resolve(directory, entry.name, 'package.json');
      const name = entry.isDirectory() && existsSync(manifest) ? readPackageName(manifest) : undefined;
      if (name !== undefined && paths[`${beforeSpecifierPrefix}${name}/*`] === undefined) {
        paths[`${beforeSpecifierPrefix}${name}/*`] = [resolve(directory, entry.name, 'src/*')];
        paths[`${beforeSpecifierPrefix}${name}`] ??= [resolve(directory, entry.name, 'src/index.ts')];
      }
    }
  }
  paths[`${beforeSpecifierPrefix}*`] = [
    resolve(beforeRoot, 'apps/ui/node_modules/*'),
    resolve(beforeRoot, 'node_modules/*'),
    resolve(beforeRoot, 'node_modules/.pnpm/node_modules/*'),
  ];
}
const aliasesPath = resolve(canvasRoot, 'canvas.aliases.json');
if (existsSync(aliasesPath)) {
  const entries = JSON.parse(readFileSync(aliasesPath, 'utf8')) as Record<string, string>;
  for (const [specifier, target] of Object.entries(entries)) {
    paths[specifier] = [resolve(repoRoot, target)];
  }
}

const outputDirectory = resolve(repoRoot, 'out/research/canvas-typecheck', subject);
mkdirSync(outputDirectory, { recursive: true });
const tsconfigPath = resolve(outputDirectory, 'tsconfig.json');
writeFileSync(
  tsconfigPath,
  JSON.stringify(
    {
      extends: resolve(repoRoot, 'apps/ui/tsconfig.app.json'),
      compilerOptions: {
        noEmit: true,
        composite: false,
        incremental: false,
        rootDir: parse(repoRoot).root,
        rootDirs: [],
        allowImportingTsExtensions: true,
        paths,
      },
      files: [resolve(canvasRoot, 'main.tsx')],
      include: [],
      exclude: [`${canvasRoot}/node_modules`],
    },
    undefined,
    2,
  ),
);

const result = spawnSync('pnpm', ['exec', 'tsgo', '--noEmit', '--pretty', 'false', '-p', tsconfigPath], {
  cwd: repoRoot,
  encoding: 'utf8',
});
if (result.error) {
  console.error(result.error);
  process.exit(1);
}
// ponytail: filters by path prefix; a diagnostic line wrapped without a file prefix is dropped.
const canvasPrefix = relative(repoRoot, canvasRoot);
const own = result.stdout
  .split('\n')
  .filter(
    (line) => line.startsWith(canvasPrefix) || line.startsWith(canvasRoot) || line.includes(`${subject}/canvas/`),
  );
if (own.length > 0) {
  console.error(own.join('\n'));
  process.exit(1);
}
console.log(`canvas typecheck clean: ${canvasPrefix}`);
