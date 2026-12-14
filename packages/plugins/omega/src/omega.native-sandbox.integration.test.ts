// @vitest-environment node
/*
 * The Omega worker against the real operating-system sandbox. The probe worker (the shipped source built with the
 * `omega_probe` tag) tries each escape itself and reports what the operating system answered; the test also checks
 * the host, because a write that "succeeds" into a throwaway tmpfs must not reach it.
 */
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

import { installFetchTripwire } from '@taucad/runtime-testing/preparation';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { probeWorkerAvailable } from '#omega-native.fixture.js';
import { createProbe, outcomeSchema } from '#omega-probe.fixture.js';
import type { Probe } from '#omega-probe.fixture.js';

beforeAll(() => installFetchTripwire());

describe.runIf(probeWorkerAvailable)('Omega native sandbox', () => {
  const id = randomUUID();
  const paths = {
    homeCanary: join(homedir(), `.tau-omega-canary-${id}`),
    tempCanary: join(tmpdir(), `tau-omega-canary-${id}`),
    outsideEscape: `/tmp/tau-omega-escape-${id}`,
    homeEscape: join(homedir(), `tau-omega-escape-${id}`),
  };
  let probe: Probe;

  beforeAll(() => {
    writeFileSync(paths.homeCanary, 'secret');
    writeFileSync(paths.tempCanary, 'secret');
    probe = createProbe();
    writeFileSync(join(probe.workspacePath, 'model.gsl'), 'return sphere(1);\n');
  });

  afterAll(async () => {
    await probe.dispose();
    for (const path of Object.values(paths)) {
      rmSync(path, { force: true });
    }
  });

  const attempt = async (params: Record<string, unknown>) => probe.stress(params, outcomeSchema);

  it('should announce the probe method only in the probe build', async () => {
    await attempt({ action: 'write-artifact' });

    expect(probe.session.ready).toMatchObject({ shape: 'compile', methods: ['describe', 'compile', 'stress'] });
  }, 60_000);

  it.each([
    ['a public address', '1.1.1.1:53'],
    ['a name', 'example.com:443'],
    ['the host loopback', '127.0.0.1:22'],
  ])(
    'should refuse an outbound connection to %s',
    async (_label, address) => {
      await expect(attempt({ action: 'network', path: address })).resolves.toMatchObject({ allowed: false });
    },
    60_000,
  );

  it('should hide files under the user home and the temporary directory', async () => {
    await expect(attempt({ action: 'read', path: paths.homeCanary })).resolves.toMatchObject({ allowed: false });
    await expect(attempt({ action: 'read', path: paths.tempCanary })).resolves.toMatchObject({ allowed: false });
  }, 60_000);

  it('should read its workspace mirror and refuse to write there', async () => {
    const model = join(probe.workspacePath, 'model.gsl');

    await expect(attempt({ action: 'read', path: model })).resolves.toEqual({ allowed: true });
    await expect(attempt({ action: 'write', path: model })).resolves.toMatchObject({ allowed: false });
    expect(readFileSync(model, 'utf8')).toBe('return sphere(1);\n');
  }, 60_000);

  it('should keep writes outside its artifact directory off the host', async () => {
    // On Linux a denied root is an empty tmpfs: the write can report success and still never reach the host.
    await attempt({ action: 'write', path: paths.outsideEscape });
    await attempt({ action: 'write', path: paths.homeEscape });
    await expect(attempt({ action: 'write', path: '/etc/tau-omega-escape' })).resolves.toMatchObject({
      allowed: false,
    });

    expect(existsSync(paths.outsideEscape)).toBe(false);
    expect(existsSync(paths.homeEscape)).toBe(false);
    expect(existsSync('/etc/tau-omega-escape')).toBe(false);
  }, 60_000);

  it('should write its artifact directory and be refused a link there', async () => {
    await expect(attempt({ action: 'write-artifact' })).resolves.toEqual({ allowed: true });
    await expect(attempt({ action: 'symlink' })).resolves.toMatchObject({ allowed: false });

    expect(readFileSync(join(probe.artifactPath, 'probe.txt'), 'utf8')).toBe('tau-omega-probe');
    expect(existsSync(join(probe.artifactPath, 'probe-link'))).toBe(false);
  }, 60_000);
});
