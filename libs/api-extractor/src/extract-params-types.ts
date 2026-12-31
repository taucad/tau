#!/usr/bin/env node
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import process from 'node:process';
import type { BundledTypesPackage } from '#bundled-types.types.js';
import { emitPackageDeclarations } from '#emit-package-declarations.js';

const sourceRoot = join(resolve(import.meta.dirname, '../../..'), 'packages/params/src');
const outputDirectory = join(import.meta.dirname, 'generated/params');

/**
 * Build the editor declarations of what a model imports from `@taucad/params`. The readers behind its other entries
 * are not for models, and no kernel registers them.
 *
 * @returns Declaration bundles keyed by package name.
 */
export function buildParamsTypeBundle(): Record<string, BundledTypesPackage> {
  return {
    '@taucad/params': {
      content: "export * from './quantities.js';\n",
      files: emitPackageDeclarations({
        label: '@taucad/params',
        sourceRoot,
        entryPaths: [join(sourceRoot, 'quantities.ts')],
      }),
    },
  };
}

function main(): void {
  mkdirSync(outputDirectory, { recursive: true });
  const outputPath = join(outputDirectory, 'params.bundled.json');
  writeFileSync(outputPath, JSON.stringify(buildParamsTypeBundle()));
  console.log(`Parameter bundled type declarations written to ${outputPath}`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main();
}
