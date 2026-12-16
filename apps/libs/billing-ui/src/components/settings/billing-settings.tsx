import { Heading } from '@taucad/ui/components/heading';
import { SettingsItem, SettingsSectionCard } from '@taucad/settings-ui/components/settings/settings-item';
import { WebHandOffRow } from '@taucad/settings-ui/components/settings/web-hand-off-row';
import { useId, useRef, useState } from 'react';
import { useIsFetching, useQueryClient } from '@tanstack/react-query';
import { ExternalLink, LoaderCircle, Plus } from 'lucide-react';
import {
  formatCreditAtomsDisplay,
  formatMonthlyPrice,
  monthlyCreditsFromBalance,
  tauPlanCatalog,
} from '@taucad/billing';
import type { EntitlementLifecycle, Entitlements } from '@taucad/billing';
import { useEntitlements } from '@taucad/billing/hooks/use-entitlements';
import { useCredits } from '@taucad/billing/hooks/use-credits';
import { useBillingSession } from '@taucad/billing/hooks/billing-session';
import {
  billingReturnPath,
  createPaymentRequestId,
  createPortalAction,
  followPaymentRedirect,
} from '#lib/billing-payment-client.js';
import { formatCredits } from '#utils/credits.utils.js';
import { CardContent } from '@taucad/ui/components/card';
import { Skeleton } from '@taucad/ui/components/skeleton';
import { PaymentMethod } from '@taucad/ui-kit/components/payment-method';
import {
  BillingInlineError,
  BillingNotice,
  BillingStatusBadge,
  formatBillingInstant,
  OfflineStatusLine,
} from '#components/billing/billing-primitives.js';
import { MonthlyCreditsMeter } from '#components/billing/monthly-credits-meter.js';
import { TopupModal } from '#components/billing/topup-modal.js';
import { PlanCards } from '#components/billing/plan-cards.js';
import { AutoReloadSettings } from '#components/billing/auto-reload-settings.js';
import { CancelPlanSettings } from '#components/billing/cancel-plan-settings.js';
import { useBillingBinding } from '#components/billing/use-billing-binding.js';
import { Button } from '@taucad/ui/components/button';
import { textLinkVariants } from '@taucad/ui/components/text-link.variants';

const proPlan = tauPlanCatalog.find((entry) => entry.id === 'pro');
const proMonthlyPriceLabel = formatMonthlyPrice(proPlan?.priceLabel ?? '');
const enterpriseEmail = 'enterprise@tau.new';
/** One message for every way the subscription page can fail to open: the customer's next step is the same. */
const portalNotOpenedMessage = 'Couldn’t open the subscription page. Try again.';
const usedBeforePurchased = 'Monthly credits are used before purchased credits.';
const tierName = {
  free: 'Free',
  pro: 'Pro',
  enterprise: 'Enterprise',
} as const;

/** What the plan card and its notices show for one lifecycle state: the rendering table of the lifecycle blueprint. */
type PlanView = {
  /** The line under the plan name after the price, such as `Renews December 8, 2026`. */
  readonly detail?: string;
  readonly badge?: { readonly label: string; readonly tone?: 'warning' };
  readonly notice?:
    | { readonly kind: 'resume'; readonly text: string }
    | {
        readonly kind: 'payment';
        readonly tone: 'warning' | 'neutral';
        readonly text: string;
      }
    | { readonly kind: 'note'; readonly text: string };
  /** Manage subscription in the plan card. */
  readonly canManage: boolean;
  /** The plan grid with Upgrade: only when no subscription occupies the account's slot. */
  readonly canUpgrade: boolean;
  /** The Cancel plan section, with the end of the paid period when one is ahead. */
  readonly cancel?: { readonly periodEndsAt?: Date };
};

const paidPlanName = (plan: 'pro' | 'enterprise' | undefined): string => (plan === undefined ? 'paid' : tierName[plan]);

/**
 * Decides the plan card from the server's lifecycle. Exhaustive over its kinds, so a new state fails the build until
 * its rendering is decided. Resume appears only for a running subscription the customer cancelled; Upgrade only
 * where the slot is free; a renewal date only while it is in the future.
 *
 * @param entitlements - The resolved entitlements.
 * @param now - The server's time at the answer in milliseconds, used only to choose how precisely an instant is printed.
 * @returns The plan view.
 */
const planViewOf = (entitlements: Entitlements, now: number): PlanView => {
  const lifecycle: EntitlementLifecycle | undefined = entitlements.lifecycle;
  const at = (instant: Date): string => formatBillingInstant(instant, now);
  if (lifecycle === undefined) {
    // An older or newer server whose lifecycle this build cannot read: render from the tier alone.
    return {
      canManage: entitlements.tier !== 'free',
      canUpgrade: entitlements.tier === 'free',
    };
  }
  switch (lifecycle.kind) {
    case 'none': {
      return { canManage: false, canUpgrade: true };
    }
    case 'active': {
      return {
        detail: `Renews ${at(lifecycle.renewsAt)}`,
        canManage: true,
        canUpgrade: false,
        cancel: { periodEndsAt: lifecycle.renewsAt },
      };
    }
    case 'ending': {
      return lifecycle.resumable
        ? {
            detail: `Ends ${at(lifecycle.endsAt)}`,
            badge: { label: 'Canceled' },
            notice: {
              kind: 'resume',
              text: `Your ${tierName[lifecycle.plan]} plan ends on ${at(lifecycle.endsAt)}. You can resume it any time before then.`,
            },
            canManage: true,
            canUpgrade: false,
          }
        : {
            detail: `Ends ${at(lifecycle.endsAt)}`,
            canManage: false,
            canUpgrade: false,
          };
    }
    case 'rollover': {
      return lifecycle.expected === 'renewal'
        ? { detail: 'Renewing', canManage: true, canUpgrade: false, cancel: {} }
        : { detail: 'Ending', canManage: false, canUpgrade: false };
    }
    case 'grace': {
      return {
        detail: 'Payment due',
        badge: { label: 'Payment failed', tone: 'warning' },
        notice: {
          kind: 'payment',
          tone: 'warning',
          text: `We couldn’t charge your card. Update your payment method by ${at(lifecycle.graceEndsAt)} to keep ${tierName[lifecycle.plan]}. Your credits aren’t affected.`,
        },
        canManage: false,
        canUpgrade: false,
      };
    }
    case 'unsettled': {
      return lifecycle.cause === 'renewal_overdue'
        ? {
            notice: {
              kind: 'payment',
              tone: 'neutral',
              text: `We couldn’t renew your ${paidPlanName(lifecycle.plan)} plan. Update your payment method to restore it. Your credits aren’t affected.`,
            },
            canManage: false,
            canUpgrade: false,
          }
        : { canManage: false, canUpgrade: false };
    }
    case 'lapsed': {
      return {
        notice: {
          kind: 'note',
          text: `Your ${tierName[lifecycle.plan]} plan ended on ${at(lifecycle.endedAt)}.`,
        },
        canManage: false,
        canUpgrade: true,
      };
    }
    default: {
      const unhandled: never = lifecycle;
      return unhandled;
    }
  }
};

/** A balance as a heading: `1,200 credits`, or `Less than 1 credit` for a remainder too small to show. */
const formatBalance = (atoms: bigint): string =>
  formatCreditAtomsDisplay(atoms) === '<1' ? 'Less than 1 credit' : formatCredits(atoms);

/**
 * Billing overview: the plan, monthly credits, purchased credits, auto-reload and cancellation.
 *
 * @param props - `accountNotice` is the host app's account notice shown above the plan (its email-deliverability banner).
 * @returns The billing settings.
 */
export function BillingSettings({
  accountNotice,
  webBillingUrl,
  offlineCopy,
  purchaseOfflineCopy,
}: {
  readonly accountNotice?: React.ReactNode;
  /**
   * Tau Desktop: the website's Billing page. The portal, automatic reload and cancellation open it instead, since
   * the desktop's sign-in may not change them (desktop sign-in ruling D1=A). Top up and Choose a plan stay here.
   */
  readonly webBillingUrl?: string;
  /**
   * Set while the page is offline: the line said once at the top, in place of the actions that would send a request
   * (the subscription page, a plan, auto-reload, cancellation, a balance retry, and paying in Add credits), which are
   * disabled and name it. The page stays mounted, so what it shows stays, and a payment the Add credits dialog is
   * following keeps its result.
   */
  readonly offlineCopy?: string;
  /** Set with `offlineCopy`: the Add credits dialog's own line while offline, which names what it cannot do. */
  readonly purchaseOfflineCopy?: string;
}): React.JSX.Element {
  const offlineLineId = useId();
  const offlineDescription = offlineCopy === undefined ? undefined : offlineLineId;
  const entitlements = useEntitlements();
  const credits = useCredits();
  const availableBalance = credits?.balance ?? undefined;
  const queryClient = useQueryClient();
  const isBalanceLoading = useIsFetching({ queryKey: ['billing', 'credits'] }) > 0;
  const { apiBaseUrl, environment, userId } = useBillingSession();
  const binding = useBillingBinding();
  const generation = `${apiBaseUrl ?? ''}|${environment ?? ''}|${userId ?? ''}`;
  /* oxlint-disable react/refs -- monotonic generation refs synchronously fence stale owner and API responses */
  const scopeRef = useRef({ key: generation, value: 0 });
  if (scopeRef.current.key !== generation) {
    scopeRef.current = { key: generation, value: scopeRef.current.value + 1 };
  }
  const [isRedirecting, setIsRedirecting] = useState(false);
  const [portalError, setPortalError] = useState<string>();
  const stateGenerationRef = useRef(scopeRef.current.value);
  const stateIsCurrent = stateGenerationRef.current === scopeRef.current.value;
  /* oxlint-enable react/refs */
  const [isTopupOpen, setIsTopupOpen] = useState(false);

  const openPortal = async (): Promise<void> => {
    if (binding === undefined) {
      setPortalError(portalNotOpenedMessage);
      return;
    }
    setIsRedirecting(true);
    stateGenerationRef.current = scopeRef.current.value;
    const startedGeneration = scopeRef.current.value;
    setPortalError(undefined);
    try {
      const action = await createPortalAction(binding, {
        requestId: createPaymentRequestId(),
        returnPath: billingReturnPath(),
      });
      if (scopeRef.current.value !== startedGeneration) {
        return;
      }
      followPaymentRedirect(action);
      if (action.state !== 'redirect_required') {
        setPortalError(portalNotOpenedMessage);
      }
    } catch {
      if (scopeRef.current.value === startedGeneration) {
        setPortalError(portalNotOpenedMessage);
      }
    } finally {
      if (scopeRef.current.value === startedGeneration) {
        setIsRedirecting(false);
      }
    }
  };

  const isPaidTier = entitlements.isResolved && entitlements.tier !== 'free';
  const monthly =
    availableBalance && entitlements.isResolved
      ? monthlyCreditsFromBalance(availableBalance, entitlements.tier)
      : undefined;
  const purchased = availableBalance ? BigInt(availableBalance.purchasedCreditAtoms) : 0n;
  const availablePurchased =
    availableBalance && BigInt(availableBalance.debtCreditAtoms) === 0n && purchased > 0n ? purchased : 0n;

  const hasDebt = availableBalance !== undefined && BigInt(availableBalance.debtCreditAtoms) > 0n;
  // Instants are printed relative to the server's clock at the answer, which the hook refreshes at each boundary.
  const view: PlanView | undefined = entitlements.isResolved
    ? planViewOf(entitlements, entitlements.asOf?.getTime() ?? 0)
    : undefined;
  const isPortalBusy = stateIsCurrent && isRedirecting;
  const planName = entitlements.isResolved ? tierName[entitlements.tier] : undefined;
  /* The line under the plan name: the price, then the one date or state that matters now. */
  const planDetail = [
    entitlements.tier === 'pro' ? proMonthlyPriceLabel : entitlements.tier === 'enterprise' ? 'Custom plan' : undefined,
    view?.detail,
  ]
    .filter((part) => part !== undefined)
    .join(' · ');
  const openTopup = (): void => {
    setIsTopupOpen(true);
  };
  const portalButton = (label: string): React.JSX.Element =>
    webBillingUrl === undefined ? (
      <Button
        variant='outline'
        glyph='xs'
        disabled={isPortalBusy || offlineDescription !== undefined}
        aria-describedby={offlineDescription}
        onClick={async () => {
          await openPortal();
        }}
      >
        {label}
        <ExternalLink aria-hidden='true' />
      </Button>
    ) : (
      <Button asChild variant='outline' glyph='xs'>
        <a href={webBillingUrl} target='_blank' rel='noreferrer'>
          {label}
          <ExternalLink aria-hidden='true' />
        </a>
      </Button>
    );

  return (
    <div className='flex flex-col gap-8 pb-4'>
      <OfflineStatusLine describedBy={offlineLineId} copy={offlineCopy} className='text-sm' />
      {accountNotice}
      {view?.notice?.kind === 'payment' ? (
        view.notice.tone === 'warning' ? (
          <BillingNotice tone='warning' role='alert' action={portalButton('Update payment method')}>
            {view.notice.text}
          </BillingNotice>
        ) : (
          <BillingNotice action={portalButton('Update payment method')}>{view.notice.text}</BillingNotice>
        )
      ) : undefined}
      {view?.notice?.kind === 'resume' ? (
        <BillingNotice action={portalButton('Resume plan')}>{view.notice.text}</BillingNotice>
      ) : undefined}
      {view?.notice?.kind === 'note' ? <BillingNotice>{view.notice.text}</BillingNotice> : undefined}
      {hasDebt ? (
        <BillingNotice
          tone='warning'
          role='alert'
          action={
            <Button disabled={binding === undefined} onClick={openTopup}>
              Add credits
            </Button>
          }
        >
          You’ve used {formatCredits(BigInt(availableBalance.debtCreditAtoms))} more than you had. Add credits to keep
          using AI. Your projects are safe.
        </BillingNotice>
      ) : undefined}
      {availableBalance && BigInt(availableBalance.pendingIssuanceCreditAtoms) > 0n ? (
        <p role='status' className='flex items-center gap-2 text-sm text-muted-foreground'>
          <LoaderCircle aria-hidden='true' className='size-4 animate-spin motion-reduce:animate-none' />
          Adding {formatCredits(BigInt(availableBalance.pendingIssuanceCreditAtoms))} to your balance…
        </p>
      ) : undefined}
      <SettingsItem settingId='plan'>
        <Heading level={2} variant='label' className='mb-3'>
          Plan
        </Heading>
        <SettingsSectionCard>
          <CardContent className='flex flex-col gap-3 text-sm'>
            <div className='flex flex-wrap items-center justify-between gap-4'>
              {planName === undefined ? (
                <div role='status' aria-busy='true' className='flex flex-col gap-2'>
                  <span className='sr-only'>Loading plan…</span>
                  <Skeleton aria-hidden='true' className='h-3.5 w-18' />
                  <Skeleton aria-hidden='true' className='h-3 w-48' />
                </div>
              ) : (
                <div className='flex flex-col gap-1'>
                  <span className='flex flex-wrap items-center gap-2 font-medium'>
                    Tau {planName}
                    {view?.badge === undefined ? undefined : (
                      <BillingStatusBadge tone={view.badge.tone ?? 'neutral'}>{view.badge.label}</BillingStatusBadge>
                    )}
                  </span>
                  {isPaidTier && planDetail ? <span className='text-muted-foreground'>{planDetail}</span> : undefined}
                </div>
              )}
              {view?.canManage ? portalButton('Manage subscription') : undefined}
            </div>
            {stateIsCurrent && portalError ? <BillingInlineError>{portalError}</BillingInlineError> : undefined}
            {entitlements.tier === 'enterprise' ? (
              <span className='text-muted-foreground'>
                To change your plan, email{' '}
                <a
                  href={`mailto:${enterpriseEmail}`}
                  className={textLinkVariants({ tone: 'foreground', underline: 'always' })}
                >
                  {enterpriseEmail}
                </a>
                .
              </span>
            ) : undefined}
            {isPaidTier && entitlements.paymentMethod ? (
              <div className='flex items-center justify-between gap-4 border-t pt-3'>
                <span className='text-muted-foreground'>Payment method</span>
                <PaymentMethod method={entitlements.paymentMethod} />
              </div>
            ) : undefined}
            {view?.canUpgrade ? (
              // The free state shows the full plan grid: the same component and catalogue as the public pricing page.
              <PlanCards
                currentTier='free'
                className='pt-2'
                isFeatureListScrollable
                offlineDescribedBy={offlineDescription}
              />
            ) : undefined}
          </CardContent>
        </SettingsSectionCard>
      </SettingsItem>

      {monthly !== undefined || (entitlements.isResolved && entitlements.tier !== 'free') ? (
        <SettingsItem settingId='plan-limits'>
          <Heading level={2} variant='label' className='mb-3'>
            Monthly credits
          </Heading>
          <SettingsSectionCard>
            <CardContent className='flex flex-col gap-3'>
              <MonthlyCreditsMeter
                className='p-0 text-sm'
                state={
                  monthly ? { status: 'ready', monthly } : { status: isBalanceLoading ? 'loading' : 'unavailable' }
                }
              />
              {monthly === undefined && isBalanceLoading ? (
                <Skeleton aria-hidden='true' className='h-3 w-3/5' />
              ) : (
                <p className='text-xs text-muted-foreground'>
                  {monthly !== undefined && monthly.scaleCreditAtoms > 0n
                    ? `${formatCreditAtomsDisplay(monthly.availableCreditAtoms)} of ${formatCredits(monthly.scaleCreditAtoms)} left this month. ${usedBeforePurchased}`
                    : usedBeforePurchased}
                </p>
              )}
            </CardContent>
          </SettingsSectionCard>
        </SettingsItem>
      ) : undefined}

      {availableBalance && BigInt(availableBalance.promoGrantCreditAtoms) > 0n ? (
        <div>
          <Heading level={2} variant='label' className='mb-3'>
            Promotional credits
          </Heading>
          <SettingsSectionCard>
            <CardContent className='flex flex-col gap-1 text-sm'>
              <span className='font-medium tabular-nums'>
                {formatBalance(hasDebt ? 0n : BigInt(availableBalance.promoGrantCreditAtoms))}
              </span>
            </CardContent>
          </SettingsSectionCard>
        </div>
      ) : undefined}
      <SettingsItem settingId='credit-balance'>
        <Heading level={2} variant='label' className='mb-3'>
          Purchased credits
        </Heading>
        <SettingsSectionCard>
          <CardContent className='flex flex-col gap-3 text-sm'>
            <div className='flex flex-wrap items-center justify-between gap-4'>
              {availableBalance ? (
                <div className='flex flex-col gap-1'>
                  <span className='font-medium tabular-nums' data-testid='credit-balance'>
                    {formatBalance(availablePurchased)}
                  </span>
                  <span className='text-xs text-muted-foreground'>Purchased credits never expire.</span>
                </div>
              ) : isBalanceLoading ? (
                <div role='status' aria-busy='true' className='flex flex-col gap-2'>
                  <span className='sr-only'>Loading balance…</span>
                  <Skeleton aria-hidden='true' className='h-3.5 w-24' />
                  <Skeleton aria-hidden='true' className='h-3 w-40' />
                </div>
              ) : (
                <div role='alert' className='flex flex-col gap-1'>
                  <span className='font-medium'>Couldn’t load your balance</span>
                  <span className='text-xs text-muted-foreground'>
                    Your credits are safe. This is a display problem.
                  </span>
                </div>
              )}
              <div className='flex flex-wrap items-center gap-2'>
                {availableBalance !== undefined || isBalanceLoading ? undefined : (
                  <Button
                    variant='outline'
                    disabled={offlineDescription !== undefined}
                    aria-describedby={offlineDescription}
                    onClick={() => {
                      void queryClient.invalidateQueries({
                        queryKey: ['billing', 'credits'],
                      });
                    }}
                  >
                    Try again
                  </Button>
                )}
                {/* Buying stays available when the balance cannot be shown: the purchase does not depend on this read. */}
                <Button variant='outline' disabled={binding === undefined} onClick={openTopup}>
                  <Plus />
                  Add credits
                </Button>
              </div>
            </div>
          </CardContent>
        </SettingsSectionCard>
      </SettingsItem>

      {webBillingUrl === undefined ? (
        <SettingsItem settingId='automatic-reload'>
          <AutoReloadSettings binding={binding} offlineDescribedBy={offlineDescription} />
        </SettingsItem>
      ) : (
        <SettingsSectionCard>
          <CardContent>
            <WebHandOffRow
              settingId='automatic-reload'
              title='Automatic reload'
              description='Set up or change automatic reload on Tau’s website.'
              href={webBillingUrl}
            />
          </CardContent>
        </SettingsSectionCard>
      )}
      {entitlements.tier === 'pro' && view?.cancel !== undefined ? (
        webBillingUrl === undefined ? (
          <CancelPlanSettings
            binding={binding}
            paidThrough={view.cancel.periodEndsAt}
            offlineDescribedBy={offlineDescription}
          />
        ) : (
          <SettingsSectionCard>
            <CardContent>
              <WebHandOffRow
                settingId='cancel-plan'
                title='Cancel plan'
                description='Cancel your plan on Tau’s website.'
                href={webBillingUrl}
              />
            </CardContent>
          </SettingsSectionCard>
        )
      ) : undefined}

      <TopupModal
        isOpen={isTopupOpen}
        onOpenChange={setIsTopupOpen}
        offlineCopy={offlineCopy === undefined ? undefined : (purchaseOfflineCopy ?? offlineCopy)}
      />
    </div>
  );
}
