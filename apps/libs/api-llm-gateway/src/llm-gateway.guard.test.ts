import { UnauthorizedException } from '@nestjs/common';
import type { ExecutionContext } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { Reflector } from '@nestjs/core';
import { AuthGuard } from '@taucad/api-auth';
import type { SessionResolver } from '@taucad/api-auth';
import type { Environment } from '@taucad/api-core';
import type { HostsService } from '@taucad/api-hosts';
import { testUserId } from '@taucad/types/testing/user-id.fixture';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LlmGatewayAuthGuard, readLlmGatewayPrincipal } from '#llm-gateway.guard.js';
import { LlmGatewayError } from '#llm-gateway.error.js';

const environment = new Map([
  ['TAU_FRONTEND_URL', 'https://tau.example'],
  ['ADDITIONAL_CORS_ORIGINS', ''],
  ['NODE_ENV', 'test'],
]);
const config = { get: (key: string) => environment.get(key) } as unknown as ConfigService<Environment, true>;

const guardFor = (ownerId: string) => {
  const hosts = { authenticateDevice: vi.fn(async () => ({ id: 'device-1', ownerId })) };
  return new LlmGatewayAuthGuard({} as Reflector, {} as SessionResolver, hosts as unknown as HostsService, config);
};

const contextOf = (request: Record<string, unknown>): ExecutionContext =>
  ({ switchToHttp: () => ({ getRequest: () => request }) }) as unknown as ExecutionContext;

describe('LlmGatewayAuthGuard host devices', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('takes a host device’s stored owner as the principal', async () => {
    vi.spyOn(AuthGuard.prototype, 'canActivate').mockRejectedValue(new UnauthorizedException());
    const request = {
      headers: { authorization: 'Bearer device' },
      raw: { rawHeaders: ['authorization', 'Bearer device'] },
    };

    await expect(guardFor('user-a').canActivate(contextOf(request))).resolves.toBe(true);
    expect(readLlmGatewayPrincipal(request as unknown as Parameters<typeof readLlmGatewayPrincipal>[0])).toBe(
      testUserId('user-a'),
    );
  });

  it('refuses alone a host device whose stored owner is not a user id', async () => {
    vi.spyOn(AuthGuard.prototype, 'canActivate').mockRejectedValue(new UnauthorizedException());

    await expect(
      guardFor('a/b').canActivate(
        contextOf({
          headers: { authorization: 'Bearer device' },
          raw: { rawHeaders: ['authorization', 'Bearer device'] },
        }),
      ),
    ).rejects.toBeInstanceOf(LlmGatewayError);
  });
});
