/* oxlint-disable new-cap -- NestJS test harness decorators are factories */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ExecutionContext } from '@nestjs/common';
import { Module, VersioningType } from '@nestjs/common';
import { APP_FILTER, APP_PIPE } from '@nestjs/core';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { ZodValidationPipe } from 'nestjs-zod';
import { AuthGuard } from '@taucad/api-auth';
import { DatabaseService } from '@taucad/api-database';
import { ProjectAccessService } from '@taucad/api-projects/collaboration/project-access.service';
import { ProjectPreviewController } from '@taucad/api-projects/projects/project-preview.controller';
import { ProjectPreviewService } from '@taucad/api-projects/projects/project-preview.service';
import { PublicationRateLimiterService } from '@taucad/api-redis';
import { examplePrefixedId } from '@taucad/ids/testing';
import { idPrefix } from '@taucad/types/constants';
import { projectIdSchema } from '@taucad/project-core/project-id';
import { HttpExceptionFilter } from '#filters/http-exception.filter.js';

const projectId = projectIdSchema.parse(examplePrefixedId(idPrefix.project, 'preview'));
const put = vi.fn(async (_input: { bytes: Uint8Array<ArrayBuffer> }) => ({ version: 'v' }));

@Module({
  controllers: [ProjectPreviewController],
  providers: [
    { provide: ProjectAccessService, useValue: { authorize: async () => ({ ownerId: 'user-owner' }) } },
    { provide: ProjectPreviewService, useValue: { put } },
    { provide: PublicationRateLimiterService, useValue: { consumeDailyBudget: async () => ({ allowed: true }) } },
    {
      provide: DatabaseService,
      useValue: {
        database: {
          transaction: async (run: (transaction: unknown) => Promise<unknown>) =>
            run({
              execute: async () => [],
              select: () => ({ from: () => ({ where: () => ({ limit: async () => [] }) }) }),
            }),
        },
      },
    },
    { provide: APP_PIPE, useClass: ZodValidationPipe },
    { provide: APP_FILTER, useClass: HttpExceptionFilter },
  ],
})
class PreviewHttpTestModule {}

describe('PUT /v1/projects/:projectId/preview over HTTP', () => {
  let app: NestFastifyApplication;
  let url: string;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [PreviewHttpTestModule] })
      .overrideGuard(AuthGuard)
      .useValue({
        canActivate: (context: ExecutionContext) => {
          context.switchToHttp().getRequest<{ user?: unknown }>().user = { id: 'user-owner' };
          return true;
        },
      })
      .compile();
    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    app.enableVersioning({ type: VersioningType.URI });
    await app.listen(0, '127.0.0.1');
    url = `${await app.getUrl()}/v1/projects/${projectId}/preview`;
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    put.mockClear();
  });

  const picture = Uint8Array.from({ length: 1024 * 1024 }, (_, index) => index % 256);

  it.each([
    { sent: 'the image itself', contentType: 'image/webp', body: picture, stored: picture },
    {
      sent: 'the base64 an older app sends',
      contentType: 'application/json',
      body: JSON.stringify({ image: 'AQID' }),
      stored: Uint8Array.of(1, 2, 3),
    },
  ])('stores $sent byte for byte', async ({ contentType, body, stored }) => {
    const response = await fetch(url, { method: 'PUT', headers: { 'content-type': contentType }, body });

    expect(response.status).toBe(200);
    expect(Buffer.from(put.mock.calls[0]?.[0].bytes ?? []).equals(stored)).toBe(true);
  });

  it('refuses an image past the ceiling', async () => {
    const response = await fetch(url, {
      method: 'PUT',
      headers: { 'content-type': 'image/webp' },
      body: new Uint8Array(1024 * 1024 + 1),
    });

    expect(response.status).toBe(413);
    expect(put).not.toHaveBeenCalled();
  });
});
