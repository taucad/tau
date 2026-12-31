/* oxlint-disable new-cap -- NestJS Header is a decorator factory */
import { Body, Controller, Get, Header, HttpCode, Post, UsePipes } from '@nestjs/common';
import { UseAuth, User } from '@taucad/api-auth';
import type { AuthUser } from '@taucad/api-auth';
import type { WireApplePurchase, WireAppleProducts } from '@taucad/billing';
import { ZodValidationPipe } from 'nestjs-zod';
import { BillingAppleService } from '#billing-apple.service.js';
import { AppleNotificationDto, AppleTransactionDto } from '#billing.dto.js';

/** Credit bought in Tau's native apps. A purchase Apple took money for is credited even to an unverified address. */
@UseAuth()
@Controller({ path: 'billing/apple', version: '1' })
@UsePipes(ZodValidationPipe)
export class BillingAppleController {
  public constructor(private readonly appleService: BillingAppleService) {}

  @Get('products')
  @Header('Cache-Control', 'private, no-store')
  public async getProducts(@User() user: AuthUser): Promise<WireAppleProducts> {
    return this.appleService.getProducts(user.id);
  }

  @Post('transactions')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  public async redeem(@User() user: AuthUser, @Body() body: AppleTransactionDto): Promise<WireApplePurchase> {
    return this.appleService.redeem(user.id, body.signedTransaction);
  }
}

/** Apple calls this without a session: its signature over the payload is the only authority. */
@Controller({ path: 'billing/apple', version: '1' })
@UsePipes(ZodValidationPipe)
export class BillingAppleNotificationController {
  public constructor(private readonly appleService: BillingAppleService) {}

  @Post('notifications')
  @HttpCode(200)
  public async receive(@Body() body: AppleNotificationDto): Promise<{ received: true }> {
    await this.appleService.receiveNotification(body.signedPayload);
    return { received: true };
  }
}
