/* oxlint-disable new-cap -- NestJS test harness `@Injectable()` / `@Module()` decorators */
/* eslint-disable @typescript-eslint/naming-convention -- decorators are not constructors */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CanActivate, ExecutionContext } from '@nestjs/common';
import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Module,
  UnauthorizedException,
  VersioningType,
} from '@nestjs/common';
import { APP_FILTER, APP_INTERCEPTOR, APP_PIPE, Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import cookie from '@fastify/cookie';
import { ZodSerializerInterceptor, ZodValidationPipe } from 'nestjs-zod';
import { idPrefix, publicationApiCode } from '@taucad/types/constants';
import { generateHttpRequestId } from '@taucad/api-core/http-request-id';
import { ProjectShareController, SharesController } from '@taucad/api-projects/publications/project-share.controller';
import { ShareCardCache } from '@taucad/api-projects/publications/share-card-cache';
import { PublicationsController } from '@taucad/api-projects/publications/publications.controller';
import { PublicationsService } from '@taucad/api-projects/publications/publications.service';
import { ViewerIdentityInterceptor } from '@taucad/api-projects/publications/viewer-identity.interceptor';
import { ViewerIdentityService } from '@taucad/api-projects/publications/viewer-identity.service';
import { AuthGuard, isOptionalAuth, isPublicAuth } from '@taucad/api-auth';
import { HttpExceptionFilter } from '#filters/http-exception.filter.js';
import { MetricsService } from '@taucad/api-observability/metrics';
import { ConfigService } from '@nestjs/config';
import { examplePrefixedId } from '@taucad/ids/testing';
import { projectIdSchema } from '@taucad/project-core/project-id';
import {
  projectShareAccessIdSchema,
  projectShareIdSchema,
  publicationIdSchema,
} from '@taucad/project-core/publication-id';

const projectIdOf = (seed: string) => projectIdSchema.parse(examplePrefixedId(idPrefix.project, seed));
const publicationIdOf = (seed: string) => publicationIdSchema.parse(examplePrefixedId(idPrefix.publication, seed));
const shareAccessIdOf = (seed: string) =>
  projectShareAccessIdSchema.parse(examplePrefixedId(idPrefix.projectShareAccess, seed));
const shareIdOf = (seed: string) => projectShareIdSchema.parse(examplePrefixedId(idPrefix.projectShare, seed));

@Injectable()
class PublicationsHttpTestAuthGuard implements CanActivate {
  public constructor(private readonly reflector: Reflector) {}

  public canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<{
      headers: Record<string, string | string[] | undefined>;
      user?: unknown;
    }>();
    const authorizationRaw = request.headers['authorization'] ?? request.headers['Authorization'];
    const authorization = Array.isArray(authorizationRaw) ? authorizationRaw[0] : authorizationRaw;

    request.user =
      authorization === 'Bearer owner-token' ? { id: 'user-owner', name: 'Owner', email: 'owner@test.com' } : null;

    const targets = [context.getHandler(), context.getClass()];
    if (
      this.reflector.getAllAndOverride<boolean>(isPublicAuth, targets) ||
      this.reflector.getAllAndOverride<boolean>(isOptionalAuth, targets)
    ) {
      return true;
    }

    return request.user !== null;
  }
}

@Module({
  controllers: [PublicationsController, ProjectShareController, SharesController],
  providers: [
    Reflector,
    {
      provide: PublicationsService,
      useValue: {
        publishFromRevision: vi.fn(),
        getShareForViewer: vi.fn(),
        getShareCard: vi.fn(),
        getProjectShareEnvelope: vi.fn(),
        updateProjectShare: vi.fn(),
        stopProjectShare: vi.fn(),
        inviteProjectShareAccess: vi.fn(),
        revokeProjectShareAccess: vi.fn(),
        recordView: vi.fn(),
        resolvePublicationFile: vi.fn(),
        openPublicationFile: vi.fn(),
      },
    },
    {
      provide: MetricsService,
      useValue: { publicationFileRequestsTotal: { add: vi.fn() }, shareCardRequestsTotal: { add: vi.fn() } },
    },
    {
      provide: ConfigService,
      useValue: {
        get: (key: string): string => {
          if (key === 'TAU_VIEW_COOKIE_SECRET') {
            return 'integration-test-cookie-secret-32-chars';
          }

          if (key === 'NODE_ENV') {
            return 'test';
          }

          return '';
        },
      },
    },
    ShareCardCache,
    ViewerIdentityService,
    ViewerIdentityInterceptor,
    { provide: APP_PIPE, useClass: ZodValidationPipe },
    { provide: APP_INTERCEPTOR, useClass: ZodSerializerInterceptor },
    { provide: APP_FILTER, useClass: HttpExceptionFilter },
  ],
})
class PublicationsHttpTestModule {}

describe('Publications HTTP integration', () => {
  let app: NestFastifyApplication;
  let baseUrl: string;
  let publicationService: {
    publishFromRevision: ReturnType<typeof vi.fn>;
    getShareForViewer: ReturnType<typeof vi.fn>;
    getShareCard: ReturnType<typeof vi.fn>;
    getProjectShareEnvelope: ReturnType<typeof vi.fn>;
    updateProjectShare: ReturnType<typeof vi.fn>;
    stopProjectShare: ReturnType<typeof vi.fn>;
    inviteProjectShareAccess: ReturnType<typeof vi.fn>;
    revokeProjectShareAccess: ReturnType<typeof vi.fn>;
    recordView: ReturnType<typeof vi.fn>;
    resolvePublicationFile: ReturnType<typeof vi.fn>;
    openPublicationFile: ReturnType<typeof vi.fn>;
  };

  beforeEach(() => {
    publicationService.publishFromRevision.mockClear();
    publicationService.getShareForViewer.mockClear();
    publicationService.getShareCard.mockReset();
    publicationService.getProjectShareEnvelope.mockClear();
    publicationService.updateProjectShare.mockClear();
    publicationService.stopProjectShare.mockClear();
    publicationService.inviteProjectShareAccess.mockClear();
    publicationService.revokeProjectShareAccess.mockClear();
    publicationService.recordView.mockClear();
    publicationService.resolvePublicationFile.mockReset();
    publicationService.openPublicationFile.mockReset();
  });

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [PublicationsHttpTestModule],
    })
      .overrideGuard(AuthGuard)
      .useClass(PublicationsHttpTestAuthGuard)
      .compile();

    app = moduleRef.createNestApplication<NestFastifyApplication>(
      new FastifyAdapter({
        genReqId: generateHttpRequestId,
      }),
    );

    app.enableVersioning({
      type: VersioningType.URI,
    });

    await app.register(cookie, {
      secret: 'integration-test-cookie-secret-32-chars',
      hook: 'onRequest',
    });

    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    await app.listen(0);

    const address = app.getHttpServer().address();
    const port = typeof address === 'string' ? 0 : address?.port;
    baseUrl = `http://127.0.0.1:${port}`;

    publicationService = moduleRef.get(PublicationsService);
  });

  afterAll(async () => {
    await app.close();
  });

  it('POST /v1/publications returns 201 and strips extra keys from serialized body', async () => {
    publicationService.publishFromRevision.mockResolvedValue({
      id: publicationIdOf('integration'),
      urls: {
        view: `https://app.example/s/tau~${shareIdOf('integration')}`,
        share: `https://app.example/s/tau~${shareIdOf('integration')}`,
        og: 'https://cdn.example/og.png',
        thumbnail: 'https://cdn.example/thumb.webp',
      },
      share: {
        id: shareIdOf('integration'),
        url: `https://app.example/s/tau~${shareIdOf('integration')}`,
        visibility: 'public',
      },
      version: { tag: 'v1' },
      extraLeak: 'must-not-serialize',
    });

    const response = await fetch(`${baseUrl}/v1/publications`, {
      method: 'POST',
      headers: { Authorization: 'Bearer owner-token', 'content-type': 'application/json' },
      body: JSON.stringify({
        projectId: projectIdOf('integration'),
        projectName: 'Integration',
        tag: 'v1',
        revisionId: 'a'.repeat(40),
        entryPath: 'main.ts',
        visibility: 'public',
        title: 'Hello',
        sharedEmails: ['friend@example.com'],
        notifyRecipients: true,
      }),
    });

    expect(response.status).toBe(201);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body['id']).toBe(publicationIdOf('integration'));
    expect(body['share']).toEqual({
      id: shareIdOf('integration'),
      url: `https://app.example/s/tau~${shareIdOf('integration')}`,
      visibility: 'public',
    });
    expect(body['version']).toEqual({ tag: 'v1' });
    expect(body['extraLeak']).toBeUndefined();
    /* The title and the old invite fields are stripped at the boundary. */
    expect(publicationService.publishFromRevision).toHaveBeenCalledWith({
      ownerId: 'user-owner',
      request: {
        projectId: projectIdOf('integration'),
        projectName: 'Integration',
        tag: 'v1',
        revisionId: 'a'.repeat(40),
        entryPath: 'main.ts',
        visibility: 'public',
      },
    });
  });

  /*
   * Red pin (a): a pointer into the graph is the only publish this route accepts.
   *
   * A publish that uploads its files is refused, and the service is never
   * reached (AC19). The form below reads two parts and no others: `request`,
   * the pointer, and `thumbnail`, the one file no revision holds.
   */
  it('POST /v1/publications refuses an upload of the files themselves and never reaches the service', async () => {
    const form = new FormData();
    form.append(
      'manifest',
      JSON.stringify({
        projectId: projectIdOf('integration'),
        projectName: 'Integration',
        entryPath: 'main.ts',
        visibility: 'public',
      }),
    );
    form.append('main.ts', new Blob(['export default () => {}']), 'main.ts');

    const response = await fetch(`${baseUrl}/v1/publications`, {
      method: 'POST',
      headers: { Authorization: 'Bearer owner-token' },
      body: form,
    });

    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(publicationService.publishFromRevision).not.toHaveBeenCalled();
  });

  describe('POST /v1/publications with a thumbnail', () => {
    const pointer = {
      projectId: projectIdOf('integration'),
      projectName: 'Integration',
      tag: 'v1',
      revisionId: 'a'.repeat(40),
      entryPath: 'main.ts',
    };
    const post = async (body: FormData | string, headers: Record<string, string> = {}): Promise<Response> =>
      fetch(`${baseUrl}/v1/publications`, {
        method: 'POST',
        headers: { Authorization: 'Bearer owner-token', ...headers },
        body,
      });
    const formOf = (request: string, thumbnail: Uint8Array<ArrayBuffer>): FormData => {
      const form = new FormData();
      form.append('request', request);
      form.append('thumbnail', new Blob([thumbnail], { type: 'image/webp' }), 'thumbnail.webp');
      return form;
    };

    beforeEach(() => {
      publicationService.publishFromRevision.mockResolvedValue({
        id: publicationIdOf('integration'),
        urls: {
          view: 'https://app.example/s',
          share: 'https://app.example/s',
          og: 'https://cdn.example/og.png',
          thumbnail: 'https://cdn.example/thumb.webp',
        },
        share: { id: shareIdOf('integration'), url: 'https://app.example/s', visibility: 'public' },
        version: { tag: 'v1' },
      });
    });

    it('hands the service the picture byte for byte, up to its ceiling', async () => {
      const picture = Uint8Array.from({ length: 1024 * 1024 }, (_, index) => index % 256);

      const response = await post(formOf(JSON.stringify(pointer), picture));

      expect(response.status).toBe(201);
      const [[input]] = publicationService.publishFromRevision.mock.calls as [
        [{ request: { thumbnail: Uint8Array<ArrayBuffer> } }],
      ];
      const { thumbnail, ...rest } = input.request;
      expect(rest).toEqual(pointer);
      expect(Buffer.from(thumbnail).equals(picture)).toBe(true);
    });

    /* An app from the days the picture was base64 in the JSON. */
    it('publishes a JSON request without the picture it names', async () => {
      const response = await post(JSON.stringify({ ...pointer, thumbnail: 'UklGRg==' }), {
        'content-type': 'application/json',
      });

      expect(response.status).toBe(201);
      expect(publicationService.publishFromRevision).toHaveBeenCalledWith({
        ownerId: 'user-owner',
        request: pointer,
      });
    });

    it.each([
      ['a request that is not JSON', async () => post(formOf('{', new Uint8Array(30))), 400],
      ['a request that is not an object', async () => post(formOf('null', new Uint8Array(30))), 400],
      ['a request that is not a pointer', async () => post(formOf('{}', new Uint8Array(30))), 400],
      ['a body that is not a form', async () => post('x', { 'content-type': 'multipart/form-data' }), 400],
      [
        'a form past the ceiling',
        async () => post(formOf(JSON.stringify(pointer), new Uint8Array(2 * 1024 * 1024))),
        413,
      ],
    ])('refuses %s', async (_case, send, status) => {
      const response = await send();

      expect(response.status).toBe(status);
      expect(publicationService.publishFromRevision).not.toHaveBeenCalled();
    });
  });

  /*
   * R1: a traversal `projectId` is refused at the boundary, so nothing composes
   * a storage key from it. The service-side guard lives in `repositoryLocator`,
   * which every lease this project ever gets is hydrated through (NI15).
   */
  it.each([['../../tmp/evil'], [`${projectIdOf('1')}/../../escape`], ['']])(
    'POST /v1/publications refuses projectId %j without reaching the service',
    async (projectId) => {
      const response = await fetch(`${baseUrl}/v1/publications`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer owner-token' },
        body: JSON.stringify({
          projectId,
          projectName: 'Integration',
          tag: 'v1',
          revisionId: 'a'.repeat(40),
          entryPath: 'main.ts',
          visibility: 'public',
        }),
      });

      expect(response.status).toBe(400);
      expect(publicationService.publishFromRevision).not.toHaveBeenCalled();
    },
  );

  it('POST /v1/publications returns VALIDATION_ERROR when the named version is missing', async () => {
    const response = await fetch(`${baseUrl}/v1/publications`, {
      method: 'POST',
      headers: { Authorization: 'Bearer owner-token', 'content-type': 'application/json' },
      body: JSON.stringify({
        projectId: projectIdOf('integration'),
        projectName: 'Integration',
        entryPath: 'main.ts',
        visibility: 'public',
      }),
    });

    expect(response.status).toBe(400);
    const body = (await response.json()) as { code: string; message: string[]; requestId?: string };
    expect(body.code).toBe('VALIDATION_ERROR');
    expect(Array.isArray(body.message)).toBe(true);
    expect(body.message.some((line) => line.includes('tag'))).toBe(true);
    expect(body.requestId).toBeDefined();
    expect(publicationService.publishFromRevision).not.toHaveBeenCalled();
  });

  it('POST /v1/publications returns VALIDATION_ERROR when the body is not JSON', async () => {
    const response = await fetch(`${baseUrl}/v1/publications`, {
      method: 'POST',
      headers: { Authorization: 'Bearer owner-token', 'content-type': 'application/json' },
      body: '{',
    });

    expect(response.status).toBe(400);
    expect(publicationService.publishFromRevision).not.toHaveBeenCalled();
  });

  it('GET /v1/shares/:shareId passes undefined viewer without Authorization', async () => {
    publicationService.getShareForViewer.mockResolvedValue({
      publication: {
        id: publicationIdOf('view'),
        projectId: projectIdOf('view'),
        tag: 'v1',
        revisionId: 'a'.repeat(40),
        ownerId: 'owner',
        parentPublicationId: null,
        visibility: 'public',
        manifestKey: 'm.json',
        ogImageKey: null,
        thumbnailKey: null,
        runtimePin: 'x',
        kernels: [],
        entryPath: 'main.ts',
        title: 'T',
        description: null,
        forkCount: 0,
        viewCount: 0,
        ownerSnapshot: { id: 'owner', name: 'Ada', image: 'https://cdn.example/ada.png' },
        createdAt: new Date().toISOString(),
        unpublishedAt: null,
      },
      viewerRole: 'public',
      urls: {
        view: `https://app.example/s/tau~${shareIdOf('view')}`,
        share: `https://app.example/s/tau~${shareIdOf('view')}`,
        og: 'https://cdn.example/og.png',
        thumbnail: 'https://cdn.example/thumb.webp',
        manifest: 'https://cdn.example/manifest.json',
      },
      manifest: {
        version: 1,
        projectId: projectIdOf('view'),
        entryPath: 'main.ts',
        files: { 'main.ts': `sha256:${'b'.repeat(64)}` },
        kernels: [],
        runtime: '@taucad/runtime@x',
        parameters: {},
        createdAt: new Date().toISOString(),
      },
      files: { 'main.ts': 'https://blobs.example/o' },
      extraLeak: 'strip-me',
    });

    const response = await fetch(`${baseUrl}/v1/shares/${shareIdOf('view')}`);
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      publication: {
        id: string;
        // oxlint-disable-next-line typescript-eslint/no-restricted-types -- DTO mirrors API wire shape which uses null
        ownerSnapshot?: { id: string; name: string; image: string | null } | null;
      } & Record<string, unknown>;
      urls: Record<string, unknown>;
      extraLeak?: string;
    };
    expect(body.publication.id).toBe(publicationIdOf('view'));
    expect(body.publication.ownerSnapshot).toEqual({
      id: 'owner',
      name: 'Ada',
      image: 'https://cdn.example/ada.png',
    });
    expect(body.extraLeak).toBeUndefined();
    // Raw storage layout must never reach the wire, even if the service leaks it.
    expect(body.publication['manifestKey']).toBeUndefined();
    expect(body.publication['ogImageKey']).toBeUndefined();
    expect(body.publication['thumbnailKey']).toBeUndefined();
    expect(body.urls['manifest']).toBeUndefined();

    expect(publicationService.getShareForViewer).toHaveBeenCalledWith({
      shareId: shareIdOf('view'),
      viewerUserId: undefined,
    });
  });

  it('GET /v1/shares/:shareId passes viewer id when Authorization is present', async () => {
    publicationService.getShareForViewer.mockResolvedValue({
      publication: {
        id: publicationIdOf('auth'),
        projectId: projectIdOf('view'),
        tag: 'v1',
        revisionId: 'a'.repeat(40),
        ownerId: 'owner',
        parentPublicationId: null,
        visibility: 'public',
        runtimePin: 'x',
        kernels: [],
        entryPath: 'main.ts',
        title: 'T',
        description: null,
        forkCount: 0,
        viewCount: 0,
        ownerSnapshot: null,
        createdAt: new Date().toISOString(),
        unpublishedAt: null,
      },
      viewerRole: 'owner',
      urls: {
        view: `https://app.example/s/tau~${shareIdOf('auth')}`,
        share: `https://app.example/s/tau~${shareIdOf('auth')}`,
        og: 'https://cdn.example/og.png',
        thumbnail: 'https://cdn.example/thumb.webp',
      },
      manifest: {
        version: 1,
        projectId: projectIdOf('view'),
        entryPath: 'main.ts',
        files: { 'main.ts': `sha256:${'c'.repeat(64)}` },
        kernels: [],
        runtime: '@taucad/runtime@x',
        parameters: {},
        createdAt: new Date().toISOString(),
      },
      files: { 'main.ts': 'https://blobs.example/o' },
    });

    const response = await fetch(`${baseUrl}/v1/shares/${shareIdOf('auth')}`, {
      headers: { Authorization: 'Bearer owner-token' },
    });
    expect(response.status).toBe(200);

    expect(publicationService.getShareForViewer).toHaveBeenCalledWith({
      shareId: shareIdOf('auth'),
      viewerUserId: 'user-owner',
    });
  });

  it('GET /v1/publications/:id is gone: a cloud link is read at /v1/shares/:shareId', async () => {
    const response = await fetch(`${baseUrl}/v1/publications/${publicationIdOf('view')}`);

    expect(response.status).toBe(404);
    expect(publicationService.getShareForViewer).not.toHaveBeenCalled();
  });

  it.each([
    ['GET', `/v1/publications/${publicationIdOf('auth')}/access`],
    ['POST', `/v1/publications/${publicationIdOf('auth')}/access`],
    ['DELETE', `/v1/publications/${publicationIdOf('auth')}/access/${shareAccessIdOf('1')}`],
    ['PATCH', `/v1/publications/${publicationIdOf('auth')}/visibility`],
  ])('%s %s no longer exists', async (method, path) => {
    const hasBody = method === 'POST' || method === 'PATCH';
    const response = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        Authorization: 'Bearer owner-token',
        ...(hasBody ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(hasBody ? { body: JSON.stringify({ visibility: 'public' }) } : {}),
    });

    expect(response.status).toBe(404);
  });

  it('GET /v1/projects/:projectId/share returns the owner cloud link envelope', async () => {
    publicationService.getProjectShareEnvelope.mockResolvedValue({
      project: { id: projectIdOf('share'), name: 'Tray', description: null },
      share: {
        id: shareIdOf('share'),
        url: `https://app.example/s/tau~${shareIdOf('share')}`,
        visibility: 'private',
        status: 'active',
        stoppedAt: null,
        publishedAt: '2026-01-02T00:00:00.000Z',
        currentVersion: {
          publicationId: publicationIdOf('share'),
          tag: 'v1',
          revisionId: 'a'.repeat(40),
          extraLeak: 'strip-me',
        },
        access: {
          grants: [
            {
              id: shareAccessIdOf('1'),
              recipientEmail: 'friend@example.com',
              status: 'active',
              createdAt: '2026-01-03T00:00:00.000Z',
              revokedAt: null,
              extraLeak: 'strip-me',
            },
          ],
        },
      },
      currentPublication: null,
      extraLeak: 'strip-me',
    });

    const response = await fetch(`${baseUrl}/v1/projects/${projectIdOf('share')}/share`, {
      headers: { Authorization: 'Bearer owner-token' },
    });

    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      share: {
        id: string;
        currentVersion: Record<string, unknown>;
        access: { grants: Array<{ id: string; extraLeak?: string }> };
      };
      currentPublication?: unknown;
      extraLeak?: string;
    };
    expect(body.share.id).toBe(shareIdOf('share'));
    expect(body.share.currentVersion).toEqual({
      publicationId: publicationIdOf('share'),
      tag: 'v1',
      revisionId: 'a'.repeat(40),
    });
    expect(body.share.access.grants).toHaveLength(1);
    expect(body.share.access.grants[0]?.extraLeak).toBeUndefined();
    /* No compatibility fields: the old envelope's keys are not on the wire. */
    expect(body.currentPublication).toBeUndefined();
    expect(body.extraLeak).toBeUndefined();
    expect(publicationService.getProjectShareEnvelope).toHaveBeenCalledWith({
      projectId: projectIdOf('share'),
      ownerId: 'user-owner',
    });
  });

  it('PATCH /v1/projects/:projectId/share validates and forwards who can open the link', async () => {
    publicationService.updateProjectShare.mockResolvedValue({
      id: shareIdOf('share'),
      url: `https://app.example/s/tau~${shareIdOf('share')}`,
      visibility: 'public',
      status: 'active',
      stoppedAt: null,
      publishedAt: '2026-01-02T00:00:00.000Z',
      currentVersion: null,
      access: { grants: [] },
    });

    const response = await fetch(`${baseUrl}/v1/projects/${projectIdOf('share')}/share`, {
      method: 'PATCH',
      headers: { Authorization: 'Bearer owner-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({ visibility: 'public' }),
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ id: shareIdOf('share'), visibility: 'public' });
    expect(publicationService.updateProjectShare).toHaveBeenCalledWith({
      projectId: projectIdOf('share'),
      ownerId: 'user-owner',
      visibility: 'public',
    });
  });

  it('PATCH /v1/projects/:projectId/share rejects invalid visibility literals', async () => {
    const response = await fetch(`${baseUrl}/v1/projects/${projectIdOf('share')}/share`, {
      method: 'PATCH',
      headers: { Authorization: 'Bearer owner-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({ visibility: 'secret' }),
    });

    expect(response.status).toBe(400);
    expect(publicationService.updateProjectShare).not.toHaveBeenCalled();
  });

  it('DELETE /v1/projects/:projectId/share stops sharing with 204', async () => {
    publicationService.stopProjectShare.mockResolvedValue(undefined);

    const response = await fetch(`${baseUrl}/v1/projects/${projectIdOf('share')}/share`, {
      method: 'DELETE',
      headers: { Authorization: 'Bearer owner-token' },
    });

    expect(response.status).toBe(204);
    expect(publicationService.stopProjectShare).toHaveBeenCalledWith({
      projectId: projectIdOf('share'),
      ownerId: 'user-owner',
    });
  });

  it('DELETE /v1/projects/:projectId/share needs a signed-in owner', async () => {
    const response = await fetch(`${baseUrl}/v1/projects/${projectIdOf('share')}/share`, { method: 'DELETE' });

    expect(response.status).toBe(403);
    expect(publicationService.stopProjectShare).not.toHaveBeenCalled();
  });

  it('POST /v1/projects/:projectId/share/access forwards a normalized address and answers the email outcome', async () => {
    publicationService.inviteProjectShareAccess.mockResolvedValue({
      id: shareAccessIdOf('2'),
      recipientEmail: 'team@example.com',
      status: 'active',
      createdAt: new Date().toISOString(),
      revokedAt: null,
      email: { status: 'skipped', reason: 'email_disabled' },
    });

    const response = await fetch(`${baseUrl}/v1/projects/${projectIdOf('share')}/share/access`, {
      method: 'POST',
      headers: { Authorization: 'Bearer owner-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: ' Team@Example.com ', notifyRecipient: true }),
    });

    expect(response.status).toBe(201);
    const body = (await response.json()) as { recipientEmail: string; email: unknown };
    expect(body.recipientEmail).toBe('team@example.com');
    expect(body.email).toEqual({ status: 'skipped', reason: 'email_disabled' });
    expect(publicationService.inviteProjectShareAccess).toHaveBeenCalledWith({
      projectId: projectIdOf('share'),
      ownerId: 'user-owner',
      recipientEmail: 'team@example.com',
      notifyRecipient: true,
    });
  });

  it('DELETE /v1/projects/:projectId/share/access/:accessId removes an invited address', async () => {
    publicationService.revokeProjectShareAccess.mockResolvedValue({
      id: shareAccessIdOf('2'),
      recipientEmail: 'team@example.com',
      status: 'revoked',
      createdAt: new Date().toISOString(),
      revokedAt: new Date().toISOString(),
    });

    const response = await fetch(
      `${baseUrl}/v1/projects/${projectIdOf('share')}/share/access/${shareAccessIdOf('2')}`,
      {
        method: 'DELETE',
        headers: { Authorization: 'Bearer owner-token' },
      },
    );

    expect(response.status).toBe(200);
    const body = (await response.json()) as { status: string };
    expect(body.status).toBe('revoked');
    expect(publicationService.revokeProjectShareAccess).toHaveBeenCalledWith({
      projectId: projectIdOf('share'),
      ownerId: 'user-owner',
      accessId: shareAccessIdOf('2'),
    });
  });

  it('PATCH /v1/publications/:id/views records an anonymous view without issuing a cookie', async () => {
    publicationService.recordView.mockResolvedValue(undefined);

    const response = await fetch(`${baseUrl}/v1/publications/${publicationIdOf('view')}/views`, {
      method: 'PATCH',
    });

    expect(response.status).toBe(204);
    expect(response.headers.get('set-cookie')).toBeNull();
    expect(publicationService.recordView).toHaveBeenCalledTimes(1);

    const recordViewCall = publicationService.recordView.mock.calls[0]?.[0] as {
      publicationId: string;
      identity: { viewerHash: string; sessionUserId?: string };
    };
    expect(recordViewCall.publicationId).toBe(publicationIdOf('view'));
    expect(typeof recordViewCall.identity.viewerHash).toBe('string');
    expect(recordViewCall.identity.viewerHash.length).toBeGreaterThan(0);
    expect(recordViewCall.identity.sessionUserId).toBeUndefined();
  });

  it('PATCH /v1/publications/:id/views does not issue cookie for authenticated session', async () => {
    publicationService.recordView.mockResolvedValue(undefined);

    const response = await fetch(`${baseUrl}/v1/publications/${publicationIdOf('view')}/views`, {
      method: 'PATCH',
      headers: { Authorization: 'Bearer owner-token' },
    });

    expect(response.status).toBe(204);
    expect(response.headers.get('set-cookie')).toBeNull();

    const recordViewCall = publicationService.recordView.mock.calls[0]?.[0] as {
      identity: { viewerHash: string; sessionUserId?: string };
    };
    expect(recordViewCall.identity.sessionUserId).toBe('user-owner');
  });

  it('GET /v1/publications/:id/files streams bytes with strong ETag and private revalidation Cache-Control', async () => {
    const sha = 'd'.repeat(64);
    publicationService.resolvePublicationFile.mockResolvedValue({ sha256Hex: sha, etag: `"${sha}"` });
    publicationService.openPublicationFile.mockImplementation(async () => {
      const { Readable } = await import('node:stream');
      return { body: Readable.from([new TextEncoder().encode('blob-bytes')]), contentLength: 10 };
    });

    const response = await fetch(
      `${baseUrl}/v1/publications/${publicationIdOf('files')}/files?path=${encodeURIComponent('src/main.ts')}`,
      {
        headers: { Authorization: 'Bearer owner-token' },
      },
    );

    expect(response.status).toBe(200);
    expect(response.headers.get('etag')).toBe(`"${sha}"`);
    expect(response.headers.get('cache-control')).toBe('private, no-cache');
    expect(response.headers.get('content-type')).toBe('application/octet-stream');
    await expect(response.text()).resolves.toBe('blob-bytes');

    expect(publicationService.resolvePublicationFile).toHaveBeenCalledWith({
      publicationId: publicationIdOf('files'),
      viewerUserId: 'user-owner',
      path: 'src/main.ts',
    });
  });

  it('GET /v1/publications/:id/files returns 304 without a body when If-None-Match matches', async () => {
    const sha = 'e'.repeat(64);
    publicationService.resolvePublicationFile.mockResolvedValue({ sha256Hex: sha, etag: `"${sha}"` });

    const response = await fetch(`${baseUrl}/v1/publications/${publicationIdOf('files')}/files?path=main.ts`, {
      headers: { Authorization: 'Bearer owner-token', 'If-None-Match': `"${sha}"` },
    });

    expect(response.status).toBe(304);
    expect(response.headers.get('etag')).toBe(`"${sha}"`);
    await expect(response.text()).resolves.toBe('');
    expect(publicationService.openPublicationFile).not.toHaveBeenCalled();
  });

  it('GET /v1/publications/:id/files surfaces UNAUTHORIZED 401 for anonymous private access', async () => {
    publicationService.resolvePublicationFile.mockRejectedValue(
      new UnauthorizedException({ code: publicationApiCode.UNAUTHORIZED, message: 'Authentication required' }),
    );

    const response = await fetch(`${baseUrl}/v1/publications/${publicationIdOf('files')}/files?path=main.ts`);

    expect(response.status).toBe(401);
    const body = (await response.json()) as { code: string };
    expect(body.code).toBe(publicationApiCode.UNAUTHORIZED);
  });

  it('GET /v1/publications/:id/files surfaces FORBIDDEN 403 for revoked grantees', async () => {
    publicationService.resolvePublicationFile.mockRejectedValue(
      new ForbiddenException({ code: publicationApiCode.FORBIDDEN, message: 'This link is for invited people only' }),
    );

    const response = await fetch(`${baseUrl}/v1/publications/${publicationIdOf('files')}/files?path=main.ts`, {
      headers: { Authorization: 'Bearer owner-token' },
    });

    expect(response.status).toBe(403);
    const body = (await response.json()) as { code: string };
    expect(body.code).toBe(publicationApiCode.FORBIDDEN);
  });

  it('GET /v1/publications/:id/files surfaces INVALID_PATH 400 when the path query is missing', async () => {
    publicationService.resolvePublicationFile.mockRejectedValue(
      new BadRequestException({ code: publicationApiCode.INVALID_PATH, message: 'Missing path query' }),
    );

    const response = await fetch(`${baseUrl}/v1/publications/${publicationIdOf('files')}/files`, {
      headers: { Authorization: 'Bearer owner-token' },
    });

    expect(response.status).toBe(400);
    const body = (await response.json()) as { code: string };
    expect(body.code).toBe(publicationApiCode.INVALID_PATH);
  });

  it('PATCH /v1/publications/:id/views surfaces RATE_LIMITED 429 when service throws', async () => {
    const { HttpException, HttpStatus } = await import('@nestjs/common');
    publicationService.recordView.mockRejectedValue(
      new HttpException(
        { code: publicationApiCode.RATE_LIMITED, message: 'rate limited' },
        HttpStatus.TOO_MANY_REQUESTS,
      ),
    );

    const response = await fetch(`${baseUrl}/v1/publications/${publicationIdOf('view')}/views`, {
      method: 'PATCH',
    });

    expect(response.status).toBe(429);
    const body = (await response.json()) as { code: string };
    expect(body.code).toBe(publicationApiCode.RATE_LIMITED);
  });

  describe('GET /v1/shares/:shareId/card/:fileName', () => {
    const cardUrl = (fileName = 'bench-vise.jpg'): string =>
      `${baseUrl}/v1/shares/${shareIdOf('card')}/card/${fileName}?v=1`;

    it('answers a JPEG that every use revalidates, named after the project', async () => {
      const render = vi.fn(async () => new Uint8Array([0xff, 0xd8, 0xff]));
      publicationService.getShareCard.mockResolvedValue({ key: '1-served', fileName: 'bench-vise.jpg', render });

      const response = await fetch(cardUrl(), { headers: { Authorization: 'Bearer owner-token' } });

      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toBe('image/jpeg');
      expect(response.headers.get('content-length')).toBe('3');
      expect(response.headers.get('cache-control')).toBe('public, no-cache');
      expect(response.headers.get('content-disposition')).toBe('inline; filename="bench-vise.jpg"');
      expect(new Uint8Array(await response.arrayBuffer())).toEqual(new Uint8Array([0xff, 0xd8, 0xff]));
      /* The session never reaches the service, so an owner's cookie opens nothing more. */
      expect(publicationService.getShareCard).toHaveBeenCalledWith({ shareId: shareIdOf('card') });

      const etag = response.headers.get('etag') ?? '';
      const revalidated = await fetch(cardUrl(), { headers: { 'If-None-Match': etag } });
      expect(revalidated.status).toBe(304);
      expect(render).toHaveBeenCalledOnce();
    });

    it('authorizes a held card again, so it stops with the link', async () => {
      const render = async (): Promise<Uint8Array<ArrayBuffer>> => new Uint8Array([0xff]);
      publicationService.getShareCard.mockResolvedValueOnce({ key: '1-held', fileName: 'a.jpg', render });
      await fetch(cardUrl());
      publicationService.getShareCard.mockRejectedValue(
        new UnauthorizedException({ code: publicationApiCode.UNAUTHORIZED, message: 'Authentication required' }),
      );

      const response = await fetch(cardUrl(), { headers: { 'If-None-Match': '"1-held"' } });

      expect(response.status).toBe(401);
      expect(response.headers.get('cache-control') ?? '').not.toContain('public');
    });

    it('answers 404 for a name that is not a card’s', async () => {
      const response = await fetch(cardUrl('card.png'));

      expect(response.status).toBe(404);
      expect(publicationService.getShareCard).not.toHaveBeenCalled();
    });
  });
});
