import { NotFoundException } from '@nestjs/common';
import type { PipeTransform } from '@nestjs/common';
import { pairedDeviceIdSchema } from '@taucad/project-core/paired-device-id';
import type { PairedDeviceId } from '@taucad/project-core/paired-device-id';

/** A route's paired device id. One no device could have is answered exactly as an unknown device is. */
export const pairedDevicePipe: PipeTransform<string, PairedDeviceId> = {
  transform(value) {
    const parsed = pairedDeviceIdSchema.safeParse(value);
    if (!parsed.success) {
      throw new NotFoundException({ code: 'AGENT_NOT_FOUND' });
    }
    return parsed.data;
  },
};
