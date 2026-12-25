import { Heading } from '@taucad/ui/components/heading';
import { createContext, useContext, useId, useState } from 'react';
import { ChevronRight, Info } from 'lucide-react';
import type { ComponentProps, ReactNode } from 'react';
import { ButtonBase } from '@taucad/ui/components/button-base';
import { Card } from '@taucad/ui/components/card';
import { DrawerPushPage } from '@taucad/ui/components/drawer';
import { usePushPageHost } from '@taucad/ui/components/view-stack';
import { useIsMobile } from '@taucad/ui/hooks/use-mobile';
import { InfoTooltip } from '@taucad/ui/components/info-tooltip';
import { Label } from '@taucad/ui/components/label';
import { Skeleton } from '@taucad/ui/components/skeleton';
import { TooltipProvider } from '@taucad/ui/components/tooltip';
import { cn } from '@taucad/ui/utils/cn';
import type { SettingKey, SettingsSectionDefinition } from '#components/settings/settings-catalogue.js';
import { createSettingsCatalogue } from '#components/settings/settings-catalogue.js';

/*
 * The sections this deployment offers. The host gates the catalogue (Tau Cloud, desktop, feature flags) and provides
 * the result around its settings; without a provider every catalogue entry but the Experimental flags is offered.
 */
const SettingsSectionsContext = createContext<readonly SettingsSectionDefinition[]>(createSettingsCatalogue([]));

/**
 * Provides the sections this deployment offers to the {@link SettingsItem} destinations below it.
 *
 * @param props - The host's gated sections, and the settings they govern.
 * @returns The provider.
 */
export function SettingsSectionsProvider({
  sections,
  children,
}: {
  readonly sections: readonly SettingsSectionDefinition[];
  readonly children: ReactNode;
}): React.JSX.Element {
  return <SettingsSectionsContext value={sections}>{children}</SettingsSectionsContext>;
}

type SettingsItemProps = {
  readonly settingId: SettingKey;
  readonly children: ReactNode;
  readonly className?: string;
};

/**
 * An explicit, focusable destination for a registered setting.
 *
 * The provided sections are the single source of truth for which settings exist
 * in this deployment, so a setting the host filters out (Tau Cloud entries in a
 * self-hosted build) renders nothing instead of crashing the panel. Unknown ids
 * are a compile error via `SettingKey`.
 */
export function SettingsItem({ settingId, children, className }: SettingsItemProps): React.JSX.Element | undefined {
  const settingsSections = useContext(SettingsSectionsContext);
  const definition = settingsSections.flatMap((section) => section.entries).find((entry) => entry.id === settingId);
  if (!definition) {
    return undefined;
  }
  return (
    <section
      id={`settings-${settingId}`}
      data-slot='settings-item'
      aria-label={definition.label}
      tabIndex={-1}
      className={cn('relative scroll-m-4 rounded-lg focus-visible:focus-outline', className)}
    >
      {children}
    </section>
  );
}

/** Marks a top-level settings section without restyling nested product cards. */
export function SettingsSectionCard(properties: ComponentProps<typeof Card>): React.JSX.Element {
  return <Card data-settings-section {...properties} />;
}

/**
 * A titled group of setting rows: an optional heading above one bordered card whose rows are divided by rules.
 *
 * @param props - The group heading, an optional control beside it, and its rows.
 * @returns The group.
 */
export function SettingsGroup({
  title,
  info,
  action,
  children,
  className,
}: {
  readonly title?: string;
  /** Detail about the whole group, shown from an info glyph beside its heading. */
  readonly info?: ReactNode;
  readonly action?: ReactNode;
  readonly children: ReactNode;
  readonly className?: string;
}): React.JSX.Element {
  return (
    <div className={cn('flex flex-col gap-3', className)}>
      {title === undefined ? undefined : (
        <div className='flex min-h-8 items-center justify-between gap-4'>
          <div className='flex items-center gap-1.5'>
            <Heading level={2} variant='label'>
              {title}
            </Heading>
            {info === undefined ? undefined : <SettingsInfo label={title}>{info}</SettingsInfo>}
          </div>
          {action}
        </div>
      )}
      <div
        data-slot='settings-group'
        className='flex flex-col rounded-xl border bg-card px-4 [&>*]:rounded-none [&>*:not(:first-child)]:border-t'
      >
        {children}
      </div>
    </div>
  );
}

/**
 * The detail behind a setting, one focusable glyph away, so the row itself stays one short line.
 *
 * @param props - What the tooltip explains, and the label naming its subject.
 * @returns The glyph and its tooltip.
 */
export function SettingsInfo({
  label,
  children,
}: {
  readonly label: string;
  readonly children: ReactNode;
}): React.JSX.Element {
  return (
    // Its own provider, so the row renders the same inside or outside the app shell.
    <TooltipProvider>
      <InfoTooltip
        label={`About ${label.toLowerCase()}`}
        side='bottom'
        // A 36 px circle at phone width (OP1, sN6); desktop keeps its 24 px glyph button. Under a coarse pointer its tap
        // reaches into the row's padding, 44 px at a touch tablet too (Rule 1).
        className='touch-reach-2.5 max-md:size-9 max-md:shape-round'
        contentClassName='max-w-80 space-y-1.5 p-3 text-left'
      >
        {children}
      </InfoTooltip>
    </TooltipProvider>
  );
}

/**
 * A setting's About item on a phone (OP78): one compact line inside its row, under the description and aligned with the
 * title, that pushes the detail as its own page in the Settings host (OP19). Its glyph is 14 px and its target 44 px
 * tall, apart from the row's control.
 *
 * @param props - The setting's label, which names the page, and the detail.
 * @returns The line and, while open, its page.
 */
export function SettingsAbout({
  label,
  children,
}: {
  readonly label: string;
  readonly children: ReactNode;
}): React.JSX.Element {
  const [isOpen, setIsOpen] = useState(false);
  const title = `About ${label.toLowerCase()}`;
  return (
    <>
      <ButtonBase
        data-slot='settings-about'
        aria-label={title}
        aria-haspopup='dialog'
        aria-expanded={isOpen}
        className='-my-2.5 flex min-h-11 items-center gap-1 self-start rounded-sm text-xs text-muted-foreground hover:text-foreground focus-visible:focus-outline'
        onClick={() => {
          setIsOpen(true);
        }}
      >
        <Info aria-hidden data-slot='settings-about-glyph' className='size-3.5 shrink-0' />
        <span>About</span>
        <ChevronRight aria-hidden className='size-3 shrink-0' />
      </ButtonBase>
      {isOpen ? (
        <DrawerPushPage
          title={title}
          onBack={() => {
            setIsOpen(false);
          }}
        >
          <div data-slot='settings-about-page' className='flex flex-col gap-3 p-4 text-sm text-muted-foreground'>
            {children}
          </div>
        </DrawerPushPage>
      ) : null}
    </>
  );
}

/*
 * Under a coarse pointer, a row line that holds a switch is the switch's target: it positions the switch's row-wide
 * strip, and lifts the line's other links and buttons (the About line, the info glyph, a description link) above it so
 * each keeps its own tap. A fine pointer and a row without a switch are unchanged.
 *
 * The line tests for its switch itself and sets the lift as two custom properties its links and buttons read, so no
 * `:has()` styles a descendant: a non-subject `:has()` turns every mutation under a large ancestor into a restyle of
 * its whole subtree (app-styling-performance, S1 and I7). The readers are `:where()` rules: without the properties
 * they fall back to the initial value, and any class on the link or button still wins. A kit control is skipped for
 * `position`: its `touch-target` already positions it under a coarse pointer, and `static` would release its hit area.
 */
const switchRowClassName = cn(
  'pointer-coarse:has-[[data-slot=switch]]:relative',
  'pointer-coarse:has-[[data-slot=switch]]:[--settings-switch-row-position:relative] pointer-coarse:has-[[data-slot=switch]]:[--settings-switch-row-lift:10]',
  'pointer-coarse:[:where(&_a:not(.touch-target))]:[position:var(--settings-switch-row-position,static)]',
  'pointer-coarse:[:where(&_a,&_button:not([data-slot=switch]))]:[z-index:var(--settings-switch-row-lift,auto)]',
);

/*
 * The line also takes in the row's own 14 px padding above it, and below it when nothing follows, with a negative
 * margin its padding cancels: the switch's target spans the row's full height and nothing moves.
 */
const switchRowReachClassName = {
  alone: 'pointer-coarse:has-[[data-slot=switch]]:-my-3.5 pointer-coarse:has-[[data-slot=switch]]:py-3.5',
  followed: 'pointer-coarse:has-[[data-slot=switch]]:-mt-3.5 pointer-coarse:has-[[data-slot=switch]]:pt-3.5',
} as const;

type SettingsRowProps = {
  /** Registers the row as a search destination. */
  readonly settingId?: SettingKey;
  readonly title: ReactNode;
  /** One short sentence; anything longer belongs in `info`. */
  readonly description?: ReactNode;
  /** Detail shown from an info glyph beside the title. */
  readonly info?: ReactNode;
  /** The control on the right: a switch, select or button. */
  readonly control?: ReactNode;
  /** Content under the title, such as a status line or an inline list. */
  readonly children?: ReactNode;
  /**
   * The id of the control the row's text labels. The title and description then render as its `Label`, so clicking
   * either one focuses or toggles the control: a whole switch row is its target, not the bare switch.
   */
  readonly htmlFor?: string;
  readonly className?: string;
};

/**
 * One setting: a title and a short description on the left, its control on the right. When the row is too narrow for
 * both, the control wraps under the text.
 *
 * Pass `htmlFor` with the control's id to make the title and description its label.
 *
 * @param props - The setting's copy and control.
 * @returns The row, wrapped as a search destination when `settingId` is given.
 */
export function SettingsRow({
  settingId,
  title,
  description,
  info,
  control,
  children,
  htmlFor,
  className,
}: SettingsRowProps): React.JSX.Element | undefined {
  const id = useId();
  // On a phone inside Settings the detail is an About line that pushes its page (OP78); elsewhere a glyph's tooltip.
  const isMobile = useIsMobile();
  const pageHost = usePushPageHost();
  const isAboutLine = isMobile && pageHost !== undefined && info !== undefined && typeof title === 'string';
  // The row is a group named by its title and described by its description, so the control is announced in context.
  const row = (
    <div
      role='group'
      aria-labelledby={`${id}-title`}
      aria-describedby={description === undefined ? undefined : `${id}-description`}
      className={cn('flex flex-col gap-2 py-3.5', className)}
    >
      {/* The control wraps under the text and may shrink, so a 16 rem select fits a 320 px viewport (V12). Under a
          coarse pointer a switch takes this whole line as its target (the shared switch's row host, Mobile UI Policy
          Rule 1), and every other link and button on it stays above that target. */}
      <div
        data-switch-row=''
        className={cn(
          'flex flex-wrap items-center justify-between gap-x-4 gap-y-2',
          switchRowClassName,
          switchRowReachClassName[children === undefined ? 'alone' : 'followed'],
        )}
      >
        {/* A 12 rem basis keeps a long description beside its control until the row is too narrow for both. */}
        <div className='flex min-w-0 flex-1 basis-48 flex-col gap-0.5'>
          <div className='flex items-center gap-1.5 text-sm font-medium'>
            <span id={`${id}-title`} className='flex min-w-0 items-center gap-2'>
              {htmlFor === undefined ? (
                title
              ) : (
                <Label htmlFor={htmlFor} className='cursor-action leading-[inherit]'>
                  {title}
                </Label>
              )}
            </span>
            {isAboutLine || info === undefined || typeof title !== 'string' ? undefined : (
              <SettingsInfo label={title}>{info}</SettingsInfo>
            )}
          </div>
          {description === undefined ? undefined : (
            <div id={`${id}-description`} className='text-xs text-muted-foreground'>
              {htmlFor === undefined ? (
                description
              ) : (
                <Label htmlFor={htmlFor} className='block cursor-action text-xs leading-[inherit] font-normal'>
                  {description}
                </Label>
              )}
            </div>
          )}
          {isAboutLine && typeof title === 'string' ? <SettingsAbout label={title}>{info}</SettingsAbout> : undefined}
        </div>
        {control === undefined ? undefined : (
          /* The row's 14 px padding is free room above and below its controls: 8 px of it is their block reach, so a 32 px
             select or button takes a 44 px tap on a touch tablet (Rule 1); the gap gives each its reach along the row. */
          <div className='flex max-w-full min-w-0 items-center touch-gap-2 touch-reach-y-2'>{control}</div>
        )}
      </div>
      {children}
    </div>
  );
  return settingId === undefined ? row : <SettingsItem settingId={settingId}>{row}</SettingsItem>;
}

/**
 * The placeholder for one {@link SettingsRow} while its data loads: a title
 * line, a description line and the control, at the row's own height, so the
 * page does not move when the real row arrives.
 *
 * @param props - Whether the row has a control, and an optional class name.
 * @returns The placeholder row. It is hidden from assistive technology; the group names the wait.
 */
export function SettingsRowSkeleton({
  hasControl = true,
  className,
}: {
  readonly hasControl?: boolean;
  readonly className?: string;
}): React.JSX.Element {
  return (
    <div
      aria-hidden='true'
      data-slot='settings-row-skeleton'
      className={cn('flex items-center justify-between gap-4 py-3.5', className)}
    >
      <div className='flex min-w-0 flex-1 flex-col gap-2 py-0.5'>
        <Skeleton className='h-3.5 w-32 max-w-full' />
        <Skeleton className='h-3 w-56 max-w-full' />
      </div>
      {hasControl ? <Skeleton className='h-7 w-20 shrink-0' /> : undefined}
    </div>
  );
}

/**
 * Loading rows inside a group that is already on screen. It announces the wait
 * once, as a status, and draws the rows that are about to arrive.
 *
 * @param props - What is loading, in words, and how many rows to draw.
 * @returns The status region with its placeholder rows.
 */
export function SettingsRowsLoading({
  label,
  rows = 2,
  hasControl = true,
}: {
  /** What is loading, for screen readers: `Loading repositories…`. */
  readonly label: string;
  readonly rows?: number;
  readonly hasControl?: boolean;
}): React.JSX.Element {
  return (
    <div role='status' aria-busy='true' data-slot='settings-rows-loading' className='[&>*:not(:first-child)]:border-t'>
      <span className='sr-only'>{label}</span>
      {Array.from({ length: rows }, (_, index) => (
        <SettingsRowSkeleton key={index} hasControl={hasControl} />
      ))}
    </div>
  );
}

/**
 * A whole settings page while it loads: group headings and cards of rows in
 * the page's own layout, in place of a spinner or a line of text.
 *
 * @param props - What is loading, in words, and the rows in each group.
 * @returns The status region with one placeholder group per entry in `groups`.
 */
export function SettingsPageSkeleton({
  label = 'Loading settings',
  groups = [3, 2],
  className,
}: {
  readonly label?: string;
  /** The number of rows in each group, top to bottom. */
  readonly groups?: readonly number[];
  readonly className?: string;
}): React.JSX.Element {
  return (
    <div
      role='status'
      aria-label={label}
      aria-busy='true'
      data-slot='settings-page-skeleton'
      className={cn('flex flex-col gap-8', className)}
    >
      {groups.map((rows, groupIndex) => (
        // oxlint-disable-next-line react/no-array-index-key -- the groups are static placeholders
        <div key={groupIndex} aria-hidden='true' className='flex flex-col gap-3'>
          <div className='flex min-h-8 items-center'>
            <Skeleton className='h-3.5 w-28' />
          </div>
          <div className='flex flex-col rounded-xl border bg-card px-4 [&>*:not(:first-child)]:border-t'>
            {Array.from({ length: rows }, (_, index) => (
              <SettingsRowSkeleton key={index} />
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}
