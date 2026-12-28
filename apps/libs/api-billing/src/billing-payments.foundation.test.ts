/* eslint-disable @typescript-eslint/naming-convention -- Stripe fixtures retain provider field names. */
import { fulfillPaidFixture } from '#testing/billing-payment.fixture.js';
import { BillingCashService } from '#billing-cash.service.js';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { setTimeout as wait } from 'node:timers/promises';
import type { AddressInfo } from 'node:net';
import { ConflictException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type Stripe from 'stripe';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { mock, mockDeep } from 'vitest-mock-extended';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import * as schema from '@taucad/api-database/schema';
import {
  billingOwnerBinding,
  billingPeriod,
  billingProviderLeg,
  billingPurchase,
  billingStripeCustomer,
  billingStripeSource,
  creditAccount,
  creditTransaction,
  stripeEventInbox,
  subscription,
  user,
} from '@taucad/api-database/schema';
import { BillingAccountClosureService } from '#billing-account-closure.service.js';
import { BillingPaymentsService } from '#billing-payments.service.js';
import { BillingService } from '#billing.service.js';
import { BillingUsageService } from '#billing-usage.service.js';
import type { Environment } from '@taucad/api-core';
import type { DatabaseService } from '@taucad/api-database';
import type { PaidPaymentEvidence, PaymentOfferSnapshot } from '@taucad/api-database/schema/billing-payment.types';
import { BillingPolicyService } from '#billing-policy.service.js';
import { CreditLedgerService } from '#credit-ledger.service.js';
import {
  createBillingStripeClient,
  fetchStripeInvoiceEvidence,
  retrieveStripePaymentEvidence,
  stripeApiVersion,
} from '#billing-stripe.js';
import { qualifySubscriptionInvoice } from '#billing-payments.recovery.js';
import { createOperationsGaugeSource } from '#cli/billing-command.operations.js';
import { seedBillingFixturePolicy } from '#testing/billing-policy.fixture.js';
import { testUserId } from '@taucad/types/testing/user-id.fixture';
import type { UserId } from '@taucad/types/user-id';
import { exampleId } from '@taucad/ids/testing';
import {
  stripeAccountIdSchema,
  stripeChargeIdSchema,
  stripeCustomerIdSchema,
  stripeInvoiceIdSchema,
  stripePaymentIntentIdSchema,
  stripePriceIdSchema,
  stripeProductIdSchema,
  stripeSubscriptionIdSchema,
  stripeSubscriptionItemIdSchema,
} from '@taucad/billing/stripe-ids';
import { billingPolicyIdSchema, billingPeriodIdSchema } from '@taucad/billing/ledger-ids';
import {
  billingOfferIdSchema,
  billingSubjectIdSchema,
  paymentActionIdSchema,
  paymentRequestIdSchema,
} from '@taucad/billing/billing-ids';
import type { PaymentRequestId } from '@taucad/billing/billing-ids';

const databaseUrl = process.env['BILLING_TEST_DATABASE_URL'];
if (!databaseUrl) {
  throw new Error('BILLING_TEST_DATABASE_URL is required');
}

const client = postgres(databaseUrl, { max: 4, prepare: false });
const runtimeClient = postgres(databaseUrl, { max: 4, prepare: false, connection: { role: 'tau_billing_runtime' } });
const database = drizzle(client, { schema });
const runtimeDatabase = drizzle(runtimeClient, { schema });
const policy = new BillingPolicyService({ database: runtimeDatabase });
const ledger = new CreditLedgerService({ database: runtimeDatabase }, policy);
const usage = new BillingUsageService(
  { database: runtimeDatabase },
  new ConfigService({
    BILLING_ENVIRONMENT: 'development',
    BILLING_USAGE_CURSOR_SECRET: 'payments-test-cursor-secret-is-at-least-32-bytes',
  }),
  ledger,
);
const requests: string[] = [];
const stripeAccountId = 'acct_payments_foundation';
let latestCustomerId = `cus_${randomUUID().replaceAll('-', '')}`;
let latestCustomerMetadata: Record<string, string> = {};
/** The contact fields of the last Customer create, as Stripe received them. */
let latestCustomerContact: { email?: string; name?: string } | undefined;
const latestCustomerAddress = {
  city: 'Wellington',
  country: 'NZ',
  line1: '1 Willis Street',
  line2: null,
  postal_code: '6011',
  state: null,
};
let taxCalculation:
  | {
      readonly id: string;
      readonly customerId: string;
      readonly productId: string;
      readonly reference: string;
      readonly amount: number;
    }
  | undefined;
let taxTransaction:
  | { readonly id: string; readonly calculationId: string; readonly reference: string; readonly postedAt: number }
  | undefined;
let paymentFixture:
  | { purchaseId: string; providerLegId: string; customerBindingId: string; customerId: string }
  | undefined;
let paymentStatus: 'requires_action' | 'succeeded' | 'requires_payment_method' | 'canceled' = 'succeeded';
let paymentCancelPosts = 0;
let failNextTaxTransaction = false;
/** Hosted Checkout Sessions the fixture created, keyed by id. */
const checkoutSessions = new Map<string, Record<string, unknown>>();
/** The form of the last Checkout Session create, as Stripe received it. */
let latestCheckoutCreate: URLSearchParams | undefined;
let checkoutExpirePosts = 0;
let paymentCreatePosts = 0;
let rejectPaymentCreate = false;
let taxTransactionPosts = 0;
let paymentIntentFixtureId = 'pi_foundation_paid';
let paymentChargeFixtureId = 'ch_foundation_paid';
let ambiguousCustomerSearch = false;
/** Milliseconds Stripe takes to answer a Customer create, so concurrent first purchases overlap it. */
let customerCreateLatency = 0;
/** Stripe fails Checkout Session creates with a 500, as when a create never completes. */
let checkoutCreateFails = false;
/** The `return_url` of the last Billing Portal session create, as Stripe received it. */
let latestPortalReturnUrl: string | undefined;
/** Stripe refuses Customer searches with a 429, as it refuses part of a burst of them. */
let customerSearchRateLimited = false;
// Hosted Checkout saves a card without setting the customer's invoice default.
let customerInvoiceDefaultCard = true;
const foundationCard = {
  id: 'pm_foundation',
  object: 'payment_method',
  type: 'card',
  card: { brand: 'visa', last4: '4242' },
};
let invoiceFixture:
  | {
      invoiceId: string;
      subscriptionId: string;
      customerId: string;
      paid: boolean;
      periodStart: number;
      periodEnd: number;
      subscriptionStatus?: 'active' | 'canceled';
      /** An unpaid invoice's status; `open` when unset. */
      unpaidStatus?: 'open' | 'void' | 'uncollectible' | 'draft';
      /** The invoice's `billing_reason`; `subscription_cycle` when unset. */
      billingReason?: 'subscription_cycle' | 'subscription_update';
    }
  | undefined;
/** Customers another Tau environment (or none) created, keyed by id: only their metadata is read. */
const foreignCustomers = new Map<string, Record<string, string>>();
/** Subscriptions with no paid-invoice fixture, keyed by id. */
const remoteSubscriptions = new Map<string, Record<string, unknown>>();
/** Objects Stripe no longer has, as after a test clock is deleted: every read of them answers 404. */
const missingObjects = new Set<string>();
const server = createServer((request, response) => {
  const url = new URL(request.url ?? '/', 'http://127.0.0.1');
  requests.push(`${request.method ?? ''} ${url.pathname}`);
  const sessionReply = (body: unknown): void => {
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify(body));
  };
  const objectId = url.pathname.split('/')[3] ?? '';
  if (request.method === 'GET' && missingObjects.has(objectId)) {
    response.writeHead(404, { 'content-type': 'application/json' });
    response.end(
      JSON.stringify({
        error: {
          type: 'invalid_request_error',
          code: 'resource_missing',
          param: 'id',
          message: `No such object: '${objectId}'`,
        },
      }),
    );
    return;
  }
  if (request.method === 'GET' && url.pathname === `/v1/customers/${objectId}` && foreignCustomers.has(objectId)) {
    sessionReply({
      id: objectId,
      object: 'customer',
      livemode: false,
      metadata: foreignCustomers.get(objectId),
    });
    return;
  }
  if (
    request.method === 'GET' &&
    url.pathname === `/v1/subscriptions/${objectId}` &&
    remoteSubscriptions.has(objectId)
  ) {
    sessionReply(remoteSubscriptions.get(objectId));
    return;
  }
  if (request.method === 'POST' && url.pathname === '/v1/checkout/sessions' && checkoutCreateFails) {
    request.resume();
    response.writeHead(500, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ error: { message: 'Checkout create failed', type: 'api_error' } }));
    return;
  }
  if (request.method === 'POST' && url.pathname === '/v1/billing_portal/sessions') {
    const chunks: string[] = [];
    request.setEncoding('utf8');
    request.on('data', (chunk: string) => chunks.push(chunk));
    request.on('end', () => {
      const form = new URLSearchParams(chunks.join(''));
      latestPortalReturnUrl = form.get('return_url') ?? undefined;
      const id = `bps_foundation_${randomUUID().replaceAll('-', '')}`;
      sessionReply({
        id,
        object: 'billing_portal.session',
        customer: form.get('customer'),
        livemode: false,
        return_url: latestPortalReturnUrl,
        url: `http://127.0.0.1:3000/portal/${id}`,
      });
    });
    return;
  }
  if (request.method === 'POST' && url.pathname === '/v1/checkout/sessions') {
    const chunks: string[] = [];
    request.setEncoding('utf8');
    request.on('data', (chunk: string) => chunks.push(chunk));
    request.on('end', () => {
      const form = new URLSearchParams(chunks.join(''));
      latestCheckoutCreate = form;
      const id = `cs_foundation_${randomUUID().replaceAll('-', '')}`;
      const session = {
        id,
        object: 'checkout.session',
        client_reference_id: form.get('client_reference_id'),
        customer: form.get('customer'),
        expires_at: 2_000_000_000,
        livemode: false,
        metadata: {},
        mode: form.get('mode'),
        payment_intent: null,
        payment_status: 'unpaid',
        status: 'open',
        subscription: null,
        url: `http://127.0.0.1:3000/checkout/${id}`,
      };
      checkoutSessions.set(id, session);
      sessionReply(session);
    });
    return;
  }
  const expiring = /^\/v1\/checkout\/sessions\/(?<id>cs_foundation_\w+)\/expire$/u.exec(url.pathname)?.groups?.['id'];
  if (request.method === 'POST' && expiring !== undefined && checkoutSessions.has(expiring)) {
    request.resume();
    checkoutExpirePosts += 1;
    const session = checkoutSessions.get(expiring) ?? {};
    session['status'] = 'expired';
    // Expiring a Session cancels the PaymentIntent a declined attempt left on it.
    if (session['payment_intent'] === paymentIntentFixtureId && paymentStatus !== 'succeeded') {
      paymentStatus = 'canceled';
    }
    sessionReply(session);
    return;
  }
  if (request.method === 'GET' && url.pathname === '/v1/checkout/sessions') {
    const customer = url.searchParams.get('customer');
    sessionReply({
      object: 'list',
      data: [...checkoutSessions.values()].filter((session) => customer === null || session['customer'] === customer),
      has_more: false,
      url: url.pathname,
    });
    return;
  }
  const sessionId = /^\/v1\/checkout\/sessions\/(?<id>cs_foundation_\w+)$/u.exec(url.pathname)?.groups?.['id'];
  if (request.method === 'GET' && sessionId !== undefined && checkoutSessions.has(sessionId)) {
    sessionReply(checkoutSessions.get(sessionId));
    return;
  }
  const lineItems = /^\/v1\/checkout\/sessions\/(?<id>cs_foundation_\w+)\/line_items$/u.exec(url.pathname)?.groups;
  const lineSession = checkoutSessions.get(lineItems?.['id'] ?? '');
  if (request.method === 'GET' && lineSession !== undefined) {
    sessionReply({
      object: 'list',
      data: [
        {
          id: 'li_foundation',
          object: 'item',
          amount_subtotal: lineSession['amount_subtotal'],
          amount_total: lineSession['amount_total'],
          currency: 'usd',
          price: { id: 'price_topup', object: 'price', product: 'prod_topup' },
          quantity: 1,
        },
      ],
      has_more: false,
      url: url.pathname,
    });
    return;
  }
  if (request.method === 'GET' && ['/v1/refunds', '/v1/disputes'].includes(url.pathname)) {
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ object: 'list', data: [], has_more: false, url: url.pathname }));
    return;
  }
  if (url.pathname === '/v1/customers' && request.method === 'POST') {
    const chunks: string[] = [];
    request.setEncoding('utf8');
    request.on('data', (chunk: string) => chunks.push(chunk));
    request.on('end', () => {
      const form = new URLSearchParams(chunks.join(''));
      latestCustomerId = `cus_${randomUUID().replaceAll('-', '')}`;
      latestCustomerMetadata = {
        tau_account_id: form.get('metadata[tau_account_id]') ?? '',
        tau_customer_binding_id: form.get('metadata[tau_customer_binding_id]') ?? '',
        tau_environment: form.get('metadata[tau_environment]') ?? '',
      };
      latestCustomerContact = { email: form.get('email') ?? undefined, name: form.get('name') ?? undefined };
      const customer = JSON.stringify({
        id: latestCustomerId,
        object: 'customer',
        address: latestCustomerAddress,
        livemode: false,
        metadata: latestCustomerMetadata,
      });
      setTimeout(() => {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(customer);
      }, customerCreateLatency);
    });
    return;
  }
  if (request.method === 'GET' && url.pathname === '/v1/customers/search' && customerSearchRateLimited) {
    response.writeHead(429, { 'content-type': 'application/json' });
    response.end(
      JSON.stringify({
        error: { type: 'invalid_request_error', code: 'rate_limit', message: 'Request rate limit exceeded.' },
      }),
    );
    return;
  }
  if (url.pathname === '/v1/tax/calculations' && request.method === 'POST') {
    const chunks: string[] = [];
    request.setEncoding('utf8');
    request.on('data', (chunk: string) => chunks.push(chunk));
    request.on('end', () => {
      const form = new URLSearchParams(chunks.join(''));
      taxCalculation = {
        id: `taxcalc_${randomUUID().replaceAll('-', '')}`,
        customerId: form.get('customer') ?? '',
        productId: form.get('line_items[0][product]') ?? '',
        reference: form.get('line_items[0][reference]') ?? '',
        amount: Number(form.get('line_items[0][amount]')),
      };
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify(taxCalculationObject()));
    });
    return;
  }
  const calculationId = /^\/v1\/tax\/calculations\/(?<id>[\w-]+)(?:\/line_items)?$/u.exec(url.pathname)?.groups?.['id'];
  if (calculationId !== undefined && taxCalculation?.id === calculationId) {
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(
      JSON.stringify(
        url.pathname.endsWith('/line_items')
          ? { object: 'list', data: [taxCalculationLine()], has_more: false, url: url.pathname }
          : taxCalculationObject(),
      ),
    );
    return;
  }
  if (url.pathname === '/v1/tax/transactions/create_from_calculation' && request.method === 'POST') {
    taxTransactionPosts += 1;
    if (failNextTaxTransaction) {
      failNextTaxTransaction = false;
      request.resume();
      response.writeHead(500, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ error: { type: 'api_error', message: 'fixture outage' } }));
      return;
    }
    const chunks: string[] = [];
    request.setEncoding('utf8');
    request.on('data', (chunk: string) => chunks.push(chunk));
    request.on('end', () => {
      const form = new URLSearchParams(chunks.join(''));
      taxTransaction = {
        id: `tax_${randomUUID().replaceAll('-', '')}`,
        calculationId: form.get('calculation') ?? '',
        reference: form.get('reference') ?? '',
        postedAt: Number(form.get('posted_at')),
      };
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify(taxTransactionObject()));
    });
    return;
  }
  const transactionId = /^\/v1\/tax\/transactions\/(?<id>[\w-]+)(?:\/line_items)?$/u.exec(url.pathname)?.groups?.['id'];
  if (transactionId !== undefined && taxTransaction?.id === transactionId) {
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(
      JSON.stringify(
        url.pathname.endsWith('/line_items')
          ? { object: 'list', data: [taxTransactionLine()], has_more: false, url: url.pathname }
          : taxTransactionObject(),
      ),
    );
    return;
  }
  const paymentIntent =
    paymentFixture === undefined
      ? undefined
      : {
          id: paymentIntentFixtureId,
          object: 'payment_intent',
          amount: 537,
          amount_capturable: 0,
          amount_received: paymentStatus === 'succeeded' ? 537 : 0,
          created: 1_788_650_000,
          currency: 'usd',
          customer: paymentFixture.customerId,
          latest_charge: paymentStatus === 'succeeded' ? paymentChargeFixtureId : null,
          livemode: false,
          metadata: {
            tau_purchase_id: paymentFixture.purchaseId,
            tau_provider_leg_id: paymentFixture.providerLegId,
            tau_customer_binding_id: paymentFixture.customerBindingId,
          },
          // A declined attempt detaches its method and records the decline.
          payment_method: paymentStatus === 'requires_payment_method' ? null : 'pm_foundation',
          last_payment_error:
            paymentStatus === 'requires_payment_method'
              ? { type: 'card_error', code: 'card_declined', payment_method: { id: 'pm_foundation' } }
              : null,
          status: paymentStatus,
        };
  if (request.method === 'GET' && url.pathname === '/v1/payment_intents/search') {
    // Search is eventually consistent; a create that just landed is not yet visible.
    sessionReply({ object: 'search_result', data: [], has_more: false, url: url.pathname });
    return;
  }
  if (request.method === 'POST' && url.pathname === '/v1/payment_intents') {
    paymentCreatePosts += 1;
  }
  if (request.method === 'POST' && url.pathname === '/v1/payment_intents' && rejectPaymentCreate) {
    request.resume();
    response.writeHead(400, { 'content-type': 'application/json' });
    response.end(
      JSON.stringify({
        error: { type: 'invalid_request_error', code: 'resource_missing', message: 'No such PaymentMethod' },
      }),
    );
    return;
  }
  if (
    request.method === 'POST' &&
    url.pathname === '/v1/payment_intents' &&
    paymentIntent !== undefined &&
    paymentStatus === 'requires_payment_method'
  ) {
    request.resume();
    response.writeHead(402, { 'content-type': 'application/json' });
    response.end(
      JSON.stringify({
        error: { type: 'card_error', code: 'card_declined', message: 'Declined', payment_intent: paymentIntent },
      }),
    );
    return;
  }
  if (
    request.method === 'POST' &&
    url.pathname === `/v1/payment_intents/${paymentIntentFixtureId}/cancel` &&
    paymentIntent !== undefined
  ) {
    request.resume();
    paymentCancelPosts += 1;
    paymentStatus = 'canceled';
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ ...paymentIntent, status: 'canceled' }));
    return;
  }
  const invoice = invoiceFixture;
  const invoicePaymentIntentId = invoice === undefined ? '' : `pi_${invoice.invoiceId}`;
  const invoiceChargeId = invoice === undefined ? '' : `ch_${invoice.invoiceId}`;
  const invoiceObject =
    invoice === undefined
      ? undefined
      : {
          id: invoice.invoiceId,
          object: 'invoice',
          amount_due: 2000,
          amount_paid: invoice.paid ? 2000 : 0,
          amount_remaining: invoice.paid ? 0 : 2000,
          attempt_count: invoice.paid ? 1 : 9,
          // Cancelling a subscription stops collection of its open invoices.
          auto_advance: invoice.paid || invoice.unpaidStatus === undefined,
          billing_reason: invoice.billingReason ?? 'subscription_cycle',
          currency: 'usd',
          customer: invoice.customerId,
          customer_address: latestCustomerAddress,
          livemode: false,
          parent: { type: 'subscription_details', subscription_details: { subscription: invoice.subscriptionId } },
          status: invoice.paid ? 'paid' : (invoice.unpaidStatus ?? 'open'),
          subtotal: 2000,
          total: 2000,
          automatic_tax: { status: 'complete' },
          total_taxes: [{ amount: 0 }],
        };
  const invoiceLine =
    invoice === undefined
      ? undefined
      : {
          id: `il_${invoice.invoiceId}`,
          object: 'line_item',
          amount: 2000,
          amount_excluding_tax: 2000,
          currency: 'usd',
          parent: {
            type: 'subscription_item_details',
            subscription_item_details: {
              proration: false,
              subscription: invoice.subscriptionId,
              subscription_item: 'si_foundation',
            },
          },
          period: { start: invoice.periodStart, end: invoice.periodEnd },
          pricing: { type: 'price_details', price_details: { price: 'price_monthly', product: 'prod_monthly' } },
          quantity: 1,
          subtotal: 2000,
        };
  const body =
    url.pathname === '/v1/customers/search'
      ? {
          object: 'search_result',
          data: ambiguousCustomerSearch
            ? [
                { id: 'cus_ambiguous_1', object: 'customer', livemode: false, metadata: {} },
                { id: 'cus_ambiguous_2', object: 'customer', livemode: false, metadata: {} },
              ]
            : [{ id: latestCustomerId, object: 'customer', livemode: false, metadata: latestCustomerMetadata }],
          has_more: false,
        }
      : url.pathname === `/v1/customers/${latestCustomerId}`
        ? {
            id: latestCustomerId,
            object: 'customer',
            address: latestCustomerAddress,
            deleted: false,
            livemode: false,
            metadata: latestCustomerMetadata,
            invoice_settings: {
              default_payment_method: customerInvoiceDefaultCard
                ? { ...foundationCard, customer: latestCustomerId }
                : null,
            },
          }
        : url.pathname === '/v1/payment_methods'
          ? {
              object: 'list',
              data: [{ ...foundationCard, customer: latestCustomerId }],
              has_more: false,
              url: '/v1/payment_methods',
            }
          : url.pathname === '/v1/payment_intents' && paymentIntent !== undefined
            ? paymentIntent
            : url.pathname === `/v1/payment_intents/${paymentIntentFixtureId}` && paymentIntent !== undefined
              ? paymentIntent
              : invoice !== undefined && url.pathname === `/v1/invoices/${invoice.invoiceId}`
                ? invoiceObject
                : invoice !== undefined && url.pathname === `/v1/invoices/${invoice.invoiceId}/lines`
                  ? {
                      object: 'list',
                      data: [invoiceLine],
                      has_more: false,
                      url: `/v1/invoices/${invoice.invoiceId}/lines`,
                    }
                  : invoice !== undefined && url.pathname === '/v1/invoice_payments'
                    ? {
                        object: 'list',
                        data: invoice.paid
                          ? [
                              {
                                id: `inpay_${invoice.invoiceId}`,
                                object: 'invoice_payment',
                                amount_paid: 2000,
                                currency: 'usd',
                                payment: { type: 'payment_intent', payment_intent: invoicePaymentIntentId },
                                status: 'paid',
                                status_transitions: { canceled_at: null, paid_at: 1_788_650_100 },
                              },
                            ]
                          : [],
                        has_more: false,
                        url: '/v1/invoice_payments',
                      }
                    : invoice !== undefined && url.pathname === `/v1/subscriptions/${invoice.subscriptionId}`
                      ? {
                          id: invoice.subscriptionId,
                          object: 'subscription',
                          customer: invoice.customerId,
                          livemode: false,
                          status: invoice.subscriptionStatus ?? 'active',
                          cancel_at_period_end: false,
                          canceled_at: invoice.subscriptionStatus === 'canceled' ? 1_788_650_200 : null,
                          ended_at: invoice.subscriptionStatus === 'canceled' ? 1_788_650_200 : null,
                          items: {
                            object: 'list',
                            data: [{ id: 'si_foundation', price: { id: 'price_monthly', product: 'prod_monthly' } }],
                            has_more: false,
                            url: '/v1/subscription_items',
                          },
                        }
                      : url.pathname === `/v1/payment_intents/${invoicePaymentIntentId}` && invoice !== undefined
                        ? {
                            id: invoicePaymentIntentId,
                            object: 'payment_intent',
                            amount: 2000,
                            amount_capturable: 0,
                            amount_received: 2000,
                            created: 1_788_650_000,
                            currency: 'usd',
                            customer: invoice.customerId,
                            latest_charge: invoiceChargeId,
                            livemode: false,
                            metadata: {},
                            payment_method: 'pm_invoice',
                            status: 'succeeded',
                          }
                        : url.pathname === `/v1/charges/${invoiceChargeId}` && invoice !== undefined
                          ? {
                              id: invoiceChargeId,
                              object: 'charge',
                              amount: 2000,
                              amount_captured: 2000,
                              amount_refunded: 0,
                              created: 1_788_650_001,
                              currency: 'usd',
                              customer: invoice.customerId,
                              livemode: false,
                              paid: true,
                              payment_intent: invoicePaymentIntentId,
                              payment_method: 'pm_invoice',
                              payment_method_details: { card: { brand: 'visa', last4: '4242' } },
                              refunded: false,
                              status: 'succeeded',
                            }
                          : url.pathname === `/v1/charges/${paymentChargeFixtureId}`
                            ? {
                                id: paymentChargeFixtureId,
                                object: 'charge',
                                amount: 537,
                                amount_captured: 537,
                                amount_refunded: 0,
                                created: 1_788_650_001,
                                currency: 'usd',
                                customer: paymentFixture?.customerId,
                                livemode: false,
                                paid: true,
                                payment_intent: paymentIntentFixtureId,
                                payment_method: 'pm_foundation',
                                payment_method_details: { card: { brand: 'visa', last4: '4242' } },
                                refunded: false,
                                status: 'succeeded',
                              }
                            : {
                                error: {
                                  message: `Missing fixture for ${url.pathname}`,
                                  type: 'invalid_request_error',
                                },
                              };
  const responseBody = body ?? {
    error: { message: `Incomplete fixture for ${url.pathname}`, type: 'invalid_request_error' },
  };
  response.writeHead('error' in responseBody ? 404 : 200, { 'content-type': 'application/json' });
  response.end(JSON.stringify(responseBody));
});

function taxCalculationObject() {
  const value = taxCalculation!;
  return {
    id: value.id,
    object: 'tax.calculation',
    amount_total: value.amount,
    currency: 'usd',
    customer: value.customerId,
    customer_details: { address: latestCustomerAddress, address_source: 'billing' },
    expires_at: 2_000_000_000,
    livemode: false,
    tax_amount_exclusive: 0,
    tax_amount_inclusive: 0,
  };
}

function taxCalculationLine() {
  const value = taxCalculation!;
  return {
    id: `taxli_${value.id}`,
    object: 'tax.calculation_line_item',
    amount: value.amount,
    amount_tax: 0,
    livemode: false,
    product: value.productId,
    quantity: 1,
    reference: value.reference,
    tax_behavior: 'exclusive',
  };
}

function taxTransactionObject() {
  const value = taxTransaction!;
  return {
    id: value.id,
    object: 'tax.transaction',
    currency: 'usd',
    customer: taxCalculation?.customerId,
    customer_details: { address: latestCustomerAddress, address_source: 'billing', tax_ids: [] },
    livemode: false,
    posted_at: value.postedAt,
    reference: value.reference,
    type: 'transaction',
  };
}

function taxTransactionLine() {
  const value = taxCalculation!;
  return {
    id: `taxli_${taxTransaction?.id ?? 'missing'}`,
    object: 'tax.transaction_line_item',
    amount: value.amount,
    amount_tax: 0,
    livemode: false,
    tax_behavior: 'exclusive',
    tax_code: 'txcd_10103000',
    type: 'transaction',
  };
}

let payments: BillingPaymentsService;
let fixtureStripe: ReturnType<typeof createBillingStripeClient>;

beforeAll(async () => {
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('Stripe fixture address is unavailable');
  }
  fixtureStripe = createBillingStripeClient({
    secretKey: 'sk_test_fixture',
    fixtureUrl: `http://127.0.0.1:${(address satisfies AddressInfo).port}/`,
  });
  payments = new BillingPaymentsService(
    { database: runtimeDatabase },
    fixtureStripe,
    fixtureStripe,
    {
      environment: 'development',
      stripeAccountId: exampleId(stripeAccountIdSchema, stripeAccountId),
      livemode: false,
      uiOrigin: 'http://127.0.0.1:3000',
      webhookSecret: 'whsec_fixture_1234567890',
      collection: {
        kind: 'local_fixture',
        monthlyPriceId: exampleId(stripePriceIdSchema, 'price_monthly'),
        topupProductId: exampleId(stripeProductIdSchema, 'prod_topup'),
      },
    },
    policy,
    ledger,
    new BillingCashService({ database: runtimeDatabase }, fixtureStripe, ledger, {
      environment: 'development',
      stripeAccountId: exampleId(stripeAccountIdSchema, stripeAccountId),
      livemode: false,
    }),
  );
  await seedBillingFixturePolicy({
    database,
    activationId: `payment-${randomUUID()}`,
    policy: {
      schemaVersion: 1,
      environment: 'development',
      policyVersion: `payments-${randomUUID()}`,
      markupBps: 0,
      fleet: { minimumSchemaVersion: 1, meterContractIds: [] },
      rates: [],
      routes: [],
      offers: [
        {
          offerId: 'pro-monthly',
          kind: 'pro_monthly',
          currency: 'usd',
          principalMinor: '2000',
          grantCreditAtoms: '20000000',
          ceilingCreditAtoms: '40000000',
        },
        {
          offerId: 'top-up',
          kind: 'top_up',
          currency: 'usd',
          minimumPrincipalMinor: '500',
          maximumPrincipalMinor: '500000',
          creditAtomsPerPrincipalMinor: '10000',
        },
      ],
      promotionalIssuance: { enabled: false, budgetCreditAtoms: '0', offer: null },
    },
  });
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => {
      if (error === undefined) {
        resolve();
      } else {
        reject(error);
      }
    });
  });
  await Promise.all([client.end(), runtimeClient.end()]);
});

describe('billing payments PostgreSQL foundation', () => {
  it('creates the first financial owner and converges a concurrent Customer and purchase request', async () => {
    const userId = testUserId(randomUUID());
    const requestId = randomUUID();
    await database
      .insert(user)
      .values({ id: userId, name: 'Payment Foundation', email: `${userId}@test.invalid`, emailVerified: true });
    const input: Parameters<BillingPaymentsService['prepareTopup']>[1] = {
      requestId: exampleId(paymentRequestIdSchema, requestId),
      returnPath: '/settings/billing',
      amountMinor: '537',
      method: 'checkout',
    };
    const settled = await Promise.allSettled([
      payments.prepareTopup(userId, input),
      payments.prepareTopup(userId, input),
    ]);
    const fulfilled = settled.filter((result) => result.status === 'fulfilled');
    expect(fulfilled.length).toBeGreaterThanOrEqual(1);
    const [owner] = await database
      .select()
      .from(billingOwnerBinding)
      .where(and(eq(billingOwnerBinding.authUserId, userId), eq(billingOwnerBinding.environment, 'development')));
    expect(owner).toBeDefined();
    const [binding] = await database
      .select()
      .from(billingStripeCustomer)
      .where(eq(billingStripeCustomer.accountId, owner!.accountId));
    expect(binding?.stripeCustomerId).toBe(latestCustomerId);
    // Stripe addresses receipts, invoices and the portal to the owner; the leg keeps the same request for a replay.
    const contact = { email: `${userId}@test.invalid`, name: 'Payment Foundation' };
    expect(latestCustomerContact).toStrictEqual(contact);
    const [customerLeg] = await database
      .select()
      .from(billingProviderLeg)
      .where(and(eq(billingProviderLeg.customerBindingId, binding!.id), eq(billingProviderLeg.kind, 'customer')));
    expect(customerLeg?.request).toMatchObject({
      ...contact,
      metadata: { tau_account_id: owner!.accountId, tau_customer_binding_id: binding!.id },
    });
    const purchases = await database
      .select()
      .from(billingPurchase)
      .where(and(eq(billingPurchase.accountId, owner!.accountId), eq(billingPurchase.requestId, requestId)));
    expect(purchases).toHaveLength(1);
    expect(requests.filter((request) => request === 'POST /v1/customers')).toHaveLength(1);
  });

  // Staging, 2026-10-09: 50 concurrent first top-ups answered one 200, 47 409s and two 500s.
  it('should answer concurrent first top-ups with one prepared action and typed conflicts only', async () => {
    const userId = testUserId(randomUUID());
    await database
      .insert(user)
      .values({ id: userId, name: 'Concurrent Top-ups', email: `${userId}@test.invalid`, emailVerified: true });
    const posts = requests.filter((request) => request === 'POST /v1/customers').length;
    const searches = requests.filter((request) => request === 'GET /v1/customers/search').length;
    // Stripe takes a moment to create the Customer, and refuses the burst of searches waiting requests would send.
    customerCreateLatency = 250;
    customerSearchRateLimited = true;
    const settled = await Promise.allSettled(
      Array.from({ length: 50 }, async () =>
        payments.prepareTopup(userId, {
          requestId: exampleId(paymentRequestIdSchema, randomUUID()),
          returnPath: '/settings/billing',
          amountMinor: '537',
          method: 'checkout',
        }),
      ),
    ).finally(() => {
      customerCreateLatency = 0;
      customerSearchRateLimited = false;
    });
    const answers = settled.map((result) => {
      if (result.status === 'fulfilled') {
        return result.value.state;
      }
      const reason: unknown = result.reason;
      if (!(reason instanceof ConflictException)) {
        return reason;
      }
      const body = reason.getResponse();
      return typeof body === 'object' && 'code' in body ? body.code : body;
    });
    expect(answers.filter((answer) => answer === 'prepared')).toHaveLength(1);
    // Requests that arrive while the Customer create is in flight are refused before any search.
    expect(answers).toContain('customer_creation_outcome_unknown');
    expect(
      answers.filter(
        (answer) =>
          answer !== 'prepared' &&
          answer !== 'action_already_pending' &&
          answer !== 'customer_creation_outcome_unknown',
      ),
    ).toEqual([]);
    const [owner] = await database
      .select()
      .from(billingOwnerBinding)
      .where(and(eq(billingOwnerBinding.authUserId, userId), eq(billingOwnerBinding.environment, 'development')));
    const purchases = await database
      .select()
      .from(billingPurchase)
      .where(eq(billingPurchase.accountId, owner?.accountId ?? ''));
    expect(purchases.map((purchase) => purchase.state)).toEqual(['prepared']);
    expect(requests.filter((request) => request === 'POST /v1/customers')).toHaveLength(posts + 1);
    // A request that finds the Customer still being created answers without asking Stripe for it.
    expect(requests.filter((request) => request === 'GET /v1/customers/search')).toHaveLength(searches);
  });

  it('reclaims expired source and inbox leases with a new generation and rejects a stale claimant write', async () => {
    const sourceId = randomUUID();
    const inboxId = randomUUID();
    await database.insert(billingStripeSource).values({
      id: sourceId,
      environment: 'development',
      stripeAccountId,
      livemode: false,
      sourceType: 'future.source',
      sourceId: `src_${sourceId}`,
      state: 'processing',
      generation: 7n,
      leaseUntil: sql`transaction_timestamp() - interval '1 second'`,
      nextAttemptAt: sql`transaction_timestamp() - interval '1 second'`,
    });
    await database.insert(stripeEventInbox).values({
      id: inboxId,
      eventId: `evt_${inboxId}`,
      environment: 'development',
      stripeAccountId,
      livemode: false,
      apiVersion: '2026-07-29.dahlia',
      eventType: 'future.event',
      sourceType: 'future.source',
      sourceId: `src_${sourceId}`,
      eventCreatedAt: new Date(),
      payloadDigest: 'a'.repeat(64),
      evidence: {},
      state: 'processing',
      claimGeneration: 4n,
      leaseUntil: sql`transaction_timestamp() - interval '1 second'`,
      nextAttemptAt: sql`transaction_timestamp() - interval '1 second'`,
    });
    await payments.recoverPayments({ environment: 'development', limit: 1 });
    const [source] = await database.select().from(billingStripeSource).where(eq(billingStripeSource.id, sourceId));
    const [inbox] = await database.select().from(stripeEventInbox).where(eq(stripeEventInbox.id, inboxId));
    // A source type with no fulfilment action is reclaimed under a new generation and finished, not re-queued.
    expect(source).toMatchObject({ generation: 8n, state: 'done', errorCode: null });
    expect(inbox).toMatchObject({ claimGeneration: 5n, state: 'done' });
    const stale = await database
      .update(billingStripeSource)
      .set({ state: 'done' })
      .where(
        and(
          eq(billingStripeSource.id, sourceId),
          eq(billingStripeSource.generation, 7n),
          eq(billingStripeSource.state, 'processing'),
        ),
      )
      .returning({ id: billingStripeSource.id });
    expect(stale).toHaveLength(0);
  });

  it('routes refund-family sources to charge reconciliation and retries an unreadable refund', async () => {
    const chargeSource = randomUUID();
    const refundSource = randomUUID();
    const due = {
      environment: 'development',
      stripeAccountId,
      livemode: false,
      state: 'pending',
      nextAttemptAt: sql`transaction_timestamp() - interval '1 second'`,
    } as const;
    await database.insert(billingStripeSource).values([
      // A charge with no fulfilled cause: its purchase's own qualification applies any refund later.
      { id: chargeSource, sourceType: 'charge', sourceId: `ch_unowned_${chargeSource}`, ...due },
      // The fixture cannot read this refund, so the source must stay queued rather than finish unapplied.
      { id: refundSource, sourceType: 'refund', sourceId: `re_unreadable_${refundSource}`, ...due },
    ]);
    const result = await payments.recoverPayments({ environment: 'development', limit: 100 });
    expect(result.processed).toContain(chargeSource);
    expect(result.failed).toContain(refundSource);
    const rows = await database
      .select()
      .from(billingStripeSource)
      .where(inArray(billingStripeSource.id, [chargeSource, refundSource]));
    expect(rows.find((row) => row.id === chargeSource)).toMatchObject({ state: 'done' });
    expect(rows.find((row) => row.id === refundSource)).toMatchObject({ state: 'pending' });
  });

  it('retains an ambiguous Customer intent for attention without another provider POST', async () => {
    const userId = testUserId(randomUUID());
    await database
      .insert(user)
      .values({ id: userId, name: 'Ambiguous Customer', email: `${userId}@test.invalid`, emailVerified: true });
    const accountId = await ledger.ensureAccountBinding({ environment: 'development', authUserId: userId });
    const bindingId = randomUUID();
    const legId = randomUUID();
    await database.insert(billingStripeCustomer).values({
      id: bindingId,
      accountId,
      environment: 'development',
      stripeAccountId,
      livemode: false,
    });
    await database.insert(billingProviderLeg).values({
      id: legId,
      accountId,
      environment: 'development',
      customerBindingId: bindingId,
      kind: 'customer',
      requestId: `customer:${bindingId}`,
      requestHash: 'c'.repeat(64),
      request: { metadata: { tau_account_id: accountId, tau_customer_binding_id: bindingId } },
      idempotencyKey: `tau:${legId}`,
      state: 'dispatched',
      dispatchStartedAt: new Date(),
    });
    const postsBefore = requests.filter((request) => request === 'POST /v1/customers').length;
    ambiguousCustomerSearch = true;
    try {
      const outcome = await payments
        .prepareTopup(userId, {
          requestId: exampleId(paymentRequestIdSchema, randomUUID()),
          returnPath: '/settings/billing',
          amountMinor: '537',
          method: 'checkout',
        })
        .catch((error: unknown) => error);
      expect(outcome).toBeInstanceOf(ConflictException);
      expect((outcome as ConflictException).getResponse()).toEqual({ code: 'customer_creation_outcome_unknown' });
    } finally {
      ambiguousCustomerSearch = false;
    }
    expect(requests.filter((request) => request === 'POST /v1/customers')).toHaveLength(postsBefore);
    const [binding] = await database
      .select()
      .from(billingStripeCustomer)
      .where(eq(billingStripeCustomer.id, bindingId));
    expect(binding?.stripeCustomerId).toBeNull();
    expect(await database.select().from(billingPurchase).where(eq(billingPurchase.accountId, accountId))).toHaveLength(
      0,
    );
  });

  it('charges a Checkout-saved card that is not the invoice default', async () => {
    const userId = testUserId(randomUUID());
    await database
      .insert(user)
      .values({ id: userId, name: 'Checkout Saved Card', email: `${userId}@test.invalid`, emailVerified: true });
    customerInvoiceDefaultCard = false;
    try {
      const prepared = await payments.prepareTopup(userId, {
        requestId: exampleId(paymentRequestIdSchema, randomUUID()),
        returnPath: '/settings/billing',
        amountMinor: '537',
        method: 'saved_card',
      });
      expect(prepared.frozen?.paymentMethod).toMatchObject({ brand: 'visa', last4: '4242' });
    } finally {
      customerInvoiceDefaultCard = true;
    }
  });

  it('retains verified cash as paid_unfulfilled when its grant fails and grants it once on recovery', async () => {
    const userId = testUserId(randomUUID());
    await database
      .insert(user)
      .values({ id: userId, name: 'Payment Recovery', email: `${userId}@test.invalid`, emailVerified: true });
    const prepared = await payments.prepareTopup(userId, {
      requestId: exampleId(paymentRequestIdSchema, randomUUID()),
      returnPath: '/settings/billing',
      amountMinor: '537',
      method: 'saved_card',
    });
    const [owner] = await database
      .select()
      .from(billingOwnerBinding)
      .where(and(eq(billingOwnerBinding.authUserId, userId), eq(billingOwnerBinding.environment, 'development')));
    const [purchase] = await database.select().from(billingPurchase).where(eq(billingPurchase.id, prepared.actionId));
    const [leg] = await database
      .select()
      .from(billingProviderLeg)
      .where(eq(billingProviderLeg.purchaseId, prepared.actionId));
    if (owner === undefined || purchase === undefined || leg === undefined) {
      throw new Error('Prepared payment fixture is incomplete');
    }
    const [binding] = await database
      .select()
      .from(billingStripeCustomer)
      .where(eq(billingStripeCustomer.id, leg.customerBindingId));
    if (binding?.stripeCustomerId === null || binding?.stripeCustomerId === undefined) {
      throw new Error('Prepared customer fixture is incomplete');
    }
    paymentFixture = {
      purchaseId: purchase.id,
      providerLegId: leg.id,
      customerBindingId: leg.customerBindingId,
      customerId: binding.stripeCustomerId,
    };
    paymentStatus = 'succeeded';
    await payments.confirmAction(userId, exampleId(paymentActionIdSchema, purchase.id));
    const sourceId = randomUUID();
    const inboxId = randomUUID();
    await database.insert(billingStripeSource).values({
      id: sourceId,
      environment: 'development',
      stripeAccountId,
      livemode: false,
      sourceType: 'payment_intent',
      sourceId: 'pi_foundation_paid',
    });
    await database.insert(stripeEventInbox).values({
      id: inboxId,
      eventId: `evt_${inboxId}`,
      environment: 'development',
      stripeAccountId,
      livemode: false,
      apiVersion: '2026-07-29.dahlia',
      eventType: 'payment_intent.succeeded',
      sourceType: 'payment_intent',
      sourceId: 'pi_foundation_paid',
      eventCreatedAt: new Date('2026-09-06T00:00:00.000Z'),
      payloadDigest: 'b'.repeat(64),
      evidence: {},
    });
    await database
      .update(creditAccount)
      .set({ purchasedAtoms: 9_223_372_036_854_775_807n })
      .where(eq(creditAccount.id, owner.accountId));
    await payments.recoverPayments({ environment: 'development', limit: 1 });
    const [retained] = await database.select().from(billingPurchase).where(eq(billingPurchase.id, purchase.id));
    expect(retained).toMatchObject({
      state: 'paid_unfulfilled',
      paymentIntentId: 'pi_foundation_paid',
      chargeId: 'ch_foundation_paid',
    });
    expect(retained?.receiptId).toBeNull();
    await database
      .update(creditAccount)
      .set({ purchasedAtoms: 9_223_372_036_854_775_807n - purchase.creditAtoms })
      .where(eq(creditAccount.id, owner.accountId));
    await database
      .update(billingStripeSource)
      .set({ state: 'pending', nextAttemptAt: sql`transaction_timestamp() - interval '1 second'` })
      .where(eq(billingStripeSource.id, sourceId));
    await database
      .update(stripeEventInbox)
      .set({ state: 'pending', nextAttemptAt: sql`transaction_timestamp() - interval '1 second'` })
      .where(eq(stripeEventInbox.id, inboxId));
    const recovery = await payments.recoverPayments({ environment: 'development', limit: 1 });
    const [fulfilled] = await database.select().from(billingPurchase).where(eq(billingPurchase.id, purchase.id));
    const cashClaims = await database.execute(sql`select state, generation::text, error_code,
      lease_until > clock_timestamp() as lease_live from billing.billing_stripe_source
      where environment = 'development' and stripe_account_id = ${stripeAccountId} and livemode = false
        and source_type = 'cash_charge' and source_id = 'ch_foundation_paid'`);
    expect(fulfilled?.state, JSON.stringify({ recovery, cashClaims, requests: requests.slice(-20) })).toBe('fulfilled');
    expect(fulfilled?.receiptId).not.toBeNull();
    const receipts = await database.execute(
      sql`select count(*)::int as count from billing.credit_transaction where purchase_id = ${purchase.id}`,
    );
    expect(receipts[0]?.['count']).toBe(1);

    paymentIntentFixtureId = 'pi_foundation_excess';
    paymentChargeFixtureId = 'ch_foundation_excess';
    const excessSourceId = randomUUID();
    const excessInboxId = randomUUID();
    await database.insert(billingStripeSource).values({
      id: excessSourceId,
      environment: 'development',
      stripeAccountId,
      livemode: false,
      sourceType: 'payment_intent',
      sourceId: paymentIntentFixtureId,
    });
    await database.insert(stripeEventInbox).values({
      id: excessInboxId,
      eventId: `evt_${excessInboxId}`,
      environment: 'development',
      stripeAccountId,
      livemode: false,
      apiVersion: '2026-07-29.dahlia',
      eventType: 'payment_intent.succeeded',
      sourceType: 'payment_intent',
      sourceId: paymentIntentFixtureId,
      eventCreatedAt: new Date('2026-09-06T00:01:00.000Z'),
      payloadDigest: 'c'.repeat(64),
      evidence: {},
    });
    expect(await payments.recoverPayments({ environment: 'development', limit: 1 })).toMatchObject({
      processed: [],
      pending: [excessSourceId],
      failed: [],
    });
    expect(
      await database.select().from(creditTransaction).where(eq(creditTransaction.purchaseId, purchase.id)),
    ).toHaveLength(1);
    paymentIntentFixtureId = 'pi_foundation_paid';
    paymentChargeFixtureId = 'ch_foundation_paid';
  });

  it('fails a declined saved-card top-up once, cancels its PaymentIntent, and lets the customer buy again', async () => {
    const userId = testUserId(randomUUID());
    await database
      .insert(user)
      .values({ id: userId, name: 'Declined Card', email: `${userId}@test.invalid`, emailVerified: true });
    const prepared = await payments.prepareTopup(userId, {
      requestId: exampleId(paymentRequestIdSchema, randomUUID()),
      returnPath: '/settings/billing',
      amountMinor: '537',
      method: 'saved_card',
    });
    const [leg] = await database
      .select()
      .from(billingProviderLeg)
      .where(eq(billingProviderLeg.purchaseId, prepared.actionId));
    const [binding] = await database
      .select()
      .from(billingStripeCustomer)
      .where(eq(billingStripeCustomer.id, leg?.customerBindingId ?? ''));
    if (leg === undefined || binding?.stripeCustomerId === null || binding?.stripeCustomerId === undefined) {
      throw new Error('Decline fixture is incomplete');
    }
    paymentFixture = {
      purchaseId: prepared.actionId,
      providerLegId: leg.id,
      customerBindingId: leg.customerBindingId,
      customerId: binding.stripeCustomerId,
    };
    paymentIntentFixtureId = `pi_declined_${randomUUID().replaceAll('-', '')}`;
    paymentStatus = 'requires_payment_method';
    paymentCancelPosts = 0;
    try {
      await expect(payments.confirmAction(userId, prepared.actionId)).resolves.toMatchObject({ state: 'failed' });
      expect(paymentCancelPosts).toBe(1);
      const [closed] = await database.select().from(billingProviderLeg).where(eq(billingProviderLeg.id, leg.id));
      expect(closed).toMatchObject({
        state: 'no_charge',
        providerObjectId: paymentIntentFixtureId,
        noChargeEvidence: { status: 'canceled', amountReceived: '0' },
      });
      // The failed attempt no longer holds the account's single active purchase.
      await expect(
        payments.prepareTopup(userId, {
          requestId: exampleId(paymentRequestIdSchema, randomUUID()),
          returnPath: '/settings/billing',
          amountMinor: '537',
          method: 'saved_card',
        }),
      ).resolves.toMatchObject({ state: 'prepared' });
    } finally {
      paymentStatus = 'succeeded';
      paymentIntentFixtureId = 'pi_foundation_paid';
    }
  });

  it('commits the Tax Transaction when a paid top-up is recovered after failing before tax', async () => {
    const userId = testUserId(randomUUID());
    await database
      .insert(user)
      .values({ id: userId, name: 'Tax Recovery', email: `${userId}@test.invalid`, emailVerified: true });
    const prepared = await payments.prepareTopup(userId, {
      requestId: exampleId(paymentRequestIdSchema, randomUUID()),
      returnPath: '/settings/billing',
      amountMinor: '537',
      method: 'saved_card',
    });
    const [leg] = await database
      .select()
      .from(billingProviderLeg)
      .where(eq(billingProviderLeg.purchaseId, prepared.actionId));
    const [binding] = await database
      .select()
      .from(billingStripeCustomer)
      .where(eq(billingStripeCustomer.id, leg?.customerBindingId ?? ''));
    if (leg === undefined || binding?.stripeCustomerId === null || binding?.stripeCustomerId === undefined) {
      throw new Error('Tax recovery fixture is incomplete');
    }
    const suffix = randomUUID().replaceAll('-', '');
    paymentFixture = {
      purchaseId: prepared.actionId,
      providerLegId: leg.id,
      customerBindingId: leg.customerBindingId,
      customerId: binding.stripeCustomerId,
    };
    paymentIntentFixtureId = `pi_tax_${suffix}`;
    paymentChargeFixtureId = `ch_tax_${suffix}`;
    paymentStatus = 'succeeded';
    try {
      await payments.confirmAction(userId, prepared.actionId);
      // Only this source is due, so each bounded pass works on it alone.
      await database
        .update(billingStripeSource)
        .set({ nextAttemptAt: new Date('9999-12-31T00:00:00Z') })
        .where(eq(billingStripeSource.stripeAccountId, stripeAccountId));
      await database
        .update(billingProviderLeg)
        .set({ nextAttemptAt: new Date('9999-12-31T00:00:00Z') })
        .where(eq(billingProviderLeg.environment, 'development'));
      const sourceId = randomUUID();
      await database.insert(billingStripeSource).values({
        id: sourceId,
        environment: 'development',
        stripeAccountId,
        livemode: false,
        sourceType: 'payment_intent',
        sourceId: paymentIntentFixtureId,
      });
      await database.insert(stripeEventInbox).values({
        id: randomUUID(),
        eventId: `evt_${suffix}`,
        environment: 'development',
        stripeAccountId,
        livemode: false,
        apiVersion: '2026-07-29.dahlia',
        eventType: 'payment_intent.succeeded',
        sourceType: 'payment_intent',
        sourceId: paymentIntentFixtureId,
        eventCreatedAt: new Date('2026-09-06T00:02:00.000Z'),
        payloadDigest: 'd'.repeat(64),
        evidence: {},
      });
      const posts = taxTransactionPosts;
      failNextTaxTransaction = true;
      const recovery = await payments.recoverPayments({ environment: 'development', limit: 1 });
      expect(recovery.failed).toContain(sourceId);
      const [retained] = await database.select().from(billingPurchase).where(eq(billingPurchase.id, prepared.actionId));
      expect(retained?.state).toBe('paid_unfulfilled');
      await database
        .update(billingStripeSource)
        .set({ nextAttemptAt: sql`transaction_timestamp() - interval '1 second'` })
        .where(eq(billingStripeSource.id, sourceId));
      await database
        .update(stripeEventInbox)
        .set({ nextAttemptAt: sql`transaction_timestamp() - interval '1 second'` })
        .where(eq(stripeEventInbox.sourceId, paymentIntentFixtureId));
      await payments.recoverPayments({ environment: 'development', limit: 1 });
      const [fulfilled] = await database
        .select()
        .from(billingPurchase)
        .where(eq(billingPurchase.id, prepared.actionId));
      expect(fulfilled?.state).toBe('fulfilled');
      expect(taxTransactionPosts).toBe(posts + 2);
      // The retry recorded the committed Tax Transaction, never a permanent incomplete-source gap.
      const gaps = await database
        .select()
        .from(schema.billingFinancialCase)
        .where(
          and(
            eq(schema.billingFinancialCase.kind, 'tax_incomplete_source'),
            eq(schema.billingFinancialCase.sourceId, paymentChargeFixtureId),
          ),
        );
      expect(gaps).toEqual([]);
    } finally {
      paymentIntentFixtureId = 'pi_foundation_paid';
      paymentChargeFixtureId = 'ch_foundation_paid';
    }
  });

  it('lets a customer cancel an abandoned Pro Checkout and subscribe again', async () => {
    const userId = testUserId(randomUUID());
    await database
      .insert(user)
      .values({ id: userId, name: 'Abandoned Pro', email: `${userId}@test.invalid`, emailVerified: true });
    const request = () => ({
      requestId: exampleId(paymentRequestIdSchema, randomUUID()),
      returnPath: '/settings/billing',
    });
    const first = await payments.prepareSubscription(userId, request());
    expect(first).toMatchObject({ state: 'redirect_required' });
    await expect(payments.prepareSubscription(userId, request())).rejects.toMatchObject({
      response: { code: 'action_already_pending' },
    });
    const posts = checkoutExpirePosts;
    await expect(payments.cancelAction(userId, first.actionId)).resolves.toMatchObject({
      state: 'canceled',
      redirectUrl: null,
    });
    expect(checkoutExpirePosts).toBe(posts + 1);
    const [closed] = await database
      .select()
      .from(billingProviderLeg)
      .where(eq(billingProviderLeg.subscriptionId, first.actionId));
    expect(closed).toMatchObject({
      state: 'expired',
      terminalEvidence: { version: 'stripe-subscription-checkout-expired-v1' },
    });
    // Cancelling again is a replay, not a second Stripe write.
    await expect(payments.cancelAction(userId, first.actionId)).resolves.toMatchObject({ state: 'canceled' });
    expect(checkoutExpirePosts).toBe(posts + 1);
    const second = await payments.prepareSubscription(userId, request());
    expect(second).toMatchObject({ state: 'redirect_required' });
    expect(second.actionId).not.toBe(first.actionId);
  });

  it('fails a hosted top-up whose Checkout expired and lets the customer buy again', async () => {
    const userId = testUserId(randomUUID());
    await database
      .insert(user)
      .values({ id: userId, name: 'Expired Checkout', email: `${userId}@test.invalid`, emailVerified: true });
    const topup = (): { requestId: PaymentRequestId; returnPath: string; amountMinor: string; method: 'checkout' } => ({
      requestId: exampleId(paymentRequestIdSchema, randomUUID()),
      returnPath: '/settings/billing',
      amountMinor: '1000',
      method: 'checkout',
    });
    const prepared = await payments.prepareTopup(userId, topup());
    await expect(payments.confirmAction(userId, prepared.actionId)).resolves.toMatchObject({
      state: 'redirect_required',
    });
    const [leg] = await database
      .select()
      .from(billingProviderLeg)
      .where(eq(billingProviderLeg.purchaseId, prepared.actionId));
    const session = checkoutSessions.get(leg?.providerObjectId ?? '');
    if (leg === undefined || session === undefined) {
      throw new Error('Checkout fixture is incomplete');
    }
    // Stripe expired the Session after 24 hours; its `checkout.session.expired` event is the source.
    session['status'] = 'expired';
    await database
      .update(billingStripeSource)
      .set({ nextAttemptAt: new Date('9999-12-31T00:00:00Z') })
      .where(eq(billingStripeSource.stripeAccountId, stripeAccountId));
    await database
      .update(billingProviderLeg)
      .set({ nextAttemptAt: new Date('9999-12-31T00:00:00Z') })
      .where(eq(billingProviderLeg.environment, 'development'));
    const sourceId = randomUUID();
    await database.insert(billingStripeSource).values({
      id: sourceId,
      environment: 'development',
      stripeAccountId,
      livemode: false,
      sourceType: 'checkout.session',
      sourceId: String(session['id']),
    });
    const recovery = await payments.recoverPayments({ environment: 'development', limit: 1 });
    const [sourceRow] = await database.select().from(billingStripeSource).where(eq(billingStripeSource.id, sourceId));
    expect(recovery.processed, JSON.stringify({ recovery, error: sourceRow?.errorCode })).toContain(sourceId);
    await expect(payments.getAction(userId, prepared.actionId)).resolves.toMatchObject({
      state: 'failed',
      redirectUrl: null,
    });
    const [closed] = await database.select().from(billingProviderLeg).where(eq(billingProviderLeg.id, leg.id));
    expect(closed).toMatchObject({
      state: 'expired',
      terminalEvidence: { version: 'stripe-payment-checkout-expired-v1', amountReceived: '0' },
    });
    await expect(payments.listActions(userId, 'manual_topup')).resolves.toEqual([]);
    await expect(payments.prepareTopup(userId, topup())).resolves.toMatchObject({ state: 'prepared' });
  });

  it.each([
    // A replay returns the original PaymentIntent, here awaiting authentication.
    ['replays a lost saved-card create once under its key', false, { leg: 'attention', purchase: 'attention' }],
    ['fails a saved-card create Stripe rejected outright', true, { leg: 'no_charge', purchase: 'failed' }],
  ])('%s', async (_name, rejected, expected) => {
    const userId = testUserId(randomUUID());
    await database
      .insert(user)
      .values({ id: userId, name: 'Lost Dispatch', email: `${userId}@test.invalid`, emailVerified: true });
    const prepared = await payments.prepareTopup(userId, {
      requestId: exampleId(paymentRequestIdSchema, randomUUID()),
      returnPath: '/settings/billing',
      amountMinor: '537',
      method: 'saved_card',
    });
    const [leg] = await database
      .select()
      .from(billingProviderLeg)
      .where(eq(billingProviderLeg.purchaseId, prepared.actionId));
    const [binding] = await database
      .select()
      .from(billingStripeCustomer)
      .where(eq(billingStripeCustomer.id, leg?.customerBindingId ?? ''));
    if (leg === undefined || binding?.stripeCustomerId === null || binding?.stripeCustomerId === undefined) {
      throw new Error('Lost dispatch fixture is incomplete');
    }
    paymentFixture = {
      purchaseId: prepared.actionId,
      providerLegId: leg.id,
      customerBindingId: leg.customerBindingId,
      customerId: binding.stripeCustomerId,
    };
    paymentIntentFixtureId = `pi_lost_${randomUUID().replaceAll('-', '')}`;
    paymentStatus = 'requires_action';
    // The process died after claiming the dispatch and before Stripe's answer was stored.
    await database.update(billingPurchase).set({ state: 'creating' }).where(eq(billingPurchase.id, prepared.actionId));
    await database
      .update(billingProviderLeg)
      .set({ nextAttemptAt: new Date('9999-12-31T00:00:00Z') })
      .where(eq(billingProviderLeg.environment, 'development'));
    await database
      .update(billingStripeSource)
      .set({ nextAttemptAt: new Date('9999-12-31T00:00:00Z') })
      .where(eq(billingStripeSource.stripeAccountId, stripeAccountId));
    await database
      .update(billingProviderLeg)
      .set({ state: 'dispatched', dispatchStartedAt: new Date(), nextAttemptAt: new Date(Date.now() - 1000) })
      .where(eq(billingProviderLeg.id, leg.id));
    rejectPaymentCreate = rejected;
    const posts = paymentCreatePosts;
    try {
      const recovery = await payments.recoverPayments({ environment: 'development', limit: 1 });
      expect(recovery.processed).toContain(leg.id);
      expect(paymentCreatePosts).toBe(posts + 1);
      const [recoveredLeg] = await database.select().from(billingProviderLeg).where(eq(billingProviderLeg.id, leg.id));
      const [purchase] = await database.select().from(billingPurchase).where(eq(billingPurchase.id, prepared.actionId));
      expect({ leg: recoveredLeg?.state, purchase: purchase?.state }).toEqual(expected);
      if (rejected) {
        expect(recoveredLeg?.terminalEvidence).toMatchObject({ version: 'stripe-request-rejected-v1' });
      } else {
        expect(recoveredLeg?.providerObjectId).toBe(paymentIntentFixtureId);
      }
    } finally {
      rejectPaymentCreate = false;
      paymentStatus = 'succeeded';
      paymentIntentFixtureId = 'pi_foundation_paid';
    }
  });

  it('offers hosted continuation only for a source-qualified saved-card authentication requirement', async () => {
    const userId = testUserId(randomUUID());
    await database
      .insert(user)
      .values({ id: userId, name: 'SCA Payment', email: `${userId}@test.invalid`, emailVerified: true });
    const prepared = await payments.prepareTopup(userId, {
      requestId: exampleId(paymentRequestIdSchema, randomUUID()),
      returnPath: '/settings/billing',
      amountMinor: '537',
      method: 'saved_card',
    });
    const [purchase] = await database.select().from(billingPurchase).where(eq(billingPurchase.id, prepared.actionId));
    const [leg] = await database
      .select()
      .from(billingProviderLeg)
      .where(eq(billingProviderLeg.purchaseId, prepared.actionId));
    const [binding] = await database
      .select()
      .from(billingStripeCustomer)
      .where(eq(billingStripeCustomer.id, leg?.customerBindingId ?? ''));
    if (
      purchase === undefined ||
      leg === undefined ||
      binding?.stripeCustomerId === null ||
      binding?.stripeCustomerId === undefined
    ) {
      throw new Error('SCA fixture is incomplete');
    }
    paymentFixture = {
      purchaseId: purchase.id,
      providerLegId: leg.id,
      customerBindingId: leg.customerBindingId,
      customerId: binding.stripeCustomerId,
    };
    paymentStatus = 'requires_action';
    const action = await payments.confirmAction(userId, exampleId(paymentActionIdSchema, purchase.id));
    expect(action).toMatchObject({
      state: 'attention_required',
      attention: { reason: 'authentication_required', action: 'continue_hosted' },
    });
    paymentFixture = {
      purchaseId: purchase.id,
      providerLegId: leg.id,
      customerBindingId: leg.customerBindingId,
      customerId: 'cus_foreign',
    };
    // This recovery assertion owns the only due item; prior foundation rows must not win its bounded claim.
    await database
      .update(billingStripeSource)
      .set({ nextAttemptAt: new Date('9999-12-31T00:00:00Z') })
      .where(eq(billingStripeSource.stripeAccountId, stripeAccountId));
    await database
      .update(billingProviderLeg)
      .set({ nextAttemptAt: new Date('9999-12-31T00:00:00Z') })
      .where(eq(billingProviderLeg.environment, 'development'));
    await database
      .update(billingProviderLeg)
      .set({ nextAttemptAt: sql`transaction_timestamp() - interval '1 second'` })
      .where(eq(billingProviderLeg.id, leg.id));
    const recovery = await payments.recoverPayments({ environment: 'development', limit: 1 });
    const [recoveredLeg] = await database
      .select({ state: billingProviderLeg.state, errorCode: billingProviderLeg.errorCode })
      .from(billingProviderLeg)
      .where(eq(billingProviderLeg.id, leg.id));
    expect(recovery, JSON.stringify({ recoveredLeg, requests: requests.slice(-20) })).toMatchObject({
      processed: [leg.id],
      pending: [],
      failed: [],
    });
    expect(await payments.getAction(userId, exampleId(paymentActionIdSchema, purchase.id))).toMatchObject({
      state: 'attention_required',
      attention: { reason: 'provider_outcome_unknown', action: 'wait' },
    });
    paymentStatus = 'succeeded';
  });

  it('permanently receipts a verified period whose frozen ceiling leaves zero issuance', async () => {
    const userId = testUserId(randomUUID());
    await database
      .insert(user)
      .values({ id: userId, name: 'Zero Period', email: `${userId}@test.invalid`, emailVerified: true });
    const accountId = await ledger.ensureAccountBinding({ environment: 'development', authUserId: userId });
    await database.update(creditAccount).set({ planAtoms: 40_000_000n }).where(eq(creditAccount.id, accountId));
    const bindingId = randomUUID();
    const subscriptionId = randomUUID();
    const periodId = randomUUID();
    const invoiceId = `in_${randomUUID()}`;
    const offer: PaymentOfferSnapshot = {
      version: 'payment-offer-v1',
      policyId: exampleId(billingPolicyIdSchema, 'policy-zero'),
      offerId: exampleId(billingOfferIdSchema, 'pro-monthly'),
      environment: 'development',
      accountId: exampleId(billingSubjectIdSchema, accountId),
      stripeAccountId: exampleId(stripeAccountIdSchema, stripeAccountId),
      livemode: false,
      currency: 'usd',
      principalMinor: '2000',
      taxMinor: '0',
      grossMinor: '2000',
      maximumGrossMinor: '2000',
      creditAtoms: '20000000',
      ceilingCreditAtoms: '40000000',
      stripePriceId: exampleId(stripePriceIdSchema, 'price_monthly'),
      stripeProductId: null,
      quantity: 1,
      term: 'month',
      taxBasis: 'synthetic_local_zero_tax',
      paymentMethod: null,
    };
    const paidAt = new Date('2026-09-06T00:00:00.000Z');
    const evidence: PaidPaymentEvidence = {
      version: 'stripe-paid-v1',
      stripeAccountId: exampleId(stripeAccountIdSchema, stripeAccountId),
      livemode: false,
      customerId: exampleId(stripeCustomerIdSchema, `cus_${bindingId}`),
      currency: 'usd',
      principalMinor: '2000',
      taxMinor: '0',
      grossMinor: '2000',
      paymentIntentIds: [exampleId(stripePaymentIntentIdSchema, 'pi_period')],
      chargeIds: [exampleId(stripeChargeIdSchema, 'ch_period')],
      invoiceId: exampleId(stripeInvoiceIdSchema, invoiceId),
      subscriptionId: exampleId(stripeSubscriptionIdSchema, 'sub_remote_zero'),
      subscriptionItemId: exampleId(stripeSubscriptionItemIdSchema, 'si_zero'),
      sourceDigest: 'd'.repeat(64),
      paidAt: paidAt.toISOString(),
      paymentMethod: null,
    };
    await database.insert(billingStripeCustomer).values({
      id: bindingId,
      accountId,
      environment: 'development',
      stripeAccountId,
      livemode: false,
      stripeCustomerId: evidence.customerId,
    });
    await database.insert(subscription).values({
      id: subscriptionId,
      plan: 'pro',
      stripeSubscriptionId: evidence.subscriptionId,
      accountId,
      environment: 'development',
      customerBindingId: bindingId,
      requestId: randomUUID(),
      requestHash: 'e'.repeat(64),
      offerSnapshot: offer,
      slotState: 'current',
      status: 'active',
    });
    await database.insert(billingPeriod).values({
      id: periodId,
      accountId,
      sourceIdentity: `period:${periodId}`,
      creditAtoms: 20_000_000n,
      periodStart: new Date('2026-09-01T00:00:00.000Z'),
      periodEnd: new Date('2026-10-01T00:00:00.000Z'),
      subscriptionId,
      invoiceId,
      offerSnapshot: offer,
      paidEvidence: evidence,
      state: 'verified',
      paidAt,
    });
    const first = await fulfillPaidFixture({
      database,
      ledger,
      source: 'plan',
      accountId,
      causeId: exampleId(billingPeriodIdSchema, periodId),
    });
    const replay = await fulfillPaidFixture({
      database,
      ledger,
      source: 'plan',
      accountId,
      causeId: exampleId(billingPeriodIdSchema, periodId),
    });
    expect(first).toEqual(replay);
    expect(first.grantedAtoms).toBe(0n);
    const [period] = await database.select().from(billingPeriod).where(eq(billingPeriod.id, periodId));
    expect(period).toMatchObject({ state: 'fulfilled', grantedAtoms: 0n, receiptId: first.receiptId });
    const journals = await database.select().from(creditTransaction).where(eq(creditTransaction.periodId, periodId));
    expect(journals).toHaveLength(1);
    expect(journals[0]?.accountDeltaAtoms).toBe(0n);
  });

  it('expires unheld plan credit only once every subscription on the account has ended', async () => {
    const userId = testUserId(randomUUID());
    await database
      .insert(user)
      .values({ id: userId, name: 'Plan Expiry', email: `${userId}@test.invalid`, emailVerified: true });
    const accountId = await ledger.ensureAccountBinding({ environment: 'development', authUserId: userId });
    await database.update(creditAccount).set({ purchasedAtoms: 5_000_000n }).where(eq(creditAccount.id, accountId));
    const bindingId = randomUUID();
    const subscriptionId = randomUUID();
    const periodId = randomUUID();
    const invoiceId = `in_${randomUUID()}`;
    const offer: PaymentOfferSnapshot = {
      version: 'payment-offer-v1',
      policyId: exampleId(billingPolicyIdSchema, 'policy-expiry'),
      offerId: exampleId(billingOfferIdSchema, 'pro-monthly'),
      environment: 'development',
      accountId: exampleId(billingSubjectIdSchema, accountId),
      stripeAccountId: exampleId(stripeAccountIdSchema, stripeAccountId),
      livemode: false,
      currency: 'usd',
      principalMinor: '2000',
      taxMinor: '0',
      grossMinor: '2000',
      maximumGrossMinor: '2000',
      creditAtoms: '20000000',
      ceilingCreditAtoms: '40000000',
      stripePriceId: exampleId(stripePriceIdSchema, 'price_monthly'),
      stripeProductId: null,
      quantity: 1,
      term: 'month',
      taxBasis: 'synthetic_local_zero_tax',
      paymentMethod: null,
    };
    const paidAt = new Date('2026-09-06T00:00:00.000Z');
    const evidence: PaidPaymentEvidence = {
      version: 'stripe-paid-v1',
      stripeAccountId: exampleId(stripeAccountIdSchema, stripeAccountId),
      livemode: false,
      customerId: exampleId(stripeCustomerIdSchema, `cus_${bindingId}`),
      currency: 'usd',
      principalMinor: '2000',
      taxMinor: '0',
      grossMinor: '2000',
      paymentIntentIds: [exampleId(stripePaymentIntentIdSchema, `pi_${periodId}`)],
      chargeIds: [exampleId(stripeChargeIdSchema, `ch_${periodId}`)],
      invoiceId: exampleId(stripeInvoiceIdSchema, invoiceId),
      subscriptionId: exampleId(stripeSubscriptionIdSchema, `sub_${subscriptionId}`),
      subscriptionItemId: exampleId(stripeSubscriptionItemIdSchema, `si_${subscriptionId}`),
      sourceDigest: 'f'.repeat(64),
      paidAt: paidAt.toISOString(),
      paymentMethod: null,
    };
    await database.insert(billingStripeCustomer).values({
      id: bindingId,
      accountId,
      environment: 'development',
      stripeAccountId,
      livemode: false,
      stripeCustomerId: evidence.customerId,
    });
    await database.insert(subscription).values({
      id: subscriptionId,
      plan: 'pro',
      stripeSubscriptionId: evidence.subscriptionId,
      accountId,
      environment: 'development',
      customerBindingId: bindingId,
      requestId: randomUUID(),
      requestHash: 'e'.repeat(64),
      offerSnapshot: offer,
      slotState: 'current',
      status: 'active',
    });
    await database.insert(billingPeriod).values({
      id: periodId,
      accountId,
      sourceIdentity: `period:${periodId}`,
      creditAtoms: 20_000_000n,
      periodStart: new Date('2026-09-01T00:00:00.000Z'),
      periodEnd: new Date('2026-10-01T00:00:00.000Z'),
      subscriptionId,
      invoiceId,
      offerSnapshot: offer,
      paidEvidence: evidence,
      state: 'verified',
      paidAt,
    });
    const granted = await fulfillPaidFixture({
      database,
      ledger,
      source: 'plan',
      accountId,
      causeId: exampleId(billingPeriodIdSchema, periodId),
    });
    expect(granted.grantedAtoms).toBe(20_000_000n);

    // A live subscription keeps its plan credit.
    await ledger.expireEndedPlanCredits({ environment: 'development', limit: 1000 });
    const [live] = await database.select().from(creditAccount).where(eq(creditAccount.id, accountId));
    expect(live?.planAtoms).toBe(20_000_000n);

    await database
      .update(subscription)
      .set({ slotState: 'ended', status: 'canceled' })
      .where(eq(subscription.id, subscriptionId));
    await ledger.expireEndedPlanCredits({ environment: 'development', limit: 1000 });
    await ledger.expireEndedPlanCredits({ environment: 'development', limit: 1000 });
    const [ended] = await database.select().from(creditAccount).where(eq(creditAccount.id, accountId));
    expect(ended).toMatchObject({ planAtoms: 0n, purchasedAtoms: 5_000_000n });
    const expiries = await database
      .select()
      .from(creditTransaction)
      .where(and(eq(creditTransaction.accountId, accountId), eq(creditTransaction.kind, 'plan_expiry')));
    expect(expiries).toHaveLength(1);
    expect(expiries[0]).toMatchObject({ periodId, planDeltaAtoms: -20_000_000n, accountDeltaAtoms: -20_000_000n });

    // The ended account still reads its balance, with the expiry in both journal totals and history.
    const explanation = await usage.getBalance({ authUserId: userId, rawQuery: {} });
    expect(explanation.availability).toEqual({ state: 'available', reason: null });
    expect(explanation.balance).toMatchObject({ planGrantCreditAtoms: '0', purchasedCreditAtoms: '5000000' });
    expect(explanation.journalTotals?.byKind).toContainEqual({
      kind: 'plan_expiry',
      accountDeltaCreditAtoms: '-20000000',
      netUsedCreditAtoms: '20000000',
      eventCount: '1',
    });
    expect(explanation.history?.items[0]).toMatchObject({
      transactionId: expiries[0]?.id,
      kind: 'plan_expiry',
      accountDeltaCreditAtoms: '-20000000',
    });
  });

  it('receipts a historical invoice without reducing paidThrough and anchors grace only to a current qualified failure', async () => {
    const userId = testUserId(randomUUID());
    await database
      .insert(user)
      .values({ id: userId, name: 'Historical Invoice', email: `${userId}@test.invalid`, emailVerified: true });
    const accountId = await ledger.ensureAccountBinding({ environment: 'development', authUserId: userId });
    const bindingId = randomUUID();
    const subscriptionId = randomUUID();
    const remoteSubscriptionId = `sub_${randomUUID()}`;
    const remoteCustomerId = `cus_${randomUUID()}`;
    const offer: PaymentOfferSnapshot = {
      version: 'payment-offer-v1',
      policyId: exampleId(billingPolicyIdSchema, 'policy-history'),
      offerId: exampleId(billingOfferIdSchema, 'pro-monthly'),
      environment: 'development',
      accountId: exampleId(billingSubjectIdSchema, accountId),
      stripeAccountId: exampleId(stripeAccountIdSchema, stripeAccountId),
      livemode: false,
      currency: 'usd',
      principalMinor: '2000',
      taxMinor: '0',
      grossMinor: '2000',
      maximumGrossMinor: '2000',
      creditAtoms: '20000000',
      ceilingCreditAtoms: '40000000',
      stripePriceId: exampleId(stripePriceIdSchema, 'price_monthly'),
      stripeProductId: null,
      quantity: 1,
      term: 'month',
      taxBasis: 'synthetic_local_zero_tax',
      paymentMethod: null,
    };
    const newerPaidThrough = new Date('2026-11-01T00:00:00.000Z');
    await database.insert(billingStripeCustomer).values({
      id: bindingId,
      accountId,
      environment: 'development',
      stripeAccountId,
      livemode: false,
      stripeCustomerId: remoteCustomerId,
    });
    await database.insert(subscription).values({
      id: subscriptionId,
      plan: 'pro',
      stripeSubscriptionId: remoteSubscriptionId,
      accountId,
      environment: 'development',
      customerBindingId: bindingId,
      requestId: randomUUID(),
      requestHash: 'f'.repeat(64),
      offerSnapshot: offer,
      slotState: 'current',
      status: 'active',
      paidThrough: newerPaidThrough,
    });
    const enqueueInvoice = async (invoiceId: string, eventType: 'invoice.paid' | 'invoice.payment_failed') => {
      const sourceId = randomUUID();
      const inboxId = randomUUID();
      await database.insert(billingStripeSource).values({
        id: sourceId,
        environment: 'development',
        stripeAccountId,
        livemode: false,
        sourceType: 'invoice',
        sourceId: invoiceId,
      });
      await database.insert(stripeEventInbox).values({
        id: inboxId,
        eventId: `evt_${inboxId}`,
        environment: 'development',
        stripeAccountId,
        livemode: false,
        apiVersion: '2026-07-29.dahlia',
        eventType,
        sourceType: 'invoice',
        sourceId: invoiceId,
        eventCreatedAt: new Date(),
        payloadDigest: randomUUID().replaceAll('-', '').repeat(2),
        evidence: {},
      });
      return sourceId;
    };
    const historicalInvoiceId = `in_${randomUUID()}`;
    invoiceFixture = {
      invoiceId: historicalInvoiceId,
      subscriptionId: remoteSubscriptionId,
      customerId: remoteCustomerId,
      paid: true,
      periodStart: 1_780_272_000,
      periodEnd: 1_782_950_400,
      subscriptionStatus: 'canceled',
    };
    await enqueueInvoice(historicalInvoiceId, 'invoice.paid');
    const sourceInvoice = await fetchStripeInvoiceEvidence(fixtureStripe, {
      invoiceId: exampleId(stripeInvoiceIdSchema, historicalInvoiceId),
      maximumLinePages: 10,
      maximumPaymentPages: 10,
    });
    const sourceSubscription = await fixtureStripe.subscriptions.retrieve(remoteSubscriptionId);
    const sourcePayment = await retrieveStripePaymentEvidence(
      fixtureStripe,
      exampleId(stripePaymentIntentIdSchema, `pi_${historicalInvoiceId}`),
    );
    expect(
      qualifySubscriptionInvoice({
        offer,
        customerId: exampleId(stripeCustomerIdSchema, remoteCustomerId),
        subscriptionId: exampleId(stripeSubscriptionIdSchema, remoteSubscriptionId),
        subscription: sourceSubscription,
        invoice: sourceInvoice,
        payment: sourcePayment,
      }).status,
    ).toBe('verified');
    const getsBefore = requests.length;
    const paidRecovery = await payments.recoverPayments({ environment: 'development', limit: 1 });
    const [recoverySource] = await database
      .select()
      .from(billingStripeSource)
      .where(eq(billingStripeSource.sourceId, historicalInvoiceId));
    expect(requests.slice(getsBefore)).toEqual([
      `GET /v1/invoices/${historicalInvoiceId}`,
      `GET /v1/invoices/${historicalInvoiceId}/lines`,
      'GET /v1/invoice_payments',
      `GET /v1/subscriptions/${remoteSubscriptionId}`,
      `GET /v1/payment_intents/pi_${historicalInvoiceId}`,
      `GET /v1/charges/ch_${historicalInvoiceId}`,
      `GET /v1/payment_intents/pi_${historicalInvoiceId}`,
      `GET /v1/charges/ch_${historicalInvoiceId}`,
      'GET /v1/refunds',
      'GET /v1/disputes',
    ]);
    expect({ paidRecovery, recoveryError: recoverySource?.errorCode }).toMatchObject({
      paidRecovery: { processed: [expect.any(String)], pending: [], failed: [] },
      recoveryError: null,
    });
    const [period] = await database
      .select()
      .from(billingPeriod)
      .where(eq(billingPeriod.invoiceId, historicalInvoiceId));
    expect(period).toMatchObject({
      state: 'fulfilled',
      periodStart: new Date(1_780_272_000_000),
      periodEnd: new Date(1_782_950_400_000),
    });
    const [afterHistorical] = await database.select().from(subscription).where(eq(subscription.id, subscriptionId));
    expect(afterHistorical?.paidThrough).toEqual(newerPaidThrough);
    expect(afterHistorical?.graceEndsAt).toBeNull();
    expect(afterHistorical).toMatchObject({ slotState: 'ended', status: 'canceled' });
    expect(requests.slice(getsBefore).every((request) => request.startsWith('GET '))).toBe(true);

    const overlapInvoiceId = `in_${randomUUID()}`;
    invoiceFixture = {
      invoiceId: overlapInvoiceId,
      subscriptionId: remoteSubscriptionId,
      customerId: remoteCustomerId,
      paid: true,
      periodStart: 1_782_000_000,
      periodEnd: 1_784_000_000,
      subscriptionStatus: 'active',
    };
    const overlapSourceId = await enqueueInvoice(overlapInvoiceId, 'invoice.paid');
    expect(await payments.recoverPayments({ environment: 'development', limit: 1 })).toMatchObject({
      processed: [],
      pending: [overlapSourceId],
      failed: [],
    });
    expect(await database.select().from(billingPeriod).where(eq(billingPeriod.invoiceId, overlapInvoiceId))).toEqual(
      [],
    );
    await database
      .update(billingStripeSource)
      .set({ nextAttemptAt: new Date('2099-01-01T00:00:00.000Z') })
      .where(eq(billingStripeSource.id, overlapSourceId));

    const adjacentInvoiceId = `in_${randomUUID()}`;
    invoiceFixture = {
      invoiceId: adjacentInvoiceId,
      subscriptionId: remoteSubscriptionId,
      customerId: remoteCustomerId,
      paid: true,
      periodStart: 1_782_950_400,
      periodEnd: 1_785_628_800,
      subscriptionStatus: 'active',
    };
    await enqueueInvoice(adjacentInvoiceId, 'invoice.paid');
    expect(await payments.recoverPayments({ environment: 'development', limit: 1 })).toMatchObject({
      processed: [expect.any(String)],
      pending: [],
      failed: [],
    });
    const [adjacentPeriod] = await database
      .select()
      .from(billingPeriod)
      .where(eq(billingPeriod.invoiceId, adjacentInvoiceId));
    expect(adjacentPeriod).toMatchObject({
      state: 'fulfilled',
      periodStart: new Date(1_782_950_400_000),
      periodEnd: new Date(1_785_628_800_000),
    });

    await database
      .update(subscription)
      .set({ slotState: 'current', status: 'active' })
      .where(eq(subscription.id, subscriptionId));
    const staleFailureId = `in_${randomUUID()}`;
    invoiceFixture = {
      invoiceId: staleFailureId,
      subscriptionId: remoteSubscriptionId,
      customerId: remoteCustomerId,
      paid: false,
      periodStart: 1_780_272_000,
      periodEnd: 1_782_950_400,
    };
    await enqueueInvoice(staleFailureId, 'invoice.payment_failed');
    await payments.recoverPayments({ environment: 'development', limit: 1 });
    const [afterStale] = await database.select().from(subscription).where(eq(subscription.id, subscriptionId));
    expect(afterStale?.graceEndsAt).toBeNull();

    const currentBoundary = new Date('2026-12-01T00:00:00.000Z');
    await database
      .update(subscription)
      .set({ paidThrough: new Date('2026-11-01T00:00:00.000Z') })
      .where(eq(subscription.id, subscriptionId));
    const currentFailureId = `in_${randomUUID()}`;
    invoiceFixture = {
      invoiceId: currentFailureId,
      subscriptionId: remoteSubscriptionId,
      customerId: remoteCustomerId,
      paid: false,
      periodStart: Math.floor(currentBoundary.getTime() / 1000),
      periodEnd: Math.floor(new Date('2027-01-01T00:00:00.000Z').getTime() / 1000),
    };
    await enqueueInvoice(currentFailureId, 'invoice.payment_failed');
    await payments.recoverPayments({ environment: 'development', limit: 1 });
    const [afterCurrent] = await database.select().from(subscription).where(eq(subscription.id, subscriptionId));
    expect(afterCurrent?.dunningStartedAt).toEqual(currentBoundary);
    expect(afterCurrent?.graceEndsAt).toEqual(new Date('2026-12-08T00:00:00.000Z'));
  });

  describe('Stripe source outcomes', () => {
    afterEach(() => {
      invoiceFixture = undefined;
      foreignCustomers.clear();
      remoteSubscriptions.clear();
      missingObjects.clear();
    });

    /** Due before anything another test left queued, so a one-source pass claims this source alone. */
    const firstDue = new Date('1970-01-01T00:00:00.000Z');

    /** Delivers one signed event the way Stripe's endpoint does, then puts its source first in the queue. */
    const deliver = async (type: string, object: { readonly id: string; readonly object: string }) => {
      const body = JSON.stringify({
        id: `evt_${randomUUID().replaceAll('-', '')}`,
        object: 'event',
        api_version: stripeApiVersion,
        type,
        created: Math.floor(Date.now() / 1000),
        livemode: false,
        data: { object },
      });
      await payments.receiveWebhook(
        new TextEncoder().encode(body),
        fixtureStripe.webhooks.generateTestHeaderString({ payload: body, secret: 'whsec_fixture_1234567890' }),
      );
      await database
        .update(billingStripeSource)
        .set({ nextAttemptAt: firstDue })
        .where(and(eq(billingStripeSource.sourceType, object.object), eq(billingStripeSource.sourceId, object.id)));
    };

    /** Queues one event Stripe delivered at `receivedAt`, as the inbox stored it then. */
    const enqueue = async (input: {
      readonly sourceType: string;
      readonly sourceId: string;
      readonly eventType: string;
      readonly receivedAt: Date;
    }) => {
      const inboxId = randomUUID();
      await database
        .insert(billingStripeSource)
        .values({
          id: randomUUID(),
          environment: 'development',
          stripeAccountId,
          livemode: false,
          sourceType: input.sourceType,
          sourceId: input.sourceId,
          nextAttemptAt: firstDue,
        })
        .onConflictDoNothing();
      await database.insert(stripeEventInbox).values({
        id: inboxId,
        eventId: `evt_${inboxId}`,
        environment: 'development',
        stripeAccountId,
        livemode: false,
        apiVersion: stripeApiVersion,
        eventType: input.eventType,
        sourceType: input.sourceType,
        sourceId: input.sourceId,
        eventCreatedAt: input.receivedAt,
        receivedAt: input.receivedAt,
        payloadDigest: randomUUID().replaceAll('-', '').repeat(2),
        evidence: {},
      });
    };

    const sourceRow = async (sourceType: string, sourceId: string) => {
      const [row] = await database
        .select()
        .from(billingStripeSource)
        .where(and(eq(billingStripeSource.sourceType, sourceType), eq(billingStripeSource.sourceId, sourceId)));
      if (row === undefined) {
        throw new Error(`No ${sourceType} source ${sourceId}`);
      }
      return row;
    };

    const inboxStates = async (sourceId: string) => {
      const events = await database
        .select({ state: stripeEventInbox.state })
        .from(stripeEventInbox)
        .where(eq(stripeEventInbox.sourceId, sourceId));
      return events.map(({ state }) => state);
    };

    const pass = async () => payments.recoverPayments({ environment: 'development', limit: 1 });

    /** A Pro subscription this environment owns, with its binding and the offer it renews at. */
    const ownedSubscription = async (input: {
      readonly slotState: 'current' | 'ended';
      readonly status: 'active' | 'canceled';
      readonly principalMinor?: string;
      readonly dunningInvoiceId?: string;
      readonly paidThrough?: Date;
    }) => {
      const userId = testUserId(randomUUID());
      await database
        .insert(user)
        .values({ id: userId, name: 'Source Outcome', email: `${userId}@test.invalid`, emailVerified: true });
      const accountId = await ledger.ensureAccountBinding({ environment: 'development', authUserId: userId });
      const bindingId = randomUUID();
      const subscriptionId = randomUUID();
      const remoteSubscriptionId = `sub_${randomUUID().replaceAll('-', '')}`;
      const remoteCustomerId = `cus_${randomUUID().replaceAll('-', '')}`;
      const principalMinor = input.principalMinor ?? '2000';
      const offer: PaymentOfferSnapshot = {
        version: 'payment-offer-v1',
        policyId: exampleId(billingPolicyIdSchema, 'policy-source-outcome'),
        offerId: exampleId(billingOfferIdSchema, 'pro-monthly'),
        environment: 'development',
        accountId: exampleId(billingSubjectIdSchema, accountId),
        stripeAccountId: exampleId(stripeAccountIdSchema, stripeAccountId),
        livemode: false,
        currency: 'usd',
        principalMinor,
        taxMinor: '0',
        grossMinor: principalMinor,
        maximumGrossMinor: principalMinor,
        creditAtoms: '20000000',
        ceilingCreditAtoms: '40000000',
        stripePriceId: exampleId(stripePriceIdSchema, 'price_monthly'),
        stripeProductId: null,
        quantity: 1,
        term: 'month',
        taxBasis: 'synthetic_local_zero_tax',
        paymentMethod: null,
      };
      await database.insert(billingStripeCustomer).values({
        id: bindingId,
        accountId,
        environment: 'development',
        stripeAccountId,
        livemode: false,
        stripeCustomerId: remoteCustomerId,
      });
      const dunningStartedAt = new Date('2026-11-10T00:00:00.000Z');
      await database.insert(subscription).values({
        id: subscriptionId,
        plan: 'pro',
        stripeSubscriptionId: remoteSubscriptionId,
        accountId,
        environment: 'development',
        customerBindingId: bindingId,
        requestId: randomUUID(),
        requestHash: 'f'.repeat(64),
        offerSnapshot: offer,
        slotState: input.slotState,
        status: input.status,
        paidThrough: input.paidThrough ?? null,
        ...(input.dunningInvoiceId === undefined
          ? {}
          : {
              failedRenewalInvoiceId: input.dunningInvoiceId,
              dunningStartedAt,
              graceEndsAt: new Date(dunningStartedAt.getTime() + 7 * 24 * 60 * 60 * 1000),
            }),
      });
      return {
        userId,
        accountId,
        subscriptionId,
        remoteSubscriptionId,
        remoteCustomerId,
      };
    };

    const renewalNotices = async (invoiceId: string) =>
      database.select().from(schema.billingRecoveryNotice).where(eq(schema.billingRecoveryNotice.invoiceId, invoiceId));

    it('should finish an unpaid renewal on an ended subscription as idle, then settle it when it is paid', async () => {
      const invoiceId = `in_${randomUUID().replaceAll('-', '')}`;
      const owned = await ownedSubscription({ slotState: 'ended', status: 'canceled', dunningInvoiceId: invoiceId });
      invoiceFixture = {
        invoiceId,
        subscriptionId: owned.remoteSubscriptionId,
        customerId: owned.remoteCustomerId,
        paid: false,
        periodStart: 1_796_860_800,
        periodEnd: 1_799_539_200,
        subscriptionStatus: 'canceled',
        unpaidStatus: 'open',
      };
      await deliver('invoice.payment_failed', { id: invoiceId, object: 'invoice' });
      const { id: sourceId } = await sourceRow('invoice', invoiceId);

      expect(await pass()).toEqual({ processed: [sourceId], pending: [], failed: [] });
      const idle = await sourceRow('invoice', invoiceId);
      expect(idle).toMatchObject({
        state: 'done',
        outcome: 'idle',
        stripeStatus: 'open',
        errorCode: null,
        outcomeEvidence: {
          reason: 'no_action_for_status',
          autoAdvance: false,
          attemptCount: 9,
          billingReason: 'subscription_cycle',
        },
      });
      expect(await inboxStates(invoiceId)).toEqual(['done']);
      // Dunning was already recorded and the slot has ended, so finishing writes no second notice.
      expect(await renewalNotices(invoiceId)).toEqual([]);

      // The customer later pays the stale invoice: its event revives the source and the paid path settles it.
      invoiceFixture = { ...invoiceFixture, paid: true };
      await deliver('invoice.paid', { id: invoiceId, object: 'invoice' });
      expect(await pass()).toEqual({ processed: [sourceId], pending: [], failed: [] });
      expect(await sourceRow('invoice', invoiceId)).toMatchObject({
        state: 'done',
        outcome: 'settled',
        stripeStatus: 'paid',
      });
      expect(await database.select().from(billingPeriod).where(eq(billingPeriod.invoiceId, invoiceId))).toHaveLength(1);
    });

    it.each(['void', 'uncollectible'] as const)(
      'should finish a %s renewal invoice as idle with Stripe status recorded verbatim',
      async (unpaidStatus) => {
        const invoiceId = `in_${randomUUID().replaceAll('-', '')}`;
        const owned = await ownedSubscription({ slotState: 'ended', status: 'canceled', dunningInvoiceId: invoiceId });
        invoiceFixture = {
          invoiceId,
          subscriptionId: owned.remoteSubscriptionId,
          customerId: owned.remoteCustomerId,
          paid: false,
          periodStart: 1_796_860_800,
          periodEnd: 1_799_539_200,
          subscriptionStatus: 'canceled',
          unpaidStatus,
        };
        await deliver(unpaidStatus === 'void' ? 'invoice.voided' : 'invoice.marked_uncollectible', {
          id: invoiceId,
          object: 'invoice',
        });
        const { id: sourceId } = await sourceRow('invoice', invoiceId);

        expect(await pass()).toEqual({ processed: [sourceId], pending: [], failed: [] });
        expect(await sourceRow('invoice', invoiceId)).toMatchObject({
          state: 'done',
          outcome: 'idle',
          stripeStatus: unpaidStatus,
          outcomeEvidence: { reason: 'no_action_for_status' },
        });
      },
    );

    it('should record live dunning once and finish the failed renewal instead of polling it', async () => {
      const invoiceId = `in_${randomUUID().replaceAll('-', '')}`;
      const boundary = new Date('2026-12-01T00:00:00.000Z');
      const owned = await ownedSubscription({
        slotState: 'current',
        status: 'active',
        paidThrough: new Date('2026-11-01T00:00:00.000Z'),
      });
      invoiceFixture = {
        invoiceId,
        subscriptionId: owned.remoteSubscriptionId,
        customerId: owned.remoteCustomerId,
        paid: false,
        periodStart: Math.floor(boundary.getTime() / 1000),
        periodEnd: Math.floor(new Date('2027-01-01T00:00:00.000Z').getTime() / 1000),
      };
      await deliver('invoice.payment_failed', { id: invoiceId, object: 'invoice' });
      const { id: sourceId } = await sourceRow('invoice', invoiceId);

      expect(await pass()).toEqual({ processed: [sourceId], pending: [], failed: [] });
      expect(await sourceRow('invoice', invoiceId)).toMatchObject({ state: 'done', outcome: 'idle' });
      const [dunning] = await database.select().from(subscription).where(eq(subscription.id, owned.subscriptionId));
      expect(dunning).toMatchObject({ dunningStartedAt: boundary, failedRenewalInvoiceId: invoiceId });

      // Stripe's next retry fails too: its event revives the source, which writes nothing new.
      await deliver('invoice.payment_failed', { id: invoiceId, object: 'invoice' });
      expect(await pass()).toEqual({ processed: [sourceId], pending: [], failed: [] });
      const [after] = await database.select().from(subscription).where(eq(subscription.id, owned.subscriptionId));
      expect(after).toMatchObject({
        dunningStartedAt: dunning?.dunningStartedAt,
        graceEndsAt: dunning?.graceEndsAt,
      });
      expect(await renewalNotices(invoiceId)).toHaveLength(1);
      expect(await sourceRow('invoice', invoiceId)).toMatchObject({ state: 'done', outcome: 'idle' });
      // This suite has no notice transport; parking its notice keeps the shared development outbox's due batch for
      // the suites that deliver it.
      await database
        .update(schema.billingRecoveryNotice)
        .set({ nextAttemptAt: new Date('9999-12-31T00:00:00Z') })
        .where(eq(schema.billingRecoveryNotice.invoiceId, invoiceId));
    });

    it('should park an unqualified failed payment on a running subscription in attention without dunning', async () => {
      const invoiceId = `in_${randomUUID().replaceAll('-', '')}`;
      const owned = await ownedSubscription({
        slotState: 'current',
        status: 'active',
        paidThrough: new Date('2026-11-01T00:00:00.000Z'),
      });
      invoiceFixture = {
        invoiceId,
        subscriptionId: owned.remoteSubscriptionId,
        customerId: owned.remoteCustomerId,
        paid: false,
        periodStart: Math.floor(new Date('2026-11-01T00:00:00.000Z').getTime() / 1000),
        periodEnd: Math.floor(new Date('2026-12-01T00:00:00.000Z').getTime() / 1000),
        billingReason: 'subscription_update',
      };
      await deliver('invoice.payment_failed', {
        id: invoiceId,
        object: 'invoice',
      });
      const { id: sourceId } = await sourceRow('invoice', invoiceId);

      expect(await pass()).toEqual({
        processed: [],
        pending: [sourceId],
        failed: [],
      });
      expect(await sourceRow('invoice', invoiceId)).toMatchObject({
        state: 'attention',
        outcome: 'attention',
        outcomeEvidence: {
          reason: 'renewal_failure_unqualified',
          billingReason: 'subscription_update',
          dunningQualified: false,
        },
      });
      const [row] = await database.select().from(subscription).where(eq(subscription.id, owned.subscriptionId));
      expect(row).toMatchObject({
        dunningStartedAt: null,
        failedRenewalInvoiceId: null,
      });
      expect(await renewalNotices(invoiceId)).toEqual([]);
    });

    /**
     * The entitlement lifecycle across a renewal boundary, read through the real entitlement path on PostgreSQL with
     * the clock injected, while the reconciler applies Stripe's events: the downgrade a Stripe Test Clock cannot show.
     */
    describe('entitlement lifecycle replay', () => {
      const periodEnd = new Date('2026-12-01T00:00:00.000Z');
      const nextPeriodEnd = new Date('2027-01-01T00:00:00.000Z');
      const minute = 60 * 1000;
      const day = 24 * 60 * minute;

      const replay = async () => {
        const owned = await ownedSubscription({
          slotState: 'current',
          status: 'active',
          paidThrough: periodEnd,
        });
        let now = periodEnd.getTime() - 60 * minute;
        const databaseService = mock<DatabaseService>();
        // Assigned rather than passed to `mock`, which would wrap the live client in proxies.
        Object.assign(databaseService, { database });
        const billing = new BillingService(
          databaseService,
          new ConfigService<Environment, true>({
            BILLING_ENVIRONMENT: 'development',
            STRIPE_ACCOUNT_ID: stripeAccountId,
            STRIPE_LIVEMODE: false,
          }),
          mockDeep<Stripe>(),
          () => now,
        );
        const at = async (instant: number) => {
          now = instant;
          const entitlements = await billing.getEntitlements(owned.userId);
          return { tier: entitlements.tier, lifecycle: entitlements.lifecycle };
        };
        return { owned, at };
      };

      it('should read the gauge rows as instants through the client Drizzle shares', async () => {
        const { owned } = await replay();

        const rows = await createOperationsGaugeSource(client, 'development').accountSubscriptions();

        const row = rows.find(({ id }) => id === owned.subscriptionId);
        expect(row?.paidThrough).toEqual(periodEnd);
        expect(row?.graceEndsAt).toBeNull();
      });

      it('should keep Pro across a renewal paid about an hour after the period ends', async () => {
        const { owned, at } = await replay();
        const invoiceId = `in_${randomUUID().replaceAll('-', '')}`;

        expect(await at(periodEnd.getTime() - minute)).toMatchObject({
          tier: 'pro',
          lifecycle: { kind: 'active' },
        });
        expect(await at(periodEnd.getTime() + 1)).toMatchObject({
          tier: 'pro',
          lifecycle: {
            kind: 'rollover',
            expected: 'renewal',
            periodEndedAt: periodEnd,
          },
        });
        expect(await at(periodEnd.getTime() + 61 * minute)).toMatchObject({
          tier: 'pro',
          lifecycle: { kind: 'rollover' },
        });

        invoiceFixture = {
          invoiceId,
          subscriptionId: owned.remoteSubscriptionId,
          customerId: owned.remoteCustomerId,
          paid: true,
          periodStart: Math.floor(periodEnd.getTime() / 1000),
          periodEnd: Math.floor(nextPeriodEnd.getTime() / 1000),
        };
        await deliver('invoice.paid', { id: invoiceId, object: 'invoice' });
        const { id: sourceId } = await sourceRow('invoice', invoiceId);
        expect(await pass()).toEqual({
          processed: [sourceId],
          pending: [],
          failed: [],
        });

        expect(await at(periodEnd.getTime() + 62 * minute)).toEqual({
          tier: 'pro',
          lifecycle: { kind: 'active', plan: 'pro', renewsAt: nextPeriodEnd },
        });
      });

      it('should hold Pro through grace after a declined renewal, then lapse it once Stripe ends the subscription', async () => {
        const { owned, at } = await replay();
        const invoiceId = `in_${randomUUID().replaceAll('-', '')}`;
        const graceEndsAt = new Date(periodEnd.getTime() + 7 * day);

        expect(await at(periodEnd.getTime() + minute)).toMatchObject({
          tier: 'pro',
          lifecycle: { kind: 'rollover' },
        });

        invoiceFixture = {
          invoiceId,
          subscriptionId: owned.remoteSubscriptionId,
          customerId: owned.remoteCustomerId,
          paid: false,
          periodStart: Math.floor(periodEnd.getTime() / 1000),
          periodEnd: Math.floor(nextPeriodEnd.getTime() / 1000),
        };
        await deliver('invoice.payment_failed', {
          id: invoiceId,
          object: 'invoice',
        });
        const { id: sourceId } = await sourceRow('invoice', invoiceId);
        expect(await pass()).toEqual({
          processed: [sourceId],
          pending: [],
          failed: [],
        });
        const [dunning] = await database.select().from(subscription).where(eq(subscription.id, owned.subscriptionId));
        // The writer and the lifecycle share one window: the stored deadline is the period end plus 7 days.
        expect(dunning?.graceEndsAt).toEqual(graceEndsAt);

        expect(await at(periodEnd.getTime() + 2 * 60 * minute)).toEqual({
          tier: 'pro',
          lifecycle: {
            kind: 'grace',
            plan: 'pro',
            periodEndedAt: periodEnd,
            graceEndsAt,
          },
        });
        expect(await at(graceEndsAt.getTime() - 1)).toMatchObject({
          tier: 'pro',
          lifecycle: { kind: 'grace' },
        });
        expect(await at(graceEndsAt.getTime() + minute)).toMatchObject({
          tier: 'free',
          lifecycle: {
            kind: 'unsettled',
            cause: 'renewal_overdue',
            since: graceEndsAt,
          },
        });

        // Stripe cancels the subscription once its retries are exhausted; the reconciler ends the slot.
        await database
          .update(subscription)
          .set({
            slotState: 'ended',
            status: 'canceled',
            endedAt: new Date(graceEndsAt.getTime() + 73 * minute),
          })
          .where(eq(subscription.id, owned.subscriptionId));
        expect(await at(graceEndsAt.getTime() + 2 * 60 * minute)).toEqual({
          tier: 'free',
          lifecycle: { kind: 'lapsed', plan: 'pro', endedAt: graceEndsAt },
        });
        expect(await at(graceEndsAt.getTime() + 31 * day)).toEqual({
          tier: 'free',
          lifecycle: { kind: 'none' },
        });

        // This suite has no notice transport; parking its notice keeps the shared outbox's due batch for others.
        await database
          .update(schema.billingRecoveryNotice)
          .set({ nextAttemptAt: new Date('9999-12-31T00:00:00Z') })
          .where(eq(schema.billingRecoveryNotice.invoiceId, invoiceId));
      });
    });

    /** A Stripe subscription with no local row, whose Customer carries `stamp` (or none). */
    const unownedSubscription = (stamp: string | undefined) => {
      const remoteSubscriptionId = `sub_${randomUUID().replaceAll('-', '')}`;
      const customerId = `cus_${randomUUID().replaceAll('-', '')}`;
      foreignCustomers.set(customerId, stamp === undefined ? {} : { tau_environment: stamp });
      remoteSubscriptions.set(remoteSubscriptionId, {
        id: remoteSubscriptionId,
        object: 'subscription',
        customer: customerId,
        livemode: false,
        status: 'active',
        cancel_at_period_end: false,
        canceled_at: null,
        ended_at: null,
      });
      return { remoteSubscriptionId, customerId };
    };

    it("should finish another environment's subscription as foreign with the Customer's stamp as evidence", async () => {
      const { remoteSubscriptionId, customerId } = unownedSubscription('staging');
      await deliver('customer.subscription.updated', { id: remoteSubscriptionId, object: 'subscription' });
      const { id: sourceId } = await sourceRow('subscription', remoteSubscriptionId);

      expect(await pass()).toEqual({ processed: [sourceId], pending: [], failed: [] });
      expect(await sourceRow('subscription', remoteSubscriptionId)).toMatchObject({
        state: 'done',
        outcome: 'foreign',
        stripeStatus: 'active',
        errorCode: null,
        outcomeEvidence: {
          reason: 'customer_stamped_for_another_environment',
          customerId,
          stamp: 'staging',
          ownerLookup: { stripeSubscriptionId: remoteSubscriptionId },
        },
      });
    });

    it('should keep an own-stamped unbound subscription waiting, then park it in attention once 72 h old', async () => {
      const { remoteSubscriptionId, customerId } = unownedSubscription('development');
      // Delivered just under 72 h ago, so the bound passes while this test runs.
      await enqueue({
        sourceType: 'subscription',
        sourceId: remoteSubscriptionId,
        eventType: 'customer.subscription.updated',
        receivedAt: new Date(Date.now() - 72 * 60 * 60 * 1000 + 1500),
      });
      const { id: sourceId } = await sourceRow('subscription', remoteSubscriptionId);

      expect(await pass()).toEqual({ processed: [], pending: [sourceId], failed: [] });
      const waiting = await sourceRow('subscription', remoteSubscriptionId);
      expect(waiting).toMatchObject({
        state: 'pending',
        outcome: 'waiting',
        errorCode: 'source_pending',
        outcomeEvidence: { reason: 'owner_not_bound', customerId, stamp: 'development' },
      });
      expect(waiting.nextAttemptAt.getTime()).toBeGreaterThan(Date.now());

      await wait(2000);
      await database
        .update(billingStripeSource)
        .set({ nextAttemptAt: firstDue })
        .where(eq(billingStripeSource.id, sourceId));
      expect(await pass()).toEqual({ processed: [], pending: [sourceId], failed: [] });
      expect(await sourceRow('subscription', remoteSubscriptionId)).toMatchObject({
        state: 'attention',
        outcome: 'waiting',
        outcomeEvidence: { reason: 'owner_not_bound' },
      });
      expect(await inboxStates(remoteSubscriptionId)).toEqual(['pending']);
    });

    it('should park a source waiting since 72 h ago in attention, never claim it again and count it', async () => {
      const { remoteSubscriptionId } = unownedSubscription(undefined);
      await enqueue({
        sourceType: 'subscription',
        sourceId: remoteSubscriptionId,
        eventType: 'customer.subscription.updated',
        receivedAt: new Date(Date.now() - 73 * 60 * 60 * 1000),
      });
      const { id: sourceId } = await sourceRow('subscription', remoteSubscriptionId);

      expect(await pass()).toEqual({ processed: [], pending: [sourceId], failed: [] });
      expect(await sourceRow('subscription', remoteSubscriptionId)).toMatchObject({
        state: 'attention',
        outcome: 'waiting',
        outcomeEvidence: { reason: 'owner_not_bound', stamp: null },
      });

      // Parked sources are not claimable, so no pass reads the object from Stripe again.
      await database
        .update(billingStripeSource)
        .set({ nextAttemptAt: firstDue })
        .where(eq(billingStripeSource.id, sourceId));
      const before = requests.length;
      const later = await pass();
      expect([...later.processed, ...later.pending, ...later.failed]).not.toContain(sourceId);
      expect(requests.slice(before).filter((request) => request.includes(remoteSubscriptionId))).toEqual([]);

      const gauge = await createOperationsGaugeSource(client, 'development').stripeSourceAttention();
      const row = gauge.find((entry) => entry.sourceType === 'subscription' && entry.outcome === 'waiting');
      expect(row?.sources).toBeGreaterThanOrEqual(1);
      expect(row?.oldestAgeSeconds).toBeGreaterThanOrEqual(73 * 60 * 60);
    });

    it('should surface a paid invoice that does not match its offer in attention at once', async () => {
      const invoiceId = `in_${randomUUID().replaceAll('-', '')}`;
      const owned = await ownedSubscription({ slotState: 'current', status: 'active', principalMinor: '2500' });
      invoiceFixture = {
        invoiceId,
        subscriptionId: owned.remoteSubscriptionId,
        customerId: owned.remoteCustomerId,
        paid: true,
        periodStart: 1_796_860_800,
        periodEnd: 1_799_539_200,
      };
      await deliver('invoice.paid', { id: invoiceId, object: 'invoice' });
      const { id: sourceId } = await sourceRow('invoice', invoiceId);

      expect(await pass()).toEqual({ processed: [], pending: [sourceId], failed: [] });
      expect(await sourceRow('invoice', invoiceId)).toMatchObject({
        state: 'attention',
        outcome: 'attention',
        stripeStatus: 'paid',
        outcomeEvidence: { reason: 'invoice_owner_or_total_mismatch' },
      });
      expect(await database.select().from(billingPeriod).where(eq(billingPeriod.invoiceId, invoiceId))).toEqual([]);
    });

    it('should finish a source whose Stripe object was deleted as gone', async () => {
      const invoiceId = `in_${randomUUID().replaceAll('-', '')}`;
      missingObjects.add(invoiceId);
      await deliver('invoice.updated', { id: invoiceId, object: 'invoice' });
      const { id: sourceId } = await sourceRow('invoice', invoiceId);

      expect(await pass()).toEqual({ processed: [sourceId], pending: [], failed: [] });
      expect(await sourceRow('invoice', invoiceId)).toMatchObject({
        state: 'done',
        outcome: 'gone',
        stripeStatus: 'deleted',
        errorCode: null,
        outcomeEvidence: {
          reason: 'stripe_object_missing',
          stripeErrorCode: 'resource_missing',
        },
      });
    });
  });

  describe('hosted Checkout without its webhook', () => {
    afterEach(() => {
      paymentIntentFixtureId = 'pi_foundation_paid';
      paymentChargeFixtureId = 'ch_foundation_paid';
      paymentStatus = 'succeeded';
      invoiceFixture = undefined;
    });

    /** A dispatched hosted top-up whose Stripe Session is still open. */
    const openHostedTopup = async (name: string) => {
      const userId = testUserId(randomUUID());
      await database.insert(user).values({ id: userId, name, email: `${userId}@test.invalid`, emailVerified: true });
      const prepared = await payments.prepareTopup(userId, {
        requestId: exampleId(paymentRequestIdSchema, randomUUID()),
        returnPath: '/settings/billing',
        amountMinor: '537',
        method: 'checkout',
      });
      await expect(payments.confirmAction(userId, prepared.actionId)).resolves.toMatchObject({
        state: 'redirect_required',
      });
      const [leg] = await database
        .select()
        .from(billingProviderLeg)
        .where(eq(billingProviderLeg.purchaseId, prepared.actionId));
      const [binding] = await database
        .select()
        .from(billingStripeCustomer)
        .where(eq(billingStripeCustomer.id, leg?.customerBindingId ?? ''));
      const session = checkoutSessions.get(leg?.providerObjectId ?? '');
      if (
        leg === undefined ||
        session === undefined ||
        binding?.stripeCustomerId === null ||
        binding?.stripeCustomerId === undefined
      ) {
        throw new Error('Hosted top-up fixture is incomplete');
      }
      return { userId, actionId: prepared.actionId, leg, customerId: binding.stripeCustomerId, session };
    };

    /**
     * Stripe completes the Session and settles its charge; the webhook endpoint never receives the events. A Session
     * whose earlier attempt was declined completes on that attempt's PaymentIntent.
     */
    const payHostedTopup = (topup: Awaited<ReturnType<typeof openHostedTopup>>, paymentIntentId?: string): void => {
      const suffix = randomUUID().replaceAll('-', '');
      paymentIntentFixtureId = paymentIntentId ?? `pi_hosted_${suffix}`;
      paymentChargeFixtureId = `ch_hosted_${suffix}`;
      paymentStatus = 'succeeded';
      paymentFixture = {
        purchaseId: topup.actionId,
        providerLegId: topup.leg.id,
        customerBindingId: topup.leg.customerBindingId,
        customerId: topup.customerId,
      };
      Object.assign(topup.session, {
        status: 'complete',
        payment_status: 'paid',
        payment_intent: paymentIntentFixtureId,
        url: null,
        currency: 'usd',
        amount_subtotal: 537,
        amount_total: 537,
        total_details: { amount_tax: 0 },
        automatic_tax: { status: 'complete' },
        customer_details: { address: latestCustomerAddress },
        metadata: {
          tau_purchase_id: topup.actionId,
          tau_customer_binding_id: topup.leg.customerBindingId,
          tau_provider_leg_id: topup.leg.id,
        },
      });
    };

    /** Leaves one provider leg due, so a bounded pass works on it alone. */
    const onlyDue = async (legId: string): Promise<void> => {
      await database
        .update(billingStripeSource)
        .set({ nextAttemptAt: new Date('9999-12-31T00:00:00Z') })
        .where(eq(billingStripeSource.stripeAccountId, stripeAccountId));
      await database
        .update(billingProviderLeg)
        .set({ nextAttemptAt: new Date('9999-12-31T00:00:00Z') })
        .where(eq(billingProviderLeg.environment, 'development'));
      await database
        .update(billingProviderLeg)
        .set({ nextAttemptAt: sql`transaction_timestamp() - interval '1 second'` })
        .where(eq(billingProviderLeg.id, legId));
    };

    /** The error code the sweep left on a leg, for a failing assertion's message. */
    const legError = async (legId: string): Promise<string | undefined> => {
      const [row] = await database
        .select({ errorCode: billingProviderLeg.errorCode })
        .from(billingProviderLeg)
        .where(eq(billingProviderLeg.id, legId));
      return row?.errorCode ?? undefined;
    };

    /** Delivers one signed event the way Stripe's endpoint would, once it is re-enabled. */
    const deliverLater = async (type: string, object: { readonly id: string; readonly object: string }) => {
      const body = JSON.stringify({
        id: `evt_${randomUUID().replaceAll('-', '')}`,
        object: 'event',
        api_version: stripeApiVersion,
        type,
        created: Math.floor(Date.now() / 1000),
        livemode: false,
        data: { object },
      });
      await payments.receiveWebhook(
        new TextEncoder().encode(body),
        fixtureStripe.webhooks.generateTestHeaderString({ payload: body, secret: 'whsec_fixture_1234567890' }),
      );
    };

    it('should fulfil a paid hosted top-up once from the provider-leg sweep', async () => {
      const topup = await openHostedTopup('Hosted Sweep');
      payHostedTopup(topup);
      await onlyDue(topup.leg.id);
      const recovery = await payments.recoverPayments({ environment: 'development', limit: 1 });
      expect(
        recovery,
        JSON.stringify({ errorCode: await legError(topup.leg.id), requests: requests.slice(-20) }),
      ).toEqual({
        processed: [topup.leg.id],
        pending: [],
        failed: [],
      });
      await expect(payments.getAction(topup.userId, topup.actionId)).resolves.toMatchObject({
        state: 'fulfilled',
        receipt: { grantedCreditAtoms: '5370000' },
      });
      const [purchase] = await database.select().from(billingPurchase).where(eq(billingPurchase.id, topup.actionId));
      // Stripe's settled charge dates the acceptance, not the pass that read it.
      expect(purchase?.paidAt).toEqual(new Date(1_788_650_001_000));

      // A later real delivery of the success event finds the purchase already fulfilled.
      await deliverLater('payment_intent.succeeded', { id: paymentIntentFixtureId, object: 'payment_intent' });
      const replay = await payments.recoverPayments({ environment: 'development', limit: 1 });
      expect(replay).toMatchObject({ processed: [expect.any(String)], pending: [], failed: [] });
      const [delivered] = await database
        .select()
        .from(billingStripeSource)
        .where(
          and(
            eq(billingStripeSource.sourceType, 'payment_intent'),
            eq(billingStripeSource.sourceId, paymentIntentFixtureId),
          ),
        );
      expect(delivered).toMatchObject({ state: 'done', errorCode: null });
      const grants = await database
        .select()
        .from(creditTransaction)
        .where(eq(creditTransaction.purchaseId, topup.actionId));
      expect(grants).toHaveLength(1);
    });

    it('should fulfil a paid hosted top-up once when its customer returns and recovers it', async () => {
      const topup = await openHostedTopup('Hosted Recover');
      payHostedTopup(topup);
      const first = await payments.recoverAction(topup.userId, topup.actionId);
      expect(first, JSON.stringify(requests.slice(-20))).toMatchObject({
        state: 'fulfilled',
        receipt: { grantedCreditAtoms: '5370000' },
      });
      // A terminal action is answered from the database: no Stripe read, no new lease.
      const stripeRequests = requests.length;
      const second = await payments.recoverAction(topup.userId, topup.actionId);
      expect(second).toMatchObject({ state: 'fulfilled', receipt: first.receipt });
      expect(requests.length).toBe(stripeRequests);
      // A later real delivery of the success event finds the recovered purchase already fulfilled.
      await onlyDue(topup.leg.id);
      await deliverLater('payment_intent.succeeded', { id: paymentIntentFixtureId, object: 'payment_intent' });
      await expect(payments.recoverPayments({ environment: 'development', limit: 1 })).resolves.toMatchObject({
        processed: [expect.any(String)],
        pending: [],
        failed: [],
      });
      await expect(payments.getAction(topup.userId, topup.actionId)).resolves.toMatchObject({
        state: 'fulfilled',
        receipt: first.receipt,
      });
      const grants = await database
        .select()
        .from(creditTransaction)
        .where(eq(creditTransaction.purchaseId, topup.actionId));
      expect(grants).toHaveLength(1);
    });

    it('should keep an open hosted Checkout resumable when its customer recovers it', async () => {
      const topup = await openHostedTopup('Hosted Open');
      await expect(payments.recoverAction(topup.userId, topup.actionId)).resolves.toMatchObject({
        state: 'redirect_required',
        redirectUrl: topup.session['url'],
      });
    });

    /** A second hosted top-up request for the same customer. */
    const anotherTopup = async (userId: UserId) =>
      payments.prepareTopup(userId, {
        requestId: exampleId(paymentRequestIdSchema, randomUUID()),
        returnPath: '/settings/billing',
        amountMinor: '537',
        method: 'checkout',
      });

    it('should close an expired hosted top-up from the provider-leg sweep and let its customer buy again', async () => {
      const topup = await openHostedTopup('Hosted Expired Sweep');
      // Stripe expired the Session after 24 hours; its `checkout.session.expired` event never arrives.
      Object.assign(topup.session, { status: 'expired', url: null });
      await expect(anotherTopup(topup.userId)).rejects.toMatchObject({ response: { code: 'action_already_pending' } });
      await onlyDue(topup.leg.id);
      const swept = await payments.recoverPayments({ environment: 'development', limit: 1 });
      const diagnostic = JSON.stringify({ errorCode: await legError(topup.leg.id), requests: requests.slice(-20) });
      expect(swept, diagnostic).toEqual({ processed: [topup.leg.id], pending: [], failed: [] });
      await expect(payments.getAction(topup.userId, topup.actionId)).resolves.toMatchObject({
        state: 'failed',
        redirectUrl: null,
      });
      const [closed] = await database.select().from(billingProviderLeg).where(eq(billingProviderLeg.id, topup.leg.id));
      expect(closed).toMatchObject({
        state: 'expired',
        terminalEvidence: { version: 'stripe-payment-checkout-expired-v1', amountReceived: '0' },
        nextAttemptAt: new Date('9999-12-31T00:00:00Z'),
      });
      // The closed leg is never due again, so a later pass reads nothing from Stripe.
      const stripeRequests = requests.length;
      await expect(payments.recoverPayments({ environment: 'development', limit: 1 })).resolves.toEqual({
        processed: [],
        pending: [],
        failed: [],
      });
      expect(requests.length).toBe(stripeRequests);
      await expect(anotherTopup(topup.userId)).resolves.toMatchObject({ state: 'prepared' });
    });

    it('should cancel an expired hosted top-up when its customer recovers it', async () => {
      const topup = await openHostedTopup('Hosted Expired Recover');
      Object.assign(topup.session, { status: 'expired', url: null });
      await expect(payments.recoverAction(topup.userId, topup.actionId)).resolves.toMatchObject({
        state: 'canceled',
        redirectUrl: null,
      });
      const [closed] = await database.select().from(billingProviderLeg).where(eq(billingProviderLeg.id, topup.leg.id));
      expect(closed).toMatchObject({
        state: 'expired',
        terminalEvidence: { version: 'stripe-payment-checkout-expired-v1', amountReceived: '0' },
      });
      await expect(anotherTopup(topup.userId)).resolves.toMatchObject({ state: 'prepared' });
    });

    /** The issuer declines the card the customer entered: Stripe keeps the Session open on a waiting PaymentIntent. */
    const declineHostedTopup = (topup: Awaited<ReturnType<typeof openHostedTopup>>): string => {
      paymentIntentFixtureId = `pi_hosted_declined_${randomUUID().replaceAll('-', '')}`;
      paymentStatus = 'requires_payment_method';
      paymentFixture = {
        purchaseId: topup.actionId,
        providerLegId: topup.leg.id,
        customerBindingId: topup.leg.customerBindingId,
        customerId: topup.customerId,
      };
      topup.session['payment_intent'] = paymentIntentFixtureId;
      return paymentIntentFixtureId;
    };

    /** Delivers the decline's own event and settles it alone, as the webhook worker would. */
    const deliverDecline = async (topup: Awaited<ReturnType<typeof openHostedTopup>>, paymentIntentId: string) => {
      await onlyDue(topup.leg.id);
      await deliverLater('payment_intent.payment_failed', { id: paymentIntentId, object: 'payment_intent' });
      const pass = await payments.recoverPayments({ environment: 'development', limit: 1 });
      // The open Session still decides the payment, so the PaymentIntent's source waits rather than settling it.
      expect(pass, JSON.stringify({ errorCode: await legError(topup.leg.id), requests: requests.slice(-20) })).toEqual({
        processed: [],
        pending: [expect.any(String)],
        failed: [],
      });
    };

    /** The PaymentIntent's queued source, read back after the pass that settled it. */
    const paymentIntentSource = async (paymentIntentId: string) => {
      const [source] = await database
        .select()
        .from(billingStripeSource)
        .where(
          and(eq(billingStripeSource.sourceType, 'payment_intent'), eq(billingStripeSource.sourceId, paymentIntentId)),
        );
      return source;
    };

    it('should keep a hosted top-up resumable at its Checkout link after a declined card', async () => {
      const topup = await openHostedTopup('Hosted Declined');
      const paymentIntentId = declineHostedTopup(topup);
      await deliverDecline(topup, paymentIntentId);
      // The provider-leg sweep re-reads the open Session and leaves the purchase where its customer can pay.
      await onlyDue(topup.leg.id);
      const swept = await payments.recoverPayments({ environment: 'development', limit: 1 });
      const diagnostic = JSON.stringify({ errorCode: await legError(topup.leg.id), requests: requests.slice(-20) });
      expect(swept, diagnostic).toEqual({ processed: [topup.leg.id], pending: [], failed: [] });
      const resumable = { state: 'redirect_required', redirectUrl: topup.session['url'], attention: null };
      await expect(payments.getAction(topup.userId, topup.actionId)).resolves.toMatchObject(resumable);
      await expect(payments.recoverAction(topup.userId, topup.actionId)).resolves.toMatchObject(resumable);
      const [purchase] = await database.select().from(billingPurchase).where(eq(billingPurchase.id, topup.actionId));
      expect(purchase?.state).toBe('pending');
      const [leg] = await database.select().from(billingProviderLeg).where(eq(billingProviderLeg.id, topup.leg.id));
      expect(leg).toMatchObject({ state: 'known', errorCode: null });

      // Its customer can still walk away: cancelling expires the Session, which cancels its PaymentIntent.
      await expect(payments.cancelAction(topup.userId, topup.actionId)).resolves.toMatchObject({
        state: 'canceled',
        redirectUrl: null,
      });
      // The cancellation's own event finds the purchase closed and settles the waiting source.
      await onlyDue(topup.leg.id);
      await deliverLater('payment_intent.canceled', { id: paymentIntentId, object: 'payment_intent' });
      await expect(payments.recoverPayments({ environment: 'development', limit: 1 })).resolves.toEqual({
        processed: [expect.any(String)],
        pending: [],
        failed: [],
      });
      await expect(paymentIntentSource(paymentIntentId)).resolves.toMatchObject({ state: 'done', errorCode: null });
      await expect(anotherTopup(topup.userId)).resolves.toMatchObject({ state: 'prepared' });
    });

    it('should fulfil a hosted top-up its customer pays in the same Checkout after a declined card', async () => {
      const topup = await openHostedTopup('Hosted Declined Then Paid');
      const paymentIntentId = declineHostedTopup(topup);
      await deliverDecline(topup, paymentIntentId);
      await expect(payments.getAction(topup.userId, topup.actionId)).resolves.toMatchObject({
        state: 'redirect_required',
      });
      // A second card succeeds on the same PaymentIntent and Stripe completes the Session.
      payHostedTopup(topup, paymentIntentId);
      await deliverLater('payment_intent.succeeded', { id: paymentIntentId, object: 'payment_intent' });
      await deliverLater('checkout.session.completed', {
        id: topup.leg.providerObjectId ?? '',
        object: 'checkout.session',
      });
      const settled = await payments.recoverPayments({ environment: 'development', limit: 4 });
      expect(settled, JSON.stringify(requests.slice(-20))).toEqual({
        processed: [expect.any(String), expect.any(String)],
        pending: [],
        failed: [],
      });
      await expect(payments.getAction(topup.userId, topup.actionId)).resolves.toMatchObject({
        state: 'fulfilled',
        receipt: { grantedCreditAtoms: '5370000' },
      });
      await expect(paymentIntentSource(paymentIntentId)).resolves.toMatchObject({ state: 'done', errorCode: null });
      const grants = await database
        .select()
        .from(creditTransaction)
        .where(eq(creditTransaction.purchaseId, topup.actionId));
      expect(grants).toHaveLength(1);
    });

    it.each([
      ['payment_intent.canceled', 'checkout.session.expired'],
      ['checkout.session.expired', 'payment_intent.canceled'],
    ] as const)(
      'should fail a declined hosted top-up when its Checkout expires, %s first, and let its account close',
      async (first, second) => {
        const topup = await openHostedTopup(`Hosted Declined Expired ${first}`);
        const paymentIntentId = declineHostedTopup(topup);
        await deliverDecline(topup, paymentIntentId);
        const closure = new BillingAccountClosureService(
          { database: runtimeDatabase },
          { recoverAndCancel: async () => ({ status: 'not_created' }) },
          'development',
        );
        await expect(
          closure.prepare({ authUserId: topup.userId, requestId: exampleId(paymentRequestIdSchema, randomUUID()) }),
        ).rejects.toMatchObject({
          response: { code: 'payment_action_pending' },
        });
        // Stripe expires the abandoned Session after 24 hours and cancels its PaymentIntent.
        Object.assign(topup.session, { status: 'expired', url: null });
        paymentStatus = 'canceled';
        const objects = {
          'payment_intent.canceled': { id: paymentIntentId, object: 'payment_intent' },
          'checkout.session.expired': { id: topup.leg.providerObjectId ?? '', object: 'checkout.session' },
        };
        /** Delivers one of the two events and settles it in a pass of its own. */
        const settle = async (type: typeof first) => {
          await deliverLater(type, objects[type]);
          const pass = await payments.recoverPayments({ environment: 'development', limit: 1 });
          const diagnostic = JSON.stringify({
            type,
            errorCode: await legError(topup.leg.id),
            requests: requests.slice(-20),
          });
          expect(pass, diagnostic).toEqual({ processed: [expect.any(String)], pending: [], failed: [] });
        };
        await settle(first);
        await settle(second);
        await expect(payments.getAction(topup.userId, topup.actionId)).resolves.toMatchObject({
          state: 'failed',
          redirectUrl: null,
        });
        const [closed] = await database
          .select()
          .from(billingProviderLeg)
          .where(eq(billingProviderLeg.id, topup.leg.id));
        expect(closed).toMatchObject({
          state: 'expired',
          terminalEvidence: { version: 'stripe-payment-checkout-expired-v1', paymentIntentId, amountReceived: '0' },
        });
        await expect(paymentIntentSource(paymentIntentId)).resolves.toMatchObject({ state: 'done', errorCode: null });
        await expect(
          closure.prepare({ authUserId: topup.userId, requestId: exampleId(paymentRequestIdSchema, randomUUID()) }),
        ).resolves.toMatchObject({
          state: 'ready_for_auth_deletion',
        });
      },
    );

    // A payment_intent leg carries no Checkout session, so the charge-time fallback never applies to it: this
    // pins that a settled saved-card charge still waits for its event. The extra conjunct on the fallback (a
    // Checkout leg whose request names a payment method) is forward defence that no fixture can build today.
    it('should keep a saved-card charge waiting for its event although its charge has settled', async () => {
      const userId = testUserId(randomUUID());
      await database
        .insert(user)
        .values({ id: userId, name: 'Saved Card Waits', email: `${userId}@test.invalid`, emailVerified: true });
      const prepared = await payments.prepareTopup(userId, {
        requestId: exampleId(paymentRequestIdSchema, randomUUID()),
        returnPath: '/settings/billing',
        amountMinor: '537',
        method: 'saved_card',
      });
      const [leg] = await database
        .select()
        .from(billingProviderLeg)
        .where(eq(billingProviderLeg.purchaseId, prepared.actionId));
      const [binding] = await database
        .select()
        .from(billingStripeCustomer)
        .where(eq(billingStripeCustomer.id, leg?.customerBindingId ?? ''));
      if (leg === undefined || binding?.stripeCustomerId === null || binding?.stripeCustomerId === undefined) {
        throw new Error('Saved-card fixture is incomplete');
      }
      const suffix = randomUUID().replaceAll('-', '');
      paymentFixture = {
        purchaseId: prepared.actionId,
        providerLegId: leg.id,
        customerBindingId: leg.customerBindingId,
        customerId: binding.stripeCustomerId,
      };
      paymentIntentFixtureId = `pi_saved_${suffix}`;
      paymentChargeFixtureId = `ch_saved_${suffix}`;
      await payments.confirmAction(userId, prepared.actionId);
      // Stripe has settled the charge, but a saved-card leg takes no charge-time acceptance: only the event does.
      await onlyDue(leg.id);
      const swept = await payments.recoverPayments({ environment: 'development', limit: 1 });
      expect(swept.failed, (await legError(leg.id)) ?? '').toEqual([]);
      const waiting = await payments.getAction(userId, prepared.actionId);
      expect(waiting.state).toMatch(/^(?:processing|funds_received)$/u);
      await deliverLater('payment_intent.succeeded', { id: paymentIntentFixtureId, object: 'payment_intent' });
      const delivered = await payments.recoverPayments({ environment: 'development', limit: 1 });
      expect(delivered.failed, JSON.stringify(requests.slice(-20))).toEqual([]);
      await expect(payments.getAction(userId, prepared.actionId)).resolves.toMatchObject({
        state: 'fulfilled',
        receipt: { grantedCreditAtoms: '5370000' },
      });
    });

    /** A dispatched hosted Pro Checkout, still open. */
    const openHostedPro = async (name: string) => {
      const userId = testUserId(randomUUID());
      await database.insert(user).values({ id: userId, name, email: `${userId}@test.invalid`, emailVerified: true });
      const action = await payments.prepareSubscription(userId, {
        requestId: exampleId(paymentRequestIdSchema, randomUUID()),
        returnPath: '/settings/billing',
      });
      const [leg] = await database
        .select()
        .from(billingProviderLeg)
        .where(eq(billingProviderLeg.subscriptionId, action.actionId));
      const [binding] = await database
        .select()
        .from(billingStripeCustomer)
        .where(eq(billingStripeCustomer.id, leg?.customerBindingId ?? ''));
      const session = checkoutSessions.get(leg?.providerObjectId ?? '');
      if (
        leg === undefined ||
        session === undefined ||
        binding?.stripeCustomerId === null ||
        binding?.stripeCustomerId === undefined
      ) {
        throw new Error('Hosted Pro fixture is incomplete');
      }
      return { userId, action, leg, customerId: binding.stripeCustomerId, session };
    };

    /** Stripe completes the Pro Session with its subscription and paid first invoice; no event is delivered. */
    const payHostedPro = (pro: Awaited<ReturnType<typeof openHostedPro>>) => {
      const suffix = randomUUID().replaceAll('-', '');
      const remoteSubscriptionId = `sub_hosted_${suffix}`;
      const invoiceId = `in_hosted_${suffix}`;
      invoiceFixture = {
        invoiceId,
        subscriptionId: remoteSubscriptionId,
        customerId: pro.customerId,
        paid: true,
        // The fixture's invoice payment settles inside this period, which runs past today.
        periodStart: 1_788_600_000,
        periodEnd: Math.floor(Date.now() / 1000) + 30 * 24 * 60 * 60,
      };
      Object.assign(pro.session, {
        status: 'complete',
        payment_status: 'paid',
        subscription: remoteSubscriptionId,
        invoice: invoiceId,
        url: null,
      });
      return { remoteSubscriptionId, invoiceId };
    };

    it('should queue the first invoice on recover when checkout.session.completed linked Pro without it', async () => {
      const pro = await openHostedPro('Hosted Pro Linked');
      const { remoteSubscriptionId, invoiceId } = payHostedPro(pro);
      // Only the delivered session event is due: the leg sweep must not be the one that queues the invoice.
      await onlyDue(pro.leg.id);
      await database
        .update(billingProviderLeg)
        .set({ nextAttemptAt: new Date('9999-12-31T00:00:00Z') })
        .where(eq(billingProviderLeg.id, pro.leg.id));
      await deliverLater('checkout.session.completed', {
        id: pro.leg.providerObjectId ?? '',
        object: 'checkout.session',
      });
      const linkedBySession = await payments.recoverPayments({ environment: 'development', limit: 1 });
      expect(linkedBySession, JSON.stringify(requests.slice(-20))).toMatchObject({ failed: [] });
      const [linked] = await database.select().from(subscription).where(eq(subscription.id, pro.action.actionId));
      expect(linked?.stripeSubscriptionId).toBe(remoteSubscriptionId);
      const [queued] = await database
        .select()
        .from(billingStripeSource)
        .where(and(eq(billingStripeSource.sourceType, 'invoice'), eq(billingStripeSource.sourceId, invoiceId)));
      expect(queued).toBeUndefined();
      // The customer returns: recover queues the invoice the session event never did and settles it inline.
      const recovered = await payments.recoverAction(pro.userId, pro.action.actionId);
      expect(recovered, JSON.stringify(requests.slice(-20))).toMatchObject({
        state: 'fulfilled',
        receipt: { grantedCreditAtoms: '20000000' },
      });
      const [settled] = await database
        .select()
        .from(billingStripeSource)
        .where(and(eq(billingStripeSource.sourceType, 'invoice'), eq(billingStripeSource.sourceId, invoiceId)));
      // Inserted at 0, queued to 1 by markStripeSourcePending, claimed inline to 2; the claim's finish never resets it.
      expect(settled).toMatchObject({ state: 'done', generation: 2n });
      // A second recover answers the terminal action without touching the settled source.
      const stripeRequests = requests.length;
      await expect(payments.recoverAction(pro.userId, pro.action.actionId)).resolves.toMatchObject({
        state: 'fulfilled',
      });
      expect(requests.length).toBe(stripeRequests);
      const [unchanged] = await database
        .select()
        .from(billingStripeSource)
        .where(and(eq(billingStripeSource.sourceType, 'invoice'), eq(billingStripeSource.sourceId, invoiceId)));
      expect(unchanged).toMatchObject({ state: 'done', generation: 2n });
    });

    it('should grant Pro from a paid subscription Checkout through the sweep and keep it idempotent', async () => {
      const pro = await openHostedPro('Hosted Pro');
      const { remoteSubscriptionId, invoiceId } = payHostedPro(pro);
      const { userId, action, leg } = pro;
      await onlyDue(leg.id);
      // The sweep links the Stripe subscription and queues its first invoice, as `invoice.paid` would.
      const swept = await payments.recoverPayments({ environment: 'development', limit: 1 });
      expect(swept, JSON.stringify({ errorCode: await legError(leg.id), requests: requests.slice(-20) })).toEqual({
        processed: [leg.id],
        pending: [],
        failed: [],
      });
      const [linked] = await database.select().from(subscription).where(eq(subscription.id, action.actionId));
      expect(linked?.stripeSubscriptionId).toBe(remoteSubscriptionId);
      const granted = await payments.recoverPayments({ environment: 'development', limit: 1 });
      expect(granted, JSON.stringify(requests.slice(-20))).toMatchObject({
        processed: [expect.any(String)],
        pending: [],
        failed: [],
      });
      const databaseService = mock<DatabaseService>();
      // Assigned rather than passed to `mock`, which would wrap the live client in proxies.
      Object.assign(databaseService, { database });
      const billing = new BillingService(
        databaseService,
        new ConfigService<Environment, true>({
          BILLING_ENVIRONMENT: 'development',
          STRIPE_ACCOUNT_ID: stripeAccountId,
          STRIPE_LIVEMODE: false,
        }),
        mockDeep<Stripe>(),
      );
      await expect(billing.getEntitlements(userId)).resolves.toMatchObject({ tier: 'pro' });
      const fulfilled = await payments.getAction(userId, action.actionId);
      expect(fulfilled).toMatchObject({ state: 'fulfilled', receipt: { grantedCreditAtoms: '20000000' } });

      // Recovering again and a later real `invoice.paid` delivery both re-read the same paid period.
      await expect(payments.recoverAction(userId, action.actionId)).resolves.toMatchObject({
        state: 'fulfilled',
        receipt: fulfilled.receipt,
      });
      await deliverLater('invoice.paid', { id: invoiceId, object: 'invoice' });
      expect(await payments.recoverPayments({ environment: 'development', limit: 1 })).toMatchObject({
        processed: [expect.any(String)],
        pending: [],
        failed: [],
      });
      const [period] = await database.select().from(billingPeriod).where(eq(billingPeriod.invoiceId, invoiceId));
      const grants = await database
        .select()
        .from(creditTransaction)
        .where(eq(creditTransaction.periodId, period?.id ?? ''));
      expect(grants).toHaveLength(1);
      await expect(billing.getEntitlements(userId)).resolves.toMatchObject({ tier: 'pro' });
    });

    it('should end an expired Pro Checkout from the provider-leg sweep so its customer can subscribe again', async () => {
      const pro = await openHostedPro('Hosted Pro Expired');
      // Stripe expired the Session after 24 hours; its `checkout.session.expired` event never arrives.
      Object.assign(pro.session, { status: 'expired', url: null });
      const request = () => ({
        requestId: exampleId(paymentRequestIdSchema, randomUUID()),
        returnPath: '/settings/billing',
      });
      await expect(payments.prepareSubscription(pro.userId, request())).rejects.toMatchObject({
        response: { code: 'action_already_pending' },
      });
      await onlyDue(pro.leg.id);
      const swept = await payments.recoverPayments({ environment: 'development', limit: 1 });
      const diagnostic = JSON.stringify({ errorCode: await legError(pro.leg.id), requests: requests.slice(-20) });
      expect(swept, diagnostic).toEqual({ processed: [pro.leg.id], pending: [], failed: [] });
      const [ended] = await database.select().from(subscription).where(eq(subscription.id, pro.action.actionId));
      expect(ended).toMatchObject({ slotState: 'ended', status: 'incomplete_expired', stripeSubscriptionId: null });
      const [closed] = await database.select().from(billingProviderLeg).where(eq(billingProviderLeg.id, pro.leg.id));
      expect(closed).toMatchObject({
        state: 'expired',
        terminalEvidence: { version: 'stripe-subscription-checkout-expired-v1' },
        nextAttemptAt: new Date('9999-12-31T00:00:00Z'),
      });
      const again = await payments.prepareSubscription(pro.userId, request());
      expect(again).toMatchObject({ state: 'redirect_required' });
      expect(again.actionId).not.toBe(pro.action.actionId);
    });

    it('should never offer a paid Pro Checkout awaiting its first invoice as a Checkout to resume', async () => {
      const pro = await openHostedPro('Hosted Pro Awaiting Invoice');
      // Checkout completed and linked its subscription; the first invoice has not been reconciled yet.
      await database
        .update(subscription)
        .set({ stripeSubscriptionId: `sub_awaiting_${randomUUID().replaceAll('-', '')}` })
        .where(eq(subscription.id, pro.action.actionId));
      await expect(payments.getAction(pro.userId, pro.action.actionId)).resolves.toMatchObject({
        state: 'processing',
        redirectUrl: null,
      });
      await expect(
        payments.prepareSubscription(pro.userId, {
          requestId: exampleId(paymentRequestIdSchema, randomUUID()),
          returnPath: '/settings/billing',
        }),
      ).rejects.toMatchObject({
        response: { code: 'action_already_pending', action: { state: 'processing', redirectUrl: null } },
      });
    });

    it('should create a Pro Checkout whose first create failed from the provider-leg sweep', async () => {
      const userId = testUserId(randomUUID());
      await database
        .insert(user)
        .values({ id: userId, name: 'Lost Pro Create', email: `${userId}@test.invalid`, emailVerified: true });
      checkoutCreateFails = true;
      try {
        await expect(
          payments.prepareSubscription(userId, {
            requestId: exampleId(paymentRequestIdSchema, randomUUID()),
            returnPath: '/settings/billing',
          }),
        ).rejects.toThrow();
      } finally {
        checkoutCreateFails = false;
      }
      const [owned] = await database
        .select({ id: subscription.id })
        .from(subscription)
        .innerJoin(billingProviderLeg, eq(billingProviderLeg.subscriptionId, subscription.id))
        .innerJoin(billingStripeCustomer, eq(billingStripeCustomer.id, billingProviderLeg.customerBindingId))
        .where(and(eq(subscription.slotState, 'pending'), eq(billingProviderLeg.state, 'dispatched')))
        .orderBy(sql`${subscription.updatedAt} desc`)
        .limit(1);
      const actionId = owned?.id ?? '';
      await expect(payments.getAction(userId, exampleId(paymentActionIdSchema, actionId))).resolves.toMatchObject({
        state: 'creating',
      });
      const [leg] = await database
        .select()
        .from(billingProviderLeg)
        .where(eq(billingProviderLeg.subscriptionId, actionId));
      await onlyDue(leg?.id ?? '');
      const swept = await payments.recoverPayments({ environment: 'development', limit: 1 });
      const diagnostic = JSON.stringify({ errorCode: await legError(leg?.id ?? ''), requests: requests.slice(-10) });
      expect(swept, diagnostic).toEqual({ processed: [leg?.id], pending: [], failed: [] });
      await expect(payments.getAction(userId, exampleId(paymentActionIdSchema, actionId))).resolves.toMatchObject({
        state: 'redirect_required',
        redirectUrl: expect.stringContaining('/checkout/cs_foundation_') as unknown,
      });
    });

    it('should finish an earlier PaymentIntent of a fulfilled hosted top-up as a superseded attempt', async () => {
      const topup = await openHostedTopup('Hosted Superseded Attempt');
      payHostedTopup(topup);
      const paidIntentId = paymentIntentFixtureId;
      await onlyDue(topup.leg.id);
      await deliverLater('payment_intent.succeeded', { id: paidIntentId, object: 'payment_intent' });
      await deliverLater('checkout.session.completed', {
        id: topup.leg.providerObjectId ?? '',
        object: 'checkout.session',
      });
      await payments.recoverPayments({ environment: 'development', limit: 4 });
      await expect(payments.getAction(topup.userId, topup.actionId)).resolves.toMatchObject({ state: 'fulfilled' });

      // A PaymentIntent the same leg left behind is cancelled later; the purchase was paid by the other one.
      const abandonedIntentId = `pi_hosted_abandoned_${randomUUID().replaceAll('-', '')}`;
      paymentIntentFixtureId = abandonedIntentId;
      paymentStatus = 'canceled';
      await onlyDue(topup.leg.id);
      await database
        .update(billingProviderLeg)
        .set({ nextAttemptAt: new Date('9999-12-31T00:00:00Z') })
        .where(eq(billingProviderLeg.id, topup.leg.id));
      await deliverLater('payment_intent.canceled', { id: abandonedIntentId, object: 'payment_intent' });
      const settled = await payments.recoverPayments({ environment: 'development', limit: 1 });
      expect(settled, JSON.stringify(requests.slice(-10))).toEqual({
        processed: [expect.any(String)],
        pending: [],
        failed: [],
      });
      await expect(paymentIntentSource(abandonedIntentId)).resolves.toMatchObject({
        state: 'done',
        outcome: 'idle',
        stripeStatus: 'canceled',
        outcomeEvidence: { reason: 'superseded_attempt' },
      });
    });

    it('should stamp this environment on the subscription a Pro Checkout creates', async () => {
      const pro = await openHostedPro('Hosted Pro Stamped');

      expect({
        subscription: latestCheckoutCreate?.get('subscription_data[metadata][tau_subscription_id]'),
        environment: latestCheckoutCreate?.get('subscription_data[metadata][tau_environment]'),
        session: latestCheckoutCreate?.get('metadata[tau_subscription_id]'),
        sessionEnvironment: latestCheckoutCreate?.get('metadata[tau_environment]'),
      }).toEqual({
        subscription: pro.action.actionId,
        environment: 'development',
        session: pro.action.actionId,
        sessionEnvironment: null,
      });
    });

    it('should make a waiting subscription source due as soon as its Checkout binds the subscription', async () => {
      const pro = await openHostedPro('Hosted Pro Bound Late');
      const { remoteSubscriptionId } = payHostedPro(pro);
      await onlyDue(pro.leg.id);
      await database
        .update(billingProviderLeg)
        .set({ nextAttemptAt: new Date('9999-12-31T00:00:00Z') })
        .where(eq(billingProviderLeg.id, pro.leg.id));
      const subscriptionSource = async () => {
        const [row] = await database
          .select()
          .from(billingStripeSource)
          .where(
            and(
              eq(billingStripeSource.sourceType, 'subscription'),
              eq(billingStripeSource.sourceId, remoteSubscriptionId),
            ),
          );
        return row;
      };
      // The subscription's own event is reconciled first, before the Checkout has bound it to its local row.
      await deliverLater('customer.subscription.created', { id: remoteSubscriptionId, object: 'subscription' });
      const early = await payments.recoverPayments({ environment: 'development', limit: 1 });
      expect(early, JSON.stringify(requests.slice(-10))).toMatchObject({ processed: [], failed: [] });
      const waiting = await subscriptionSource();
      expect(waiting).toMatchObject({
        state: 'pending',
        outcome: 'waiting',
        outcomeEvidence: { reason: 'owner_not_bound', stamp: 'development' },
      });
      expect(waiting?.nextAttemptAt.getTime()).toBeGreaterThan(Date.now());

      await deliverLater('checkout.session.completed', {
        id: pro.leg.providerObjectId ?? '',
        object: 'checkout.session',
      });
      const bound = await payments.recoverPayments({ environment: 'development', limit: 1 });
      expect(bound, JSON.stringify(requests.slice(-10))).toMatchObject({ processed: [expect.any(String)], failed: [] });
      const [linked] = await database.select().from(subscription).where(eq(subscription.id, pro.action.actionId));
      expect(linked?.stripeSubscriptionId).toBe(remoteSubscriptionId);
      const due = await subscriptionSource();
      expect(due?.state).toBe('pending');
      expect(due?.nextAttemptAt.getTime()).toBeLessThanOrEqual(Date.now());

      await expect(payments.recoverPayments({ environment: 'development', limit: 1 })).resolves.toEqual({
        processed: [waiting?.id],
        pending: [],
        failed: [],
      });
      await expect(subscriptionSource()).resolves.toMatchObject({
        state: 'done',
        outcome: 'settled',
        stripeStatus: 'active',
      });
    });

    it('should return from the portal as a portal visit, never as a payment action to resume or recover', async () => {
      const pro = await openHostedPro('Portal Visit');
      await database
        .update(subscription)
        .set({
          slotState: 'current',
          status: 'active',
          stripeSubscriptionId: `sub_portal_${randomUUID().replaceAll('-', '')}`,
        })
        .where(eq(subscription.id, pro.action.actionId));
      const created = await payments.createPortal(pro.userId, {
        requestId: exampleId(paymentRequestIdSchema, randomUUID()),
        returnPath: '/?settings=billing',
      });
      expect(created).toMatchObject({ purpose: 'billing_portal', state: 'redirect_required' });
      const returnUrl = new URL(latestPortalReturnUrl ?? 'http://invalid');
      expect(returnUrl.searchParams.get('billing_return')).toBe('portal');
      expect(returnUrl.searchParams.get('settings')).toBe('billing');
      expect(returnUrl.searchParams.has('payment_action')).toBe(false);
      // Read back, the visit is over: its short-lived session link is never offered again.
      await expect(payments.getAction(pro.userId, created.actionId)).resolves.toMatchObject({
        state: 'completed',
        redirectUrl: null,
      });
      const listed = await payments.listActions(pro.userId);
      expect(listed.map((action) => action.actionId)).not.toContain(created.actionId);
      await expect(payments.listActions(pro.userId, 'billing_portal')).resolves.toEqual([]);
      await database
        .update(billingProviderLeg)
        .set({ state: 'attention' })
        .where(eq(billingProviderLeg.id, created.actionId));
      await onlyDue(created.actionId);
      // Nothing about a portal session is recoverable, so the sweep never claims one.
      await expect(payments.recoverPayments({ environment: 'development', limit: 1 })).resolves.toEqual({
        processed: [],
        pending: [],
        failed: [],
      });
    });
  });
});
