import { Module } from '@nestjs/common';
import { DatabaseModule } from '@taucad/api-database';
import { SigningDevicesController } from '#api/signing-devices/signing-devices.controller.js';
import { SigningDevicesService } from '#api/signing-devices/signing-devices.service.js';

@Module({
  imports: [DatabaseModule],
  controllers: [SigningDevicesController],
  providers: [SigningDevicesService],
})
export class SigningDevicesModule {}
