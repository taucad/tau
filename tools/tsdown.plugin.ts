/**
 * NX Plugin for tsdown (https://tsdown.dev/).
 *
 * Used to automatically infer tsdown targets for all projects.
 */
import { dirname, join } from 'node:path';
import { existsSync } from 'node:fs';
import { readJsonFile } from '@nx/devkit';
import type {
  CreateNodesContext,
  CreateNodesContextV2,
  CreateNodesResult,
  CreateNodesV2,
  ProjectConfiguration,
} from '@nx/devkit';

type InputDefinition =
  | { input: string; projects: string | string[] }
  | { input: string; dependencies: true }
  | { input: string }
  | { fileset: string }
  | { runtime: string }
  | { externalDependencies: string[] }
  | { dependentTasksOutputFiles: string; transitive?: boolean }
  | { env: string };

type PackageJson = {
  name?: string;
  private?: boolean;
  dependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  nx?: {
    namedInputs?: Record<string, Array<string | InputDefinition>>;
  };
};

/** A workspace package that tsdown builds: its Nx project, manifest and tags. */
type BuiltPackage = { readonly project: string; readonly manifest: PackageJson; readonly tags: readonly string[] };

/** Package name → Nx project, manifest and tags, for every package that tsdown builds. */
const readBuiltPackages = (configFiles: readonly string[]): Map<string, BuiltPackage> => {
  const packages = new Map<string, BuiltPackage>();
  for (const configFile of configFiles) {
    const directory = dirname(configFile);
    const packageJsonPath = join(directory, 'package.json');
    const projectJsonPath = join(directory, 'project.json');
    if (directory === '.' || !existsSync(packageJsonPath) || !existsSync(projectJsonPath)) {
      continue;
    }
    const manifest = readJsonFile<PackageJson>(packageJsonPath);
    const { name, tags } = readJsonFile<ProjectConfiguration>(projectJsonPath);
    if (manifest.name !== undefined && name !== undefined) {
      packages.set(manifest.name, { project: name, manifest, tags: tags ?? [] });
    }
  }
  return packages;
};

/**
 * The target that builds the private libraries a build bundles. A plugin or `project.json` that sets the build's own
 * `dependsOn` lists it too, so the build still waits for them.
 */
export const bundledLibrariesTarget = 'build-libraries';

/** A private `type:lib`: what a publishable package bundles, JavaScript and declarations alike. */
const isPrivateLibrary = (entry: BuiltPackage | undefined): entry is BuiltPackage =>
  entry?.manifest.private === true && entry.tags.includes('type:lib');

/**
 * The private libraries whose builds a build waits for. A publishable package waits for the libraries it bundles, and
 * a private library for the private libraries it depends on (`dependencies` and `optionalDependencies`), so the whole
 * closure that `assembleBundledDeclarations` mirrors into a publishable package's `dist` is built first
 * (`bundledDeclarationProjects` in `@taucad/nx/bundled-declarations` follows the same edges); a mirror skipped for a
 * missing `dist` would leave a `@taucad/<library>` specifier no consumer can resolve. Published packages are not
 * followed: an owner keeps them external. The list sits on the {@link bundledLibrariesTarget} noop, which the build
 * depends on; a `project.json` build that sets its own `dependsOn` reaches the libraries through `^build` instead.
 */
const privateLibraryBuildDependencies = (
  manifest: PackageJson | undefined,
  packages: ReadonlyMap<string, BuiltPackage>,
): string[] => {
  if (manifest === undefined) {
    return [];
  }
  const self = packages.get(manifest.name ?? '');
  // A private library follows what it depends on; a publishable package what it bundles (`bundledLibraries` in
  // `@taucad/nx`: its `workspace:` development dependencies that are not peers).
  const candidates = isPrivateLibrary(self)
    ? Object.keys({ ...manifest.dependencies, ...manifest.optionalDependencies })
    : manifest.private === true
      ? []
      : Object.entries(manifest.devDependencies ?? {})
          .filter(
            ([packageName, range]) =>
              range.startsWith('workspace:') && !(packageName in (manifest.peerDependencies ?? {})),
          )
          .map(([packageName]) => packageName);
  return candidates
    .map((packageName) => packages.get(packageName))
    .filter((entry) => isPrivateLibrary(entry))
    .map((entry) => entry.project)
    .toSorted();
};

/**
 * Get the named inputs available for a project.
 *
 * Copied from NX source code as it's not available in the @nx/devkit exports.
 */
export function getNamedInputs(
  directory: string,
  context: CreateNodesContext | CreateNodesContextV2,
): Record<string, Array<string | InputDefinition>> {
  const projectJsonPath = join(directory, 'project.json');
  const projectJson: ProjectConfiguration | undefined = existsSync(projectJsonPath)
    ? readJsonFile<ProjectConfiguration>(projectJsonPath)
    : undefined;

  const packageJsonPath = join(directory, 'package.json');
  const packageJson: PackageJson | undefined = existsSync(packageJsonPath) ? readJsonFile(packageJsonPath) : undefined;

  return {
    ...context.nxJsonConfiguration.namedInputs,
    ...packageJson?.nx?.namedInputs,
    ...projectJson?.namedInputs,
  };
}

const createTsupTarget = (
  configFilePath: string,
  context: CreateNodesContextV2,
  packages: ReadonlyMap<string, BuiltPackage>,
): CreateNodesResult | undefined => {
  const projectRoot = dirname(configFilePath);

  if (projectRoot === '.') {
    return undefined;
  }

  const namedInputs = getNamedInputs(projectRoot, context);
  const packageJsonPath = join(projectRoot, 'package.json');
  const manifest = existsSync(packageJsonPath) ? readJsonFile<PackageJson>(packageJsonPath) : undefined;
  const libraryBuilds = privateLibraryBuildDependencies(manifest, packages);

  return {
    projects: {
      [projectRoot]: {
        targets: {
          [bundledLibrariesTarget]: {
            executor: 'nx:noop',
            dependsOn: libraryBuilds.length > 0 ? [{ target: 'build', projects: libraryBuilds }] : [],
          },
          build: {
            executor: 'nx:run-commands',
            outputs: ['{projectRoot}/dist'],
            cache: true,
            dependsOn: [bundledLibrariesTarget],
            options: {
              command: 'tsdown',
              cwd: projectRoot,
            },
            inputs: [
              ...('production' in namedInputs ? ['default', '^production'] : ['default', '^default']),
              '{projectRoot}/tsdown.config.ts',
              {
                externalDependencies: ['tsdown'],
              },
              {
                env: 'CI',
              },
            ],
          },
        },
      },
    },
  };
};

export const createNodesV2: CreateNodesV2 = [
  '**/tsdown.config.ts',
  // oxlint-disable-next-line @typescript-eslint/explicit-module-boundary-types -- not necessary as already has an explicit return type
  (configFiles, _options, context) => {
    const results: Array<[string, CreateNodesResult]> = [];
    const packages = readBuiltPackages(configFiles);

    for (const configFile of configFiles) {
      const target = createTsupTarget(configFile, context, packages);
      if (target) {
        results.push([configFile, target]);
      }
    }

    return results;
  },
];
