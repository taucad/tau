/**
 * An agent's shell for a project opened before Tau's Windows sandbox was set up (Windows sandbox target state, W3). The
 * project's shell getter is the agent's only path to a shell: once setup makes the sandbox ready, a later agent read
 * gets one, with no Terminal probe and no restart. The host shell's own probe (PowerShell at its fixed Windows paths)
 * is a stand-in; the sandbox state gate in front of it is the real composition.
 */
import { chmod, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeShellProvider } from '@taucad/native-process-core/shell';
import type { HostShell } from '@taucad/shell-service';
import { createDesktopShell } from '#services-host-shell.js';

/* The machine's PowerShell and its version launch, which need Windows; the sandbox state gate in front of them is real. */
const probeHostShell = vi.hoisted(() => vi.fn());
vi.mock('@taucad/shell-service', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  probeHostShell,
}));

let base = '';

beforeEach(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), 'tau-agent-after-setup-')));
});

afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

describe.skipIf(process.platform === 'win32')('an agent shell after Windows sandbox setup', () => {
  it('gives the agent a shell for a project opened before setup, on a later read, with no Terminal probe', async () => {
    const record = join(base, 'install.json');
    const reads = join(base, 'reads.log');
    const helper = join(base, 'tau-sandbox-launcher');
    await writeFile(
      helper,
      `#!/bin/sh\necho read >> '${reads}'\nif [ -f '${record}' ]; then cat '${record}'; else printf '%s' '{"installed":false,"launcherProtocol":1}'; fi\n`,
    );
    await chmod(helper, 0o755);
    const readCount = async (): Promise<number> => {
      const text = await readFile(reads, 'utf8').catch(() => '');
      return text.trim() === '' ? 0 : text.trim().split('\n').length;
    };
    const provider = createFakeShellProvider(() => ({ status: 'started', stdout: '', exit: { exitCode: 0 } }));
    const hostShell = { identity: { kind: 'powershell' } } as unknown as HostShell;
    probeHostShell.mockResolvedValue({ status: 'available', shell: hostShell });
    const shell = createDesktopShell({
      appDataRoots: [join(base, 'user-data')],
      platform: 'win32',
      // eslint-disable-next-line @typescript-eslint/naming-convention -- environment variables keep their wire names.
      environment: { TAU_WINDOWS_SHELL_SANDBOX: '1', TAU_WINDOWS_SANDBOX_HELPER: helper },
      provider,
      home: base,
    });
    const project = join(base, 'projects', 'bracket');
    const current = shell.forProject(project, new Map([['run-1', { cwd: project }]]));
    await vi.waitFor(async () => {
      expect(await readCount()).toBe(1);
    });
    expect(current()).toBeUndefined();
    expect(probeHostShell).not.toHaveBeenCalled();

    /* Set up while the project is open; only agent reads follow. */
    await writeFile(
      record,
      JSON.stringify({
        installed: true,
        componentVersion: 3,
        protocol: 1,
        oldestSupportedLauncher: 1,
        persons: [{ sid: 'S-1-5-21-1-2-3-1001' }],
        profilePresent: true,
        launcherProtocol: 1,
      }),
    );
    await vi.waitFor(() => {
      expect(current()).toBeDefined();
    });
    expect(current()?.identity).toBe(hostShell.identity);
    expect(probeHostShell).toHaveBeenCalledOnce();
  });
});
