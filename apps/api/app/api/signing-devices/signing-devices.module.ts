import { Module } from '@nestjs/common';
import { DatabaseModule } from '@taucad/api-database';
import { GithubModule } from '#api/github/github.module.js';
import { SigningDevicesController } from '#api/signing-devices/signing-devices.controller.js';
import { SigningDevicesService } from '#api/signing-devices/signing-devices.service.js';

@Module({
  imports: [DatabaseModule, GithubModule],
  controllers: [SigningDevicesController],
  providers: [SigningDevicesService],
})
export class SigningDevicesModule {}
