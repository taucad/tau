import { useState } from 'react';
import {
  ArrowUpRight,
  BookOpen,
  Bug,
  CircleHelp,
  Compass,
  Files,
  FileText,
  Globe,
  MessagesSquare,
  Scale,
  Settings,
  Shield,
  Sparkles,
  WifiOff,
} from 'lucide-react';
import { Link } from 'react-router';
import { Button } from '@taucad/ui/components/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@taucad/ui/components/dropdown-menu';
import { useSettingsDialog } from '#hooks/use-settings-dialog.js';
import { UserButton } from '#components/auth/user/user-button.js';
import { useNetworkConnectivity } from '#hooks/use-network-connectivity.js';
import { Tooltip, TooltipContent, TooltipTrigger } from '@taucad/ui/components/tooltip';
import { metaConfig } from '#constants/meta.constants.js';
import { legalUrl } from '#lib/legal-url.js';
import { SvgIcon } from '@taucad/ui-kit/icons/svg-icon';
import { isDesktopTarget } from '#lib/build-target.js';
import { setEntryPreference } from '@taucad/ui-core/lib/entry-preference';
import { pageOrigin, websiteOrigin } from '#lib/website-origin.js';
import { CookiePreferencesDialog, CookiePreferencesMenuItem } from '#components/cookie-preferences.js';
import { NavBillingItem, NavCreditsMeter } from '#cloud/nav-billing.js';
import { useFeatureState } from '#flags/use-feature.js';
import { setupEntryCopy } from '#components/onboarding/setup-copy.js';
import { setupHref } from '#components/onboarding/setup-entry.js';
import { TourHelpMenuItem } from '#components/tour/tour-menu.js';
import { useIsMobile } from '@taucad/ui/hooks/use-mobile';

/** Marks a Help row that leaves Tau for another site, at the row's trailing edge where a sub-view's chevron sits. */
function ExternalMark(): React.JSX.Element {
  return (
    <ArrowUpRight aria-hidden data-slot='external-mark' className='ml-auto size-3.5 shrink-0 text-muted-foreground' />
  );
}

/** A Help row that opens another site in a new tab, marked as leaving Tau. */
function ExternalHelpItem({
  href,
  icon,
  label,
}: {
  readonly href: string;
  readonly icon: React.ReactNode;
  readonly label: string;
}): React.JSX.Element {
  return (
    <DropdownMenuItem asChild>
      <a href={href} target='_blank' rel='noopener noreferrer'>
        {icon}
        {label}
        <ExternalMark />
      </a>
    </DropdownMenuItem>
  );
}

/**
 * Nav user button: delegates avatar, sign-in/up/out chrome to the registry
 * `<UserButton>`, and extends the dropdown with Tau-specific items (Billing,
 * Settings dialog) via the `links` prop.
 *
 * `shouldHideSettings` suppresses the built-in navigation link so we can open the
 * dialog instead (Tau's settings live in a modal, not a dedicated route).
 */
export function NavUser(): React.JSX.Element {
  const isMobile = useIsMobile();
  const isOnline = useNetworkConnectivity();
  const { open: openSettings } = useSettingsDialog();
  const [isCookiePreferencesOpen, setIsCookiePreferencesOpen] = useState(false);
  const website = websiteOrigin();
  /* The edge serves the website on this hostname, so the entry preference selects it at `/`. The
     document render has no `location`, so reading its origin threw there, which failed the sidebar
     boundary and made every route carrying it answer 500. The menu this decides mounts only once a
     pointer opens it, long after hydration has given the browser's own origin. */
  const isWebsiteHere = !isDesktopTarget() && website === pageOrigin();
  const isOnboardingEnabled = useFeatureState('onboarding') === 'on';
  /* Help in three groups: getting started, learning and community, and the legal pages. A row that opens another
     site ends in an arrow up and to the right; a row that stays in Tau does not. */
  const startItems = isOnboardingEnabled
    ? [
        /* Setup and its explainer, behind `onboarding`. */
        <DropdownMenuItem key='set-up-tau' asChild>
          <Link to={setupHref('help')}>
            <Sparkles />
            {setupEntryCopy.setUpTau}
          </Link>
        </DropdownMenuItem>,
        <DropdownMenuItem key='how-tau-works' asChild>
          <Link to={setupHref('help', 'how')}>
            <Compass />
            {setupEntryCopy.howTauWorks}
          </Link>
        </DropdownMenuItem>,
        /* The product tour's one item, which changes with the tour's state. */
        <TourHelpMenuItem key='tour' />,
      ]
    : [];
  const learnItems = [
    /* Tau's homepage: the product, pricing and news. Named for where it goes, not "website", which the app is too.
       Where the website runs on this host it opens here, so it carries no arrow; elsewhere it opens in a new tab. */
    ...(isDesktopTarget()
      ? []
      : [
          <DropdownMenuItem key='homepage' asChild>
            <a
              href={isWebsiteHere ? '/?website=1' : `${website}/`}
              target={isWebsiteHere ? undefined : '_blank'}
              rel={isWebsiteHere ? undefined : 'noopener noreferrer'}
              onClick={(event) => {
                if (
                  isWebsiteHere &&
                  event.button === 0 &&
                  !event.metaKey &&
                  !event.ctrlKey &&
                  !event.shiftKey &&
                  !event.altKey &&
                  setEntryPreference('website')
                ) {
                  event.preventDefault();
                  globalThis.location.assign('/');
                }
              }}
            >
              <Globe />
              Tau homepage
              {isWebsiteHere ? null : <ExternalMark />}
            </a>
          </DropdownMenuItem>,
        ]),
    <ExternalHelpItem key='documentation' href='https://docs.tau.new' icon={<BookOpen />} label='Documentation' />,
    <ExternalHelpItem key='discord' href={metaConfig.discordUrl} icon={<MessagesSquare />} label='Community Discord' />,
    <ExternalHelpItem key='github' href={metaConfig.githubUrl} icon={<SvgIcon id='github' />} label='GitHub' />,
    <ExternalHelpItem
      key='bug'
      href={`${metaConfig.githubUrl}/issues/new?labels=bug`}
      icon={<Bug />}
      label='Report a bug'
    />,
  ];
  const legalItems = [
    <ExternalHelpItem key='privacy' href={legalUrl('privacy')} icon={<Shield />} label='Privacy' />,
    <ExternalHelpItem key='terms' href={legalUrl('terms')} icon={<FileText />} label='Terms' />,
    <ExternalHelpItem key='open-source' href={legalUrl('open-source')} icon={<Scale />} label='Open-source notices' />,
    <CookiePreferencesMenuItem
      key='cookies'
      onSelect={() => {
        setIsCookiePreferencesOpen(true);
      }}
    />,
  ];

  const accountLinks = [
    ...(isOnline
      ? []
      : [
          <DropdownMenuItem key='offline' disabled>
            <WifiOff />
            You’re offline. Some features need a connection.
          </DropdownMenuItem>,
        ]),
    <NavBillingItem key='billing' />,
    { label: 'Files', href: '/files', icon: <Files /> },
    <DropdownMenuItem
      key='settings'
      onSelect={() => {
        openSettings('general');
      }}
    >
      <Settings />
      Settings
    </DropdownMenuItem>,
  ];
  const version = (
    <DropdownMenuLabel key='version' className='font-normal text-muted-foreground'>
      Tau v{metaConfig.version}
    </DropdownMenuLabel>
  );
  const helpItems = [
    ...(startItems.length > 0 ? [...startItems, <DropdownMenuSeparator key='start-separator' />] : []),
    ...learnItems,
    <DropdownMenuSeparator key='legal-separator' />,
    ...legalItems,
    <DropdownMenuSeparator key='version-separator' />,
    version,
  ];
  const offlineMark = isOnline ? null : (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          role='status'
          aria-label='Offline'
          className='absolute top-1 left-5 size-1.5 rounded-full border border-sidebar bg-feature'
        />
      </TooltipTrigger>
      <TooltipContent side='top'>You’re offline. Some features need a connection.</TooltipContent>
    </Tooltip>
  );

  /* Rule 7 (OP39): on a phone the account is the bottom bar's chrome circle, and Help is one row of its drawer that
     pushes Help as a page, so the account page keeps to the account. */
  if (isMobile) {
    return (
      <div className='relative shrink-0'>
        <UserButton
          size='chrome'
          align='start'
          side='top'
          sideOffset={8}
          shouldHideSettings
          header={<NavCreditsMeter />}
          links={[
            ...accountLinks,
            <DropdownMenuSub key='help'>
              <DropdownMenuSubTrigger>
                <CircleHelp />
                <span>Help</span>
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent>{helpItems}</DropdownMenuSubContent>
            </DropdownMenuSub>,
          ]}
        />
        {offlineMark}
        <CookiePreferencesDialog isOpen={isCookiePreferencesOpen} onOpenChange={setIsCookiePreferencesOpen} />
      </div>
    );
  }

  /* Server-rendered at its final 38px height: the account trigger draws avatar and name skeletons
     until the session is known, so the footer never appears late. From `md` up under a coarse pointer (Rules 1 and 10)
     the account row is 32px, as the sidebar's rows, and reaches 4px above and below; Help keeps its 28px desktop box
     and reaches 4px all round, its target meeting the account row's across the 4px gap. A fine pointer keeps the 28px
     row. */
  return (
    <div className='flex w-full items-center gap-1'>
      <div className='relative min-w-0 flex-1'>
        <UserButton
          variant='ghost'
          size='sm'
          className='h-7 w-full justify-start px-2.5 select-none md:pointer-coarse:h-8 md:pointer-coarse:[--touch-reach-block:calc(var(--spacing)*1)]'
          align='start'
          side='top'
          sideOffset={8}
          shouldHideSettings
          header={<NavCreditsMeter />}
          links={accountLinks}
        />
        {offlineMark}
      </div>
      <DropdownMenu isResponsive>
        <DropdownMenuTrigger asChild>
          <Button
            aria-label='Help'
            variant='ghost'
            size='icon-dense'
            surface='chrome'
            controlSize='control'
            className='text-muted-foreground md:pointer-coarse:touch-reach-1'
          >
            <CircleHelp />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent drawerTitle='Help' side='top' align='end' sideOffset={8} className='min-w-52'>
          {helpItems}
        </DropdownMenuContent>
      </DropdownMenu>
      <CookiePreferencesDialog isOpen={isCookiePreferencesOpen} onOpenChange={setIsCookiePreferencesOpen} />
    </div>
  );
}
