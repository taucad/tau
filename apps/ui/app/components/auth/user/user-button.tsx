import { useAuth, useSession } from '@better-auth-ui/react';
import { ChevronsUpDown, CloudOff, LogIn, LogOut, Settings, UserRoundCog } from 'lucide-react';
import { toast } from 'sonner';
import { isValidElement } from 'react';
import type { ComponentType, ReactElement, ReactNode } from 'react';

import { Button } from '@taucad/ui/components/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@taucad/ui/components/dropdown-menu';
import { cn } from '@taucad/ui/utils/cn';
import { UserAvatar } from '#components/auth/user/user-avatar.js';
import { UserView } from '#components/auth/user/user-view.js';
import { useIdentity } from '#hooks/use-identity.js';
import { isDesktopTarget } from '#lib/build-target.js';
import { startDesktopSignIn } from '#providers/auth-provider.js';
/** Auth states a `UserButton` link can be visible in. */
export type UserButtonLinkVisibility = 'authenticated' | 'unauthenticated' | 'always';

/** A simple link entry rendered as a `DropdownMenuItem` in the `UserButton` menu. */
export type UserButtonLink = {
  /** Visible label. */
  label: ReactNode;
  /** Destination URL. */
  href: string;
  /** Optional leading icon. Sized/coloured to match built-in items. */
  icon?: ReactNode;
  /** Forwarded to the underlying `DropdownMenuItem`. */
  variant?: 'default' | 'destructive';
  /**
   * When this link is visible based on auth state.
   * @default "always"
   */
  visibility?: UserButtonLinkVisibility;
};

export type UserButtonProps = {
  className?: string;
  align?: 'center' | 'end' | 'start' | undefined;
  side?: 'top' | 'right' | 'bottom' | 'left';
  sideOffset?: number;
  /** `chrome`: the phone sidebar's account circle (Rule 7, OP39), the avatar in a 44 px chrome circle named "Account". */
  size?: 'default' | 'icon' | 'sm' | 'chrome';
  variant?: 'default' | 'destructive' | 'ghost' | 'link' | 'outline' | 'secondary';
  /** Additional menu entries rendered above the built-in items. */
  links?: Array<UserButtonLink | ReactElement>;
  /** Hide the built-in "Settings" link. Useful when replacing it via `links`. */
  shouldHideSettings?: boolean;
  /** Signed-in content shown under the account label, above the menu entries. */
  header?: ReactNode;
};

/** The quiet line an unverified identity carries in the menu (W9 R1). @public */
export const cantReachTau = 'Can’t reach Tau';

function renderUserLink(
  link: UserButtonLink | ReactElement,
  Link: ComponentType<{ href: string; children?: ReactNode }>,
  fallbackKey: string,
): ReactNode {
  if (isValidElement(link)) {
    return link;
  }

  const { label, href, icon, variant } = link;
  return (
    <DropdownMenuItem key={fallbackKey} variant={variant} asChild>
      <Link href={href}>
        {icon}
        {label}
      </Link>
    </DropdownMenuItem>
  );
}

/**
 * Render a user dropdown button that shows user info, settings, theme controls, and authentication actions.
 *
 * Includes user profile, settings link, optional multi-session account switching, theme picker,
 * and login/sign-out actions depending on authentication state.
 */
export function UserButton({
  className,
  align,
  side,
  sideOffset,
  size = 'default',
  variant = 'ghost',
  links,
  shouldHideSettings = false,
  header,
}: UserButtonProps): React.JSX.Element {
  const { authClient, basePaths, viewPaths, localization, plugins, Link } = useAuth();

  const { isPending: isSessionPending } = useSession(authClient);
  /* The identity owner (W9 R1): an offline launch keeps the last-known person, so a failed check never reads as
     signed out. Only a confirmed signed-out answer offers "Sign in". */
  const identity = useIdentity();
  const session = identity.user;
  const isUnverified = identity.state === 'unverified';
  const isCompact = size === 'sm';

  const userLinks = links?.flatMap((link, index) => {
    if (!isValidElement(link)) {
      const visibility = link.visibility ?? 'always';
      if (visibility === 'authenticated' && !session) {
        return [];
      }
      if (visibility === 'unauthenticated' && session) {
        return [];
      }
    }
    return [renderUserLink(link, Link, `user-button-link-${index.toString()}`)];
  });

  return (
    <DropdownMenu isResponsive>
      <DropdownMenuTrigger
        className={cn(
          size === 'icon' && 'rounded-full outline-none focus-visible:focus-outline',
          size === 'icon' && className,
        )}
        asChild={size !== 'icon'}
      >
        {size === 'icon' ? (
          <UserAvatar />
        ) : size === 'chrome' ? (
          <Button
            variant='ghost'
            size='icon'
            surface='chrome'
            controlSize='chrome'
            aria-label={localization.auth.account}
            className={cn('p-0', className)}
          >
            <UserAvatar className='size-8' isPending={isSessionPending && !session} />
          </Button>
        ) : (
          <Button
            variant={variant}
            className={cn('font-normal', size === 'default' && 'h-auto py-2.5', className)}
            size={isCompact ? 'sm' : 'lg'}
          >
            {/* Until the session is known the row draws skeletons for the avatar and name, so a signed-in
                person never sees the signed-out "Account" row first. */}
            {session ? (
              <UserView isCompact={isCompact} />
            ) : isSessionPending ? (
              <>
                <UserView isCompact={isCompact} isPending />
                <span className='sr-only'>{localization.auth.account}</span>
              </>
            ) : (
              <>
                <UserAvatar className={cn(isCompact && 'size-4 text-[10px]')} isPending={false} />

                <div className='grid flex-1 text-left text-sm leading-tight'>{localization.auth.account}</div>
              </>
            )}

            {isCompact ? null : <ChevronsUpDown className='ml-auto' />}
          </Button>
        )}
      </DropdownMenuTrigger>

      <DropdownMenuContent
        drawerTitle={localization.auth.account}
        /* Every account item is reachable at open, its last (Sign out) included: the drawer fits its items. */
        drawerFit='content'
        className='w-[--radix-dropdown-menu-trigger-width] max-w-[48svw] min-w-40 md:min-w-56'
        sideOffset={sideOffset}
        side={side}
        align={align}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
        }}
      >
        {session && (
          <>
            <DropdownMenuLabel className='text-sm font-normal'>
              <UserView />
              {isUnverified ? (
                <p className='mt-1.5 flex items-center gap-1.5 text-xs text-muted-foreground'>
                  <CloudOff aria-hidden className='size-3.5' />
                  {cantReachTau}
                </p>
              ) : undefined}
            </DropdownMenuLabel>

            {header}

            <DropdownMenuSeparator />
          </>
        )}

        {session ? (
          <>
            {userLinks}

            {!shouldHideSettings && (
              <DropdownMenuItem asChild>
                <Link href={`${basePaths.settings}/${viewPaths.settings.account}`}>
                  <Settings className='text-muted-foreground' />

                  {localization.settings.settings}
                </Link>
              </DropdownMenuItem>
            )}

            {plugins.flatMap((plugin) =>
              plugin.userMenuItems?.map((Item, index) => <Item key={`${plugin.id}-${index.toString()}`} />),
            )}

            <DropdownMenuSeparator />

            {isDesktopTarget() ? (
              <DropdownMenuItem
                onSelect={() => {
                  /* The account is chosen in the browser; the sign-in held here stays until the new one arrives. */
                  toast('Continue in your browser', { description: 'Sign in there with the account to use here.' });
                  void startDesktopSignIn('different-account');
                }}
              >
                <UserRoundCog className='text-muted-foreground' />
                Use a different account
              </DropdownMenuItem>
            ) : null}

            <DropdownMenuItem asChild>
              <Link href={`${basePaths.auth}/${viewPaths.auth.signOut}`}>
                <LogOut className='text-muted-foreground' />

                {localization.auth.signOut}
              </Link>
            </DropdownMenuItem>
          </>
        ) : (
          <>
            {userLinks}

            <DropdownMenuItem asChild>
              <Link href={`${basePaths.auth}/${viewPaths.auth.signIn}`}>
                <LogIn className='text-muted-foreground' />

                {localization.auth.signIn}
              </Link>
            </DropdownMenuItem>

            {plugins.flatMap((plugin) =>
              plugin.userMenuItems?.map((Item, index) => <Item key={`${plugin.id}-${index.toString()}`} />),
            )}
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
