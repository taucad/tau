import { useState } from 'react';
import { BillingSettings } from '@taucad/billing-ui/components/settings/billing-settings';
import { AccountClosureSettings } from '@taucad/billing-ui/components/billing/account-closure-settings';
import type { AccountClosureServices } from '@taucad/billing-ui/components/billing/account-closure-settings';
import { TopupModal } from '@taucad/billing-ui/components/billing/topup-modal';
import { useBillingBinding } from '@taucad/billing-ui/components/billing/use-billing-binding';
import { SettingsGroup, SettingsRow } from '@taucad/settings-ui/components/settings/settings-item';
import { Button } from '@taucad/ui/components/button';
import { EmailDeliverabilityBanner } from '#components/auth/settings/account/email-deliverability-banner.js';
import { authClient } from '#lib/auth-client.js';
import { WebHandOffRow } from '@taucad/settings-ui/components/settings/web-hand-off-row';
import { isDesktopTarget } from '#lib/build-target.js';
import { cloudWebSettingsUrl } from '#cloud/cloud-web-settings-url.js';
import { useNetworkConnectivity } from '#hooks/use-network-connectivity.js';
import { settingNeedsConnectionCopy } from '#lib/offline-copy.js';

/** Account closure's last step deletes the signed-in user through the app's Better Auth client. */
const accountClosureServices: AccountClosureServices = {
  deleteUser: async (options) => authClient.deleteUser(options),
};

export function CloudBillingSettings(): React.JSX.Element {
  return (
    <BillingSettings
      accountNotice={<EmailDeliverabilityBanner />}
      webBillingUrl={isDesktopTarget() ? cloudWebSettingsUrl('billing') : undefined}
    />
  );
}

/** Account closure for a signed-in owner; it waits on payments the Add credits dialog can finish. */
export function CloudAccountClosure(): React.JSX.Element | undefined {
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
  if (!isOnline) {
    // Closing reads and writes the server: offline the row stays, disabled, and says so in place (as Improve Tau does).
    return (
      <SettingsGroup>
        <SettingsRow
          settingId='close-account'
          title='Close account'
          description={settingNeedsConnectionCopy.join('. ')}
          control={
            <Button variant='destructive' disabled>
              Close account
            </Button>
          }
        />
      </SettingsGroup>
    );
  }
  return (
    <>
      <SettingsGroup>
        <AccountClosureSettings
          binding={binding}
          services={accountClosureServices}
          onReviewPayment={() => {
            setIsTopupOpen(true);
          }}
        />
      </SettingsGroup>
      <TopupModal isOpen={isTopupOpen} onOpenChange={setIsTopupOpen} />
    </>
  );
}
