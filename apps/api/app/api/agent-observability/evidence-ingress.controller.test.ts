import { VersioningType } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';
import { evidenceLimits } from '@taucad/agent-observability/contract';
import { SessionResolver } from '@taucad/api-auth';
import { fakeSessionResolver } from '@taucad/api-auth/testing';
import { testUserId } from '@taucad/types/testing/user-id.fixture';
import type { FakeSession, FakeSessionLookup } from '@taucad/api-auth/testing';
import { HttpExceptionFilter } from '#filters/http-exception.filter.js';
import {
  EvidenceIngressController,
  evidenceContentType,
} from '@taucad/api-agent-observability/evidence-ingress.controller';
import { EvidenceIngressService } from '@taucad/api-agent-observability/evidence-ingress.service';
import type { EvidenceReceipt } from '@taucad/api-agent-observability/evidence-admission';
import { CloudHostEvidenceGuard, HostsService } from '@taucad/api-hosts';
import { examplePrefixedId } from '@taucad/ids/testing';
import { idPrefix } from '@taucad/ids';
import { projectIdSchema } from '@taucad/project-core/project-id';

const projectIdOf = (seed: string) => projectIdSchema.parse(examplePrefixedId(idPrefix.project, seed));

type Session = NonNullable<FakeSession>;

const receipt: EvidenceReceipt = {
  receipt: 'evr_1',
  disposition: 'accepted',
  duplicate: false,
  receivedAt: '2026-10-29T00:00:00.000Z',
  expiresAt: '2027-04-27T00:00:00.000Z',
};
const marker = 'PRIVATE_DESIGN_MARKER_http';

const apps: NestFastifyApplication[] = [];
type Device = NonNullable<Awaited<ReturnType<HostsService['authenticateDevice']>>>;
const device = (cloudProjectId: string | undefined): Device =>
  mock<Device>({ id: 'device-1', ownerId: 'owner-1', cloudProjectId: cloudProjectId ?? null });

const createApp = async (signedIn = true, host?: Device) => {
  const getSession = vi.fn<FakeSessionLookup>();
  getSession.mockResolvedValue(signedIn ? mock<Session>({ user: { id: testUserId('user-1') } }) : null);
  const ingress = mock<EvidenceIngressService>();
  ingress.admit.mockResolvedValue(receipt);
  const hosts = mock<HostsService>();
  hosts.authenticateDevice.mockImplementation(async (authorization) =>
    authorization === 'Bearer device-credential' ? host : undefined,
  );
  const module = await Test.createTestingModule({
    controllers: [EvidenceIngressController],
    providers: [
      Reflector,
      CloudHostEvidenceGuard,
      { provide: EvidenceIngressService, useValue: ingress },
      { provide: HostsService, useValue: hosts },
      { provide: SessionResolver, useValue: fakeSessionResolver(getSession) },
    ],
  }).compile();
  const app = module.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
  app.useGlobalFilters(new HttpExceptionFilter());
  app.enableVersioning({ type: VersioningType.URI });
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
  apps.push(app);
  return { app, ingress };
};

const post = async (
  app: NestFastifyApplication,
  payload: string | Uint8Array<ArrayBuffer>,
  { contentType = evidenceContentType, authorization }: { contentType?: string; authorization?: string } = {},
) =>
  app.inject({
    method: 'POST',
    url: '/v1/agent-observability/evidence',
    headers: { 'content-type': contentType, ...(authorization === undefined ? {} : { authorization }) },
    payload: typeof payload === 'string' ? payload : Buffer.from(payload),
  });

describe('EvidenceIngressController', () => {
  afterEach(async () => {
    await Promise.all(apps.splice(0).map(async (app) => app.close()));
  });

  it('hands the exact envelope bytes to ingress for the session principal', async () => {
    const { app, ingress } = await createApp();
    const body = JSON.stringify({ marker });

    const response = await post(app, body);

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual(receipt);
    expect(ingress.admit).toHaveBeenCalledWith('user-1', Uint8Array.from(Buffer.from(body)), undefined);
  });

  it('admits a cloud host for its owner, bound to its device and project', async () => {
    const { app, ingress } = await createApp(false, device(projectIdOf('one')));
    const body = JSON.stringify({ marker });

    const response = await post(app, body, { authorization: 'Bearer device-credential' });

    expect(response.statusCode).toBe(200);
    expect(ingress.admit).toHaveBeenCalledWith('owner-1', Uint8Array.from(Buffer.from(body)), {
      deviceId: 'device-1',
      projectId: projectIdOf('one'),
    });
  });

  it('refuses a paired laptop’s device credential: a local directory has no cloud project', async () => {
    const { app, ingress } = await createApp(false, device(undefined));

    const response = await post(app, JSON.stringify({ marker }), { authorization: 'Bearer device-credential' });

    expect(response.statusCode).toBe(401);
    expect(ingress.admit).not.toHaveBeenCalled();
  });

  it('refuses a signed-out caller before reading the envelope', async () => {
    const { app, ingress } = await createApp(false);

    const response = await post(app, JSON.stringify({ marker }));

    expect(response.statusCode).toBe(401);
    expect(ingress.admit).not.toHaveBeenCalled();
  });

  it('refuses the general JSON parser and an envelope over the contract limit without echoing either', async () => {
    const { app, ingress } = await createApp();

    const json = await post(app, JSON.stringify({ marker }), { contentType: 'application/json' });
    const oversized = await post(app, Uint8Array.from(Buffer.alloc(evidenceLimits.bytes + 1, marker)));

    expect(json.statusCode).toBe(415);
    expect(json.json()).toMatchObject({ code: 'EVIDENCE_MEDIA_TYPE' });
    expect(oversized.statusCode).toBe(413);
    expect(json.body + oversized.body).not.toContain(marker);
    expect(ingress.admit).not.toHaveBeenCalled();
  });
});
