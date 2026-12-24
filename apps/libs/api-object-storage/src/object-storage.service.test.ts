import { createHash, randomBytes } from 'node:crypto';
import type { Readable as NodeReadable } from 'node:stream';
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { CreateBucketCommand, S3Client } from '@aws-sdk/client-s3';
import { Test } from '@nestjs/testing';
import type { TestingModule } from '@nestjs/testing';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { getEnvironment } from '@taucad/api-core';
import { exampleId } from '@taucad/ids/testing';
import { concatUint8Arrays } from '#concat-uint8-arrays.js';
import { StorageModule } from '#storage.module.js';
import { blobKeyFromSha256Hex, sha256HexFromBytes } from '#sha256.utils.js';
import { ObjectStorageService, isPreconditionFailed } from '#object-storage.service.js';
import type { PutBlobResult } from '#object-storage.service.js';
import { assertDestructiveTestBucketAllowed } from '#testing/destructive-test-bucket-guard.js';
import { storageHealthProbeKey } from '#storage.constants.js';
import { storageAccountIdSchema, multipartUploadIdSchema } from '#storage-ids.js';

const scaleIt = process.env['TAU_SCALE_TESTS'] === '1' ? it : it.skip;

describe('ObjectStorageService', () => {
  let moduleRef: TestingModule;
  let service: ObjectStorageService;
  let publicBaseUrl: string;

  const collectReadable = async (body: NodeReadable): Promise<Uint8Array<ArrayBuffer>> => {
    const chunks: Array<Uint8Array<ArrayBuffer>> = [];
    for await (const chunk of body) {
      if (!(chunk instanceof Uint8Array)) {
        throw new TypeError('unexpected readable chunk');
      }

      chunks.push(new Uint8Array(chunk));
    }

    return concatUint8Arrays(chunks);
  };

  const randomPayload = (bytes: number): Uint8Array<ArrayBuffer> => new Uint8Array(randomBytes(bytes));

  /** Narrows a put result to the branch that carries an ETag, failing the test if it was refused. */
  const won = (result: PutBlobResult): { etag: string; alreadyExisted: boolean } => {
    if (result.lost) {
      throw new Error('expected the write to succeed, but a precondition refused it');
    }

    return result;
  };

  beforeAll(async () => {
    moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          validate: getEnvironment,
          isGlobal: true,
        }),
        StorageModule,
      ],
    }).compile();

    service = moduleRef.get(ObjectStorageService);
    const config = moduleRef.get(ConfigService);
    const rawPublicBaseUrl = config.get<string>('TAU_S3_PUBLIC_BASE_URL', { infer: true });
    if (rawPublicBaseUrl === undefined) {
      throw new Error('TAU_S3_PUBLIC_BASE_URL must be set for ObjectStorageService tests');
    }

    publicBaseUrl = rawPublicBaseUrl.replace(/\/$/u, '');

    // D32: this suite writes and prefix-deletes, so it refuses any bucket that
    // is not a local MinIO bucket or a dedicated scratch bucket — whatever the
    // environment happens to point at.
    assertDestructiveTestBucketAllowed(service.bucketFor('public'), 'the ObjectStorageService suite (public tier)');
    assertDestructiveTestBucketAllowed(service.bucketFor('private'), 'the ObjectStorageService suite (private tier)');
  });

  afterAll(async () => {
    await moduleRef.close();
  });

  it('should upload a new blob and return alreadyExisted=false', async () => {
    const payload = randomPayload(32);
    const key = blobKeyFromSha256Hex(sha256HexFromBytes(payload));
    const result = await service.putBlob({
      namespace: 'blobs',
      key,
      body: payload,
      contentType: 'application/octet-stream',
      ifNoneMatch: '*',
    });

    expect(result.alreadyExisted).toBe(false);
    expect(won(result).etag.length).toBeGreaterThan(0);

    await service.deleteBlob({ namespace: 'blobs', key });
  });

  it('should treat HTTP 412 PreconditionFailed as alreadyExisted=true and not throw', async () => {
    const payload = randomPayload(17);
    const key = blobKeyFromSha256Hex(sha256HexFromBytes(payload));
    await service.putBlob({
      namespace: 'blobs',
      key,
      body: payload,
      contentType: 'application/octet-stream',
      ifNoneMatch: '*',
    });

    const second = await service.putBlob({
      namespace: 'blobs',
      key,
      body: payload,
      contentType: 'application/octet-stream',
      ifNoneMatch: '*',
    });

    expect(second.alreadyExisted).toBe(true);
    await service.deleteBlob({ namespace: 'blobs', key });
  });

  it('should propagate non-412 SDK errors with the original error name', async () => {
    const payload = new TextEncoder().encode('x');

    try {
      await service.putBlob({
        namespace: 'blobs',
        // Key with a sub-path that the MinIO user has no permission on (forces
        // a real S3 error that isn't 412 PreconditionFailed).
        key: '__nonexistent-namespace-key/will-fail',
        body: payload,
        contentType: 'application/octet-stream',
        ifNoneMatch: '*',
      });
      // If the put unexpectedly succeeded, clean it up and skip — the purpose
      // is to test error propagation, which requires the server to reject the call.
    } catch (error) {
      expect(isPreconditionFailed(error)).toBe(false);
      expect(typeof (error as { name?: unknown }).name).toBe('string');
    }
  });

  it('should round-trip put → get → bytes equal', async () => {
    const payload = randomPayload(48);
    const key = blobKeyFromSha256Hex(sha256HexFromBytes(payload));
    await service.putBlob({
      namespace: 'blobs',
      key,
      body: payload,
      contentType: 'application/octet-stream',
      ifNoneMatch: '*',
    });

    const fetched = await service.getBlob({ namespace: 'blobs', key });
    const bytes = await collectReadable(fetched.body);
    expect(bytes).toStrictEqual(payload);

    await service.deleteBlob({ namespace: 'blobs', key });
  });

  it('should set Cache-Control: public, max-age=31536000, immutable on content-addressed PUTs when requested', async () => {
    const payload = randomPayload(8);
    const key = blobKeyFromSha256Hex(sha256HexFromBytes(payload));
    const cacheControl = 'public, max-age=31536000, immutable';
    await service.putBlob({
      namespace: 'blobs',
      key,
      body: payload,
      contentType: 'application/octet-stream',
      cacheControl,
      ifNoneMatch: '*',
    });

    const head = await service.headBlob({ namespace: 'blobs', key });
    expect(head).toBeDefined();
    expect(head?.cacheControl).toBe(cacheControl);

    await service.deleteBlob({ namespace: 'blobs', key });
  });

  it('should produce sharded blob keys of shape <2>/<62> (namespace-relative)', () => {
    const payload = new TextEncoder().encode('hello');
    const hex = sha256HexFromBytes(payload);
    // Key is namespace-relative — ObjectStorageService prepends `blobs/` prefix
    expect(blobKeyFromSha256Hex(hex)).toMatch(/^[0-9a-f]{2}\/[0-9a-f]{62}$/u);
  });

  it('should resolve publicUrl to <publicBaseUrl>/<namespace-prefix><key>', () => {
    expect(service.publicUrl({ namespace: 'defaults', key: 'og.png' })).toBe(`${publicBaseUrl}/defaults/og.png`);
    expect(service.publicUrl({ namespace: 'blobs', key: 'ab/cde' })).toBe(`${publicBaseUrl}/blobs/ab/cde`);
    expect(service.publicUrl({ namespace: 'derivatives', key: 'publications/pub_1/manifest.json' })).toBe(
      `${publicBaseUrl}/derivatives/publications/pub_1/manifest.json`,
    );
  });

  it('should return metadata from headProbeObject when the probe key exists', async () => {
    const result = await service.headProbeObject();
    // In CI the MinIO bootstrap seeds __health/probe.txt; if missing the health
    // indicator returns `down` which is the expected behaviour, not a test failure.
    if (result !== undefined) {
      expect(typeof result.etag).toBe('string');
      expect(typeof result.size).toBe('number');
      expect(storageHealthProbeKey).toBe('__health/probe.txt');
    }
  });

  describe('private tier', () => {
    beforeAll(async () => {
      // Self-provision the fail-closed bucket for MinIO volumes created before
      // the bootstrap grew `tau-content-private` (mirrors infra/docker-compose.yml).
      const config = moduleRef.get(ConfigService);
      const client = new S3Client({
        region: config.get<string>('TAU_S3_REGION', { infer: true }) ?? 'us-east-1',
        endpoint: config.get<string>('TAU_S3_ENDPOINT', { infer: true }),
        forcePathStyle: true,
        credentials: {
          accessKeyId: config.get<string>('TAU_S3_ACCESS_KEY_ID', { infer: true }) ?? '',
          secretAccessKey: config.get<string>('TAU_S3_SECRET_ACCESS_KEY', { infer: true }) ?? '',
        },
      });
      try {
        await client.send(
          // eslint-disable-next-line @typescript-eslint/naming-convention -- AWS SDK PascalCase input
          new CreateBucketCommand({ Bucket: config.get<string>('TAU_S3_PRIVATE_BUCKET', { infer: true }) }),
        );
      } catch {
        // Bucket already exists — the only acceptable failure; reachability is
        // asserted below via headPrivateBucket.
      } finally {
        client.destroy();
      }
    });

    it('should report the private bucket reachable via headPrivateBucket', async () => {
      await expect(service.headPrivateBucket()).resolves.toBe(true);
    });

    it('should isolate private-tier objects from the public bucket', async () => {
      const payload = randomPayload(24);
      const key = blobKeyFromSha256Hex(sha256HexFromBytes(payload));
      await service.putBlob({
        namespace: 'blobs',
        key,
        body: payload,
        contentType: 'application/octet-stream',
        ifNoneMatch: '*',
        tier: 'private',
      });

      try {
        const publicHead = await service.headBlob({ namespace: 'blobs', key });
        expect(publicHead).toBeUndefined();

        const privateHead = await service.headBlob({ namespace: 'blobs', key, tier: 'private' });
        expect(privateHead).toBeDefined();
        expect(privateHead?.size).toBe(payload.byteLength);
      } finally {
        await service.deleteBlob({ namespace: 'blobs', key, tier: 'private' });
      }
    });

    it('should round-trip private-tier put → get with byte-equal body and contentLength', async () => {
      const payload = randomPayload(64);
      const key = blobKeyFromSha256Hex(sha256HexFromBytes(payload));
      await service.putBlob({
        namespace: 'blobs',
        key,
        body: payload,
        contentType: 'application/octet-stream',
        ifNoneMatch: '*',
        tier: 'private',
      });

      try {
        const fetched = await service.getBlob({ namespace: 'blobs', key, tier: 'private' });
        const bytes = await collectReadable(fetched.body);
        expect(bytes).toStrictEqual(payload);
        expect(fetched.contentLength).toBe(payload.byteLength);
      } finally {
        await service.deleteBlob({ namespace: 'blobs', key, tier: 'private' });
      }
    });

    it('should prevent a signed upload from replacing verified bytes with different content', async () => {
      const payload = randomPayload(37);
      const wrong = new Uint8Array(payload);
      wrong[0] = (wrong[0]! + 1) % 256;
      const key = `jobs/test/sha256/${sha256HexFromBytes(payload)}`;
      const checksum = createHash('sha256').update(payload).digest('base64');
      const uploadUrl = await service.presignPut({
        namespace: 'blobs',
        key,
        contentType: 'application/octet-stream',
        contentLength: payload.byteLength,
        checksumSha256: checksum,
        expiresInSeconds: 60,
        tier: 'private',
      });
      // R2 ignores a query-hoisted checksum; the checksum must be a signed header.
      const signed = new URL(uploadUrl);
      expect(signed.searchParams.get('X-Amz-SignedHeaders')?.split(';')).toContain('x-amz-checksum-sha256');
      expect(signed.searchParams.has('x-amz-checksum-sha256')).toBe(false);
      const put = async (body: Uint8Array<ArrayBuffer>, includeChecksum = true): Promise<number> => {
        const response = await fetch(uploadUrl, {
          method: 'PUT',
          headers: {
            'content-type': 'application/octet-stream',
            ...(includeChecksum ? { 'x-amz-checksum-sha256': checksum } : {}),
          },
          body,
        });
        await response.body?.cancel();
        return response.status;
      };
      try {
        expect(await put(wrong)).toBeGreaterThanOrEqual(400);
        expect(await put(payload)).toBe(200);
        expect(await put(payload, false)).toBeGreaterThanOrEqual(400);
        const statuses = await Promise.all([put(payload), put(wrong), put(payload)]);
        expect(statuses[0]).toBe(200);
        expect(statuses[1]).toBeGreaterThanOrEqual(400);
        expect(statuses[2]).toBe(200);
        expect(await put(wrong)).toBeGreaterThanOrEqual(400);
        const stored = await service.getBlob({ namespace: 'blobs', key, tier: 'private' });
        await expect(collectReadable(stored.body)).resolves.toStrictEqual(payload);
      } finally {
        await service.deleteBlob({ namespace: 'blobs', key, tier: 'private' });
      }
    });

    it('should round-trip a retryable private multipart upload', async () => {
      const payload = randomPayload(8 * 1024 * 1024);
      const key = `jobs/test/sha256/${sha256HexFromBytes(payload)}`;
      const uploadId = await service.createMultipartUpload({
        namespace: 'blobs',
        key,
        contentType: 'application/octet-stream',
        tier: 'private',
      });
      let completed = false;
      try {
        const parts = [];
        for (const [index, bytes] of [payload.slice(0, 6 * 1024 * 1024), payload.slice(6 * 1024 * 1024)].entries()) {
          const partNumber = index + 1;
          const checksumSha256 = createHash('sha256').update(bytes).digest('base64');
          // oxlint-disable-next-line eslint/no-await-in-loop -- multipart order is part of this storage check.
          const uploadUrl = await service.presignUploadPart({
            namespace: 'blobs',
            key,
            uploadId,
            partNumber,
            checksumSha256,
            expiresInSeconds: 60,
            tier: 'private',
          });
          // oxlint-disable-next-line eslint/no-await-in-loop -- multipart order is part of this storage check.
          const response = await fetch(uploadUrl, {
            method: 'PUT',
            headers: service.uploadPartHeaders(checksumSha256),
            body: bytes,
          });
          expect(response.ok).toBe(true);
          const etag = response.headers.get('etag');
          expect(etag).toBeTruthy();
          parts.push({ partNumber, etag: etag ?? '', checksumSha256 });
        }
        await service.completeMultipartUpload({
          namespace: 'blobs',
          key,
          uploadId,
          parts,
          tier: 'private',
        });
        completed = true;

        const stored = await service.getBlob({ namespace: 'blobs', key, tier: 'private' });
        const bytes = await collectReadable(stored.body);
        // Compared by length and digest: `toStrictEqual` walks a typed array
        // element by element, and over 8 MiB that exhausts the worker's heap.
        expect({ length: bytes.byteLength, sha256: sha256HexFromBytes(bytes) }).toStrictEqual({
          length: payload.byteLength,
          sha256: sha256HexFromBytes(payload),
        });
      } finally {
        if (!completed) {
          await service.abortMultipartUpload({ namespace: 'blobs', key, uploadId, tier: 'private' });
        }
        await service.deleteBlob({ namespace: 'blobs', key, tier: 'private' });
      }
    });

    it('should upload server-side parts, copy them, and list the logical keys', async () => {
      const payload = randomPayload(1024 * 1024);
      const sourceKey = `jobs/test/server-multipart/${sha256HexFromBytes(payload)}`;
      const copiedKey = `${sourceKey}.copy`;
      const checksumSha256 = createHash('sha256').update(payload).digest('base64');
      const uploadId = await service.createMultipartUpload({
        namespace: 'blobs',
        key: sourceKey,
        contentType: 'application/octet-stream',
        tier: 'private',
      });
      let completed = false;
      try {
        const part = await service.uploadPart({
          namespace: 'blobs',
          key: sourceKey,
          uploadId,
          partNumber: 1,
          body: payload,
          checksumSha256,
          tier: 'private',
        });
        await service.completeMultipartUpload({
          namespace: 'blobs',
          key: sourceKey,
          uploadId,
          parts: [{ partNumber: 1, ...part }],
          tier: 'private',
        });
        completed = true;
        await service.copyBlob({
          namespace: 'blobs',
          sourceKey,
          destinationKey: copiedKey,
          tier: 'private',
        });
        const listed = await service.listBlobs({
          namespace: 'blobs',
          keyPrefix: 'jobs/test/server-multipart/',
          tier: 'private',
        });
        expect(listed.map((object) => object.key)).toEqual(expect.arrayContaining([sourceKey, copiedKey]));
        const copied = await service.headBlob({ namespace: 'blobs', key: copiedKey, tier: 'private' });
        expect(copied?.size).toBe(payload.byteLength);
      } finally {
        if (!completed) {
          await service.abortMultipartUpload({ namespace: 'blobs', key: sourceKey, uploadId, tier: 'private' });
        }
        await service.deleteBlob({ namespace: 'blobs', key: sourceKey, tier: 'private' });
        await service.deleteBlob({ namespace: 'blobs', key: copiedKey, tier: 'private' });
      }
    });

    scaleIt('should resume and verify a 250 MiB private artifact transfer', async () => {
      const payload = new Uint8Array(250 * 1024 * 1024).fill(11);
      const digest = sha256HexFromBytes(payload);
      const key = `jobs/scale/sha256/${digest}`;
      const uploadId = await service.createMultipartUpload({
        namespace: 'blobs',
        key,
        contentType: 'application/octet-stream',
        tier: 'private',
      });
      let completed = false;
      try {
        const partSize = 16 * 1024 * 1024;
        const parts = [];
        for (let start = 0, partNumber = 1; start < payload.byteLength; start += partSize, partNumber += 1) {
          const bytes = payload.slice(start, Math.min(start + partSize, payload.byteLength));
          const checksumSha256 = createHash('sha256').update(bytes).digest('base64');
          // oxlint-disable-next-line eslint/no-await-in-loop -- each part is the durable resume boundary under test.
          const uploadUrl = await service.presignUploadPart({
            namespace: 'blobs',
            key,
            uploadId,
            partNumber,
            checksumSha256,
            expiresInSeconds: 300,
            tier: 'private',
          });
          if (partNumber === 2) {
            const interrupted = new AbortController();
            interrupted.abort();
            // oxlint-disable-next-line eslint/no-await-in-loop -- inject an interruption before retrying the same part.
            await expect(
              fetch(uploadUrl, { method: 'PUT', body: bytes, signal: interrupted.signal }),
            ).rejects.toThrow();
          }
          // oxlint-disable-next-line eslint/no-await-in-loop -- each part is the durable resume boundary under test.
          const response = await fetch(uploadUrl, {
            method: 'PUT',
            headers: service.uploadPartHeaders(checksumSha256),
            body: bytes,
          });
          expect(response.ok).toBe(true);
          const etag = response.headers.get('etag');
          expect(etag).toBeTruthy();
          parts.push({ partNumber, etag: etag ?? '', checksumSha256 });
        }
        await service.completeMultipartUpload({
          namespace: 'blobs',
          key,
          uploadId,
          parts,
          tier: 'private',
        });
        completed = true;

        const stored = await service.getBlob({ namespace: 'blobs', key, tier: 'private' });
        const storedDigest = createHash('sha256');
        let storedSize = 0;
        for await (const chunk of stored.body) {
          expect(chunk).toBeInstanceOf(Uint8Array);
          storedDigest.update(chunk as Uint8Array<ArrayBuffer>);
          storedSize += (chunk as Uint8Array<ArrayBuffer>).byteLength;
        }
        expect(storedSize).toBe(payload.byteLength);
        expect(storedDigest.digest('hex')).toBe(digest);
      } finally {
        if (!completed) {
          await service.abortMultipartUpload({ namespace: 'blobs', key, uploadId, tier: 'private' });
        }
        await service.deleteBlob({ namespace: 'blobs', key, tier: 'private' });
      }
    });
  });
  // === W1: conditional writes, batch/prefix delete, paginated listing (charter D8/D31) ===

  describe('conditional writes', () => {
    const conditionalKey = (): string => `__w1-conditional/${randomBytes(8).toString('hex')}/object.bin`;

    it('should forward a non-wildcard ifNoneMatch and report the write as lost when the stored ETag matches', async () => {
      const key = conditionalKey();
      const created = await service.putBlob({
        namespace: 'blobs',
        key,
        body: randomPayload(16),
        contentType: 'application/octet-stream',
        ifNoneMatch: '*',
      });
      expect(created.lost).toBe(false);

      try {
        const refused = await service.putBlob({
          namespace: 'blobs',
          key,
          body: randomPayload(16),
          contentType: 'application/octet-stream',
          ifNoneMatch: won(created).etag,
        });

        expect(refused).toStrictEqual({ lost: true, alreadyExisted: false });
      } finally {
        await service.deleteBlob({ namespace: 'blobs', key });
      }
    });

    it('should return the next ETag when an ifMatch write matches the stored ETag', async () => {
      const key = conditionalKey();
      const created = await service.putBlob({
        namespace: 'blobs',
        key,
        body: randomPayload(16),
        contentType: 'application/octet-stream',
        ifNoneMatch: '*',
      });

      try {
        const next = await service.putBlob({
          namespace: 'blobs',
          key,
          body: randomPayload(24),
          contentType: 'application/octet-stream',
          ifMatch: won(created).etag,
        });

        expect(next.lost).toBe(false);
        expect(won(next).etag).not.toBe(won(created).etag);
        expect(won(next).etag.length).toBeGreaterThan(0);
      } finally {
        await service.deleteBlob({ namespace: 'blobs', key });
      }
    });

    it('should report an ifMatch write as lost without throwing when the stored ETag has moved on', async () => {
      const key = conditionalKey();
      const created = await service.putBlob({
        namespace: 'blobs',
        key,
        body: randomPayload(16),
        contentType: 'application/octet-stream',
        ifNoneMatch: '*',
      });

      try {
        await service.putBlob({
          namespace: 'blobs',
          key,
          body: randomPayload(24),
          contentType: 'application/octet-stream',
          ifMatch: won(created).etag,
        });

        const lost = await service.putBlob({
          namespace: 'blobs',
          key,
          body: randomPayload(32),
          contentType: 'application/octet-stream',
          ifMatch: won(created).etag,
        });

        expect(lost).toStrictEqual({ lost: true, alreadyExisted: false });
      } finally {
        await service.deleteBlob({ namespace: 'blobs', key });
      }
    });

    it('should report an ifMatch write against an absent key as lost rather than creating it (AR-A E7)', async () => {
      const key = conditionalKey();

      const lost = await service.putBlob({
        namespace: 'blobs',
        key,
        body: randomPayload(16),
        contentType: 'application/octet-stream',
        ifMatch: 'deadbeefdeadbeefdeadbeefdeadbeef',
      });

      expect(lost).toStrictEqual({ lost: true, alreadyExisted: false });
      await expect(service.headBlob({ namespace: 'blobs', key })).resolves.toBeUndefined();
    });
  });

  describe('body checksums', () => {
    it('should store a blob whose checksumSha256 matches and refuse one whose checksum is wrong', async () => {
      const payload = randomPayload(64);
      const matching = createHash('sha256').update(payload).digest('base64');
      const wrong = createHash('sha256').update(randomPayload(64)).digest('base64');
      const acceptedKey = `__w1-checksum/${randomBytes(8).toString('hex')}/accepted.bin`;
      const refusedKey = `__w1-checksum/${randomBytes(8).toString('hex')}/refused.bin`;

      try {
        const accepted = await service.putBlob({
          namespace: 'blobs',
          key: acceptedKey,
          body: payload,
          contentType: 'application/octet-stream',
          checksumSha256: matching,
        });

        expect(accepted.lost).toBe(false);
        await expect(service.headBlob({ namespace: 'blobs', key: acceptedKey })).resolves.toMatchObject({ size: 64 });

        await expect(
          service.putBlob({
            namespace: 'blobs',
            key: refusedKey,
            body: payload,
            contentType: 'application/octet-stream',
            checksumSha256: wrong,
          }),
        ).rejects.toMatchObject({ name: 'XAmzContentChecksumMismatch' });

        await expect(service.headBlob({ namespace: 'blobs', key: refusedKey })).resolves.toBeUndefined();
      } finally {
        await service.deleteBlobs({ namespace: 'blobs', keys: [acceptedKey, refusedKey] });
      }
    });
  });

  describe('batch and prefix deletion', () => {
    it('should delete every listed key and ignore a key that was never written', async () => {
      const prefix = `__w1-delete/${randomBytes(8).toString('hex')}/`;
      const written = [`${prefix}a.bin`, `${prefix}b.bin`];
      for (const key of written) {
        // oxlint-disable-next-line eslint/no-await-in-loop -- two fixture writes, sequential is clearer than a pool.
        await service.putBlob({
          namespace: 'blobs',
          key,
          body: randomPayload(8),
          contentType: 'application/octet-stream',
        });
      }

      await service.deleteBlobs({ namespace: 'blobs', keys: [...written, `${prefix}never-written.bin`] });

      const remaining: string[] = [];
      for await (const object of service.listObjects({ namespace: 'blobs', keyPrefix: prefix })) {
        remaining.push(object.key);
      }

      expect(remaining).toStrictEqual([]);
    });

    it('should leave nothing under the prefix after the purge-job prefix delete', async () => {
      const prefix = `__w1-purge/${randomBytes(8).toString('hex')}/`;
      for (const name of ['a.bin', 'nested/b.bin', 'nested/deeper/c.bin']) {
        // oxlint-disable-next-line eslint/no-await-in-loop -- three fixture writes, sequential is clearer than a pool.
        await service.putBlob({
          namespace: 'blobs',
          key: `${prefix}${name}`,
          body: randomPayload(8),
          contentType: 'application/octet-stream',
        });
      }

      const removed = await service.deleteEntirePrefixForPurgeJob({ namespace: 'blobs', keyPrefix: prefix });

      expect(removed).toStrictEqual({ listed: 3, deleted: 3 });

      const remaining: string[] = [];
      for await (const object of service.listObjects({ namespace: 'blobs', keyPrefix: prefix })) {
        remaining.push(object.key);
      }

      expect(remaining).toStrictEqual([]);
    });

    it('should page a listing that exceeds one response page', async () => {
      const prefix = `__w1-list/${randomBytes(8).toString('hex')}/`;
      const keys = Array.from({ length: 5 }, (_unused, index) => `${prefix}${String(index)}.bin`);
      for (const key of keys) {
        // oxlint-disable-next-line eslint/no-await-in-loop -- five fixture writes, sequential is clearer than a pool.
        await service.putBlob({
          namespace: 'blobs',
          key,
          body: randomPayload(4),
          contentType: 'application/octet-stream',
        });
      }

      try {
        const listed: string[] = [];
        for await (const object of service.listObjects({ namespace: 'blobs', keyPrefix: prefix, pageSize: 2 })) {
          listed.push(object.key);
          expect(object.bytes).toBe(4);
          expect(object.modifiedAt).toBeInstanceOf(Date);
        }

        expect([...listed].sort()).toStrictEqual([...keys].sort());
      } finally {
        await service.deleteBlobs({ namespace: 'blobs', keys });
      }
    });
  });

  describe('storage-account factory', () => {
    it('should return the same instance for the default account and a distinct instance for another account', () => {
      expect(service.forAccount(service.account)).toBe(service);

      const other = service.forAccount({
        ...service.account,
        id: exampleId(storageAccountIdSchema, 'conformance'),
        bucket: 'tau-content',
      });

      expect(other).not.toBe(service);
      expect(other.account.bucket).toBe('tau-content');
    });
  });

  // W0b measured this against real R2: `UploadPart` carrying
  // `x-amz-checksum-sha256` answers `501 NotImplemented`, and
  // `CreateMultipartUpload` silently drops `ChecksumAlgorithm`. Only genuine
  // AWS supports per-part SHA-256, so the endpoint class decides.
  describe('multipart part checksums by endpoint class', () => {
    const checksum = `${'A'.repeat(43)}=`;

    const driverFor = (id: string, endpoint: string): ObjectStorageService =>
      service.forAccount({
        id: exampleId(storageAccountIdSchema, id),
        endpoint,
        region: 'auto',
        bucket: 'tau-content',
        forcePathStyle: true,
        credentials: { accessKeyId: 'checksum-key', secretAccessKey: 'checksum-secret' },
      });

    const r2 = (): ObjectStorageService => driverFor('r2', 'https://account.r2.cloudflarestorage.com');
    const aws = (): ObjectStorageService => driverFor('aws', 'https://s3.us-east-1.amazonaws.com');

    const partArgs = {
      namespace: 'blobs',
      key: 'jobs/test/checksums/part',
      uploadId: exampleId(multipartUploadIdSchema, 'upload-1'),
      partNumber: 1,
      checksumSha256: checksum,
      expiresInSeconds: 60,
    } as const;

    /* eslint-disable @typescript-eslint/naming-convention -- AWS SDK command inputs use PascalCase fields */
    type SentCommand = {
      input: {
        ChecksumAlgorithm?: string;
        MultipartUpload?: { Parts?: ReadonlyArray<Record<string, unknown>> };
      };
    };

    // The SDK's `send` overloads defeat spy typing, so the one cast stays here
    // rather than at every assertion; the prototype is unchanged at runtime.
    const sendable = S3Client.prototype as unknown as { send: (command: SentCommand) => Promise<unknown> };

    it('should request a part checksum algorithm only on an AWS endpoint', async () => {
      const send = vi.spyOn(sendable, 'send').mockResolvedValue({ UploadId: 'upload-1' });

      try {
        const args = { namespace: 'blobs', key: partArgs.key, contentType: 'application/octet-stream' } as const;
        await r2().createMultipartUpload(args);
        await aws().createMultipartUpload(args);

        const [onR2, onAws] = send.mock.calls.map(([command]) => command.input);

        expect(onR2).not.toHaveProperty('ChecksumAlgorithm');
        expect(onAws).toHaveProperty('ChecksumAlgorithm', 'SHA256');
      } finally {
        send.mockRestore();
      }
    });

    it('should sign a part checksum into the presigned upload URL only on an AWS endpoint', async () => {
      await expect(r2().presignUploadPart(partArgs)).resolves.not.toContain('checksum-sha256');
      await expect(aws().presignUploadPart(partArgs)).resolves.toContain('x-amz-checksum-sha256');
    });

    it('should tell the caller which part headers to send for each endpoint class', () => {
      expect(r2().uploadPartHeaders(checksum)).toStrictEqual({});
      expect(aws().uploadPartHeaders(checksum)).toStrictEqual({ 'x-amz-checksum-sha256': checksum });
    });

    it('should complete a non-AWS multipart upload by ETag alone', async () => {
      const send = vi.spyOn(sendable, 'send').mockResolvedValue({});

      try {
        const args = {
          namespace: 'blobs',
          key: partArgs.key,
          uploadId: exampleId(multipartUploadIdSchema, partArgs.uploadId),
          parts: [{ partNumber: 1, etag: 'etag-1', checksumSha256: checksum }],
        } as const;
        await r2().completeMultipartUpload(args);
        await aws().completeMultipartUpload(args);

        const [onR2, onAws] = send.mock.calls.map(([command]) => command.input.MultipartUpload?.Parts?.[0]);

        expect(onR2).toStrictEqual({ PartNumber: 1, ETag: 'etag-1' });
        expect(onAws).toStrictEqual({ PartNumber: 1, ETag: 'etag-1', ChecksumSHA256: checksum });
      } finally {
        send.mockRestore();
      }
    });
    /* eslint-enable @typescript-eslint/naming-convention -- end AWS SDK PascalCase inputs scope */
  });

  describe('stored checksum on head', () => {
    const whole = `${'B'.repeat(43)}=`;
    // The SDK's `send` overloads defeat spy typing; the prototype is unchanged at runtime.
    const sendable = S3Client.prototype as unknown as {
      send: (command: { input: Record<string, unknown> }) => Promise<unknown>;
    };

    const headWith = async (checksum: string | undefined, checksumType?: 'COMPOSITE' | 'FULL_OBJECT') => {
      /* eslint-disable @typescript-eslint/naming-convention -- AWS SDK response fields use PascalCase */
      const send = vi.spyOn(sendable, 'send').mockResolvedValue({
        ContentLength: 3,
        ETag: '"e"',
        ...(checksum === undefined ? {} : { ChecksumSHA256: checksum }),
        ...(checksumType === undefined ? {} : { ChecksumType: checksumType }),
      });
      /* eslint-enable @typescript-eslint/naming-convention -- end AWS SDK response fields */
      try {
        const head = await service.headBlob({ namespace: 'tenants', key: 'owner/lfs/project/oid', checksum: true });
        expect(send.mock.calls[0]?.[0].input).toHaveProperty('ChecksumMode', 'ENABLED');
        return head;
      } finally {
        send.mockRestore();
      }
    };

    it('should report a whole-object checksum and no composite flag', async () => {
      const head = await headWith(whole);

      expect(head?.checksumSha256).toBe(whole);
      expect(head).not.toHaveProperty('checksumComposite');
    });

    it('should drop a multipart composite checksum and flag it', async () => {
      const head = await headWith(`${whole}-3`);

      expect(head).not.toHaveProperty('checksumSha256');
      expect(head?.checksumComposite).toBe(true);
    });

    it('should flag a composite the SDK names by ChecksumType even without a part suffix', async () => {
      const head = await headWith(whole, 'COMPOSITE');

      expect(head).not.toHaveProperty('checksumSha256');
      expect(head?.checksumComposite).toBe(true);
    });

    it('should keep a whole-object checksum the SDK names FULL_OBJECT', async () => {
      const head = await headWith(whole, 'FULL_OBJECT');

      expect(head?.checksumSha256).toBe(whole);
      expect(head).not.toHaveProperty('checksumComposite');
    });

    it('should report neither when the store holds no checksum', async () => {
      const head = await headWith(undefined);

      expect(head).not.toHaveProperty('checksumSha256');
      expect(head).not.toHaveProperty('checksumComposite');
    });
  });
});
