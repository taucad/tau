import type { AliasOptions } from 'vite';
import type { ConfigEnv, ViteUserConfig, ViteUserConfigExport } from 'vitest/config';

/** What a machine mutant's run adds to its package's own Vitest config. */
export type MutantConfigOptions = {
  /** The package root the tests run from. */
  readonly root: string;
  /** Vite's and Vitest's cache, the mutant's own so mutants that run at once share no files. */
  readonly cacheDir: string;
  /** The one test file that runs, relative to `root`. */
  readonly test: string;
  /** The alias that swaps the module under test for its mutated copy, matched before the package's own. */
  readonly alias: { readonly find: RegExp; readonly replacement: string };
  /** Vite plugins the run needs on top of the package's. */
  readonly plugins?: NonNullable<ViteUserConfig['plugins']>;
};

/** A Vite alias option as its array form, so one entry can go in front. */
const aliasEntries = (alias: AliasOptions | undefined): Array<{ find: RegExp | string; replacement: string }> => {
  if (alias === undefined) {
    return [];
  }
  return Array.isArray(alias)
    ? [
        ...(alias as ReadonlyArray<{
          find: RegExp | string;
          replacement: string;
        }>),
      ]
    : Object.entries(alias as Record<string, string>).map(([find, replacement]) => ({ find, replacement }));
};

/**
 * A machine mutant's Vitest config (and its control's: both are built here, so the two run alike): the package's own
 * config, the one its CI test lane runs, with only what a mutant run needs on top. It keeps every setting a test can
 * observe (its pool and `execArgv`, environment, fake timers, timeouts, setup files), runs the one test file, aliases
 * the module under test to its copy and caches in the mutant's directory. It turns off what would change a verdict or
 * reach outside the run:
 *
 * - `retry` is 0. With a retry a mutant that fails its test only some of the time would read survived, and a control
 *   that fails only some of the time would pass and so vouch for mutants its own flake catches.
 * - `reporters` is Vitest's default: the package's CI reporters record outcomes to the workspace's flake ledger, and
 *   their quarantine verdict would lower a run whose failing test is quarantined to exit 0, a caught mutant reading
 *   survived. The default reporter prints the `×` and `FAIL` lines a verdict names.
 * - `typecheck` is off: type tests are not the mutant's test, and the run would check every one of the package.
 *
 * @param base - The package's `vitest.config.ts` default export.
 * @param options - What the mutant's run adds.
 * @returns The config to export from the mutant's generated config file, as a function of Vite's config env.
 */
export const mutantConfig = (
  base: ViteUserConfigExport,
  options: MutantConfigOptions,
): ((env: ConfigEnv) => Promise<ViteUserConfig>) => {
  const merge = (own: ViteUserConfig): ViteUserConfig => ({
    ...own,
    root: options.root,
    cacheDir: options.cacheDir,
    plugins: [...(own.plugins ?? []), ...(options.plugins ?? [])],
    resolve: {
      ...own.resolve,
      alias: [{ ...options.alias }, ...aliasEntries(own.resolve?.alias)],
    },
    test: {
      ...own.test,
      include: [options.test],
      retry: 0,
      reporters: ['default'],
      typecheck: { ...own.test?.typecheck, enabled: false },
    },
  });
  return async (env: ConfigEnv) => merge(typeof base === 'function' ? await base(env) : await base);
};
