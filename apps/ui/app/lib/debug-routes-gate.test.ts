// @vitest-environment node
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RouteConfigEntry } from '@react-router/dev/routes';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { debugRouteDirectories, isDebugRoutesBuild } from '#lib/debug-routes-gate.js';

const appDirectory = fileURLToPath(new URL('../', import.meta.url));

const flatten = (entries: readonly RouteConfigEntry[]): RouteConfigEntry[] =>
  entries.flatMap((entry) => [entry, ...flatten(entry.children ?? [])]);

/** The route files a manifest serves from a debug route directory. */
const debugRouteFiles = (entries: readonly RouteConfigEntry[]): string[] =>
  flatten(entries)
    .map((entry) => entry.file)
    .filter((file) => debugRouteDirectories.some((directory) => `/${file}`.includes(`/routes/${directory}/`)));

/** Each manifest, loaded fresh under the stubbed environment with its own app directory. */
const manifests = {
  web: async () => {
    vi.stubGlobal('__reactRouterAppDirectory', path.resolve(appDirectory));
    const { default: routes } = await import('../routes.js');
    return routes;
  },
  desktop: async () => {
    vi.stubGlobal('__reactRouterAppDirectory', path.resolve(appDirectory, '..', 'desktop', 'app'));
    const { default: routes } = await import('../../desktop/app/routes.js');
    return routes;
  },
  serve: async () => {
    vi.stubGlobal('__reactRouterAppDirectory', path.resolve(appDirectory, '..', 'serve', 'app'));
    const { default: routes } = await import('../../serve/app/routes.js');
    return routes;
  },
} as const;

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe('debug routes build gate', () => {
  it.each([
    ['production', undefined, false],
    ['production', '', false],
    ['production', '0', false],
    ['production', 'false', false],
    ['production', '1', true],
    ['production', 'TRUE', true],
    [undefined, undefined, false],
    ['development', undefined, true],
  ])('should serve debug routes with NODE_ENV %s and TAU_DEBUG_ROUTES %s: %s', (nodeEnvironment, flag, expected) => {
    // eslint-disable-next-line @typescript-eslint/naming-convention -- Build environment names.
    expect(isDebugRoutesBuild({ NODE_ENV: nodeEnvironment, TAU_DEBUG_ROUTES: flag })).toBe(expected);
  });

  it('should not open debug routes from TAU_DEBUG, which the staging site builds with', () => {
    // eslint-disable-next-line @typescript-eslint/naming-convention -- Build environment names.
    expect(isDebugRoutesBuild({ NODE_ENV: 'production', TAU_DEBUG: 'true', SENTRY_ENVIRONMENT: 'staging' })).toBe(
      false,
    );
  });

  it.each(Object.keys(manifests) as Array<keyof typeof manifests>)(
    'should leave every debug route out of the %s manifest with the gate off',
    async (manifest) => {
      vi.stubEnv('NODE_ENV', 'production');
      vi.stubEnv('TAU_DEBUG_ROUTES', '');
      // The staging site's build environment: neither switch opens the gate.
      vi.stubEnv('TAU_DEBUG', 'true');
      vi.stubEnv('SENTRY_ENVIRONMENT', 'staging');
      const entries = await manifests[manifest]();
      expect(debugRouteFiles(entries)).toEqual([]);
      expect(flatten(entries).some((entry) => entry.path?.startsWith('loader'))).toBe(false);
    },
  );

  it.each(Object.keys(manifests) as Array<keyof typeof manifests>)(
    'should route /loader and /loader/glass in the %s manifest with TAU_DEBUG_ROUTES on',
    async (manifest) => {
      vi.stubEnv('NODE_ENV', 'production');
      vi.stubEnv('TAU_DEBUG_ROUTES', '1');
      const entries = await manifests[manifest]();
      expect(debugRouteFiles(entries)).toHaveLength(debugRouteDirectories.length);
      expect(flatten(entries).map((entry) => entry.path)).toEqual(expect.arrayContaining(['loader', 'loader/glass']));
    },
  );

  it('should route the debug pages on the dev server without the flag', async () => {
    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv('TAU_DEBUG_ROUTES', '');
    const entries = await manifests.web();
    expect(debugRouteFiles(entries)).toHaveLength(debugRouteDirectories.length);
    expect(flatten(entries).map((entry) => entry.path)).toEqual(expect.arrayContaining(['__debug/field-bench']));
  });
});
