import { useSession } from '@better-auth-ui/react';
import { Lock } from 'lucide-react';
import { NavLink } from 'react-router';
import { Button } from '@taucad/ui/components/button';
import { useAuthLinks } from '#hooks/use-auth-links.js';
import { Loader } from '@taucad/ui/components/loader';
import { SettingsPageSkeleton } from '@taucad/settings-ui/components/settings/settings-item';
import { authClient } from '#lib/auth-client.js';
import { SettingsNeedConnection, SettingsNeedConnectionToOpen } from '#components/settings/settings-offline-notice.js';

/**
 * Wraps settings content that requires authentication, which reads and writes the server: offline, Tau's offline
 * notice in its place; signed out, a prompt to sign in instead of redirecting to the auth page.
 *
 * With `shouldStayMountedOffline`, the notice stands in only for a section first opened offline (no session to render it
 * for); a section opened online stays mounted offline and disables what would send a new request itself (Billing,
 * whose Add credits dialog may be following a payment).
 */
export function SettingsAuthGate({
  children,
  shouldStayMountedOffline = false,
}: {
  readonly children: React.ReactNode;
  readonly shouldStayMountedOffline?: boolean;
}): React.JSX.Element {
  const Gate = shouldStayMountedOffline ? SettingsNeedConnectionToOpen : SettingsNeedConnection;
  return (
    <Gate>
      <SignedInGate>{children}</SignedInGate>
    </Gate>
  );
}

function SignedInGate({ children }: { readonly children: React.ReactNode }): React.JSX.Element {
  const { data: session, isPending } = useSession(authClient);
  const { signIn } = useAuthLinks();

  if (isPending) {
    return <SettingsPageSkeleton label='Loading settings' />;
  }

  if (!session) {
    return (
      <div className='flex flex-col items-center justify-center gap-4 rounded-xl border bg-card px-4 py-16 text-center'>
        <div className='flex size-12 items-center justify-center rounded-full bg-muted'>
          <Lock className='size-6 text-muted-foreground' />
        </div>
        <div className='flex flex-col gap-1'>
          <p className='font-medium'>Sign in required</p>
          <p className='text-sm text-muted-foreground'>Sign in to access this setting.</p>
        </div>
        <Button asChild>
          <NavLink to={signIn} tabIndex={-1}>
            {({ isPending: isNavigating }) => (isNavigating ? <Loader /> : 'Sign in')}
          </NavLink>
        </Button>
      </div>
    );
  }

  // oxlint-disable-next-line react/jsx-no-useless-fragment -- needed for consistent return type
  return <>{children}</>;
}
