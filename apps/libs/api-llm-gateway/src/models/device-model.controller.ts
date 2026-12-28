import { Controller, Get } from '@nestjs/common';
import deviceModels from '#models/device-models.json' with { type: 'json' };
import { deviceModelCatalogueSchema } from '#models/device-model.schema.js';
import type { DeviceModelCatalogue } from '#models/device-model.schema.js';

// The same checked-in list in every environment, checked once at start.
const catalogue = deviceModelCatalogueSchema.parse(deviceModels);

/** The language models a device can download. Public, like `GET /v1/models`. */
@Controller({ path: 'device-models', version: '1' })
export class DeviceModelController {
  @Get()
  public getDeviceModels(): DeviceModelCatalogue {
    return catalogue;
  }
}
