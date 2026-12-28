import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import {
  appleTransactionRequestSchema,
  reloadConsentRequestSchema,
  accountClosureRequestSchema,
  enterpriseInvoiceRequestSchema,
  paymentActionRequestSchema,
  portalActionRequestSchema,
  topupActionRequestSchema,
  paymentActionListQuerySchema,
} from '@taucad/billing';
import { accountClosureIdSchema, paymentActionIdSchema, reloadConsentIdSchema } from '@taucad/billing/billing-ids';

export class TopupRequestDto extends createZodDto(topupActionRequestSchema) {}
export class PaymentActionRequestDto extends createZodDto(paymentActionRequestSchema) {}
export class PortalActionRequestDto extends createZodDto(portalActionRequestSchema) {}
export class PaymentActionListQueryDto extends createZodDto(paymentActionListQuerySchema) {}
export class PaymentActionIdDto extends createZodDto(z.object({ actionId: paymentActionIdSchema }).strict()) {}

export class ReloadConsentRequestDto extends createZodDto(reloadConsentRequestSchema) {}
export class ReloadConsentIdDto extends createZodDto(z.object({ consentId: reloadConsentIdSchema }).strict()) {}
export class AccountClosureRequestDto extends createZodDto(accountClosureRequestSchema) {}
export class AccountClosureIdDto extends createZodDto(z.object({ closureId: accountClosureIdSchema }).strict()) {}
export class EnterpriseInvoiceRequestDto extends createZodDto(enterpriseInvoiceRequestSchema) {}
export class AppleTransactionDto extends createZodDto(appleTransactionRequestSchema) {}
export class AppleNotificationDto extends createZodDto(z.object({ signedPayload: z.string().max(65_536) })) {}
