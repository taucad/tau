/**
 * Every copy of an agent's CLI on this machine: its version, who installed it, and how that installer updates it
 * (ACP agent policy rule 16).
 *
 * Discovery (`registry.ts`) answers which copy Tau runs. This answers the questions a person asks about it: how old it
 * is, whether a newer one is out, and what updates it. The answers hold local paths, so they stay on the machine: they
 * never join the descriptor a host publishes.
 *
 * The installer is read from where the file really is, after links. A place this module does not recognise is
 * `unknown`, which has a version and no update command: a guessed command could install a second copy beside the first.
 */

import { readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';

import { acpLocateContext, locateAcpCliCopies } from '#acp/locate.js';
import type { AcpExecutableFileSystem, AcpLocateContext } from '#acp/locate.js';
import { acpAgentProfiles, acpCliProbeTimeout, olderThan, readCliVersion } from '#acp/registry.js';
import type { ReviewedAcpAgentProfile } from '#acp/registry.js';
import { shellCommandLine } from '#acp/session.js';
import type { AcpLoginLaunch } from '#acp/session.js';
import { acpAdapterEnvironment } from '#acp/spawn.js';

/**
 * Who put a CLI where it is, and so who updates it.
 *
 * `installer` is the vendor's own install script, `app` a copy inside another application, which that application
 * updates, and `unknown` a place Tau does not recognise.
 *
 * @public
 */
export type AcpCliInstallMethod = 'installer' | 'npm' | 'homebrew' | 'winget' | 'app' | 'unknown';

/** One copy of an agent's CLI. @public */
export type AcpCliInstall = {
  /** Absolute path it was found at. */
  readonly executablePath: string;
  /** Its `x.y.z`; absent when `--version` failed or printed none. */
  readonly version?: string | undefined;
  readonly method: AcpCliInstallMethod;
  /** Whether typing the CLI's bare name in a terminal starts this copy. */
  readonly isOnPath: boolean;
  /** Homebrew's own name for it and the prefix it is under. */
  readonly homebrew?: { readonly kind: 'cask' | 'formula'; readonly name: string; readonly prefix: string } | undefined;
};

/** One agent's copies, in the order Tau searches for them: the first is the one it runs unless told otherwise. @public */
export type AcpCliInstalls = {
  readonly agentId: string;
  readonly displayName: string;
  readonly installs: readonly AcpCliInstall[];
  /** The person turned this CLI's own updates or update checks off, so Tau neither checks nor offers one. */
  readonly areUpdatesOff: boolean;
  /** The npm tag this person's CLI follows: `latest`, or `stable` for Claude Code's stable channel. */
  readonly releaseTag: string;
};

/** What {@link listAcpCliInstalls} reads; this process's own by default. @public */
export type AcpCliInstallOptions = {
  readonly environment?: NodeJS.ProcessEnv | undefined;
  readonly platform?: NodeJS.Platform | undefined;
  /** The executable a person picked per agent id, listed while it is there even where no search finds it. */
  readonly chosenExecutables?: Readonly<Record<string, string>> | undefined;
  readonly fileSystem?:
    | (AcpExecutableFileSystem & {
        /** Follow every link of a path. */
        readonly realPath: (path: string) => string;
        /** A text file's content; `undefined` when it cannot be read. */
        readonly readText: (path: string) => string | undefined;
      })
    | undefined;
  /** The `--version` line of one executable; runs it by default. */
  readonly readVersion?: ((executablePath: string) => Promise<string>) | undefined;
};

/** An `x.y.z` with any prerelease part, such as `0.169.0-alpha.11.1`. */
const versionPattern = /\d+\.\d+\.\d+(?:-[\dA-Za-z.-]+)?/u;

/**
 * Split a version at its prerelease part.
 *
 * @param version - An `x.y.z`, with any prerelease part.
 * @returns The `x.y.z`, then the prerelease part if it has one.
 */
const partsOf = (version: string): readonly string[] => /^([^-]+)(?:-(.+))?$/u.exec(version)?.slice(1) ?? [version];

/**
 * Whether one prerelease part comes before another, by SemVer 2.0.0 rule 11.4.
 *
 * @param left - Dot-separated identifiers, such as `alpha.11.1`.
 * @param right - The part to compare it with.
 * @returns `true` when `left` is the older one.
 */
const isPrereleaseOlder = (left: string, right: string): boolean => {
  const rights = right.split('.');
  const lefts = left.split('.');
  const index = lefts.findIndex((identifier, position) => identifier !== rights[position]);
  if (index === -1) {
    return lefts.length < rights.length;
  }
  const [a = '', b] = [lefts[index], rights[index]];
  if (b === undefined) {
    return false;
  }
  const [isNumberA, isNumberB] = [/^\d+$/u.test(a), /^\d+$/u.test(b)];
  if (isNumberA && isNumberB) {
    return Number(a) < Number(b);
  }
  /* A number comes before a word, and words compare by character code. */
  return isNumberA === isNumberB ? a < b : isNumberA;
};

const localRealPath = (path: string): string => {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
};

const localText = (path: string): string | undefined => {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    /* Absent or unreadable: the person set nothing there. */
    return undefined;
  }
};

/**
 * Who installed one executable.
 *
 * @param installerDirectories - What only the vendor's install script writes in a real path.
 * @param realPath - The file after links.
 * @returns The method, and Homebrew's name for it.
 */
const installMethodOf = (
  installerDirectories: readonly string[],
  realPath: string,
): Pick<AcpCliInstall, 'method' | 'homebrew'> => {
  const path = realPath.replaceAll('\\', '/');
  if (path.includes('.app/Contents/')) {
    return { method: 'app' };
  }
  const homebrew = /^(?<prefix>.*)\/(?<room>Caskroom|Cellar)\/(?<name>[^/]+)\//u.exec(path)?.groups;
  /* A package installed with a Homebrew Node can sit in that Node's own keg; npm owns it, not Homebrew. */
  if (homebrew !== undefined && !/^node(?:@|$)/u.test(homebrew['name'] ?? '')) {
    return {
      method: 'homebrew',
      homebrew: {
        kind: homebrew['room'] === 'Caskroom' ? 'cask' : 'formula',
        name: homebrew['name'] ?? '',
        prefix: homebrew['prefix'] ?? '',
      },
    };
  }
  if (/\/WinGet\/(?:Packages|Links)\//iu.test(path)) {
    return { method: 'winget' };
  }
  if (path.includes('/node_modules/')) {
    return { method: 'npm' };
  }
  return { method: installerDirectories.some((part) => path.includes(part)) ? 'installer' : 'unknown' };
};

/**
 * Whether an environment switch is on, as the vendors' CLIs read one.
 *
 * @param value - The variable's value, if set.
 * @returns `true` for anything but an empty or negative word.
 */
const isOn = (value: string | undefined): boolean =>
  value !== undefined && !['', '0', 'false', 'no', 'off'].includes(value.toLowerCase());

const recordOf = (value: unknown): Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : {};

/**
 * What the person set about this CLI's own updates, in its environment and its user settings.
 *
 * @param profile - The agent's profile.
 * @param context - Its environment and home.
 * @param readText - Reads a settings file.
 * @returns Whether its updates are off, and the release tag it follows.
 */
const updateSettingsOf = (
  profile: ReviewedAcpAgentProfile,
  { environment, home }: Pick<AcpLocateContext, 'environment' | 'home'>,
  readText: (path: string) => string | undefined,
): Pick<AcpCliInstalls, 'areUpdatesOff' | 'releaseTag'> => {
  const { offVariables, settings } = profile.updates;
  const configured = environment[profile.configEnv[0] ?? ''];
  const text =
    settings === undefined ? undefined : readText(join(configured ?? join(home, settings.directory), settings.file));
  return {
    areUpdatesOff:
      offVariables.some((name) => isOn(environment[name])) || (text !== undefined && settings?.off.test(text) === true),
    releaseTag: text !== undefined && settings?.stable?.test(text) === true ? 'stable' : 'latest',
  };
};

/**
 * List every copy of every reviewed agent's CLI on this machine, with its version and installer.
 *
 * Copies reached through different links to one file are one copy. Runs each copy's `--version` and nothing else.
 *
 * @param options - Environment, platform, file system and version reader; this process's by default.
 * @returns One entry per agent with at least one copy, in profile order.
 * @public
 *
 * @example <caption>Print each copy</caption>
 * ```typescript
 * import { listAcpCliInstalls } from '@taucad/host';
 *
 * for (const { displayName, installs } of await listAcpCliInstalls()) {
 *   console.log(displayName, installs.map(({ version, method }) => `${version ?? '?'} (${method})`));
 * }
 * ```
 */
export const listAcpCliInstalls = async (options: AcpCliInstallOptions = {}): Promise<readonly AcpCliInstalls[]> => {
  const environment = options.environment ?? process.env;
  const context = acpLocateContext({ environment, platform: options.platform, fileSystem: options.fileSystem });
  const realPath = options.fileSystem?.realPath ?? localRealPath;
  const readText = options.fileSystem?.readText ?? localText;
  const readVersion =
    options.readVersion ?? (async (path: string) => readCliVersion(path, environment, acpCliProbeTimeout));
  const listed = await Promise.all(
    acpAgentProfiles.map(async (profile): Promise<AcpCliInstalls> => {
      const copies = new Map<string, { readonly executablePath: string; readonly isOnPath: boolean }>();
      const chosen = options.chosenExecutables?.[profile.id];
      const located = [
        ...locateAcpCliCopies(profile, context),
        ...(chosen !== undefined && context.isExecutableFile(chosen)
          ? [{ executablePath: chosen, executableSource: 'fallback' }]
          : []),
      ];
      for (const { executablePath, executableSource } of located) {
        const real = realPath(executablePath);
        if (!copies.has(real)) {
          /* Only the first PATH copy is what the bare name starts. */
          copies.set(real, { executablePath, isOnPath: copies.size === 0 && executableSource === 'path' });
        } else if (executablePath === chosen) {
          /* The copy keeps the path the person picked, which is how a caller finds it again. */
          copies.set(real, { executablePath, isOnPath: copies.get(real)?.isOnPath === true });
        }
      }
      const installs = await Promise.all(
        [...copies].map(async ([real, copy]): Promise<AcpCliInstall> => {
          const line = await readVersion(copy.executablePath).catch(() => '');
          const version = versionPattern.exec(line)?.[0];
          return {
            ...copy,
            ...installMethodOf(profile.updates.installerDirectories, real),
            ...(version === undefined ? {} : { version }),
          };
        }),
      );
      return {
        agentId: profile.id,
        displayName: profile.displayName,
        installs,
        ...updateSettingsOf(profile, context, readText),
      };
    }),
  );
  return listed.filter(({ installs }) => installs.length > 0);
};

/**
 * Whether one CLI version is older than another; a prerelease is older than its release.
 *
 * @param installed - An `x.y.z`, with any prerelease part.
 * @param available - The version to compare it with.
 * @returns `true` when `installed` is the older one.
 * @public
 */
export const isAcpCliOlder = (installed: string, available: string): boolean => {
  const [installedRelease = '', installedPrerelease] = partsOf(installed);
  const [availableRelease = '', availablePrerelease] = partsOf(available);
  if (installedRelease !== availableRelease) {
    return olderThan(installedRelease, availableRelease);
  }
  return (
    installedPrerelease !== undefined &&
    (availablePrerelease === undefined || isPrereleaseOlder(installedPrerelease, availablePrerelease))
  );
};

/** A public address that names a copy's newest version, and how to read it. @public */
export type AcpLatestVersionSource = {
  readonly url: string;
  /** The version in the parsed JSON answer, or `undefined`. */
  readonly versionOf: (body: unknown) => string | undefined;
};

/**
 * Where the newest version of one copy is published: Homebrew's own catalog for a Homebrew copy, since that is what
 * `brew upgrade` can install, and the CLI's npm tags for the rest. The request names the package and nothing else.
 *
 * @param agent - The agent's entry from {@link listAcpCliInstalls}.
 * @param install - One of its copies.
 * @returns The source, or `undefined` when no command of the copy's own would install that version.
 * @public
 *
 * @example <caption>Ask for one copy's newest version</caption>
 * ```typescript
 * import { acpLatestVersionSource, listAcpCliInstalls } from '@taucad/host';
 *
 * const [agent] = await listAcpCliInstalls();
 * const source = agent?.installs[0] && acpLatestVersionSource(agent, agent.installs[0]);
 * if (source) {
 *   const answer = await fetch(source.url);
 *   console.log(source.versionOf(await answer.json()));
 * }
 * ```
 */
export const acpLatestVersionSource = (
  agent: Pick<AcpCliInstalls, 'agentId' | 'releaseTag'>,
  install: AcpCliInstall,
): AcpLatestVersionSource | undefined => {
  const versionIn = (value: unknown): string | undefined =>
    typeof value === 'string' && /^\d/u.test(value) ? versionPattern.exec(value)?.[0] : undefined;
  if (install.homebrew !== undefined) {
    const { kind, name } = install.homebrew;
    return {
      url: `https://formulae.brew.sh/api/${kind}/${encodeURIComponent(name)}.json`,
      versionOf: (body) =>
        versionIn(kind === 'cask' ? recordOf(body)['version'] : recordOf(recordOf(body)['versions'])['stable']),
    };
  }
  const npmPackage = acpAgentProfiles.find(({ id }) => id === agent.agentId)?.updates.npmPackage;
  if (npmPackage === undefined || install.method === 'app' || install.method === 'unknown') {
    return undefined;
  }
  return {
    url: `https://registry.npmjs.org/-/package/${npmPackage}/dist-tags`,
    versionOf: (body) => versionIn(recordOf(body)[agent.releaseTag]),
  };
};

/** Variables a package manager reads to find where it installs, by prefix: npm's, Homebrew's and Node managers'. */
const packageManagerVariables = /^(?:npm_config_|homebrew_|nvm_|volta_|fnm_|pnpm_|bun_)/iu;

/**
 * What updates one copy: its installer's own command as a structured launch, never a shell line.
 *
 * The CLI's own `update` for a copy from the vendor's script or from npm, which it recognises itself, and
 * `brew upgrade` for a Homebrew copy. `undefined` for a copy another application updates, one from WinGet, which
 * cannot replace a running executable from here, and one Tau does not recognise.
 *
 * @param agentId - The agent.
 * @param install - The copy to update.
 * @param options - Environment and platform; this process's by default.
 * @returns The launch, or `undefined` when Tau has no command it knows is right.
 * @public
 *
 * @example <caption>Show what an update would run</caption>
 * ```typescript
 * import { acpUpdateLaunch, listAcpCliInstalls } from '@taucad/host';
 *
 * const [agent] = await listAcpCliInstalls();
 * console.log(agent?.installs[0] && acpUpdateLaunch(agent.agentId, agent.installs[0])?.commandLine);
 * ```
 */
export const acpUpdateLaunch = (
  agentId: string,
  install: AcpCliInstall,
  options: {
    readonly environment?: NodeJS.ProcessEnv | undefined;
    readonly platform?: NodeJS.Platform | undefined;
  } = {},
): AcpLoginLaunch | undefined => {
  const profile = acpAgentProfiles.find(({ id }) => id === agentId);
  if (profile === undefined) {
    return undefined;
  }
  const base = options.environment ?? process.env;
  const platform = options.platform ?? process.platform;
  const env = acpAdapterEnvironment(base, { configEnv: profile.configEnv }, platform);
  /* The updater is its own program, never this process's runtime. */
  delete env['ELECTRON_RUN_AS_NODE'];
  for (const [name, value] of Object.entries(base)) {
    if (packageManagerVariables.test(name)) {
      env[name] = value;
    }
  }
  if (install.homebrew !== undefined) {
    const { kind, name, prefix } = install.homebrew;
    const args = ['upgrade', ...(kind === 'cask' ? ['--cask'] : []), name];
    return {
      file: `${prefix}/bin/brew`,
      args,
      /* Homebrew otherwise trusts a catalog up to a day old, and answers that the old version is the newest. */
      // eslint-disable-next-line @typescript-eslint/naming-convention -- Homebrew's own variable name.
      env: { ...env, HOMEBREW_AUTO_UPDATE_SECS: '60' },
      commandLine: shellCommandLine('brew', args, platform),
    };
  }
  if (install.method !== 'installer' && install.method !== 'npm') {
    return undefined;
  }
  const args = ['update'];
  return {
    file: install.executablePath,
    args,
    env,
    commandLine: shellCommandLine(install.isOnPath ? profile.cli : install.executablePath, args, platform),
  };
};
