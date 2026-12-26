import { describe, expect, it } from 'vitest';
import deviceModels from '#models/device-models.json' with { type: 'json' };
import { DeviceModelController } from '#models/device-model.controller.js';
import { deviceModelCatalogueSchema, deviceModelSchema } from '#models/device-model.schema.js';

describe('DeviceModelController', () => {
  it('should answer the whole checked-in catalogue', () => {
    // Equality with the file also proves that the schema drops no field of it.
    expect(new DeviceModelController().getDeviceModels()).toEqual(deviceModels);
    expect(deviceModels.models.map(({ id }) => id)).toEqual(['device-qwen3.5-2b', 'device-qwen3.5-4b']);
  });
});

describe('deviceModelCatalogueSchema', () => {
  const [model] = deviceModelCatalogueSchema.parse(deviceModels).models;
  const digested = model!.files.map((file) => ({ ...file, sha256: 'a'.repeat(64) }));

  it('should refuse to list a model while a file has the placeholder digest', () => {
    const [first, ...rest] = digested;
    const pending = [{ ...first!, sha256: '0'.repeat(64) }, ...rest];

    expect(deviceModelSchema.safeParse({ ...model, files: digested, listed: true }).success).toBe(true);
    expect(deviceModelSchema.safeParse({ ...model, files: pending, listed: false }).success).toBe(true);
    expect(deviceModelSchema.safeParse({ ...model, files: pending, listed: true }).success).toBe(false);
  });

  it('should refuse a repeated file, a file in a folder and a licence that is not one of the files', () => {
    expect(deviceModelSchema.safeParse({ ...model, files: [...digested, digested[0]] }).success).toBe(false);
    expect(
      deviceModelSchema.safeParse({ ...model, files: [...digested, { ...digested[0], path: '../x' }] }).success,
    ).toBe(false);
    expect(deviceModelSchema.safeParse({ ...model, licence: { ...model!.licence, file: 'COPYING' } }).success).toBe(
      false,
    );
  });

  it('should refuse a repeated model and another schema number', () => {
    expect(deviceModelCatalogueSchema.safeParse({ schema: 1, models: [model, model] }).success).toBe(false);
    expect(deviceModelCatalogueSchema.safeParse({ schema: 2, models: [model] }).success).toBe(false);
  });
});
