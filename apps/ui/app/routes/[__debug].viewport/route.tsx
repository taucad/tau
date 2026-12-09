import { useCallback, useEffect, useState } from 'react';
import type { JSX, ReactNode } from 'react';
import type { MetaFunction } from 'react-router';
import { Box, House, MessageCircle } from 'lucide-react';
import { Button } from '@taucad/ui/components/button';
import { CopyButton } from '@taucad/ui/components/copy-button';
import { Heading } from '@taucad/ui/components/heading';
import { Drawer, DrawerContent, DrawerDescription, DrawerTitle } from '@taucad/ui/components/drawer';
import { Input } from '@taucad/ui/components/input';
import { SwitchRow } from '@taucad/ui/components/switch';
import { tabBarClass, tabBarHeight, tabBarItemClass } from '@taucad/ui/components/tab-bar.variants';
import { ToggleGroup, ToggleGroupItem } from '@taucad/ui/components/toggle-group';
import { cn } from '@taucad/ui/utils/cn';
import { chatComposerDockClassName } from '@taucad/chat-ui/components/chat-input-styles';
import { ChatTextareaSkeleton } from '@taucad/chat-ui/components/chat-textarea-skeleton';
import { PageHeader } from '#components/layout/page-header.js';
import { isObservabilityHarnessEnabled } from '#lib/observability-harness-context.js';
import type { Handle } from '#types/matches.types.js';
import {
  candidateStyles,
  candidates,
  creditedInsetBottom,
  formatBox,
  insetBottom,
  readProbe,
} from '#routes/[__debug].viewport/probe.js';
import type { Candidate, ProbeReading } from '#routes/[__debug].viewport/probe.js';

/*
 * The viewport probe (mobile screen real estate blueprint, "The probe", WP0): every viewport, unit, inset and box
 * number a device reports, in the real shell, with rulers drawn over the screen edges and the root-height candidates
 * to try. Staging only, like the observability harness.
 */

export const meta: MetaFunction = () => [{ title: 'Viewport probe · Tau' }];

export const handle: Handle = { enablePageWrapper: true };

// React Router's shared type, not `Route.LoaderArgs`: typegen leaves this route out of builds without the harness.
export const loader = (): Record<string, never> => {
  if (!isObservabilityHarnessEnabled()) {
    // oxlint-disable-next-line @typescript-eslint/only-throw-error -- React Router turns thrown responses into HTTP statuses.
    throw new Response('Not found', { status: 404 });
  }
  return {};
};

/** The display-corner radii the rulers outline: iPhone 12 to 14, 14 Pro to 16, 16 Pro and 17 Pro (Finding 5). */
const cornerRadii = [47, 55, 62] as const;

/** The probe tab bar's destinations; they only take room. */
const tabBarItems = [
  { label: 'Home', icon: <House /> },
  { label: 'Chat', icon: <MessageCircle /> },
  { label: 'Model', icon: <Box /> },
] as const;

/** Ruler ticks, every 10px up to 120px. */
const ticks = Array.from({ length: 12 }, (_, index) => (index + 1) * 10);

/** Rulers along one screen edge: the edge, the inset line, ticks, 8px and 16px side guides and corner outlines. */
function Ruler({ edge, insetLine }: { readonly edge: 'top' | 'bottom'; readonly insetLine: string }): JSX.Element {
  const isTop = edge === 'top';
  return (
    /* Above the shared overlay layer on purpose: the rulers measure the drawer and every other surface under them. */
    <div
      aria-hidden
      data-probe={isTop ? 'fixed-top-bar' : 'fixed-bottom-bar'}
      // oxlint-disable-next-line tau-lint/no-raised-overlay-layer -- A pointer-transparent measuring overlay, not a surface.
      className={cn('pointer-events-none fixed inset-x-0 z-[60] h-30', isTop ? 'top-0' : 'bottom-0')}
    >
      <span className={cn('absolute inset-x-0 h-px bg-foreground', isTop ? 'top-0' : 'bottom-0')} />
      <span className='absolute inset-x-0 h-0.5 bg-destructive' style={{ [edge]: insetLine }} />
      {ticks.map((tick) => (
        <span
          key={tick}
          className={cn('absolute left-1/3 h-px -translate-x-1/2 bg-foreground', tick % 50 === 0 ? 'w-6' : 'w-3')}
          style={{ [edge]: tick }}
        />
      ))}
      {[50, 100].map((tick) => (
        <span
          key={tick}
          className='absolute left-1/3 ml-4 font-mono text-[10px] leading-none text-foreground'
          style={{ [edge]: tick - 5 }}
        >
          {tick}
        </span>
      ))}
      <span className='absolute inset-y-0 left-2 w-px bg-primary' />
      <span className='absolute inset-y-0 right-2 w-px bg-primary' />
      <span className='absolute inset-y-0 left-4 border-l border-dashed border-primary' />
      <span className='absolute inset-y-0 right-4 border-l border-dashed border-primary' />
      {cornerRadii.map((radius) =>
        (['left', 'right'] as const).map((side) => (
          <span
            key={`${radius}-${side}`}
            className='absolute border-0 border-success'
            style={{
              [edge]: 0,
              [side]: 0,
              width: radius,
              height: radius,
              [`border${isTop ? 'Top' : 'Bottom'}${side === 'left' ? 'Left' : 'Right'}Radius`]: radius,
              [`border${isTop ? 'Top' : 'Bottom'}Width`]: 1,
              [`border${side === 'left' ? 'Left' : 'Right'}Width`]: 1,
            }}
          />
        )),
      )}
    </div>
  );
}

/** Hidden elements whose computed sizes are the unit and inset readings. */
function Probes(): JSX.Element {
  return (
    <div aria-hidden className='pointer-events-none invisible fixed top-0 left-0 w-0'>
      <div data-probe='vh' className='absolute top-0 h-screen w-0' />
      <div data-probe='svh' className='absolute top-0 h-svh w-0' />
      <div data-probe='dvh' className='absolute top-0 h-dvh w-0' />
      <div data-probe='lvh' className='absolute top-0 h-lvh w-0' />
      <div
        data-probe='insets'
        className='absolute top-0 w-0'
        style={{
          padding:
            'env(safe-area-inset-top, 0px) env(safe-area-inset-right, 0px) env(safe-area-inset-bottom, 0px) env(safe-area-inset-left, 0px)',
        }}
      />
      <div
        data-probe='max-inset-bottom'
        className='absolute top-0 w-0'
        style={{ paddingBottom: 'env(safe-area-max-inset-bottom, 9999px)' }}
      />
      <div
        data-probe='credited-inset-bottom'
        className='absolute top-0 w-0'
        style={{ paddingBottom: creditedInsetBottom }}
      />
      <div data-probe='fixed-inset' className='fixed inset-0' />
    </div>
  );
}

/** One titled group of readings. */
function Section({ title, children }: { readonly title: string; readonly children: ReactNode }): JSX.Element {
  return (
    <section className='space-y-2'>
      <Heading level={2} variant='label'>
        {title}
      </Heading>
      {children}
    </section>
  );
}

/** Label and value rows, monospaced and wrapping on a 390px screen. */
function Readings({ rows }: { readonly rows: ReadonlyArray<readonly [string, ReactNode]> }): JSX.Element {
  return (
    <dl className='grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 font-mono text-xs'>
      {rows.map(([label, value]) => (
        <div key={label} className='contents'>
          <dt className='text-muted-foreground'>{label}</dt>
          <dd className='break-words'>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

const yesNo = (value: boolean | undefined): string => (value === undefined ? 'undefined' : value ? 'yes' : 'no');

/** Read the probe now and again on every viewport change, the keyboard's included. */
function useProbeReading(dependencies: readonly unknown[]): ProbeReading | undefined {
  const [reading, setReading] = useState<ProbeReading | undefined>(undefined);
  useEffect(() => {
    const schedule = (): void => {
      setReading(readProbe(document));
    };
    schedule();
    const viewport = globalThis.visualViewport;
    const displayModes = ['browser', 'standalone', 'fullscreen', 'minimal-ui'].map((mode) =>
      globalThis.matchMedia(`(display-mode: ${mode})`),
    );
    globalThis.addEventListener('resize', schedule);
    globalThis.addEventListener('orientationchange', schedule);
    document.addEventListener('scroll', schedule, { capture: true, passive: true });
    document.addEventListener('focusin', schedule);
    document.addEventListener('focusout', schedule);
    viewport?.addEventListener('resize', schedule);
    viewport?.addEventListener('scroll', schedule);
    for (const query of displayModes) {
      query.addEventListener('change', schedule);
    }
    /* A drawer's transition and a returning app change sizes without a viewport event. */
    document.addEventListener('transitionend', schedule, { capture: true });
    document.addEventListener('visibilitychange', schedule);
    globalThis.addEventListener('pageshow', schedule);
    return () => {
      document.removeEventListener('transitionend', schedule, { capture: true });
      document.removeEventListener('visibilitychange', schedule);
      globalThis.removeEventListener('pageshow', schedule);
      globalThis.removeEventListener('resize', schedule);
      globalThis.removeEventListener('orientationchange', schedule);
      document.removeEventListener('scroll', schedule, { capture: true });
      document.removeEventListener('focusin', schedule);
      document.removeEventListener('focusout', schedule);
      viewport?.removeEventListener('resize', schedule);
      viewport?.removeEventListener('scroll', schedule);
      for (const query of displayModes) {
        query.removeEventListener('change', schedule);
      }
    };
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- The probe's controls re-read through their states.
  }, dependencies);
  return reading;
}

/** Append the candidate's `<style>` while it is selected. */
function useCandidateStyle(candidate: Candidate): void {
  useEffect(() => {
    const css = candidateStyles[candidate];
    if (css === undefined) {
      return;
    }
    const style = document.createElement('style');
    style.dataset['viewportProbeCandidate'] = candidate;
    style.textContent = css;
    document.head.append(style);
    return () => {
      style.remove();
    };
  }, [candidate]);
}

export default function ViewportProbe(): JSX.Element {
  const [candidate, setCandidate] = useState<Candidate>('none');
  const [isCredited, setIsCredited] = useState(false);
  const [isTabBarShown, setIsTabBarShown] = useState(true);
  const [isDrawerOpen, setIsDrawerOpen] = useState(false);
  useCandidateStyle(candidate);
  const reading = useProbeReading([candidate, isCredited, isTabBarShown, isDrawerOpen]);
  const candidateLabel = isCredited ? `${candidate} + credit` : candidate;
  const getJson = useCallback(
    () =>
      JSON.stringify(
        { candidate: candidateLabel, takenAt: new Date().toISOString(), ...readProbe(document) },
        /* Absent values stay in the blob as `null`, so every run has the same keys. */
        (_key, value: unknown) => value ?? null,
        2,
      ),
    [candidateLabel],
  );

  return (
    <>
      <div className='container mx-auto space-y-6 px-4 pt-5 pb-48'>
        <PageHeader title='Viewport probe' />
        <p className='text-sm text-muted-foreground'>
          Black lines are the screen edges, red lines the safe-area insets, blue lines 8px and 16px from the sides, and
          green arcs display corners of 47, 55 and 62px.
        </p>

        <Section title='Candidates'>
          <ToggleGroup
            type='single'
            variant='outline'
            aria-label='Root height candidate'
            value={candidate}
            onValueChange={(value) => {
              if (value) {
                setCandidate(value as Candidate);
              }
            }}
          >
            {candidates.map((value) => (
              <ToggleGroupItem key={value} value={value}>
                {value}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
          <p className='font-mono text-xs break-words text-muted-foreground'>
            {candidateStyles[candidate] ?? 'No candidate style.'}
          </p>
          <SwitchRow
            isChecked={isCredited}
            description='The bottom red line less 100lvh − 100dvh (WP5).'
            onIsCheckedChange={setIsCredited}
          >
            Browser credit on the bottom ruler
          </SwitchRow>
        </Section>

        <Section title='Output'>
          <CopyButton
            variant='outline'
            getText={getJson}
            readyToCopyText={`Copy JSON (${candidateLabel})`}
            tooltip='Copy every reading as JSON'
          />
        </Section>

        <Section title='Keyboard'>
          <Input aria-label='Keyboard test field' placeholder='Tap to open the keyboard' />
          <Readings
            rows={[
              [
                'readSoftKeyboardFrame()',
                reading?.keyboard.softKeyboardFrame
                  ? `top ${reading.keyboard.softKeyboardFrame.top} bottom ${reading.keyboard.softKeyboardFrame.bottom}`
                  : 'undefined',
              ],
              ['innerH − vv.height', reading?.keyboard.layoutMinusVisual ?? '—'],
            ]}
          />
        </Section>

        <Section title='Real surfaces'>
          <div className='flex flex-col gap-2'>
            <Button
              variant='outline'
              onClick={() => {
                setIsDrawerOpen(true);
              }}
            >
              Open docked drawer
            </Button>
            <SwitchRow isChecked={isTabBarShown} onIsCheckedChange={setIsTabBarShown}>
              Tab bar
            </SwitchRow>
          </div>
          <Readings
            rows={[
              ['tab bar pb', reading?.realSurfaces.tabBarPaddingBottom ?? '—'],
              ['drawer pb', reading?.realSurfaces.drawerPaddingBottom ?? '—'],
              ['composer dock pb', reading?.realSurfaces.composerDockPaddingBottom ?? '—'],
            ]}
          />
        </Section>

        {reading === undefined ? (
          <p role='status'>Measuring.</p>
        ) : (
          <>
            <Section title='Numbers'>
              <Readings
                rows={[
                  ['userAgent', reading.numbers.userAgent],
                  ['navigator.standalone', yesNo(reading.numbers.navigatorStandalone)],
                  [
                    'display-mode',
                    Object.entries(reading.numbers.displayMode)
                      .filter(([, isMatch]) => isMatch)
                      .map(([mode]) => mode)
                      .join(', ') || 'none',
                  ],
                  ['screen', `${reading.numbers.screen.width} × ${reading.numbers.screen.height}`],
                  ['inner', `${reading.numbers.innerWidth} × ${reading.numbers.innerHeight}`],
                  ['html clientHeight', reading.numbers.clientHeight],
                  ['html scrollHeight', reading.numbers.scrollHeight],
                  ['scrollY', reading.numbers.scrollY],
                  [
                    'visualViewport',
                    reading.numbers.visualViewport
                      ? `h ${reading.numbers.visualViewport.height} top ${reading.numbers.visualViewport.offsetTop} scale ${reading.numbers.visualViewport.scale}`
                      : 'undefined',
                  ],
                ]}
              />
            </Section>

            <Section title='Units and insets'>
              <Readings
                rows={[
                  ['100vh', reading.units.vh],
                  ['100svh', reading.units.svh],
                  ['100dvh', reading.units.dvh],
                  ['100lvh', reading.units.lvh],
                  ['inset top', reading.insets.top],
                  ['inset right', reading.insets.right],
                  ['inset bottom', reading.insets.bottom],
                  ['inset left', reading.insets.left],
                  ['max-inset-bottom', reading.insets.maxBottom],
                  ['credited bottom', reading.insets.creditedBottom],
                ]}
              />
            </Section>

            <Section title='Boxes (top–bottom, height, width)'>
              <Readings rows={Object.entries(reading.boxes).map(([name, box]) => [name, formatBox(box)] as const)} />
            </Section>
          </>
        )}
      </div>

      {/* Outside the spaced column: its sibling margins would lift a fixed box off the screen edge. */}
      <Probes />
      <Ruler edge='top' insetLine='env(safe-area-inset-top, 0px)' />
      <Ruler edge='bottom' insetLine={isCredited ? creditedInsetBottom : insetBottom} />

      {isTabBarShown ? (
        <nav
          data-probe='tab-bar'
          aria-label='Probe tab bar'
          className={cn('fixed inset-x-0 bottom-0 z-40', tabBarClass, tabBarHeight)}
        >
          {tabBarItems.map(({ label, icon }, index) => (
            <span key={label} aria-current={index === 0 ? 'page' : undefined} className={tabBarItemClass}>
              {icon}
              {label}
            </span>
          ))}
        </nav>
      ) : null}

      <Drawer open={isDrawerOpen} onOpenChange={setIsDrawerOpen}>
        {/* The browser test's composer dock; the sheet fits it, so the dock stands on the drawer's inset. */}
        <DrawerContent placement='docked' fit='content'>
          <DrawerTitle className='sr-only'>Docked drawer</DrawerTitle>
          <DrawerDescription className='sr-only'>A docked drawer with the chat composer dock.</DrawerDescription>
          <div data-probe='composer-dock' className={cn('relative w-full shrink-0', chatComposerDockClassName)}>
            <ChatTextareaSkeleton />
          </div>
        </DrawerContent>
      </Drawer>
    </>
  );
}
