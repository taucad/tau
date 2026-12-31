/* oxlint-disable new-cap -- NestJS decorators use PascalCase */
import { Body, Controller, Delete, Get, HttpCode, NotFoundException, Param, Post } from '@nestjs/common';
import type { AuthUser } from '@taucad/api-auth';
import { UseAuth, User } from '@taucad/api-auth';
import { GithubSigningKeysService } from '#api/github/github-signing-keys.service.js';
import { AddSigningDeviceDto } from '#api/signing-devices/signing-devices.dto.js';
import type { SigningDevice } from '#api/signing-devices/signing-devices.schema.js';
import { SigningDevicesService } from '#api/signing-devices/signing-devices.service.js';

/**
 * The devices whose signatures count as this account's. Open to native apps too: a device adds itself, and a person who
 * lost one removes it from another.
 */
@UseAuth()
@Controller({ path: 'account/signing-devices', version: '1' })
export class SigningDevicesController {
  public constructor(
    private readonly signingDevicesService: SigningDevicesService,
    private readonly githubSigningKeysService: GithubSigningKeysService,
  ) {}

  @Get()
  public async list(@User() user: AuthUser): Promise<{ devices: SigningDevice[] }> {
    return { devices: await this.signingDevicesService.list(user.id) };
  }

  @Post()
  @HttpCode(200)
  public async add(@User() user: AuthUser, @Body() body: AddSigningDeviceDto): Promise<SigningDevice> {
    return this.signingDevicesService.add(user.id, body);
  }

  @Delete(':id')
  @HttpCode(204)
  public async remove(@User() user: AuthUser, @Param('id') id: string): Promise<void> {
    if (!(await this.signingDevicesService.remove(user.id, id))) {
      throw new NotFoundException({ code: 'SIGNING_DEVICE_NOT_FOUND', message: 'This device was not found.' });
    }
    await this.githubSigningKeysService.forgetDevice(user.id, id);
  }
}
