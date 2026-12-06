import { useState } from 'react';
import { BillingSettings } from '@taucad/billing-ui/components/settings/billing-settings';
import { AccountClosureSettings } from '@taucad/billing-ui/components/billing/account-closure-settings';
import type {
  AccountClosurePresentation,
  AccountClosureServices,
} from '@taucad/billing-ui/components/billing/account-closure-settings';
import { TopupModal } from '@taucad/billing-ui/components/billing/topup-modal';
import { useBillingBinding } from '@taucad/billing-ui/components/billing/use-billing-binding';
import { SettingsGroup } from '@taucad/settings-ui/components/settings/settings-item';
import { EmailDeliverabilityBanner } from '#components/auth/settings/account/email-deliverability-banner.js';
import { authClient } from '#lib/auth-client.js';
import { WebHandOffRow } from '@taucad/settings-ui/components/settings/web-hand-off-row';
import { isDesktopTarget } from '#lib/build-target.js';
import { cloudWebSettingsUrl } from '#cloud/cloud-web-settings-url.js';
import { useNetworkConnectivity } from '#hooks/use-network-connectivity.js';
import {
  purchaseNeedsConnectionCopy,
  settingNeedsConnectionCopy,
  settingsNeedConnectionCopy,
} from '#lib/offline-copy.js';

/** Account closure's last step deletes the signed-in user through the app's Better Auth client. */
const accountClosureServices: AccountClosureServices = {
  deleteUser: async (options) => authClient.deleteUser(options),
};

export function CloudBillingSettings(): React.JSX.Element {
  const isOnline = useNetworkConnectivity();
  return (
    <BillingSettings
      accountNotice={<EmailDeliverabilityBanner />}
      webBillingUrl={isDesktopTarget() ? cloudWebSettingsUrl('billing') : undefined}
      // Offline Billing stays mounted with what it shows; only what would send a request is disabled, and says why.
      offlineCopy={isOnline ? undefined : settingsNeedConnectionCopy.join('. ')}
      purchaseOfflineCopy={isOnline ? undefined : purchaseNeedsConnectionCopy.join('. ')}
    />
  );
}

/**
 * Account closure for a signed-in owner; it waits on payments the Add credits dialog can finish. Data controls shows it
 * as a setting row, the phone Account page as its own Delete account row (OP97).
 */
export function CloudAccountClosure({
  presentation = 'setting',
}: {
  readonly presentation?: AccountClosurePresentation;
} = {}): React.JSX.Element | undefined {
  const binding = useBillingBinding();
  const [isTopupOpen, setIsTopupOpen] = useState(false);
  const isOnline = useNetworkConnectivity();
  if (isDesktopTarget()) {
    // Closing the account needs Tau on the web (desktop sign-in ruling D1=A).
    return (
      <SettingsGroup>
        <WebHandOffRow
          settingId='close-account'
          title='Close account'
          description='Close your Tau account on Tau’s website.'
          href={cloudWebSettingsUrl('data-controls', 'close-account')}
        />
      </SettingsGroup>
    );
  }
  if (binding === undefined) {
    return undefined;
  }
  return (
    <>
      <SettingsGroup>
        <AccountClosureSettings
          binding={binding}
          services={accountClosureServices}
          presentation={presentation}
          // Offline the flow stays mounted, so a request already sent still lands and an open dialog stays open; only
          // the actions that would start a request are disabled, and say so in place (as Improve Tau does).
          offlineCopy={isOnline ? undefined : settingNeedsConnectionCopy.join('. ')}
          onReviewPayment={() => {
            setIsTopupOpen(true);
          }}
        />
      </SettingsGroup>
      <TopupModal
        isOpen={isTopupOpen}
        onOpenChange={setIsTopupOpen}
        offlineCopy={isOnline ? undefined : purchaseNeedsConnectionCopy.join('. ')}
      />
    </>
  );
}
