/* eslint-disable @typescript-eslint/naming-convention -- Environment variable names. */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { setup, tlxPlatform } from '#setup.js';
import type { FormalContext, TlxPlatform, ToolchainLock } from '#toolchain.js';
import { javaMajor, locateTools, missingTools, readLock, selectedChecker, toolchainId } from '#toolchain.js';

const digest = (text: string): string => createHash('sha256').update(text).digest('hex');

const roots: string[] = [];
const temporaryRoot = (): string => {
  const root = mkdtempSync(path.join(tmpdir(), 'formal-setup-'));
  roots.push(root);
  return root;
};

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

const fixture = (): { context: FormalContext; from: string; lock: ToolchainLock } => {
  const root = temporaryRoot();
  const from = path.join(root, 'downloads');
  mkdirSync(from);
  writeFileSync(path.join(from, 'tla2tools.jar'), 'tlc bytes');
  writeFileSync(path.join(from, 'CommunityModules-deps.jar'), 'community bytes');
  const real = readLock();
  const lock: ToolchainLock = {
    ...real,
    tlc: { ...real.tlc, sha256: digest('tlc bytes') },
    community: { ...real.community, sha256: digest('community bytes') },
  };
  return { context: { root, env: { PATH: '' } }, from, lock };
};

const refusingFetch: typeof fetch = async () => {
  throw new Error('no network in tests');
};

describe('setup', () => {
  it('should install tools whose bytes match the lock', async () => {
    const { context, from, lock } = fixture();

    await setup(context, { tools: ['tlc'], from, lock, fetch: refusingFetch, log: () => undefined });

    expect(locateTools(context, lock).tlc).toEqual({
      jar: expect.stringMatching(/tla2tools\.jar$/) as string,
      community: expect.stringMatching(/CommunityModules-deps\.jar$/) as string,
    });
  });

  it('should refuse an archive whose sha256 differs from the lock', async () => {
    const { context, from, lock } = fixture();
    writeFileSync(path.join(from, 'tla2tools.jar'), 'tampered bytes');

    await expect(
      setup(context, { tools: ['tlc'], from, lock, fetch: refusingFetch, log: () => undefined }),
    ).rejects.toThrow(`sha256 ${digest('tampered bytes')} does not match the lock (${digest('tlc bytes')})`);
    expect(
      existsSync(path.join(context.root, 'node_modules/.cache/formal', `tlc-${lock.tlc.build}`, 'tla2tools.jar')),
    ).toBe(false);
  });

  it('should download again when the server is busy', async () => {
    const { context, lock } = fixture();
    const waits: number[] = [];
    let calls = 0;
    const busyOnce: typeof fetch = async (url) => {
      calls += 1;
      if (calls <= 2) {
        return new Response('', { status: 503 });
      }
      return new Response(url === lock.tlc.url ? 'tlc bytes' : 'community bytes');
    };

    await setup(context, {
      tools: ['tlc'],
      lock,
      fetch: busyOnce,
      wait: async (milliseconds) => waits.push(milliseconds),
      log: () => undefined,
    });

    expect(calls).toBe(4);
    expect(waits).toEqual([2000, 2000]);
    expect(locateTools(context, lock).tlc).toBeDefined();
  });

  it('should not download again when the file is not there', async () => {
    const { context, lock } = fixture();
    const missing: typeof fetch = async () => new Response('', { status: 404 });

    await expect(
      setup(context, {
        tools: ['tlc'],
        lock,
        fetch: missing,
        wait: async () => {
          throw new Error('waited');
        },
        log: () => undefined,
      }),
    ).rejects.toThrow('HTTP 404');
  });

  it('should print a different toolchain id when a tool is absent', async () => {
    const { context, from, lock } = fixture();
    const before = toolchainId(locateTools(context, lock), lock);

    await setup(context, { tools: ['tlc'], from, lock, fetch: refusingFetch, log: () => undefined });
    const after = toolchainId(locateTools(context, lock), lock);

    expect(before).toContain('tlc:absent');
    expect(after).toContain(`tlc:${lock.tlc.build}`);
    expect(after).not.toBe(before);
  });
});

describe('tlx', () => {
  const machine = `${process.platform}-${process.arch}` as TlxPlatform;

  /** A lock that pins this machine's tlx to an archive laid out as the release's is. */
  const packedTlx = (): ReturnType<typeof fixture> => {
    const { context, from, lock } = fixture();
    mkdirSync(path.join(from, 'tlx-build'));
    writeFileSync(path.join(from, 'tlx-build/tlx'), 'tlx bytes', { mode: 0o755 });
    execFileSync('tar', ['-czf', path.join(from, 'tlx-build.tar.gz'), '-C', from, 'tlx-build']);
    const pin = {
      url: 'https://example.test/tlx-build.tar.gz',
      sha256: createHash('sha256')
        .update(readFileSync(path.join(from, 'tlx-build.tar.gz')))
        .digest('hex'),
      binarySha256: digest('tlx bytes'),
    };
    return {
      context,
      from,
      lock: { ...lock, tlx: { version: '1.2.3', assets: { ...lock.tlx.assets, [machine]: pin } } },
    };
  };

  it('should install the build of this machine from the pinned archive', async () => {
    const { context, from, lock } = packedTlx();

    await setup(context, { tools: ['tlx'], from, lock, fetch: refusingFetch, log: () => undefined });

    const { tlx } = locateTools(context, lock);
    expect(readFileSync(tlx?.bin ?? '', 'utf8')).toBe('tlx bytes');
    expect(toolchainId(locateTools(context, lock), lock)).toContain('tlx:1.2.3');
  });

  it('should replace an installed tlx whose bytes are not the pinned ones', async () => {
    const { context, from, lock } = packedTlx();
    const install = async (): Promise<void> =>
      setup(context, { tools: ['tlx'], from, lock, fetch: refusingFetch, log: () => undefined });
    await install();
    const bin = locateTools(context, lock).tlx?.bin ?? '';
    writeFileSync(bin, 'other bytes');

    await install();

    expect(readFileSync(bin, 'utf8')).toBe('tlx bytes');
  });

  it('should refuse an archive whose sha256 differs from the lock', async () => {
    const { context, from, lock } = packedTlx();
    writeFileSync(path.join(from, 'tlx-build.tar.gz'), 'tampered bytes');

    await expect(
      setup(context, { tools: ['tlx'], from, lock, fetch: refusingFetch, log: () => undefined }),
    ).rejects.toThrow('does not match the lock');
    expect(locateTools(context, lock).tlx).toBeUndefined();
  });

  it('should pin a build for the CI runners and Apple silicon and name none elsewhere', () => {
    const lock = readLock();

    expect(['linux-x64', 'linux-arm64', 'darwin-arm64', 'win32-x64'].map((name) => tlxPlatform(lock, name))).toEqual([
      'linux-x64',
      'linux-arm64',
      'darwin-arm64',
      undefined,
    ]);
  });
});

describe('selectedChecker', () => {
  it('should be TLC unless FORMAL_CHECKER names tlx, and refuse any other name', () => {
    const select = (env: NodeJS.ProcessEnv): string => selectedChecker({ root: '/', env });

    expect([select({}), select({ FORMAL_CHECKER: '' }), select({ FORMAL_CHECKER: 'tlx' })]).toEqual([
      'tlc',
      'tlc',
      'tlx',
    ]);
    expect(() => select({ FORMAL_CHECKER: 'TLX' })).toThrow('FORMAL_CHECKER is tlc or tlx, not TLX');
  });
});

describe('missingTools', () => {
  it('should report SKIPPED and exit 0 without Java when CI is unset', () => {
    const lines: string[] = [];
    const context: FormalContext = { root: temporaryRoot(), env: { PATH: '' } };

    const code = missingTools(
      context,
      { tools: locateTools(context), needed: ['java', 'tlc'], target: 'agent-host:formal:tla' },
      (line) => lines.push(line),
    );

    expect(code).toBe(0);
    expect(lines).toEqual(['SKIPPED agent-host:formal:tla: java, tlc not found; run pnpm nx run formal:setup']);
  });

  it('should exit 1 without Java when CI is set', () => {
    const context: FormalContext = { root: temporaryRoot(), env: { PATH: '', CI: 'true' } };

    expect(
      missingTools(
        context,
        { tools: locateTools(context), needed: ['java'], target: 'host:formal:tla' },
        () => undefined,
      ),
    ).toBe(1);
  });
});

describe('javaMajor', () => {
  it('should read modern and legacy version strings', () => {
    expect([
      javaMajor('openjdk version "26.0.2.1" 2026-08-18'),
      javaMajor('openjdk version "21.0.4" 2024-07-16'),
      javaMajor('java version "1.8.0_392"'),
      javaMajor('no version here'),
    ]).toEqual([26, 21, 8, undefined]);
  });
});
