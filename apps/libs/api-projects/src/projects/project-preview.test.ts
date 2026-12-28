import type { FastifyReply } from 'fastify';
import { Readable } from 'node:stream';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';
import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import type { ProjectAccessService } from '#collaboration/project-access.service.js';
import type { PublicationRateLimiterService } from '@taucad/api-redis';
import type { ObjectStorageService } from '@taucad/api-object-storage';
import { ProjectPreviewController } from '#projects/project-preview.controller.js';
import { objectStoragePreviewWriter } from '@taucad/api-git-core/project-preview-store';
import { inspectProjectPreview, ProjectPreviewService } from '#projects/project-preview.service.js';
import type { HttpAdapterHost } from '@nestjs/core';
import { projectPreviewSchema } from '#projects/project-preview.dto.js';
import type { DatabaseService } from '@taucad/api-database';
import type { OwnerLockTransaction } from '@taucad/api-database/owner-lock';
import { examplePrefixedId } from '@taucad/ids/testing';
import { idPrefix } from '@taucad/ids';
import { projectIdSchema } from '@taucad/project-core/project-id';
import { projectIdPipe } from '#id-pipes.js';
import { testUserId } from '@taucad/types/testing/user-id.fixture';

const projectIdOf = (seed: string) => projectIdSchema.parse(examplePrefixedId(idPrefix.project, seed));

// oxlint-disable-next-line @typescript-eslint/no-restricted-types -- Node Buffer fixture encodes WebP integer headers.
const image = (width = 1536, height = 1152): Buffer<ArrayBuffer> => {
  // VP8 keyframe header fixture: validates envelope limits without decoding image content on the server.
  const bytes = Buffer.alloc(30);
  bytes.write('RIFF');
  bytes.writeUInt32LE(22, 4);
  bytes.write('WEBP', 8);
  bytes.write('VP8 ', 12);
  bytes.writeUInt32LE(10, 16);
  bytes.set([0x9d, 0x01, 0x2a], 23);
  bytes.writeUInt16LE(width, 26);
  bytes.writeUInt16LE(height, 28);
  return bytes;
};

describe('authenticated project previews', () => {
  const access = mock<ProjectAccessService>();
  const storage = mock<ObjectStorageService>();
  const budget = mock<PublicationRateLimiterService>();
  const service = new ProjectPreviewService(storage, objectStoragePreviewWriter(storage));
  const transaction = mock<OwnerLockTransaction>();
  const database = mock<DatabaseService['database']>();
  const controller = new ProjectPreviewController(
    access,
    service,
    budget,
    Object.assign(mock<DatabaseService>(), { database }),
    mock<HttpAdapterHost>(),
  );
  const reply = mock<FastifyReply>();
  const projectId = projectIdOf('aaaaaaaaaaaaaaaaaaaaa');
  beforeEach(() => {
    vi.resetAllMocks();
    transaction.execute.mockImplementation(vi.fn().mockResolvedValue([]));
    transaction.select.mockImplementation(
      vi.fn().mockReturnValue({
        from: () => ({ where: () => ({ limit: async () => [] }) }),
      }),
    );
    database.transaction.mockImplementation(async (callback) => callback(transaction));
    access.authorize.mockResolvedValue({ projectId, ownerId: testUserId('owner'), role: 'write' });
    budget.consumeDailyBudget.mockResolvedValue({ allowed: true, count: 1 });
    storage.putBlob.mockResolvedValue({ lost: false, alreadyExisted: false, etag: 'etag' });
  });

  it('should write one bounded private image under the authorized owner, never caller-selected storage', async () => {
    const result = await controller.put(projectId, testUserId('collaborator'), { image: new Uint8Array(image()) });
    expect(access.authorize).toHaveBeenCalledWith(projectId, 'collaborator', 'write');
    const stored = storage.putBlob.mock.calls[0]?.[0];
    expect(stored).toMatchObject({
      namespace: 'tenants',
      key: `owner/repos/${projectId}/catalog-preview.webp`,
      tier: 'private',
      contentType: 'image/webp',
    });
    expect(result.version).toMatch(/^[a-f0-9]{64}$/u);
  });

  it('should refuse an upload whose admission was revoked while awaiting the rate limiter', async () => {
    access.authorize
      .mockResolvedValueOnce({ projectId, ownerId: testUserId('owner'), role: 'write' })
      .mockRejectedValueOnce(new NotFoundException());
    await expect(
      controller.put(projectId, testUserId('owner'), { image: new Uint8Array(image()) }),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(storage.putBlob).not.toHaveBeenCalled();
  });

  it('should atomically preserve an existing image during cached backfill', async () => {
    storage.putBlob.mockResolvedValue({ lost: true, alreadyExisted: true });
    await expect(
      controller.put(projectId, testUserId('owner'), { image: new Uint8Array(image()) }, '*'),
    ).rejects.toMatchObject({
      status: 412,
    });
    expect(storage.putBlob).toHaveBeenCalledWith(expect.objectContaining({ ifNoneMatch: '*' }));
  });

  it('should authorize every image read before probing private storage and distinguish absence', async () => {
    storage.headBlob.mockResolvedValue(undefined);
    await expect(controller.get(projectId, testUserId('reader'), reply)).resolves.toBeUndefined();
    expect(access.authorize).toHaveBeenCalledWith(projectId, 'reader', 'read');
    access.authorize.mockRejectedValue(new NotFoundException());
    storage.headBlob.mockClear();
    await expect(controller.get(projectId, testUserId('stranger'), reply)).rejects.toBeInstanceOf(NotFoundException);
    expect(storage.headBlob).not.toHaveBeenCalled();
  });

  it('should deny read-only writers and malformed project ids without spending budget or storing', async () => {
    access.authorize.mockRejectedValue(new ForbiddenException());
    await expect(
      controller.put(projectId, testUserId('reader'), { image: new Uint8Array(image()) }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(() => projectIdPipe.transform('../other')).toThrow(BadRequestException);
    expect(storage.putBlob).not.toHaveBeenCalled();
    expect(budget.consumeDailyBudget).not.toHaveBeenCalled();
  });

  it('should refuse oversized, animated, malformed and mismatched image envelopes', () => {
    expect(inspectProjectPreview(image())).toEqual({ width: 1536, height: 1152 });
    expect(() => inspectProjectPreview(image(1537))).toThrow();
    expect(() => inspectProjectPreview(image(1536, 1153))).toThrow();
    expect(() => inspectProjectPreview(new Uint8Array(1_048_577))).toThrow();
    const animated = image();
    animated.write('ANIM', 12);
    expect(() => inspectProjectPreview(animated)).toThrow();
    const truncated = image();
    truncated.writeUInt32LE(32, 16);
    expect(() => inspectProjectPreview(truncated)).toThrow();
    expect(projectPreviewSchema.safeParse({ image: 'x'.repeat(1_400_000) }).success).toBe(false);
  });

  it('should read the image itself, and the base64 an older app sends, as the same bytes', () => {
    const bytes = new Uint8Array(image());
    expect(projectPreviewSchema.parse({ image: bytes }).image).toEqual(bytes);
    expect(projectPreviewSchema.parse({ image: image().toString('base64') }).image).toEqual(bytes);
    expect(projectPreviewSchema.safeParse({ image: 'AB==' }).success).toBe(false);
  });

  it('should bound a streamed object even if its reported length is wrong', async () => {
    storage.headBlob.mockResolvedValue({ size: 30, contentType: 'image/webp', etag: 'one', cacheControl: '' });
    storage.getBlob.mockResolvedValue({
      body: Readable.from([Buffer.alloc(1_048_577)]),
      contentType: 'image/webp',
      etag: 'one',
    });
    await expect(controller.get(projectId, testUserId('reader'), reply)).rejects.toThrow('size limit');
  });

  it('should return the saved image without opening any repository or CAD data', async () => {
    storage.headBlob.mockResolvedValue({ size: 30, contentType: 'image/webp', etag: 'one', cacheControl: '' });
    storage.getBlob.mockResolvedValue({ body: Readable.from([image()]), contentType: 'image/webp', etag: 'one' });
    const result = await controller.get(projectId, testUserId('reader'), reply);
    expect(result?.getHeaders()).toMatchObject({ type: 'image/webp', length: 30 });
    expect(storage.getBlob).toHaveBeenCalledTimes(1);
  });
});
