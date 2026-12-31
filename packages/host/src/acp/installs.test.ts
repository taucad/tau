import { describe, expect, it, vi } from 'vitest';

import { acpLatestVersionSource, acpUpdateLaunch, isAcpCliOlder, listAcpCliInstalls } from '#acp/installs.js';
import type { AcpCliInstall, AcpCliInstallOptions } from '#acp/installs.js';
import { acpAgentProfiles, resolveAcpAdapters } from '#acp/registry.js';

/* eslint-disable @typescript-eslint/naming-convention -- environment variable names */

/** A macOS machine: each executable's path, the file it links to and what it answers to `--version`. */
const machine = (
  files: Readonly<Record<string, { readonly real?: string; readonly version?: string }>>,
  options: { readonly environment?: NodeJS.ProcessEnv; readonly texts?: Readonly<Record<string, string>> } = {},
): AcpCliInstallOptions => ({
  platform: 'darwin',
  environment: { HOME: '/Users/ada', PATH: '/opt/homebrew/bin:/usr/bin', ...options.environment },
  fileSystem: {
    isExecutableFile: (path: string) => path in files,
    listDirectory: () => [],
    realPath: (path: string) => files[path]?.real ?? path,
    /* Windows joins with a backslash. */
    readText: (path: string) => options.texts?.[path.replaceAll('\\', '/')],
  },
  readVersion: vi.fn(async (path: string) => {
    const version = files[path]?.version;
    if (version === undefined) {
      throw new Error('exited with code 1');
    }
    return version;
  }),
});

const claudeCask = {
  real: '/opt/homebrew/Caskroom/claude-code@latest/2.1.353/claude',
  version: '2.1.353 (Claude Code)',
};
const claudeInstaller = { real: '/Users/ada/.local/share/claude/versions/2.1.358', version: '2.1.358 (Claude Code)' };

const install = (fields: Partial<AcpCliInstall>): AcpCliInstall => ({
  executablePath: '/usr/local/bin/claude',
  method: 'installer',
  isOnPath: true,
  ...fields,
});

describe('listAcpCliInstalls', () => {
  it('should list every copy in search order with its version and installer', async () => {
    const listed = await listAcpCliInstalls(
      machine({ '/opt/homebrew/bin/claude': claudeCask, '/Users/ada/.local/bin/claude': claudeInstaller }),
    );

    expect(listed).toEqual([
      {
        agentId: 'claude',
        displayName: 'Claude Code',
        areUpdatesOff: false,
        releaseTag: 'latest',
        installs: [
          {
            executablePath: '/opt/homebrew/bin/claude',
            version: '2.1.353',
            method: 'homebrew',
            isOnPath: true,
            homebrew: { kind: 'cask', name: 'claude-code@latest', prefix: '/opt/homebrew' },
          },
          {
            executablePath: '/Users/ada/.local/bin/claude',
            version: '2.1.358',
            method: 'installer',
            isOnPath: false,
          },
        ],
      },
    ]);
  });

  it('should list a chosen copy no search finds, with its whole prerelease version, until it is gone', async () => {
    const chosenExecutables = { codex: '/Users/ada/.nvm/versions/node/v20.0.0/bin/codex' };
    const files = {
      '/opt/homebrew/bin/codex': { version: 'codex-cli 0.180.0' },
      [chosenExecutables.codex]: { version: 'codex-cli 0.169.0-alpha.11.1' },
    };

    const [listed] = await listAcpCliInstalls({ ...machine(files), chosenExecutables });
    expect(listed?.installs.map(({ version, isOnPath }) => [version, isOnPath])).toEqual([
      ['0.180.0', true],
      ['0.169.0-alpha.11.1', false],
    ]);

    const [gone] = await listAcpCliInstalls({
      ...machine({ '/opt/homebrew/bin/codex': files['/opt/homebrew/bin/codex'] }),
      chosenExecutables,
    });
    expect(gone?.installs).toHaveLength(1);
  });

  it('should list a copy by the path the person chose when another link to it is found first', async () => {
    const claude = '/Users/ada/.local/bin/claude';
    const [agent] = await listAcpCliInstalls({
      ...machine(
        { '/usr/bin/claude': claudeInstaller, [claude]: claudeInstaller },
        { environment: { PATH: '/usr/bin:/Users/ada/.local/bin' } },
      ),
      chosenExecutables: { claude },
    });

    expect(agent?.installs.map(({ executablePath, isOnPath }) => [executablePath, isOnPath])).toEqual([[claude, true]]);
  });

  it('should count two links to one file as one copy', async () => {
    const [agent] = await listAcpCliInstalls(
      machine(
        { '/Users/ada/.local/bin/claude': claudeInstaller, '/usr/bin/claude': claudeInstaller },
        { environment: { PATH: '/Users/ada/.local/bin:/usr/bin' } },
      ),
    );

    expect(agent?.installs.map(({ executablePath }) => executablePath)).toEqual(['/Users/ada/.local/bin/claude']);
  });

  it.each([
    ['/opt/homebrew/lib/node_modules/@openai/codex/bin/codex.js', 'npm'],
    ['/opt/homebrew/Cellar/node/26.1.0/lib/node_modules/@openai/codex/bin/codex.js', 'npm'],
    ['/opt/homebrew/Cellar/codex/0.180.0/bin/codex', 'homebrew'],
    ['/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex', 'app'],
    ['/Users/ada/.codex/packages/standalone/releases/0.180.0/bin/codex', 'installer'],
    ['/nix/store/abc-codex/bin/codex', 'unknown'],
  ])('should read the installer of %s as %s', async (real, method) => {
    const [agent] = await listAcpCliInstalls(
      machine({ '/opt/homebrew/bin/codex': { real, version: 'codex-cli 0.180.0' } }),
    );

    expect(agent?.installs[0]?.method).toBe(method);
  });

  it('should keep a copy whose version cannot be read, without one', async () => {
    const [agent] = await listAcpCliInstalls(machine({ '/opt/homebrew/bin/grok': {} }));

    expect(agent?.installs[0]).not.toHaveProperty('version');
  });

  it('should follow what the person set about Claude Code updates', async () => {
    const settings = (value: unknown) =>
      machine(
        { '/opt/homebrew/bin/claude': claudeCask },
        { texts: { '/Users/ada/.claude/settings.json': JSON.stringify(value) } },
      );

    await expect(listAcpCliInstalls(settings({ autoUpdatesChannel: 'stable' }))).resolves.toMatchObject([
      { releaseTag: 'stable', areUpdatesOff: false },
    ]);
    await expect(listAcpCliInstalls(settings({ env: { DISABLE_AUTOUPDATER: '1' } }))).resolves.toMatchObject([
      { areUpdatesOff: true },
    ]);
    await expect(listAcpCliInstalls(settings({ env: { DISABLE_AUTOUPDATER: '0' } }))).resolves.toMatchObject([
      { areUpdatesOff: false },
    ]);
  });

  it.each(['check_for_update_on_startup', '"check_for_update_on_startup"'])(
    'should follow what the person set about Codex and Grok Build updates',
    async (key) => {
      const listed = await listAcpCliInstalls(
        machine(
          {
            '/opt/homebrew/bin/codex': { version: 'codex-cli 0.180.0' },
            '/opt/homebrew/bin/grok': { version: 'grok 1.0.121' },
          },
          {
            environment: { GROK_DISABLE_AUTOUPDATER: '1' },
            texts: { '/Users/ada/.codex/config.toml': `model = "gpt"\n${key} = false\n` },
          },
        ),
      );

      expect(listed.map(({ agentId, areUpdatesOff }) => [agentId, areUpdatesOff])).toEqual([
        ['codex', true],
        ['grok', true],
      ]);
    },
  );
});

describe('isAcpCliOlder', () => {
  it.each([
    ['0.169.0-alpha.11.1', '0.169.0', true],
    ['0.169.0', '0.169.0-alpha.11.1', false],
    ['0.169.0-alpha.9', '0.169.0-alpha.11', true],
    ['0.169.0-alpha.11.1', '0.168.0', false],
    ['0.169.0-alpha-beta', '0.169.0-alpha.beta', false],
    ['0.169.0-alpha.beta', '0.169.0-alpha-beta', true],
    ['0.169.0-alpha.1', '0.169.0-alpha.beta', true],
    ['0.169.0-alpha.beta', '0.169.0-alpha.1', false],
    ['0.169.0-alpha', '0.169.0-alpha.1', true],
    ['0.169.0-alpha.1', '0.169.0-alpha', false],
    ['0.169.0-alpha.1', '0.169.0-alpha.1', false],
    ['2.1.99', '2.1.100', true],
    ['2.1.358', '2.1.358', false],
  ])('should compare %s with %s', (installed, available, isOlder) => {
    expect(isAcpCliOlder(installed, available)).toBe(isOlder);
  });
});

describe('acpLatestVersionSource', () => {
  it("should read a Homebrew copy's newest version from its own cask, not npm", () => {
    const source = acpLatestVersionSource(
      { agentId: 'claude', releaseTag: 'latest' },
      install({ method: 'homebrew', homebrew: { kind: 'cask', name: 'claude-code', prefix: '/opt/homebrew' } }),
    );

    expect(source?.url).toBe('https://formulae.brew.sh/api/cask/claude-code.json');
    expect(source?.versionOf({ version: '2.1.352' })).toBe('2.1.352');
    expect(source?.versionOf('not found')).toBeUndefined();
  });

  it('should read the tag the person follows from npm', () => {
    const source = acpLatestVersionSource({ agentId: 'claude', releaseTag: 'stable' }, install({}));

    expect(source?.url).toBe('https://registry.npmjs.org/-/package/@anthropic-ai/claude-code/dist-tags');
    expect(source?.versionOf({ latest: '2.1.358', stable: '2.1.352' })).toBe('2.1.352');
  });

  it.each(['app', 'unknown'] as const)('should name no source for a copy of method %s', (method) => {
    expect(acpLatestVersionSource({ agentId: 'codex', releaseTag: 'latest' }, install({ method }))).toBeUndefined();
  });
});

describe('acpUpdateLaunch', () => {
  const environment = {
    PATH: '/usr/bin',
    HOME: '/Users/ada',
    TAU_TOKEN: 'secret',
    npm_config_prefix: '/Users/ada/npm',
  };

  it("should run the CLI's own update for a vendor or npm copy, without Tau's variables", () => {
    const launch = acpUpdateLaunch('claude', install({ method: 'npm' }), { environment, platform: 'darwin' });

    expect(launch).toMatchObject({ file: '/usr/local/bin/claude', args: ['update'], commandLine: 'claude update' });
    expect(launch?.env).toMatchObject({ HOME: '/Users/ada', npm_config_prefix: '/Users/ada/npm' });
    expect(launch?.env).not.toHaveProperty('TAU_TOKEN');
  });

  it('should name the path of a copy the bare name does not start', () => {
    const launch = acpUpdateLaunch('claude', install({ isOnPath: false }), { environment, platform: 'darwin' });

    expect(launch?.commandLine).toBe('/usr/local/bin/claude update');
  });

  it('should upgrade a Homebrew copy with the Homebrew it came from', () => {
    const launch = acpUpdateLaunch(
      'claude',
      install({ method: 'homebrew', homebrew: { kind: 'cask', name: 'claude-code@latest', prefix: '/opt/homebrew' } }),
      { environment, platform: 'darwin' },
    );

    expect(launch).toMatchObject({
      file: '/opt/homebrew/bin/brew',
      args: ['upgrade', '--cask', 'claude-code@latest'],
      commandLine: 'brew upgrade --cask claude-code@latest',
    });
  });

  it.each(['app', 'winget', 'unknown'] as const)('should offer no command for a copy of method %s', (method) => {
    expect(acpUpdateLaunch('claude', install({ method }), { environment })).toBeUndefined();
  });
});

describe('a chosen copy', () => {
  const resolved = (files: readonly string[]) =>
    resolveAcpAdapters({
      resolveFrom: import.meta.url,
      pins: acpAgentProfiles.filter(({ id }) => id === 'grok'),
      environment: { PATH: '/usr/bin', HOME: '/Users/ada' },
      platform: 'darwin',
      fileSystem: { isExecutableFile: (path) => files.includes(path), listDirectory: () => [] },
      chosenExecutables: { grok: '/chosen/grok' },
    }).agents;

  it('should be used while it is there', () => {
    expect(resolved(['/chosen/grok', '/usr/bin/grok'])).toMatchObject([
      { executablePath: '/chosen/grok', executableSource: 'fallback' },
    ]);
  });

  it('should give way to the usual search once it is gone', () => {
    expect(resolved(['/usr/bin/grok'])).toMatchObject([{ executablePath: '/usr/bin/grok', executableSource: 'path' }]);
  });
});
/* eslint-enable @typescript-eslint/naming-convention -- end of the environment variable names */
