/* oxlint-disable new-cap -- NestJS Header is a decorator factory */
import { BillingAccountClosureService } from '#billing-account-closure.service.js';
import type { AccountClosureAnswer } from '#billing-account-closure.service.js';
import type { FinancialCaseAnswer } from '#billing-tax.service.js';
import { ZodValidationPipe } from 'nestjs-zod';
import { BillingPaymentsService } from '#billing-payments.service.js';
import {
  ReloadConsentRequestDto,
  ReloadConsentIdDto,
  AccountClosureRequestDto,
  AccountClosureIdDto,
  EnterpriseInvoiceRequestDto,
  TopupRequestDto,
  PaymentActionRequestDto,
  PortalActionRequestDto,
  PaymentActionListQueryDto,
  PaymentActionIdDto,
} from '#billing.dto.js';
import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  Header,
  Headers,
  HttpCode,
  Param,
  Post,
  Query,
  UsePipes,
} from '@nestjs/common';
import type { PipeTransform } from '@nestjs/common';
import type {
  WireEntitlements,
  WireAutoReloadConsent,
  WirePaymentAction,
  WireUsageSnapshot,
  WireBalanceExplanation,
  WireModelEstimates,
  WireOperationReceipt,
  WireOperationReceiptBatch,
} from '@taucad/billing';
import { serializeEntitlements } from '@taucad/billing';
import type { AuthCaller, AuthClientKind, AuthUser } from '@taucad/api-auth';
import { AuthClient, Caller, RequireWebSession, UseAuth, User, webSessionRequired } from '@taucad/api-auth';
import type { PaymentActionId } from '@taucad/billing/billing-ids';
import { recordedBillingId } from '@taucad/billing/recorded-billing-id';
import type { Recorded } from '@taucad/billing/recorded-billing-id';
import { creditOperationIdSchema } from '@taucad/project-core/credit-operation-id';
import type { CreditOperationId } from '@taucad/project-core/credit-operation-id';
import { BillingService } from '#billing.service.js';
import { BillingEstimatesService } from '#billing-estimates.service.js';
import { BillingUsageService } from '#billing-usage.service.js';

/**
 * A reload-consent setup action without its Stripe setup link, for Tau Desktop: setting up automatic reload happens on
 * the web (ruling D1=A), so the desktop learns the state but never receives the page that grants the consent.
 *
 * @param action - The action as the payments service answers it.
 * @returns The same action, with no `redirectUrl` when it is a reload setup.
 */
const withoutReloadSetupLink = (action: WirePaymentAction): WirePaymentAction =>
  action.purpose === 'reload_setup' ? { ...action, redirectUrl: null } : action;

/** The operation a receipt route names. It refuses nothing itself: the usage service answers a malformed one with a 400. */
const operationIdPipe = {
  transform: (value: string): Recorded<CreditOperationId> => recordedBillingId(creditOperationIdSchema, value),
} satisfies PipeTransform<string, Recorded<CreditOperationId>>;

@UseAuth()
@Controller({ path: 'billing', version: '1' })
@UsePipes(ZodValidationPipe)
export class BillingController {
  public constructor(
    private readonly billingService: BillingService,
    private readonly usageService: BillingUsageService,
    private readonly paymentsService: BillingPaymentsService,
    private readonly closureService: BillingAccountClosureService,
    private readonly estimatesService: BillingEstimatesService,
  ) {}

  @Get('entitlements')
  @Header('Cache-Control', 'private, no-store')
  public async getEntitlements(@User() user: AuthUser): Promise<WireEntitlements> {
    return serializeEntitlements({
      ...(await this.billingService.getEntitlements(user.id)),
      paymentCollectionAvailable: this.paymentsService.collectionAvailable,
    });
  }

  @Get('credits')
  @Header('Cache-Control', 'private, no-store')
  public async getCredits(@User() user: AuthUser, @Query() rawQuery: unknown): Promise<WireBalanceExplanation> {
    return this.usageService.getBalance({ authUserId: user.id, rawQuery });
  }

  @Get('model-estimates')
  @Header('Cache-Control', 'private, no-store')
  public async getModelEstimates(@User() user: AuthUser): Promise<WireModelEstimates> {
    return this.estimatesService.getModelEstimates({ authUserId: user.id });
  }

  @Get('usage')
  @Header('Cache-Control', 'private, no-store')
  public async getUsage(@User() user: AuthUser, @Query() rawQuery: unknown): Promise<WireUsageSnapshot> {
    return this.usageService.getUsage({ authUserId: user.id, rawQuery });
  }

  @Get('operations')
  @Header('Cache-Control', 'private, no-store')
  public async getOperationReceipts(
    @User() user: AuthUser,
    @Query() rawQuery: unknown,
  ): Promise<WireOperationReceiptBatch> {
    return this.usageService.getOperationReceipts({ authUserId: user.id, rawQuery });
  }

  @Get('operations/:operationId')
  @Header('Cache-Control', 'private, no-store')
  public async getOperationReceipt(
    @User() user: AuthUser,
    @Param('operationId', operationIdPipe) operationId: Recorded<CreditOperationId>,
    @Query() rawQuery: unknown,
  ): Promise<WireOperationReceipt> {
    return this.usageService.getOperationReceipt({ authUserId: user.id, operationId, rawQuery });
  }

  @Get('reload-consent')
  @Header('Cache-Control', 'private, no-store')
  public async getReloadConsent(
    @User() user: AuthUser,
    @AuthClient() client: AuthClientKind,
    // oxlint-disable-next-line typescript/no-restricted-types -- JSON absence is explicitly null in the shared wire contract.
  ): Promise<WireAutoReloadConsent | null> {
    const consent = await this.paymentsService.getReloadConsent(user.id);
    if (consent === undefined) {
      return null;
    }
    const { setupAction } = consent;
    return client === 'desktop' && setupAction
      ? { ...consent, setupAction: withoutReloadSetupLink(setupAction) }
      : consent;
  }

  @Post('enterprise-invoice')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  public async requestEnterpriseInvoice(
    @User() user: AuthUser,
    @Body() body: EnterpriseInvoiceRequestDto,
    @Headers('origin') origin: string | undefined,
  ): Promise<FinancialCaseAnswer> {
    this.assertPaymentMutation(user, origin);
    return this.paymentsService.requestEnterpriseVatInvoice(user.id, body);
  }

  @Post('reload-consent')
  @RequireWebSession()
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  public async prepareReloadConsent(
    @User() user: AuthUser,
    @Body() body: ReloadConsentRequestDto,
    @Headers('origin') origin: string | undefined,
  ): Promise<WirePaymentAction> {
    this.assertPaymentMutation(user, origin);
    return this.paymentsService.prepareReloadConsent(user.id, body);
  }

  @Post('reload-consent/:consentId/revoke')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  public async revokeReloadConsent(
    @User() user: AuthUser,
    @Param() params: ReloadConsentIdDto,
    @Headers('origin') origin: string | undefined,
  ): Promise<WireAutoReloadConsent> {
    this.assertPaymentMutation(user, origin);
    return this.paymentsService.revokeReloadConsent(user.id, params.consentId);
  }

  @Get('account-closure')
  @Header('Cache-Control', 'private, no-store')
  // oxlint-disable-next-line typescript/no-restricted-types -- JSON absence is explicitly null in the shared wire contract.
  public async getCurrentClosure(@User() user: AuthUser): Promise<AccountClosureAnswer | null> {
    return (await this.closureService.current({ authUserId: user.id })) ?? null;
  }

  @Get('account-closure/:closureId')
  @Header('Cache-Control', 'private, no-store')
  public async getClosure(@User() user: AuthUser, @Param() params: AccountClosureIdDto): Promise<AccountClosureAnswer> {
    return this.closureService.status({ authUserId: user.id, closureId: params.closureId });
  }

  @Post('account-closure')
  @RequireWebSession()
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  public async prepareClosure(
    @User() user: AuthUser,
    @Body() body: AccountClosureRequestDto,
    @Headers('origin') origin: string | undefined,
  ): Promise<AccountClosureAnswer> {
    this.assertPaymentMutation(user, origin);
    return this.closureService.prepare({ authUserId: user.id, requestId: body.requestId });
  }

  @Get('payment-actions')
  @Header('Cache-Control', 'private, no-store')
  public async listPaymentActions(
    @User() user: AuthUser,
    @Query() query: PaymentActionListQueryDto,
    @AuthClient() client: AuthClientKind,
  ): Promise<WirePaymentAction[]> {
    const actions = await this.paymentsService.listActions(user.id, query.purpose);
    return client === 'desktop' ? actions.map((action) => withoutReloadSetupLink(action)) : actions;
  }

  @Get('payment-actions/:actionId')
  @Header('Cache-Control', 'private, no-store')
  public async getPaymentAction(
    @User() user: AuthUser,
    @Param() params: PaymentActionIdDto,
    @AuthClient() client: AuthClientKind,
  ): Promise<WirePaymentAction> {
    const action = await this.paymentsService.getAction(user.id, params.actionId);
    return client === 'desktop' ? withoutReloadSetupLink(action) : action;
  }

  @Post('payment-actions/topup')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  public async prepareTopup(
    @User() user: AuthUser,
    @Body() body: TopupRequestDto,
    @Headers('origin') origin: string | undefined,
  ): Promise<WirePaymentAction> {
    this.assertPaymentMutation(user, origin);
    return this.paymentsService.prepareTopup(user.id, body);
  }

  @Post('payment-actions/subscription')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  public async createSubscription(
    @User() user: AuthUser,
    @Body() body: PaymentActionRequestDto,
    @Headers('origin') origin: string | undefined,
  ): Promise<WirePaymentAction> {
    this.assertPaymentMutation(user, origin);
    return this.paymentsService.prepareSubscription(user.id, body);
  }

  @Post('payment-actions/portal')
  @RequireWebSession()
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  public async createPortal(
    @User() user: AuthUser,
    @Body() body: PortalActionRequestDto,
    @Headers('origin') origin: string | undefined,
  ): Promise<WirePaymentAction> {
    this.assertPaymentMutation(user, origin);
    return this.paymentsService.createPortal(user.id, body);
  }

  @Post('payment-actions/:actionId/confirm')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  public async confirmPayment(
    @Caller() { user, client }: AuthCaller,
    @Param() params: PaymentActionIdDto,
    @Headers('origin') origin: string | undefined,
  ): Promise<WirePaymentAction> {
    this.assertPaymentMutation(user, origin);
    await this.assertNotDesktopReloadSetup(client, user, params.actionId);
    return this.paymentsService.confirmAction(user.id, params.actionId);
  }

  @Post('payment-actions/:actionId/cancel')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  public async cancelPayment(
    @User() user: AuthUser,
    @Param() params: PaymentActionIdDto,
    @Headers('origin') origin: string | undefined,
  ): Promise<WirePaymentAction> {
    this.assertPaymentMutation(user, origin);
    return this.paymentsService.cancelAction(user.id, params.actionId);
  }

  @Post('payment-actions/:actionId/recover')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  public async recoverPayment(
    @Caller() { user, client }: AuthCaller,
    @Param() params: PaymentActionIdDto,
    @Headers('origin') origin: string | undefined,
  ): Promise<WirePaymentAction> {
    this.assertPaymentMutation(user, origin);
    await this.assertNotDesktopReloadSetup(client, user, params.actionId);
    return this.paymentsService.recoverAction(user.id, params.actionId);
  }

  /**
   * Confirm and recover route a reload consent's id to that consent's card setup, which authorizes later off-session
   * charges: standing payment consent, which Tau Desktop does not set up (ruling D1=A). Purchases stay allowed.
   */
  private async assertNotDesktopReloadSetup(
    client: AuthClientKind,
    user: AuthUser,
    actionId: PaymentActionId,
  ): Promise<void> {
    if (client === 'desktop' && (await this.paymentsService.isReloadConsentAction(user.id, actionId))) {
      throw webSessionRequired();
    }
  }

  private assertPaymentMutation(user: AuthUser, origin: string | undefined): void {
    if (!user.emailVerified) {
      throw new ForbiddenException('verified_email_required');
    }
    this.paymentsService.assertMutationOrigin(origin);
  }
}
