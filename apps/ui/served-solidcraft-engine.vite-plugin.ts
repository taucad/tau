import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import type { Plugin } from 'vite';

/** Where a `tau serve` page fetches SolidCraft's engine: the daemon mounts its installed package here, same-origin. */
export const solidcraftEnginePath = '/solidcraft-engine/';

/** How `@taucad/solidcraft` names its engine, in source and in its built output. */
const engineUrl = /new URL\(\s*import\.meta\.resolve\(\s*["']@taucad\/solidcraft-wasm\/engine\.wasm["']\s*\)\s*\)/gu;

/**
 * Leave SolidCraft's engine out of the `tau serve` build. It is larger than the room left in the UI layer, so the page
 * fetches it from the daemon, which serves the `@taucad/solidcraft-wasm` the CLI has installed. `solidcraft-engine.json`
 * at the client root says which version and digest the build expects; the daemon refuses to serve another
 * (`packages/cli/src/serve-engines.ts`).
 *
 * @returns The plugin, for the page's plugins and its workers' alike.
 */
export const createServedSolidcraftEngine = (): Plugin => {
  const packageRequire = createRequire(createRequire(import.meta.url).resolve('@taucad/solidcraft/package.json'));
  const readJson = (specifier: string): Readonly<Record<string, unknown>> =>
    JSON.parse(readFileSync(packageRequire.resolve(specifier), 'utf8')) as Readonly<Record<string, unknown>>;
  return {
    name: 'tau:served-solidcraft-engine',
    enforce: 'pre',
    apply: 'build',
    transform: {
      filter: { code: '@taucad/solidcraft-wasm/engine.wasm' },
      handler(code) {
        const replaced = code.replaceAll(
          engineUrl,
          // The server render imports the module too and has no `location`; it never loads the engine.
          `new URL(${JSON.stringify(`${solidcraftEnginePath}engine_bg.wasm`)}, globalThis.location?.origin ?? 'http://localhost')`,
        );
        if (replaced === code) {
          this.error('The SolidCraft engine is named in a form this build does not know, so it would be bundled.');
        }
        return { code: replaced, map: null };
      },
    },
    generateBundle() {
      if (this.environment.name !== 'client') {
        return;
      }
      this.emitFile({
        type: 'asset',
        fileName: 'solidcraft-engine.json',
        source: `${JSON.stringify(
          {
            schemaVersion: 1,
            package: '@taucad/solidcraft-wasm',
            version: readJson('@taucad/solidcraft-wasm/package.json')['version'],
            path: solidcraftEnginePath,
            modules: { engine: readJson('@taucad/solidcraft-wasm/build.json')['engine'] },
          },
          undefined,
          2,
        )}\n`,
      });
    },
  };
};
