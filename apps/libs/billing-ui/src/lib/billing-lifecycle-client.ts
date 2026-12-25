import { wireAccountClosureSchema, wireAutoReloadConsentSchema, wirePaymentActionSchema } from '@taucad/billing';
import type { WireAccountClosure, WireAutoReloadConsent, WirePaymentAction } from '@taucad/billing';
import { parseCollectionRefusal } from '#lib/billing-payment-client.js';
import type { PaymentActionBinding } from '#lib/billing-payment-client.js';
import type { AccountClosureId, PaymentRequestId, ReloadConsentId } from '@taucad/billing/billing-ids';
import { recordApiRequestId } from '@taucad/ui-core/lib/api-request-id';

/** Automatic reload quotes tax from a billing address that only a Checkout purchase saves; retrying cannot help. */
export class BillingAddressRequired extends Error {
  public constructor() {
    super('customer_tax_location_invalid');
    this.name = 'BillingAddressRequired';
  }
}

/** Account closure waits until no payment action can still settle; the customer finishes or cancels it first. */
export class AccountClosurePaymentPending extends Error {
  /** The pending payment as the customer sees it; its wire state says whether they can end it or must wait. */
  public readonly action: WirePaymentAction | undefined;

  public constructor(action?: WirePaymentAction) {
    super('payment_action_pending');
    this.name = 'AccountClosurePaymentPending';
    this.action = action;
  }
}

const parseConflictRefusal = async (
  response: Response,
): Promise<BillingAddressRequired | AccountClosurePaymentPending | undefined> => {
  if (response.status !== 409) {
    return undefined;
  }
  const body: unknown = await response
    .clone()
    .json()
    .catch(() => undefined);
  const refusal = body && typeof body === 'object' ? (body as { code?: unknown; action?: unknown }) : undefined;
  const code = refusal?.code;
  const action = wirePaymentActionSchema.safeParse(refusal?.action);
  return code === 'customer_tax_location_invalid'
    ? new BillingAddressRequired()
    : code === 'payment_action_pending'
      ? new AccountClosurePaymentPending(action.success ? action.data : undefined)
      : undefined;
};

const base = (binding: PaymentActionBinding): string => `${binding.apiBaseUrl.replace(/\/$/u, '')}/v1/billing`;

const request = async (binding: PaymentActionBinding, path: string, init?: RequestInit): Promise<unknown> => {
  const response = await fetch(`${base(binding)}${path}`, {
    credentials: 'include',
    ...init,
    headers: init?.body === undefined ? init?.headers : { 'content-type': 'application/json', ...init.headers },
    signal: binding.financialSession?.signal ?? init?.signal,
  });
  if (!binding.financialSession?.isCurrent() && binding.financialSession !== undefined) {
    throw new Error('Financial session changed');
  }
  if (!response.ok) {
    throw recordApiRequestId(
      (await parseCollectionRefusal(response)) ??
        (await parseConflictRefusal(response)) ??
        new Error(`Billing lifecycle request failed with ${response.status}`),
      response,
    );
  }
  const body: unknown = await response.json();
  if (!binding.financialSession?.isCurrent() && binding.financialSession !== undefined) {
    throw new Error('Financial session changed');
  }
  return body;
};

const owned = <T extends { environment: string; ownerId: string; subjectId: string }>(
  value: T,
  binding: PaymentActionBinding,
): T => {
  if (
    value.environment !== binding.environment ||
    value.ownerId !== binding.ownerId ||
    (binding.subjectId !== undefined && value.subjectId !== binding.subjectId)
  ) {
    throw new Error('Billing lifecycle identity changed');
  }
  return value;
};

export const getReloadConsent = async (binding: PaymentActionBinding): Promise<WireAutoReloadConsent | undefined> => {
  const value = await request(binding, '/reload-consent');
  return value === null ? undefined : owned(wireAutoReloadConsentSchema.parse(value), binding);
};

export const prepareReloadConsent = async (
  binding: PaymentActionBinding,
  input: { readonly requestId: PaymentRequestId; readonly returnPath: string; readonly taxLocationRevision?: string },
): Promise<WirePaymentAction> =>
  owned(
    wirePaymentActionSchema.parse(
      await request(binding, '/reload-consent', { method: 'POST', body: JSON.stringify(input) }),
    ),
    binding,
  );

export const revokeReloadConsent = async (
  binding: PaymentActionBinding,
  consentId: ReloadConsentId,
): Promise<WireAutoReloadConsent> =>
  owned(
    wireAutoReloadConsentSchema.parse(
      await request(binding, `/reload-consent/${encodeURIComponent(consentId)}/revoke`, { method: 'POST' }),
    ),
    binding,
  );

export const getCurrentAccountClosure = async (
  binding: PaymentActionBinding,
): Promise<WireAccountClosure | undefined> => {
  const value = await request(binding, '/account-closure');
  return value === null ? undefined : owned(wireAccountClosureSchema.parse(value), binding);
};

export const getAccountClosure = async (
  binding: PaymentActionBinding,
  closureId: AccountClosureId,
): Promise<WireAccountClosure> =>
  owned(
    wireAccountClosureSchema.parse(await request(binding, `/account-closure/${encodeURIComponent(closureId)}`)),
    binding,
  );

export const prepareAccountClosure = async (
  binding: PaymentActionBinding,
  requestId: PaymentRequestId,
): Promise<WireAccountClosure> =>
  owned(
    wireAccountClosureSchema.parse(
      await request(binding, '/account-closure', { method: 'POST', body: JSON.stringify({ requestId }) }),
    ),
    binding,
  );
