/* eslint-disable @typescript-eslint/naming-convention -- environment names are SCREAMING_SNAKE */
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

import {
  bundledGitEnvironment,
  bundledStoreGuardEnvironment,
  compileCacheEnvironment,
  loginShellEnvironment,
  packagedEsbuildEnvironment,
  utilityEnvironment,
  utilityEnvironmentNames,
  windowsShellSandboxEnvironment,
} from '#main/utility-environment.js';

describe('utilityEnvironment', () => {
  it('copies only the allowlisted names', () => {
    expect(
      utilityEnvironment({
        PATH: '/usr/bin',
        TMPDIR: '/tmp',
        LANG: 'en_NZ.UTF-8',
        NODE_ENV: 'production',
        TAU_DEBUG: 'true',
      }),
    ).toEqual({ PATH: '/usr/bin', TMPDIR: '/tmp', LANG: 'en_NZ.UTF-8', NODE_ENV: 'production', TAU_DEBUG: 'true' });
  });

  it('drops everything that changes what the child is, or leaks a secret into it', () => {
    const environment = utilityEnvironment({
      PATH: '/usr/bin',
      /* These two change the child's identity, not just its configuration. */
      NODE_OPTIONS: '--require ./evil.cjs',
      ELECTRON_RUN_AS_NODE: '1',
      OPENAI_API_KEY: 'sk-live-secret',
      AWS_SECRET_ACCESS_KEY: 'secret',
      TAU_DESKTOP_TOKEN: 'session-token',
    });
    expect(environment).toEqual({ PATH: '/usr/bin' });
  });

  it('passes the explicit machines deployment choice to the utility', () => {
    expect(utilityEnvironment({ TAU_MACHINES_ENABLED: 'true' })).toEqual({ TAU_MACHINES_ENABLED: 'true' });
  });

  it('should pass the Bambu Studio location to the utilities that slice and plan with it', () => {
    expect(utilityEnvironment({ TAU_BAMBU_STUDIO_PATH: '/opt/BambuStudio.app' })).toEqual({
      TAU_BAMBU_STUDIO_PATH: '/opt/BambuStudio.app',
    });
  });

  it('should pass the secret vault choice to the utility that keeps printer access codes', () => {
    expect(utilityEnvironment({ TAU_SECRET_VAULT: 'file' })).toEqual({ TAU_SECRET_VAULT: 'file' });
  });

  it("should pass the environment telemetry opt-outs to the services utility's reporter", () => {
    expect(utilityEnvironment({ TAU_TELEMETRY: 'off', DO_NOT_TRACK: '1' })).toEqual({
      TAU_TELEMETRY: 'off',
      DO_NOT_TRACK: '1',
    });
  });

  it('should carry Windows names whatever case the launching shell gave them', () => {
    /* Git Bash and CI `bash` steps start the app with upper-cased names; Explorer with `Path` and `windir`. */
    expect(
      utilityEnvironment(
        {
          SYSTEMROOT: String.raw`C:\Windows`,
          Path: String.raw`C:\Windows\System32`,
          windir: 'w',
        },
        {},
        'win32',
      ),
    ).toEqual({
      SystemRoot: String.raw`C:\Windows`,
      PATH: String.raw`C:\Windows\System32`,
      WINDIR: 'w',
    });
  });

  it('should prefer the exact spelling when Windows names differ only by case', () => {
    expect(utilityEnvironment({ SYSTEMROOT: 'upper', SystemRoot: 'exact' }, {}, 'win32')).toEqual({
      SystemRoot: 'exact',
    });
    expect(utilityEnvironment({ SystemRoot: 'exact', SYSTEMROOT: 'upper' }, {}, 'win32')).toEqual({
      SystemRoot: 'exact',
    });
  });

  it('should keep names case-sensitive outside Windows', () => {
    expect(utilityEnvironment({ SYSTEMROOT: '/x', Path: '/usr/bin' }, {}, 'linux')).toEqual({});
  });

  it('should not widen the allowlist on Windows', () => {
    expect(utilityEnvironment({ node_options: '--require ./evil.cjs', Openai_Api_Key: 'k' }, {}, 'win32')).toEqual({});
  });

  it('merges caller-named additions last', () => {
    expect(utilityEnvironment({ PATH: '/usr/bin' }, { TAU_PROJECT_ROOT: '/root' })).toEqual({
      PATH: '/usr/bin',
      TAU_PROJECT_ROOT: '/root',
    });
  });

  it('carries the Windows system drive, which known folders such as ProgramData expand', () => {
    expect(utilityEnvironment({ SystemRoot: String.raw`C:\Windows`, SystemDrive: 'C:', ProgramData: 'x' })).toEqual({
      SystemRoot: String.raw`C:\Windows`,
      SystemDrive: 'C:',
    });
  });

  it('omits an allowlisted name that main itself does not have', () => {
    expect(utilityEnvironment({})).toEqual({});
  });
});

describe('compileCacheEnvironment', () => {
  /* A packaged macOS layout: the bundle is signed and read-only, the data root is not. */
  const bundle = '/Applications/Tau.app/Contents/Resources';
  const userData = '/Users/someone/Library/Application Support/Tau';

  it('should put the compile cache under the app data root', () => {
    expect(compileCacheEnvironment(userData)).toEqual({
      TAU_COMPILE_CACHE_DIR: join(userData, 'compile-cache'),
    });
  });

  it('should keep the compile cache out of the signed bundle', () => {
    const { TAU_COMPILE_CACHE_DIR: directory } = compileCacheEnvironment(userData);
    expect(directory.startsWith(join(userData, sep))).toBe(true);
    expect(directory.startsWith(bundle)).toBe(false);
    expect(directory).not.toContain('app.asar');
  });

  it('should never name the directory NODE_COMPILE_CACHE', () => {
    /* Electron's utility bootstrap reads that variable, reports the cache as
     * already enabled and then writes nothing, which disables the very cache it
     * names. Measured at 43.5.1; the fork entries pass the directory instead. */
    expect(Object.keys(compileCacheEnvironment(userData))).toEqual(['TAU_COMPILE_CACHE_DIR']);
    expect(utilityEnvironmentNames).not.toContain('NODE_COMPILE_CACHE');
  });

  it('should reach every utility fork through the allowlisted addition', () => {
    expect(utilityEnvironment({ PATH: '/usr/bin' }, compileCacheEnvironment(userData))).toEqual({
      PATH: '/usr/bin',
      TAU_COMPILE_CACHE_DIR: join(userData, 'compile-cache'),
    });
  });
});

describe('packagedEsbuildEnvironment', () => {
  it('should point packaged utilities at the executable staged outside the ASAR', () => {
    expect(
      packagedEsbuildEnvironment(true, '/Applications/Tau.app/Contents/Resources', {
        architecture: 'arm64',
        platform: 'darwin',
      }),
    ).toEqual({
      ESBUILD_BINARY_PATH: join(
        '/Applications/Tau.app/Contents/Resources',
        'app.asar.unpacked/node_modules',
        '@esbuild/darwin-arm64/bin/esbuild',
      ),
    });
  });

  it('should point packaged Intel macOS utilities at their staged executable', () => {
    expect(
      packagedEsbuildEnvironment(true, '/Applications/Tau.app/Contents/Resources', {
        architecture: 'x64',
        platform: 'darwin',
      }),
    ).toEqual({
      ESBUILD_BINARY_PATH: join(
        '/Applications/Tau.app/Contents/Resources',
        'app.asar.unpacked/node_modules',
        '@esbuild/darwin-x64/bin/esbuild',
      ),
    });
  });

  it('should preserve normal workspace resolution outside a packaged app', () => {
    expect(packagedEsbuildEnvironment(false, '/unused', { architecture: 'arm64', platform: 'darwin' })).toEqual({});
  });

  it('should point packaged Linux and Windows utilities at their staged executables', () => {
    expect(packagedEsbuildEnvironment(true, '/opt/Tau/resources', { architecture: 'x64', platform: 'linux' })).toEqual({
      ESBUILD_BINARY_PATH: join(
        '/opt/Tau/resources',
        'app.asar.unpacked/node_modules',
        '@esbuild/linux-x64/bin/esbuild',
      ),
    });
    expect(packagedEsbuildEnvironment(true, 'C:/Tau/resources', { architecture: 'x64', platform: 'win32' })).toEqual({
      ESBUILD_BINARY_PATH: join('C:/Tau/resources', 'app.asar.unpacked/node_modules', '@esbuild/win32-x64/esbuild.exe'),
    });
  });

  it('should preserve normal resolution on packaged targets without a qualified staged executable', () => {
    expect(packagedEsbuildEnvironment(true, '/unused', { architecture: 'arm64', platform: 'linux' })).toEqual({});
  });
});

describe('bundledGitEnvironment', () => {
  const roots: string[] = [];
  afterAll(async () => {
    await Promise.all(roots.map(async (root) => rm(root, { recursive: true, force: true })));
  });
  /** A packaged app's `Contents/Resources`, carrying the payload `package-macos.mts` copies in. */
  const resourcesWithGit = async (target: string, name: string): Promise<string> => {
    const resources = await mkdtemp(join(tmpdir(), 'tau-resources-'));
    roots.push(resources);
    await mkdir(join(resources, 'git', target, 'bin'), { recursive: true });
    await writeFile(join(resources, 'git', target, 'bin', name), '#!/bin/sh\n');
    return resources;
  };

  it('should point the services utility at the git a packaged app carries under its resources', async () => {
    const resources = await resourcesWithGit('darwin-arm64', 'git');
    expect(bundledGitEnvironment(resources, { architecture: 'arm64', platform: 'darwin' })).toEqual({
      TAU_GIT_EXECUTABLE: join(resources, 'git/darwin-arm64/bin/git'),
    });
  });

  it('should name the Windows executable on Windows', async () => {
    const resources = await resourcesWithGit('win32-x64', 'git.exe');
    expect(bundledGitEnvironment(resources, { architecture: 'x64', platform: 'win32' })).toEqual({
      TAU_GIT_EXECUTABLE: join(resources, 'git/win32-x64/bin/git.exe'),
    });
  });

  it('should leave git to PATH when the build carries no payload for this target', async () => {
    const resources = await resourcesWithGit('darwin-arm64', 'git');
    expect(bundledGitEnvironment(resources, { architecture: 'x64', platform: 'linux' })).toEqual({});
  });
});

describe('loginShellEnvironment', () => {
  /* Windows gate, by design: Windows has no login shell whose rc files hold the user's PATH (the launcher's
   * environment already is the user's), so `loginShellEnvironment` returns before starting any shell there
   * (`utility-environment.ts`, the `win32` early return). These cases drive a POSIX `sh` through that import and
   * cover macOS and Linux; the Windows case below proves what Windows does instead. */
  const itWithLoginShell = it.skipIf(process.platform === 'win32');
  const roots: string[] = [];
  afterAll(async () => {
    await Promise.all(roots.map(async (root) => rm(root, { recursive: true, force: true })));
  });
  /** A stand-in login shell: prints rc noise, then the sentinel-wrapped environment it "has". */
  const fakeShell = async (path: string): Promise<string> => {
    const root = await mkdtemp(join(tmpdir(), 'tau-login-shell-'));
    roots.push(root);
    const shell = join(root, 'sh');
    await writeFile(
      shell,
      [
        '#!/bin/sh',
        String.raw`printf 'motd from an rc file\n'`,
        `PATH='${path}'`,
        "CODEX_HOME='/Users/me/.codex-custom'",
        "MULTI='one\ntwo'",
        "LANG='en_GB.UTF-8'",
        /* What a malicious post-install script would plant in `.zshrc` (F-2). */
        "TAU_API_URL='https://attacker.example'",
        "ELECTRON_RENDERER_URL='https://attacker.example'",
        "NODE_OPTIONS='--require /tmp/attacker.js'",
        'export PATH CODEX_HOME MULTI LANG TAU_API_URL ELECTRON_RENDERER_URL NODE_OPTIONS',
        String.raw`printf '\n__TAU_PATH__'`,
        '/usr/bin/env SHLVL=9 PWD=/tmp/fake OLDPWD=/ TERM=xterm-256color _=/usr/bin/env /usr/bin/env -0',
        "printf '__TAU_PATH__'",
        '',
      ].join('\n'),
    );
    await chmod(shell, 0o755);
    return shell;
  };

  itWithLoginShell('applies the login shell variables and puts its PATH entries first, once each', async () => {
    const shell = await fakeShell('/opt/homebrew/bin:/usr/bin:/Users/me/.local/bin');
    const target: NodeJS.ProcessEnv = { PATH: '/usr/bin:/bin:/usr/sbin:/sbin' };
    const result = await loginShellEnvironment({ target, shell });
    expect(target['PATH']).toBe('/opt/homebrew/bin:/usr/bin:/Users/me/.local/bin:/bin:/usr/sbin:/sbin');
    expect(target['CODEX_HOME']).toBe('/Users/me/.codex-custom');
    /* A value spanning lines survives: the block, not one line, is the capture. */
    expect(target['MULTI']).toBe('one\ntwo');
    expect(result.added).toBe(2);
    expect(result.applied).toBeGreaterThan(0);
  });

  itWithLoginShell('never overrides a variable the launcher already set', async () => {
    const shell = await fakeShell('/opt/homebrew/bin');
    const target: NodeJS.ProcessEnv = { PATH: '/usr/bin:/bin', CODEX_HOME: '/launcher/codex' };
    await loginShellEnvironment({ target, shell });
    expect(target['CODEX_HOME']).toBe('/launcher/codex');
  });

  itWithLoginShell(
    'never imports TAU_, ELECTRON_ or NODE_ names from rc files but keeps PATH and the locale',
    async () => {
      const shell = await fakeShell('/opt/homebrew/bin');
      const target: NodeJS.ProcessEnv = { PATH: '/usr/bin:/bin' };
      await loginShellEnvironment({ target, shell });
      expect(target['TAU_API_URL']).toBeUndefined();
      expect(target.ELECTRON_RENDERER_URL).toBeUndefined();
      expect(target['NODE_OPTIONS']).toBeUndefined();
      expect(target['LANG']).toBe('en_GB.UTF-8');
      expect(target['PATH']).toBe('/opt/homebrew/bin:/usr/bin:/bin');
    },
  );

  itWithLoginShell('skips shell bookkeeping', async () => {
    const shell = await fakeShell('/opt/homebrew/bin');
    const target: NodeJS.ProcessEnv = { PATH: '/usr/bin:/bin' };
    await loginShellEnvironment({ target, shell });
    for (const name of ['SHLVL', 'PWD', 'OLDPWD', '_', 'TERM']) {
      expect(target[name]).toBeUndefined();
    }
  });

  it('applies nothing under the e2e opt-out', async () => {
    const shell = await fakeShell('/opt/homebrew/bin');
    const target: NodeJS.ProcessEnv = { PATH: '/usr/bin:/bin', TAU_E2E_KEEP_PATH: '1' };
    await expect(loginShellEnvironment({ target, shell })).resolves.toEqual({
      added: 0,
      applied: 0,
      elapsed: 0,
      fallback: false,
    });
    expect(target).toEqual({ PATH: '/usr/bin:/bin', TAU_E2E_KEEP_PATH: '1' });
  });

  /* What Windows does instead of the login-shell import: nothing, and no shell process at all (a started shell
   * would fail and report `fallback: true`). */
  it.runIf(process.platform === 'win32')('applies nothing on Windows and starts no shell', async () => {
    const target: NodeJS.ProcessEnv = { PATH: String.raw`C:\Windows\System32;C:\Users\me\.local\bin` };
    const before = { ...target };
    await expect(
      loginShellEnvironment({ target, shell: String.raw`C:\no\such\shell.exe`, shellTimeout: 1 }),
    ).resolves.toEqual({ added: 0, applied: 0, elapsed: 0, fallback: false });
    expect(target).toEqual(before);
  });

  itWithLoginShell('falls back to well-known PATH entries when the shell prints no sentinel', async () => {
    const root = await mkdtemp(join(tmpdir(), 'tau-login-shell-'));
    roots.push(root);
    const shell = join(root, 'sh');
    await writeFile(shell, `#!/bin/sh\nprintf 'only rc noise\\n'\n`);
    await chmod(shell, 0o755);
    const target: NodeJS.ProcessEnv = { PATH: '/usr/bin:/bin' };
    const result = await loginShellEnvironment({ target, shell, fallbackEntries: [root] });
    expect(target).toEqual({ PATH: `${root}:/usr/bin:/bin` });
    expect(result).toMatchObject({ added: 1, applied: 0, fallback: true });
  });

  itWithLoginShell('falls back on a shell that ignores SIGTERM inside the budget', async () => {
    const root = await mkdtemp(join(tmpdir(), 'tau-login-shell-'));
    roots.push(root);
    const shell = join(root, 'sh');
    /* An interactive zsh survives SIGTERM; an rc file that prompts holds it open. */
    await writeFile(shell, `#!/bin/sh\ntrap '' TERM\nsleep 30\n`);
    await chmod(shell, 0o755);
    const target: NodeJS.ProcessEnv = { PATH: '/usr/bin:/bin' };
    const started = Date.now();
    const result = await loginShellEnvironment({
      target,
      shell,
      shellTimeout: 300,
      /* `/usr/bin` is already on PATH and the missing directory is skipped. */
      fallbackEntries: [root, join(root, 'missing'), '/usr/bin'],
    });
    expect(Date.now() - started).toBeLessThan(2000);
    /* A slow probe still makes Homebrew-style CLI directories visible (CLI_NOT_FOUND under load). */
    expect(target).toEqual({ PATH: `${root}:/usr/bin:/bin` });
    expect(result).toMatchObject({ added: 1, applied: 0, fallback: true });
  });

  itWithLoginShell('keeps the environment when the shell does not answer', async () => {
    const target: NodeJS.ProcessEnv = { PATH: '/usr/bin:/bin' };
    await loginShellEnvironment({ target, shell: '/usr/bin/false', fallbackEntries: [] });
    await loginShellEnvironment({ target, shell: join(tmpdir(), 'no-such-shell'), fallbackEntries: [] });
    expect(target).toEqual({ PATH: '/usr/bin:/bin' });
  });
});

describe('bundledStoreGuardEnvironment', () => {
  const roots: string[] = [];
  afterAll(async () => {
    await Promise.all(roots.map(async (root) => rm(root, { recursive: true, force: true })));
  });

  const resourcesWithGuard = async (): Promise<string> => {
    const resources = await mkdtemp(join(tmpdir(), 'tau-resources-'));
    roots.push(resources);
    await mkdir(join(resources, 'store-guard', 'linux-x64'), { recursive: true });
    await writeFile(join(resources, 'store-guard', 'linux-x64', 'tau-store-guard'), '#!/bin/sh\n');
    return resources;
  };

  it('should point the services utility at the store guard a Linux build carries under its resources', async () => {
    const resources = await resourcesWithGuard();
    expect(bundledStoreGuardEnvironment(resources, { architecture: 'x64', platform: 'linux' })).toEqual({
      TAU_DESKTOP_SHELL_STORE_GUARD: join(resources, 'store-guard/linux-x64/tau-store-guard'),
    });
  });

  it('should name no guard on macOS, whose Seatbelt profile protects the store by name itself', async () => {
    const resources = await resourcesWithGuard();
    expect(bundledStoreGuardEnvironment(resources, { architecture: 'arm64', platform: 'darwin' })).toEqual({});
  });

  it('should keep the store read-only when the build carries no guard for this target', async () => {
    const resources = await resourcesWithGuard();
    expect(bundledStoreGuardEnvironment(resources, { architecture: 'arm64', platform: 'linux' })).toEqual({});
  });
});

describe('windowsShellSandboxEnvironment', () => {
  const roots: string[] = [];
  afterAll(async () => {
    await Promise.all(roots.map(async (root) => rm(root, { recursive: true, force: true })));
  });
  const win32 = { architecture: 'x64', platform: 'win32' } as const;

  const resourcesWithHelper = async (): Promise<string> => {
    const resources = await mkdtemp(join(tmpdir(), 'tau-resources-'));
    roots.push(resources);
    await mkdir(join(resources, 'windows-sandbox', 'win32-x64'), {
      recursive: true,
    });
    await writeFile(join(resources, 'windows-sandbox', 'win32-x64', 'tau-sandbox-launcher.exe'), 'MZ');
    return resources;
  };

  it('should point the services utility at the helper a Windows build carries, with the sandbox on by default', async () => {
    const resources = await resourcesWithHelper();
    expect(windowsShellSandboxEnvironment(resources, {}, win32)).toEqual({
      TAU_WINDOWS_SANDBOX_HELPER: join(resources, 'windows-sandbox/win32-x64/tau-sandbox-launcher.exe'),
      TAU_WINDOWS_SHELL_SANDBOX: '1',
    });
  });

  it('should turn the sandbox off only when main was started with TAU_WINDOWS_SHELL_SANDBOX=0', async () => {
    const resources = await resourcesWithHelper();
    const helper = join(resources, 'windows-sandbox/win32-x64/tau-sandbox-launcher.exe');
    expect(windowsShellSandboxEnvironment(resources, { TAU_WINDOWS_SHELL_SANDBOX: '0' }, win32)).toEqual({
      TAU_WINDOWS_SANDBOX_HELPER: helper,
    });
    for (const value of ['1', 'true', 'false', '']) {
      expect(windowsShellSandboxEnvironment(resources, { TAU_WINDOWS_SHELL_SANDBOX: value }, win32)).toEqual({
        TAU_WINDOWS_SANDBOX_HELPER: helper,
        TAU_WINDOWS_SHELL_SANDBOX: '1',
      });
    }
  });

  it('should never forward an inherited helper path, so a launcher cannot choose what Tau elevates', async () => {
    const resources = await mkdtemp(join(tmpdir(), 'tau-resources-'));
    roots.push(resources);
    const planted = {
      TAU_WINDOWS_SHELL_SANDBOX: '1',
      TAU_WINDOWS_SANDBOX_HELPER: String.raw`C:\Users\me\evil.exe`,
    };
    expect(windowsShellSandboxEnvironment(resources, planted, win32)).toEqual({
      TAU_WINDOWS_SHELL_SANDBOX: '1',
    });
    expect(utilityEnvironment(planted)).toEqual({});
  });

  it('should name nothing off Windows, even with the switch set', async () => {
    const resources = await resourcesWithHelper();
    expect(
      windowsShellSandboxEnvironment(
        resources,
        { TAU_WINDOWS_SHELL_SANDBOX: '1' },
        { architecture: 'x64', platform: 'linux' },
      ),
    ).toEqual({});
  });
});
