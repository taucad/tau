import { createZodDto } from 'nestjs-zod';
import { addSigningDeviceSchema } from '#api/signing-devices/signing-devices.schema.js';

export class AddSigningDeviceDto extends createZodDto(addSigningDeviceSchema) {}
