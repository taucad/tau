import { useEffect, useId, useRef, useState } from 'react';
import { Info, Trash2, TriangleAlert } from 'lucide-react';
import type { WireAccountClosure, WirePaymentAction } from '@taucad/billing';
import { Button } from '@taucad/ui/components/button';
import { ButtonBase } from '@taucad/ui/components/button-base';
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@taucad/ui/components/alert-dialog';
import { Checkbox } from '@taucad/ui/components/checkbox';
import { Label } from '@taucad/ui/components/label';
import { SettingsItem, SettingsRow } from '@taucad/settings-ui/components/settings/settings-item';
import { createPaymentRequestId } from '#lib/billing-payment-client.js';
import type { PaymentActionBinding } from '#lib/billing-payment-client.js';
import {
  AccountClosurePaymentPending,
  getAccountClosure,
  getCurrentAccountClosure,
  prepareAccountClosure,
} from '#lib/billing-lifecycle-client.js';
import { useFinancialSession } from '#providers/financial-session-provider.js';
import { IconLine, supportEmail } from '#components/billing/billing-primitives.js';
import { textLinkVariants } from '@taucad/ui/components/text-link.variants';

/* oxlint-disable no-void, unicorn/no-negated-condition -- event handlers deliberately fire tracked UI operations */

/**
 * What the card says after a failure and the one step it offers: `support` where only support can clear it, `review`
 * where the owner can finish or cancel the purchase in the Add credits dialog.
 */
type Notice = { readonly copy: string; readonly next?: 'support' | 'review' };
const statusFailed: Notice = { copy: 'Couldn’t check whether your account is closing. Reload the page to try again.' };
const closureFailed: Notice = { copy: 'Couldn’t close your account. Try again.' };
const waitNotice: Notice = { copy: 'A payment is still processing. Wait a minute, then try again.' };
const reloadNotice: Notice = {
  copy: 'Auto-reload is buying credits right now. Try again in a few minutes.',
};
const checkoutNotice: Notice = {
  copy: 'You have a payment to finish first. Finish it, then close your account.',
  next: 'review',
};
// The refusal raced a payment that settled or was canceled meanwhile; the next attempt goes through.
const settledNotice: Notice = { copy: 'That payment is done. Try again.' };
// Also a refusal that carried no action (an adapter without `describeAction`, or a projection that failed): the safe
// reading of anything the owner cannot finish from here.
const heldNotice: Notice = {
  copy: `A payment needs to be sorted out before you can close your account. Email ${supportEmail} for help.`,
  next: 'support',
};
const unfinishedPurchaseNotice: Notice = {
  copy: 'You have a credit purchase you haven’t finished. Finish or cancel it, then close your account.',
  next: 'review',
};
/** Copy per wire state of a pending manual payment; not exhaustive, so a miss falls to `heldNotice`. */
const manualNotice = new Map<WirePaymentAction['state'], Notice>([
  ['prepared', unfinishedPurchaseNotice],
  ['redirect_required', unfinishedPurchaseNotice],
  ['creating', waitNotice],
  ['processing', waitNotice],
  // Captured cash awaiting its grant: the sweep normally lands it, and only support can when it does not.
  [
    'funds_received',
    {
      copy: `We’re still adding credits from your last payment. Try again in a few minutes, or email ${supportEmail} if this doesn’t clear.`,
      next: 'support',
    },
  ],
  ['fulfilled', settledNotice],
  ['completed', settledNotice],
  ['canceled', settledNotice],
  ['failed', settledNotice],
]);
/** An automatic reload's own states: nothing for the owner to do but wait for its worker. */
const reloadStates: ReadonlySet<WirePaymentAction['state']> = new Set(['prepared', 'creating', 'processing']);

/**
 * The notice to show, decided at render: offline "Reload the page" would load nothing new, so a status failure waits
 * for the reconnect read, which decides it again (O4). A step's notice stays.
 */
const noticeToShow = (notice: Notice | undefined, isOffline: boolean): Notice | undefined =>
  isOffline && notice === statusFailed ? undefined : notice;

/** The notice for the payment a closure was refused for. */
const refusalNotice = (action: WirePaymentAction | undefined): Notice => {
  if (action === undefined) {
    return heldNotice;
  }
  if (action.purpose === 'automatic_topup' && reloadStates.has(action.state)) {
    return reloadNotice;
  }
  if (action.state === 'attention_required') {
    // The dialog can finish a hosted continuation; a wait is a wait; anything else is support's.
    if (action.attention?.action === 'continue_hosted') {
      return checkoutNotice;
    }
    return action.attention?.action === 'wait' ? waitNotice : heldNotice;
  }
  return manualNotice.get(action.state) ?? heldNotice;
};

function SupportLink(): React.JSX.Element {
  return (
    <a className={textLinkVariants({ underline: 'always' })} href={`mailto:${supportEmail}`}>
      Email {supportEmail}
    </a>
  );
}

/** The row's title and description for each closure state, in the customer's words and never the wire state. */
const closureRowCopy = (
  closure: WireAccountClosure | undefined,
): { readonly title: string; readonly description: string | undefined } => {
  switch (closure?.state) {
    case undefined: {
      return { title: 'Close account', description: 'Cancel your plan now and permanently delete your account.' };
    }
    case 'ready_for_auth_deletion': {
      return { title: 'Your plan is canceled', description: 'One step left. Deleting your account is permanent.' };
    }
    case 'attention': {
      return {
        title: 'We couldn’t close your account',
        description:
          closure.attention?.action === 'wait'
            ? 'We’re still working on it. Check again in a few minutes.'
            : 'Something needs fixing on our side. Email us and we’ll finish it for you.',
      };
    }
    case 'closed': {
      return { title: 'Your account is closed', description: undefined };
    }
    default: {
      return { title: 'Closing your account', description: 'We’re canceling your plan. This can take a minute.' };
    }
  }
};

/** What to do instead of closing, shown as separate lines so each is read on its own. */
const closureAlternatives = [
  'To keep your plan until the end of the billing period, cancel the plan in Billing instead.',
  `If you bought credits in the last 14 days and want a refund, email ${supportEmail} before you close.`,
] as const;

/**
 * The auth calls account closure makes, supplied by the host app (its Better Auth client). Only the last step, deleting
 * the signed-in user once billing has revoked the account, goes through auth.
 */
export type AccountClosureServices = {
  /** Deletes the signed-in user; it rejects on failure (`throw: true`) and stops when `signal` aborts. */
  readonly deleteUser: (options: {
    readonly fetchOptions: { readonly throw: true; readonly signal: AbortSignal };
  }) => Promise<unknown>;
};

/**
 * How closure starts: `setting` is the Data controls row (title, description and a Close account button); `account` is
 * the Account page's own row, a destructive "Delete account" with a trash glyph (OP97). Both open the same
 * confirmation, and once a closure is under way both show its state as the setting row does.
 */
export type AccountClosurePresentation = 'setting' | 'account';

/** Prepares the durable financial tombstone before invoking Better Auth deletion. */
export function AccountClosureSettings({
  binding,
  services,
  onReviewPayment,
  offlineCopy,
  presentation,
}: {
  readonly binding: PaymentActionBinding | undefined;
  /** The host's auth calls; see {@link AccountClosureServices}. */
  readonly services: AccountClosureServices;
  /** Opens the Add credits dialog, where an unfinished purchase can be finished or canceled. */
  readonly onReviewPayment: () => void;
  /**
   * Set while the page is offline: what to say in place of the actions that would start a server request (prepare,
   * delete, check again, go to purchase), which are disabled. The closure state already read stays on the row, and a
   * request already sent still lands, since the flow stays mounted.
   */
  readonly offlineCopy?: string;
  /** Where closure starts from; see {@link AccountClosurePresentation}. */
  readonly presentation?: AccountClosurePresentation;
}): React.JSX.Element {
  const isOffline = offlineCopy !== undefined;
  const financial = useFinancialSession();
  const confirmationId = useId();
  const requestId = useRef(createPaymentRequestId());
  const [closure, setClosure] = useState<WireAccountClosure>();
  const [confirmed, setConfirmed] = useState(false);
  const [notice, setNotice] = useState<Notice>();
  const [busy, setBusy] = useState(false);
  const [isConfirming, setIsConfirming] = useState(false);
  // A step on a known closure, or starting one, sends a request: offline it waits for the network.
  const stepDisabled = busy || isOffline;
  const offlineLineId = useId();
  const confirmOfflineLineId = useId();
  // Offline the disabled controls name the line beside them that says why.
  const { row: rowOfflineDescription, confirm: confirmOfflineDescription } = isOffline
    ? { row: offlineLineId, confirm: confirmOfflineLineId }
    : { row: undefined, confirm: undefined };
  /* Counts the closure answers a step applied, and numbers the status reads. A status read applies its answer only if
   * it is the newest read asked and no step answered after it was asked, so neither a reconnect read nor an earlier
   * read that answers late can replace a newer result with an older view (stale answer, MC-R18). */
  const closureAnswerRef = useRef(0);
  const readSeqRef = useRef(0);
  const applyClosure = (next: WireAccountClosure): void => {
    closureAnswerRef.current += 1;
    setClosure(next);
  };

  useEffect(() => {
    // Offline the read cannot reach the server; it runs once the page is online again.
    if (!binding || isOffline) {
      return;
    }
    const currentBinding = {
      apiBaseUrl: binding.apiBaseUrl,
      environment: binding.environment,
      ownerId: binding.ownerId,
      subjectId: binding.subjectId,
    };
    const token = financial.capture();
    const askedAfter = closureAnswerRef.current;
    readSeqRef.current += 1;
    const readSeq = readSeqRef.current;
    /** The read's answer still describes the newest closure this row knows. */
    const isFresh = (): boolean =>
      token.isCurrent() && readSeqRef.current === readSeq && closureAnswerRef.current === askedAfter;
    // A new read is asked: an earlier read's failure is not announced again while it waits (a step's notice stays).
    // oxlint-disable-next-line react/set-state-in-effect -- the failure belongs to the read this one replaces
    setNotice((previous) => (previous === statusFailed ? undefined : previous));
    // async-iife: bootstrap
    void (async () => {
      try {
        const value = await getCurrentAccountClosure({ ...currentBinding, financialSession: token });
        if (isFresh()) {
          setClosure(value);
          // A read that answered replaces an earlier read's failure, never a step's notice.
          setNotice((previous) => (previous === statusFailed ? undefined : previous));
          if (value) {
            financial.purge('closure');
          }
        }
      } catch {
        if (isFresh()) {
          setNotice(statusFailed);
        }
      }
    })();
  }, [binding?.apiBaseUrl, binding?.environment, binding?.ownerId, binding?.subjectId, financial, isOffline]);

  const run = async (operation: () => Promise<void>): Promise<void> => {
    const guard = financial.capture();
    setBusy(true);
    setNotice(undefined);
    try {
      await operation();
    } catch (error_) {
      if (guard.isCurrent()) {
        setNotice(error_ instanceof AccountClosurePaymentPending ? refusalNotice(error_.action) : closureFailed);
      }
    } finally {
      // Only one step runs at a time (busy disables the others), so its end frees the row even after the billing
      // environment changed under it: the aborted step's busy state is not the new environment's.
      setBusy(false);
    }
  };
  const rememberRevoked = (next: WireAccountClosure): void => {
    applyClosure(next);
    setBusy(false);
    financial.purge('closure');
  };

  const prepare = (): void =>
    void run(async () => {
      const token = financial.capture();
      const next = await prepareAccountClosure({ ...binding!, financialSession: token }, requestId.current);
      if (token.isCurrent()) {
        setIsConfirming(false);
        rememberRevoked(next);
      }
    });

  const startClosure = (): void => {
    setConfirmed(false);
    setIsConfirming(true);
  };
  const shownNotice = noticeToShow(notice, isOffline);
  const rowCopy = closureRowCopy(closure);
  const control = closure ? (
    closure.state === 'ready_for_auth_deletion' ? (
      <Button
        variant='destructive'
        disabled={stepDisabled}
        aria-describedby={rowOfflineDescription}
        onClick={() =>
          void run(async () => {
            const token = financial.capture();
            await services.deleteUser({
              fetchOptions: { throw: true, signal: token.signal },
            });
            if (token.isCurrent()) {
              setBusy(false);
              financial.purge('closure');
            }
          })
        }
      >
        Delete account
      </Button>
    ) : ['closing', 'cancellation_pending', 'attention'].includes(closure.state) ? (
      <Button
        variant='outline'
        disabled={stepDisabled}
        aria-describedby={rowOfflineDescription}
        onClick={() =>
          void run(async () => {
            const token = financial.capture();
            const next = await getAccountClosure(
              {
                ...binding!,
                subjectId: closure.subjectId,
                financialSession: token,
              },
              closure.closureId,
            );
            if (token.isCurrent()) {
              applyClosure(next);
            }
          })
        }
      >
        Check again
      </Button>
    ) : undefined
  ) : (
    <Button
      variant='destructive'
      disabled={!binding || isOffline}
      aria-describedby={rowOfflineDescription}
      onClick={startClosure}
    >
      Close account
    </Button>
  );

  const notices = (
    <RowNotices
      hasControl={control !== undefined}
      offlineLine={{ id: offlineLineId, copy: offlineCopy }}
      notice={shownNotice}
      isConfirming={isConfirming}
      isOffline={isOffline}
      offlineDescribedBy={rowOfflineDescription}
      onReview={() => {
        setNotice(undefined);
        onReviewPayment();
      }}
    />
  );

  return (
    <>
      {presentation === 'account' && closure === undefined ? (
        // The Account page's own row: the row is the verb (OP97). Its search destination stays Data controls' row.
        <AccountDeleteRow isDisabled={!binding || isOffline} describedBy={rowOfflineDescription} onStart={startClosure}>
          {notices}
        </AccountDeleteRow>
      ) : (
        <SettingsRow
          settingId='close-account'
          title={rowCopy.title}
          description={rowCopy.description}
          control={control}
        >
          {closure?.attention?.action === 'contact_support' ? <SupportLink /> : undefined}
          {notices}
        </SettingsRow>
      )}
      <AlertDialog open={isConfirming} onOpenChange={setIsConfirming}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Close your account?</AlertDialogTitle>
            <AlertDialogDescription>
              Your plan ends now and you lose any credits you have left. This can’t be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <ul className='flex flex-col gap-2 text-sm text-muted-foreground'>
            {closureAlternatives.map((alternative) => (
              <li key={alternative}>
                <IconLine icon={<Info aria-hidden='true' className='size-4' />}>{alternative}</IconLine>
              </li>
            ))}
          </ul>
          <div className='flex items-start gap-2 text-sm'>
            <Checkbox
              id={confirmationId}
              className='mt-[calc((1lh-1rem)/2)]'
              checked={confirmed}
              onCheckedChange={(checked) => {
                setConfirmed(checked === true);
              }}
            />
            <Label htmlFor={confirmationId} className='leading-snug font-normal'>
              I understand I’ll lose my remaining credits.
            </Label>
          </div>
          <OfflineLine id={confirmOfflineLineId} copy={offlineCopy} />
          {shownNotice ? (
            <ClosureNotice
              notice={shownNotice}
              isOffline={isOffline}
              offlineDescribedBy={confirmOfflineDescription}
              onReview={() => {
                setNotice(undefined);
                setIsConfirming(false);
                onReviewPayment();
              }}
            />
          ) : undefined}
          <AlertDialogFooter>
            <AlertDialogCancel>Keep account</AlertDialogCancel>
            <Button
              variant='destructive'
              disabled={!confirmed || stepDisabled || !binding}
              aria-describedby={confirmOfflineDescription}
              onClick={prepare}
            >
              Close account
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

/** The closure row's offline line (while it has a step) and its notice (while the confirmation is closed). */
function RowNotices({
  hasControl,
  offlineLine,
  notice,
  isConfirming,
  isOffline,
  offlineDescribedBy,
  onReview,
}: {
  readonly hasControl: boolean;
  readonly offlineLine: { readonly id: string; readonly copy: string | undefined };
  readonly notice: Notice | undefined;
  /** While the confirmation is open the notice shows there instead. */
  readonly isConfirming: boolean;
  readonly isOffline: boolean;
  readonly offlineDescribedBy: string | undefined;
  readonly onReview: () => void;
}): React.JSX.Element {
  return (
    <>
      {hasControl ? <OfflineLine id={offlineLine.id} copy={offlineLine.copy} /> : undefined}
      {notice && !isConfirming ? (
        <ClosureNotice
          notice={notice}
          isOffline={isOffline}
          // A closed account (no control, no line) has no step to disable; an id naming no element is ignored.
          offlineDescribedBy={offlineDescribedBy}
          onReview={onReview}
        />
      ) : undefined}
    </>
  );
}

/**
 * The Account page's Delete account row (OP97): the row is the verb, a trash glyph and destructive text. Its search
 * destination stays Data controls' row, and it renders only where this deployment offers closure.
 */
function AccountDeleteRow({
  isDisabled,
  describedBy,
  onStart,
  children,
}: {
  readonly isDisabled: boolean;
  readonly describedBy: string | undefined;
  readonly onStart: () => void;
  readonly children: React.ReactNode;
}): React.JSX.Element {
  return (
    <SettingsItem settingId='close-account'>
      <div data-slot='account-delete' className='flex flex-col gap-2 py-1.5'>
        <ButtonBase
          type='button'
          disabled={isDisabled}
          aria-describedby={describedBy}
          className='-mx-4 flex min-h-11 items-center gap-3 px-4 text-left text-sm font-medium text-destructive hover:bg-destructive/10'
          onClick={onStart}
        >
          <Trash2 aria-hidden data-slot='account-delete-glyph' className='size-4 shrink-0' />
          Delete account
        </ButtonBase>
        {children}
      </div>
    </SettingsItem>
  );
}

/**
 * Why an action that needs the server is disabled, said where the action is and named by the disabled control's
 * `aria-describedby`; nothing while online.
 */
function OfflineLine({
  id,
  copy,
}: {
  readonly id: string;
  readonly copy: string | undefined;
}): React.JSX.Element | undefined {
  return copy === undefined ? undefined : (
    <p id={id} className='text-xs text-muted-foreground'>
      {copy}
    </p>
  );
}

/** A refusal or failure, with the one step it offers; offline the step that starts a payment is disabled. */
function ClosureNotice({
  notice,
  isOffline,
  offlineDescribedBy,
  onReview,
}: {
  readonly notice: Notice;
  readonly isOffline: boolean;
  /** Offline, the `aria-describedby` value naming the line beside this notice that says why its step is disabled. */
  readonly offlineDescribedBy: string | undefined;
  readonly onReview: () => void;
}): React.JSX.Element {
  return (
    <div className='flex flex-col items-start gap-1 text-sm'>
      {/* The live region holds the sentence alone; colour marks only the glyph, and the step sits outside it. */}
      <p role='alert' aria-label='Account closure notice'>
        <IconLine icon={<TriangleAlert aria-hidden='true' className='size-4 text-warning' strokeWidth={1.5} />}>
          {notice.copy}
        </IconLine>
      </p>
      {notice.next === 'support' ? <SupportLink /> : undefined}
      {notice.next === 'review' ? (
        <Button variant='outline' disabled={isOffline} aria-describedby={offlineDescribedBy} onClick={onReview}>
          Go to purchase
        </Button>
      ) : undefined}
    </div>
  );
}
/* oxlint-enable no-void, unicorn/no-negated-condition */
