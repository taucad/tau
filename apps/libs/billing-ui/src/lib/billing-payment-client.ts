import { rememberPendingPaymentAction } from '#lib/pending-payment-actions.js';
import { randomUuid } from '@taucad/utils/id';
import { toast } from 'sonner';
import { wirePaymentActionSchema } from '@taucad/billing';
import type { WirePaymentAction } from '@taucad/billing';
import type { UserId } from '@taucad/types/user-id';
import type { FinancialSessionRequest } from '#providers/financial-session-provider.js';
import { recordBillingRevisionMinimum } from '#db/billing-snapshot-store.js';
import { recordApiRequestId } from '@taucad/ui-core/lib/api-request-id';
import { isDesktopTarget } from '@taucad/ui-core/lib/build-target';
import { pageReadsOffline } from '@taucad/ui-core/lib/page-offline';
import { paymentRequestIdSchema } from '@taucad/billing/billing-ids';
import type { BillingSubjectId, PaymentActionId, PaymentRequestId } from '@taucad/billing/billing-ids';

export type PaymentActionBinding = {
  readonly apiBaseUrl: string;
  readonly environment: WirePaymentAction['environment'];
  readonly ownerId: UserId;
  readonly subjectId?: BillingSubjectId;
  readonly financialSession?: FinancialSessionRequest;
};

const paymentConflictCodes = [
  'request_payload_conflict',
  'action_already_pending',
  'subscription_already_exists',
  // A saved-card purchase needs a card and a billing address, which only Checkout collects; retrying cannot help.
  'saved_card_not_found',
  'customer_tax_location_invalid',
  // The Checkout is no longer open (paid, expired or already ended); retrying the cancel cannot help.
  'action_not_cancelable',
  // An automatic reload purchase, which its worker confirms; the dialog shows it and offers nothing.
  'action_not_confirmable',
] as const;
type PaymentConflictCode = (typeof paymentConflictCodes)[number];

/** An owned payment-action conflict returned by the first-party billing API. */
export class BillingPaymentConflict extends Error {
  public readonly code: PaymentConflictCode;
  public readonly action: WirePaymentAction | undefined;

  public constructor(code: PaymentConflictCode, action?: WirePaymentAction) {
    super(code);
    this.code = code;
    this.action = action;
    this.name = 'BillingPaymentConflict';
  }
}

/** Shown wherever a purchase control is unavailable because this deployment cannot collect payment. */
export const purchasesUnavailableMessage = 'You can’t buy credits yet. We’re still setting up payments.';

/** The API refused a purchase because this deployment cannot collect payment; retrying cannot help. */
export class BillingCollectionUnavailable extends Error {
  public constructor() {
    super(purchasesUnavailableMessage);
    this.name = 'BillingCollectionUnavailable';
  }
}

/** Returns the typed refusal for a 403 `payment_collection_disabled`, or undefined for any other response. */
export const parseCollectionRefusal = async (response: Response): Promise<BillingCollectionUnavailable | undefined> => {
  if (response.status !== 403) {
    return undefined;
  }
  const body: unknown = await response
    .clone()
    .json()
    .catch(() => undefined);
  const message = body && typeof body === 'object' ? (body as { message?: unknown }).message : undefined;
  return message === 'payment_collection_disabled' ? new BillingCollectionUnavailable() : undefined;
};

const assertBoundAction = (action: WirePaymentAction, binding: PaymentActionBinding): WirePaymentAction => {
  if (
    action.environment !== binding.environment ||
    action.ownerId !== binding.ownerId ||
    (binding.subjectId !== undefined && action.subjectId !== binding.subjectId)
  ) {
    throw new Error('Payment action identity changed');
  }
  return action;
};

const parseConflict = async (
  response: Response,
  binding: PaymentActionBinding,
): Promise<BillingPaymentConflict | undefined> => {
  if (response.status !== 409) {
    return undefined;
  }
  const body: unknown = await response.json().catch(() => undefined);
  assertCurrentSession(binding);
  if (!body || typeof body !== 'object') {
    return undefined;
  }
  const { code, action } = body as { code?: unknown; action?: unknown };
  if (!(paymentConflictCodes as readonly unknown[]).includes(code)) {
    return undefined;
  }
  const parsedAction = wirePaymentActionSchema.safeParse(action);
  return new BillingPaymentConflict(
    code as PaymentConflictCode,
    parsedAction.success ? assertBoundAction(parsedAction.data, binding) : undefined,
  );
};

const actionRequest = async (
  path: string,
  binding: PaymentActionBinding,
  init?: RequestInit,
): Promise<WirePaymentAction> => {
  const response = await fetch(`${binding.apiBaseUrl.replace(/\/$/u, '')}/v1/billing${path}`, {
    credentials: 'include',
    ...init,
    headers: init?.body === undefined ? init?.headers : { 'content-type': 'application/json', ...init.headers },
    ...(binding.financialSession === undefined && init?.signal === undefined
      ? {}
      : { signal: binding.financialSession?.signal ?? init?.signal }),
  });
  assertCurrentSession(binding);
  if (!response.ok) {
    const conflict = await parseConflict(response, binding);
    if (conflict) {
      throw recordApiRequestId(conflict, response);
    }
    throw recordApiRequestId(
      (await parseCollectionRefusal(response)) ?? new Error(`Billing payment request failed with ${response.status}`),
      response,
    );
  }
  const body: unknown = await response.json();
  assertCurrentSession(binding);
  const action = assertBoundAction(wirePaymentActionSchema.parse(body), binding);
  if (action.receipt !== null) {
    await recordBillingRevisionMinimum({
      environment: action.environment,
      ownerId: action.ownerId,
      subjectId: action.subjectId,
      revision: action.receipt.revision,
    });
  }
  return action;
};

/** Creates a fresh browser correlation ID; server ownership remains authoritative. */
export const createPaymentRequestId = (): PaymentRequestId => paymentRequestIdSchema.parse(randomUuid());

export const prepareTopup = async (
  binding: PaymentActionBinding,
  input: {
    readonly requestId: PaymentRequestId;
    readonly amountMinor: string;
    readonly method: 'saved_card' | 'checkout';
    readonly returnPath: string;
  },
): Promise<WirePaymentAction> =>
  actionRequest('/payment-actions/topup', binding, {
    method: 'POST',
    body: JSON.stringify(input),
  });

export const confirmPaymentAction = async (
  binding: PaymentActionBinding,
  actionId: PaymentActionId,
): Promise<WirePaymentAction> =>
  actionRequest(`/payment-actions/${encodeURIComponent(actionId)}/confirm`, binding, {
    method: 'POST',
  });

export const cancelPaymentAction = async (
  binding: PaymentActionBinding,
  actionId: PaymentActionId,
): Promise<WirePaymentAction> =>
  actionRequest(`/payment-actions/${encodeURIComponent(actionId)}/cancel`, binding, {
    method: 'POST',
  });

export const recoverPaymentAction = async (
  binding: PaymentActionBinding,
  actionId: PaymentActionId,
): Promise<WirePaymentAction> =>
  actionRequest(`/payment-actions/${encodeURIComponent(actionId)}/recover`, binding, {
    method: 'POST',
  });

export const createSubscriptionAction = async (
  binding: PaymentActionBinding,
  input: {
    readonly requestId: PaymentRequestId;
    readonly returnPath: string;
  },
): Promise<WirePaymentAction> =>
  actionRequest('/payment-actions/subscription', binding, {
    method: 'POST',
    body: JSON.stringify(input),
  });

export const createPortalAction = async (
  binding: PaymentActionBinding,
  input: {
    readonly requestId: PaymentRequestId;
    readonly returnPath: string;
    /** Opens the portal on its cancellation confirmation instead of its home page. */
    readonly flow?: 'subscription_cancel';
  },
): Promise<WirePaymentAction> =>
  actionRequest('/payment-actions/portal', binding, {
    method: 'POST',
    body: JSON.stringify(input),
  });

export const getPaymentAction = async (
  binding: PaymentActionBinding,
  actionId: PaymentActionId,
): Promise<WirePaymentAction> => actionRequest(`/payment-actions/${encodeURIComponent(actionId)}`, binding);

export const getUnresolvedPaymentActions = async (
  binding: PaymentActionBinding,
  purpose: WirePaymentAction['purpose'],
): Promise<WirePaymentAction[]> => {
  const response = await fetch(
    `${binding.apiBaseUrl.replace(/\/$/u, '')}/v1/billing/payment-actions?purpose=${encodeURIComponent(purpose)}`,
    binding.financialSession === undefined
      ? { credentials: 'include' }
      : { credentials: 'include', signal: binding.financialSession.signal },
  );
  assertCurrentSession(binding);
  if (!response.ok) {
    throw recordApiRequestId(new Error(`Billing payment request failed with ${response.status}`), response);
  }
  const body: unknown = await response.json();
  assertCurrentSession(binding);
  return wirePaymentActionSchema
    .array()
    .max(20)
    .parse(body)
    .map((action) => assertBoundAction(action, binding));
};

/** Whether Stripe opens in the system browser rather than in place, as in the desktop app. */
export const opensPaymentsInBrowser = (): boolean => isDesktopTarget;

/** Where Stripe returns a desktop purchase: the web app's Billing settings, a path that exists on the web (D14). */
export const desktopBillingReturnPath = '/?settings=billing';

/**
 * The return path a billing call sends (adaptive app deployment mode D14): the current page on the web, where Stripe
 * returns to it; the web app's Billing settings from the desktop, whose own renderer route does not exist on the web
 * app Stripe returns to.
 *
 * @returns The path and query.
 * @public
 */
export const billingReturnPath = (): string =>
  opensPaymentsInBrowser() ? desktopBillingReturnPath : `${globalThis.location.pathname}${globalThis.location.search}`;

/**
 * Opens the payment page an action is waiting on. Offline it declines: the page could not load, and leaving would end
 * the Settings session on the browser's error page, so the caller keeps the redirect state on screen instead.
 *
 * @param action - The payment action an answer carried.
 * @returns Whether a payment page was opened.
 */
export const followPaymentRedirect = (action: WirePaymentAction): boolean => {
  if (action.state !== 'redirect_required' || action.redirectUrl === null || pageReadsOffline()) {
    return false;
  }
  if (opensPaymentsInBrowser()) {
    // The desktop renderer never navigates to Stripe: the link opens in the browser, Stripe returns there to the web
    // app, and billing here refreshes when the customer comes back to the window. The action's id is kept for a day
    // so this window can announce how it ended, after a restart too (adaptive app deployment mode D14).
    rememberPendingPaymentAction({
      actionId: action.actionId,
      environment: action.environment,
      ownerId: action.ownerId,
      openedAt: Date.now(),
    });
    globalThis.open(action.redirectUrl, '_blank', 'noopener');
    toast('Continue in your browser. Billing here updates when you come back.');
    return true;
  }
  globalThis.location.assign(action.redirectUrl);
  return true;
};

const assertCurrentSession = (binding: PaymentActionBinding): void => {
  if (binding.financialSession !== undefined && !binding.financialSession.isCurrent()) {
    throw new Error('Financial session changed');
  }
};
