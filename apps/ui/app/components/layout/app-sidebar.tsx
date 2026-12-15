import * as React from 'react';
import { Link } from 'react-router';
import { ProjectNavigation } from '#components/nav/project-navigation.js';
import { NavMain } from '#components/nav/nav-main.js';
import { Sidebar, SidebarContent, SidebarFooter, SidebarHeader, useSidebar } from '#components/ui/sidebar.js';
import { HeaderBar } from '@taucad/ui/components/header-bar';
import { ControlSurface } from '@taucad/ui/components/control-surface';
import { TauTextWordmark } from '@taucad/ui-kit/icons/tau-text-wordmark';
import { NavChat, NewProjectCapsule } from '#components/nav/nav-chat.js';
import { navRoutes } from '#constants/route.constants.js';
import { useFeatureFlags } from '#flags/use-feature.js';
import { Commands } from '#components/layout/command-palette.js';
import { BrowserUpdate, BrowserUpdateReveal } from '#components/nav/browser-update.js';
import { DesktopUpdate } from '#components/nav/desktop-update.js';
import { SidebarNotices } from '#components/nav/sidebar-notices.js';
import { SafeModeNotice } from '#components/nav/safe-mode-notice.js';
import { selectRuntimeSafeMode } from '#runtime/app-runtime.js';
import { useOptionalAppRuntime } from '#runtime/app-runtime-provider.js';
import { DesktopAppNotice } from '#components/desktop/desktop-app-notice.js';
import { NavUser } from '#components/nav/nav-user.js';
import { isDesktopTarget } from '#lib/build-target.js';
import { cn } from '@taucad/ui/utils/cn';
import { useBillingNavRoutes } from '#cloud/nav-billing.js';

/** The wordmark, a link to Home: the phone sidebar header's start. */
function SidebarWordmark(): React.JSX.Element {
  return (
    <Link
      to='/'
      aria-label='Home'
      className='touch-target flex h-(--chrome-size) min-w-0 items-center rounded-md px-1 outline-none focus-visible:focus-outline'
    >
      <TauTextWordmark aria-hidden className='h-6 w-auto text-primary' />
    </Link>
  );
}

/**
 * The phone sidebar's header (Rule 11, OP70): a 52 px band under the status bar, the wordmark at the start and Search
 * at the end as chrome circles, a hairline below and no Close: the page's strip closes the sidebar. The desktop app's
 * narrow window keeps its compact titlebar row.
 */
function PhoneSidebarHeader({
  isDesktopTarget: desktopTarget,
}: {
  readonly isDesktopTarget: boolean;
}): React.JSX.Element {
  if (desktopTarget) {
    return (
      <SidebarHeader className='flex h-9 flex-row items-center gap-1 p-0 pr-1 pl-(--desktop-titlebar-inset) [&_:is(a,button)]:[app-region:no-drag]'>
        <SidebarWordmark />
        <span aria-hidden className='flex-1' />
        <Commands />
      </SidebarHeader>
    );
  }
  return (
    <SidebarHeader className='box-content gap-0 border-b p-0 pt-[env(safe-area-inset-top)]'>
      <HeaderBar
        data-slot='sidebar-header-bar'
        className='h-13 items-start'
        start={<SidebarWordmark />}
        end={<Commands />}
      />
    </SidebarHeader>
  );
}

export function AppSidebar({ ...properties }: React.ComponentProps<typeof Sidebar>): React.JSX.Element {
  const { state, isMobile } = useSidebar();
  const flags = useFeatureFlags();
  const desktopTarget = isDesktopTarget();
  const isCompact = desktopTarget && !isMobile;
  const isNonMobileCollapsed = !isMobile && state === 'collapsed';
  const billingNavRoutes = useBillingNavRoutes();
  const runtime = useOptionalAppRuntime();
  const isSafeMode = runtime !== undefined && selectRuntimeSafeMode(runtime);
  const navMoreItems = React.useMemo(
    () =>
      [...navRoutes.navMore, ...billingNavRoutes].filter(
        (item) => item.featureFlag === undefined || flags[item.featureFlag],
      ),
    [billingNavRoutes, flags],
  );

  return (
    <>
      {/* Outside the sidebar, so it still listens while the phone sidebar is closed. */}
      {desktopTarget ? null : <BrowserUpdateReveal />}
      <Sidebar
        {...properties}
        id={isMobile ? undefined : 'app-sidebar'}
        role={isMobile ? undefined : 'complementary'}
        aria-label={isMobile ? undefined : 'Application sidebar'}
        aria-hidden={isNonMobileCollapsed || undefined}
        inert={isNonMobileCollapsed || undefined}
        variant='sidebar'
        collapsible={isMobile ? 'offcanvas' : 'none'}
        className={cn(
          'w-full',
          !isMobile && 'border-r border-sidebar-border',
          isCompact && '[&_[data-slot=sidebar-group-label]]:text-muted-foreground',
          properties.className,
        )}
      >
        {isMobile ? (
          <PhoneSidebarHeader isDesktopTarget={desktopTarget} />
        ) : (
          <SidebarHeader className='flex h-9 flex-row items-center gap-1 p-0 md:pointer-coarse:h-10' />
        )}
        <SidebarContent className='gap-0'>
          {/* Rule 11: one pinned group of plain rows (New, Search, Projects, More) 12 px under the top-bar controls; on
              a phone Search is the header's circle and New the bottom bar's capsule. */}
          <NavMain
            items={navRoutes.navMain}
            moreItems={navMoreItems}
            leading={
              isMobile ? undefined : (
                <>
                  <NavChat />
                  {/* Global search entries register when search opens. */}
                  <Commands />
                </>
              )
            }
            /* On a phone the group ends 4 px under More's reach, and Recents' label starts its scroll area 6 px lower,
               so the label's 44 px target fits inside the area that clips it (Rule 1). */
            className={cn('shrink-0 max-md:pb-1', isCompact && 'pb-1')}
          />
          <div className='flex-1 overflow-y-auto'>
            <ProjectNavigation className={isCompact ? 'py-1' : undefined} />
          </div>
        </SidebarContent>
        <SidebarNotices>
          {/* Desktop safe mode is main's, with its reason and the recovery window behind the notice (D0). */}
          <SafeModeNotice isRequested={isSafeMode} />
          <DesktopAppNotice />
          {desktopTarget ? <DesktopUpdate /> : <BrowserUpdate />}
        </SidebarNotices>
        {isMobile ? (
          /* Rule 7, OP39, OP71: the account circle and the New project capsule at the ends of the bottom bar. */
          <SidebarFooter data-slot='sidebar-bottom-bar'>
            <ControlSurface surface='chrome' controlSize='chrome'>
              <NavUser />
              <span aria-hidden className='flex-1' />
              <NewProjectCapsule />
            </ControlSurface>
          </SidebarFooter>
        ) : (
          <SidebarFooter className='border-t p-1'>
            <NavUser />
          </SidebarFooter>
        )}
      </Sidebar>
    </>
  );
}
