import { describe, expect, it } from 'vitest';
import type { S3Client } from '@aws-sdk/client-s3';
import { Test } from '@nestjs/testing';
import { ConfigModule } from '@nestjs/config';
import { getEnvironment } from '@taucad/api-core';
import { ObjectStorageService } from '#object-storage.service.js';
import { StorageModule } from '#storage.module.js';
import { TelemetryModule } from '@taucad/api-observability';
import { exampleId } from '@taucad/ids/testing';
import { storageAccountIdSchema } from '#storage-ids.js';

/**
 * `MetricsService` is optional in `ObjectStorageService`, so a wiring regression would drop every
 * `tau_storage_*` series without failing anything. This compiles the real modules and checks the
 * client carries the middleware. The module is never closed: closing `TelemetryModule` imports the
 * OTel SDK, and nothing here holds a socket.
 */
const instrumented = (service: ObjectStorageService): boolean =>
  (service as unknown as { client: S3Client }).client.middlewareStack
    .identify()
    .some((entry) => entry.startsWith('tauStorageMetrics'));

describe('object storage metrics wiring', () => {
  it('should instrument the default and per-account clients when TelemetryModule is loaded', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [ConfigModule.forRoot({ validate: getEnvironment, isGlobal: true }), TelemetryModule, StorageModule],
    }).compile();
    const service = moduleRef.get(ObjectStorageService);

    expect(instrumented(service)).toBe(true);
    expect(
      instrumented(
        service.forAccount({
          ...service.account,
          id: exampleId(storageAccountIdSchema, 'other'),
          bucket: 'tau-content',
        }),
      ),
    ).toBe(true);
  });
});
