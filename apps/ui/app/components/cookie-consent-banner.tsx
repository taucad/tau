import { useEffect, useSyncExternalStore } from 'react';
import { writeConsent } from '@taucad/consent';
import { Button } from '@taucad/ui/components/button';
import { PageActions } from '#components/layout/page-content.js';
import { useCookieConsent } from '#hooks/use-privacy-choices.js';
import { legalUrl } from '#lib/legal-url.js';
import { tabBarHeight } from '@taucad/ui/components/tab-bar.variants';
import { textLinkVariants } from '@taucad/ui/components/text-link.variants';
import { cn } from '@taucad/ui/utils/cn';

/**
 * While the banner is mounted, a focused control scrolls clear of it (WCAG 2.4.11). Scroll margin on the focused
 * element works in whichever container scrolls, and the rem-based spacing grows with text zoom as the banner does.
 * `<body>` carries no React-owned class, so toggling it here cannot race the root's theme classes.
 */
const bannerFocusClearanceClass = '[&_:focus]:scroll-mb-48';

/**
 * Below `md` the banner stands 8px above whatever the page pins to the screen's bottom edge, so it never covers a
 * control there (Rule 1): the safe-area inset alone, the workbench tab bar (`--nav-offset`, which the banner defines
 * for itself from the bar's own contract, `tabBarHeight`) or a page's bottom primary capsule (16px above the inset).
 * The banner mounts in the root, outside the shells that set those variables, so it keys on what the page shows. It is
 * a child of `<body>` ahead of the application and the overlay root, so it finds a bar among its later siblings and
 * their subtrees, and tests only itself: a rule on `<body>` that styles the banner made every mutation in the document
 * restyle it (I7, S1 of `docs/research/app-styling-performance.md`).
 */
const bannerBottomClass = cn(
  tabBarHeight,
  'max-md:bottom-[calc(var(--spacing)*2+env(safe-area-inset-bottom))]',
  'max-md:[&:has(~*_[data-slot=page-action-bar],~[data-slot=page-action-bar])]:bottom-[calc(var(--chrome-size)+var(--spacing)*6+env(safe-area-inset-bottom))]',
  'max-md:[&:has(~*_[data-slot=workbench-tab-bar]:not([hidden]),~[data-slot=workbench-tab-bar]:not([hidden]))]:bottom-[calc(var(--nav-offset)+var(--spacing)*2)]',
);

const subscribeNever = (): (() => void) => () => undefined;
/** Do Not Track suppresses the offer, as on the website; it is read in the browser only, after hydration. */
const readDoNotTrack = (): boolean => globalThis.navigator.doNotTrack === '1';
const readDoNotTrackOnServer = (): boolean => false;
/* OD8: the banner mounts after hydration, from the client's read of the decision, as a fixed overlay that shifts
   nothing; the document itself carries no banner, so a visitor who declined never sees one. */
const readIsHydrated = (): boolean => true;
const readIsHydratedOnServer = (): boolean => false;

/**
 * First-visit analytics offer for a web visitor with no recorded decision.
 *
 * The decision is the `@taucad/consent` cookie the website shares, so a choice here also applies to the
 * Tau website, and a choice made there hides this. Global Privacy Control is a recorded decline
 * (`readConsentStatus`), so it never shows under GPC. Help → Cookie preferences changes the decision later.
 * Web only: the desktop root does not mount it.
 *
 * @returns The banner, or nothing once a decision exists.
 */
export function CookieConsentBanner(): React.JSX.Element | undefined {
  const consentStatus = useCookieConsent();
  const doNotTrack = useSyncExternalStore(subscribeNever, readDoNotTrack, readDoNotTrackOnServer);
  const isHydrated = useSyncExternalStore(subscribeNever, readIsHydrated, readIsHydratedOnServer);
  const isShown = isHydrated && consentStatus === 'unknown' && !doNotTrack;

  useEffect(() => {
    if (!isShown) {
      return undefined;
    }
    document.body.classList.add(bannerFocusClearanceClass);
    return () => {
      document.body.classList.remove(bannerFocusClearanceClass);
    };
  }, [isShown]);

  if (!isShown) {
    return undefined;
  }

  return (
    <aside
      aria-label='Optional analytics'
      className={cn(
        'fixed right-2 bottom-2 z-50 flex max-w-sm flex-col gap-3 rounded-lg border bg-card p-4 text-card-foreground shadow-md duration-300 fade-in slide-in-from-bottom-4 motion-safe:animate-in max-sm:left-2',
        bannerBottomClass,
      )}
    >
      <p className='text-sm'>
        <strong className='font-semibold'>Help us improve Tau?</strong>
        <br />
        <span className='text-muted-foreground'>
          Allow optional analytics.{' '}
          <a
            href={legalUrl('cookies')}
            target='_blank'
            rel='noopener noreferrer'
            className={textLinkVariants({ underline: 'always' })}
          >
            Cookie policy
          </a>
        </span>
      </p>
      {/* T23: over the page, so the floating chrome; 36px capsules 8px apart at phone width. */}
      <PageActions surface='floating' className='justify-end'>
        <Button
          variant='outline'
          size='sm'
          onClick={() => {
            writeConsent('declined');
          }}
        >
          Continue without
        </Button>
        <Button
          size='sm'
          onClick={() => {
            writeConsent('accepted');
          }}
        >
          Allow analytics
        </Button>
      </PageActions>
    </aside>
  );
}
