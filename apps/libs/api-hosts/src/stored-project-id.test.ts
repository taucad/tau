import { Logger, UnauthorizedException } from '@nestjs/common';
import type { ExecutionContext } from '@nestjs/common';
import type { Reflector } from '@nestjs/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';
import type { SessionResolver } from '@taucad/api-auth';
import type { DatabaseService } from '@taucad/api-database';
import { CloudHostEvidenceGuard } from '#cloud-host-evidence.guard.js';
import { resolveHostGitCredential } from '#host-git-credential.js';
import type { HostsService } from '#hosts.service.js';

/*
 * A host device row bound to a project id in a format ID1 no longer accepts is answered as a row that is not a cloud
 * host, with one warning: never a ZodError, which would be a 500 on the evidence routes and the git transport.
 */
const olderProjectId = `proj_${'a'.repeat(32)}`;

afterEach(() => {
  vi.restoreAllMocks();
});

describe('a host device bound to a stored project id that does not parse (ID1)', () => {
  it('should refuse the device credential on the evidence routes as a host with no cloud project', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const hosts = mock<HostsService>();
    hosts.authenticateDevice.mockResolvedValue({
      id: 'device-1',
      ownerId: 'owner-1',
      cloudProjectId: olderProjectId,
    } as Awaited<ReturnType<HostsService['authenticateDevice']>>);
    const guard = new CloudHostEvidenceGuard(mock<Reflector>(), mock<SessionResolver>(), hosts);
    const request = { headers: { authorization: 'Bearer device' } };
    const context = mock<ExecutionContext>({
      switchToHttp: () => ({ getRequest: <T>() => request as T, getResponse: vi.fn(), getNext: vi.fn() }),
    });

    await expect(guard.canActivate(context)).rejects.toThrow(UnauthorizedException);
    expect(request).not.toHaveProperty('user');
    expect(warn).toHaveBeenCalledOnce();
  });

  it('should resolve the push credential to nothing, as a row that is not a cloud host', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const row = { id: 'device-1', ownerId: 'owner-1', cloudProjectId: olderProjectId };
    const chain = { from: () => chain, where: () => chain, limit: async () => [row] };
    const database = { database: { select: () => chain } } as unknown as DatabaseService;

    await expect(resolveHostGitCredential(database, 'taugit_x')).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledOnce();
  });
});
