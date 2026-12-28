import { z } from 'zod';
import { appleProductIdSchema, appleTransactionIdSchema } from '#apple-ids.js';
import { unsignedIntegerStringSchema } from '#financial-wire.js';

/** What a native app may sell. The store, not Tau, says what each product costs in the buyer's country. */
export const wireAppleProductsSchema = z
  .object({
    /** The purchase's `appAccountToken`: the UUID of the credit account the purchase is for. */
    accountToken: z.uuid(),
    products: z.array(z.object({ productId: appleProductIdSchema, creditAtoms: unsignedIntegerStringSchema }).strict()),
  })
  .strict();
export type WireAppleProducts = z.infer<typeof wireAppleProductsSchema>;

/** A StoreKit transaction as Apple signed it (`VerificationResult.jwsRepresentation`). */
export const appleTransactionRequestSchema = z.object({ signedTransaction: z.string().min(1).max(32_768) }).strict();

/** Tau has recorded the purchase, so the app may finish the transaction. */
export const wireApplePurchaseSchema = z
  .object({
    transactionId: appleTransactionIdSchema,
    /** What was bought. */
    creditAtoms: unsignedIntegerStringSchema,
    /** What the purchase stands for now: less than `creditAtoms` once Apple has refunded it. */
    netCreditAtoms: unsignedIntegerStringSchema,
  })
  .strict();
export type WireApplePurchase = z.infer<typeof wireApplePurchaseSchema>;
