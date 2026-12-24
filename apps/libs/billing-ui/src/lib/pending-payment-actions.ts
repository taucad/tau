import { appMetaConfig } from '@taucad/ui-core/constants/meta.constants';
import { paymentActionIdSchema } from '@taucad/billing/billing-ids';
import type { PaymentActionId } from '@taucad/billing/billing-ids';
import { recordedBillingId } from '@taucad/billing/recorded-billing-id';
import type { Recorded } from '@taucad/billing/recorded-billing-id';
import { userIdSchema } from '@taucad/types/user-id';
import type { UserId } from '@taucad/types/user-id';

/**
 * The payment actions a desktop opened in the system browser (adaptive app deployment mode D14): their ids, not secret,
 * per financial identity, for 24 hours, so a restart does not lose an outcome. The owner's purge clears them; nothing
 * here moves money. Never throws: a blocked or corrupt store reads as empty. The purge lives apart, in Core
 * (`pending-payment-actions-purge.ts`).
 */

/** How long a stored action is followed. Milliseconds. @public */
export const pendingPaymentActionLifetimeMilliseconds = 24 * 60 * 60 * 1000;

/* `pending-payment-actions-purge.ts` repeats this key: the purge is Core and this store is the Cloud chunk's, so they
 * share no module (gate G1). Its test holds the two together. */
const storageKey = `${appMetaConfig.databasePrefix}pending-payment-actions`;

/**
 * One stored action. Its ids are what the window that opened it stored, so either may be text no kind has: the row keeps
 * it as it was written, and nothing is rewritten for the shape of an id. @public
 */
export type PendingPaymentAction = Readonly<{
  actionId: Recorded<PaymentActionId>;
  environment: string;
  ownerId: Recorded<UserId>;
  openedAt: number;
}>;

/** One row as the store holds it, before its ids are read. */
type StoredRow = Omit<PendingPaymentAction, 'actionId' | 'ownerId'> & Readonly<{ actionId: string; ownerId: string }>;

const read = (): PendingPaymentAction[] => {
  try {
    const raw = globalThis.localStorage.getItem(storageKey);
    const parsed: unknown = raw === null ? [] : JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed
          .filter(
            (entry): entry is StoredRow =>
              typeof entry === 'object' &&
              entry !== null &&
              typeof (entry as StoredRow).actionId === 'string' &&
              typeof (entry as StoredRow).environment === 'string' &&
              typeof (entry as StoredRow).ownerId === 'string' &&
              typeof (entry as StoredRow).openedAt === 'number',
          )
          .map((entry) => ({
            ...entry,
            actionId: recordedBillingId(paymentActionIdSchema, entry.actionId),
            ownerId: recordedBillingId(userIdSchema, entry.ownerId),
          }))
      : [];
  } catch {
    return [];
  }
};

const write = (entries: readonly PendingPaymentAction[]): void => {
  try {
    if (entries.length === 0) {
      globalThis.localStorage.removeItem(storageKey);
    } else {
      globalThis.localStorage.setItem(storageKey, JSON.stringify(entries));
    }
  } catch {
    /* Best effort: the outcome is also on the web, where Stripe returned. */
  }
};

/**
 * Remember an action this window opened in the browser.
 *
 * @param entry - The action and its identity.
 * @public
 */
export const rememberPendingPaymentAction = (entry: PendingPaymentAction): void => {
  write([...read().filter((each) => each.actionId !== entry.actionId), entry]);
};

/**
 * The actions an identity still follows, dropping the expired ones. A stored id that names no payment action is left
 * out, as the API answers none by it; its row stays until it expires.
 *
 * @param identity - The environment and owner.
 * @param now - Epoch milliseconds.
 * @returns The action ids, oldest first.
 * @public
 */
export const pendingPaymentActions = (
  identity: Readonly<{ environment: string; ownerId: UserId }>,
  now: number,
): PaymentActionId[] => {
  const all = read();
  const live = all.filter((entry) => now - entry.openedAt < pendingPaymentActionLifetimeMilliseconds);
  if (live.length !== all.length) {
    write(live);
  }
  return live
    .filter((entry) => entry.environment === identity.environment && entry.ownerId === identity.ownerId)
    .flatMap((entry) => paymentActionIdSchema.safeParse(entry.actionId).data ?? []);
};

/**
 * Forget one action, once its outcome was announced in an end state.
 *
 * @param actionId - The action.
 * @public
 */
export const forgetPendingPaymentAction = (actionId: PaymentActionId): void => {
  write(read().filter((entry) => entry.actionId !== actionId));
};
