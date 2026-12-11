import { Box, LayoutGrid, MessageCircle, SlidersHorizontal } from 'lucide-react';
import { useId } from 'react';
import { ButtonBase } from '@taucad/ui/components/button-base';
import { tabBarClass, tabBarHeight, tabBarHiddenHeight, tabBarItemClass } from '@taucad/ui/components/tab-bar.variants';
import { cn } from '@taucad/ui/utils/cn';
import { useTourAnchor } from '#components/tour/tour-anchors.js';

const destinations = [
  { id: 'chat', label: 'Chat', icon: MessageCircle },
  { id: 'parameters', label: 'Parameters', icon: SlidersHorizontal },
  { id: 'model', label: 'Model', icon: Box },
  { id: 'all', label: 'All', icon: LayoutGrid },
] as const;

type Destination = (typeof destinations)[number]['id'];

/** One of the bar's destinations; a page's surface profile chooses which it shows, in which order. */
export type MobileWorkbenchDestination = Destination;

/** The project page's bar: Chat, Parameters, Model, All. */
export const projectWorkbenchDestinations: readonly Destination[] = destinations.map(({ id }) => id);

const destinationById = new Map(destinations.map((destination) => [destination.id, destination]));

/** Something waiting behind a destination: an attention dot, and the sentence a screen reader hears after its name. */
export type MobileWorkbenchDestinationCue = Readonly<{
  tone: 'attention' | 'failed';
  description: string;
}>;

/**
 * The nav's height contract, set on the shell and on any portalled surface that sits above the nav: `--nav-height` is
 * the 48px floating capsule, and `--nav-offset` adds the gap beneath it (`--nav-gap`, above the home indicator).
 * The shared tab bar's (`tabBarHeight`), named for the workbench.
 */
export const mobileWorkbenchNavigationHeight = `${tabBarHeight}`;

/**
 * The contract while the nav is hidden under a workbench drawer or the All sheet (OP50, OP51): `--nav-height` is 0, so
 * `--nav-offset` is the home-indicator inset alone and the drawer docks on it. Set it in place of
 * {@link mobileWorkbenchNavigationHeight} wherever the nav is given `isHidden`.
 */
export const mobileWorkbenchNavigationHiddenHeight = `${tabBarHiddenHeight}`;

/**
 * The frame's selected destination, from `data-frame-tab` on `<html>` (the pre-paint script's, then the frame's on the
 * client); with none, the model. The frame's items are spans with no `aria-current`, so the selected look is keyed on the
 * root attribute here, as `tabBarItemClass` draws it. Literal for Tailwind.
 */
const frameSelectedClass: Readonly<Record<Destination, string>> = {
  chat: '[:root[data-frame-tab=chat]_&]:bg-accent [:root[data-frame-tab=chat]_&]:font-medium [:root[data-frame-tab=chat]_&]:text-foreground [:root[data-frame-tab=chat]_&]:edge-needed:border [:root[data-frame-tab=chat]_&]:edge-needed:border-(--control-edge)',
  parameters:
    '[:root[data-frame-tab=parameters]_&]:bg-accent [:root[data-frame-tab=parameters]_&]:font-medium [:root[data-frame-tab=parameters]_&]:text-foreground [:root[data-frame-tab=parameters]_&]:edge-needed:border [:root[data-frame-tab=parameters]_&]:edge-needed:border-(--control-edge)',
  model:
    '[:root[data-frame-tab=model]_&]:bg-accent [:root[data-frame-tab=model]_&]:font-medium [:root[data-frame-tab=model]_&]:text-foreground [:root[data-frame-tab=model]_&]:edge-needed:border [:root[data-frame-tab=model]_&]:edge-needed:border-(--control-edge) [:root:not([data-frame-tab])_&]:bg-accent [:root:not([data-frame-tab])_&]:font-medium [:root:not([data-frame-tab])_&]:text-foreground [:root:not([data-frame-tab])_&]:edge-needed:border [:root:not([data-frame-tab])_&]:edge-needed:border-(--control-edge)',
  all: '[:root[data-frame-tab=all]_&]:bg-accent [:root[data-frame-tab=all]_&]:font-medium [:root[data-frame-tab=all]_&]:text-foreground [:root[data-frame-tab=all]_&]:edge-needed:border [:root[data-frame-tab=all]_&]:edge-needed:border-(--control-edge)',
};

/**
 * The tab bar as the workspace frame draws it before the workspace has loaded (A15c): the same row, destinations and
 * boxes as {@link MobileWorkbenchNavigation}, with no controls. The frame is inert and hidden from assistive
 * technology, so this is a plain row rather than a second Workbench landmark. The selected destination is the frame
 * hint's (`frameSelectedClass`).
 *
 * @param props - Classes for the row's position.
 * @returns The row.
 */
export function MobileWorkbenchNavigationFrame({ className }: { readonly className?: string }): React.JSX.Element {
  return (
    <div data-frame-part='tab-bar' className={cn(tabBarClass, tabBarHeight, className)}>
      {destinations.map(({ id, label, icon: Icon }) => (
        <span key={id} data-destination={id} className={cn(tabBarItemClass, frameSelectedClass[id])}>
          <span className='relative'>
            <Icon aria-hidden />
          </span>
          <span className='max-w-full truncate'>{label}</span>
        </span>
      ))}
    </div>
  );
}

/**
 * The mobile workbench's primary destinations; secondary surfaces live under All. The shared tab bar
 * (`tab-bar.variants`): full-height destinations with 44px targets in a 48px floating capsule, the current one filled
 * (OP14, Rule 4).
 *
 * @param props - The current destination, the choice handler, cues, and the bar's hidden and All states.
 * @returns The Workbench navigation landmark.
 */
export function MobileWorkbenchNavigation({
  active,
  onSelect,
  className,
  cues,
  isHidden = false,
  isAllOpen,
  shown = projectWorkbenchDestinations,
}: {
  readonly active: string;
  /** The destinations the bar shows, in order; the project page's four unless a page's profile names fewer. */
  readonly shown?: readonly Destination[];
  readonly onSelect: (destination: Destination) => void;
  readonly className?: string;
  /** Cues by destination; the name stays the label, the cue is its description (I6). */
  readonly cues?: Partial<Record<Destination, MobileWorkbenchDestinationCue>>;
  /**
   * Hide the bar while a workbench drawer or the All sheet covers it (OP50, OP51): it is not rendered visible, never
   * dimmed under a scrim, and `data-state="hidden"` tells the drawer, which sets
   * {@link mobileWorkbenchNavigationHiddenHeight} so it docks on the safe area. It shows again when the drawer closes.
   */
  readonly isHidden?: boolean;
  /**
   * Whether the All sheet is open. Given, All is the sheet's trigger: `aria-haspopup="dialog"` and `aria-expanded`
   * follow it (Rule 8's open-trigger ARIA).
   */
  readonly isAllOpen?: boolean;
}): React.JSX.Element {
  const cueId = useId();
  /* One region shows at a time on a phone, so the product tour places a tip beside the entry for its target's region. */
  const tourAnchors = {
    chat: useTourAnchor('mobile-tab-chat'),
    parameters: useTourAnchor('mobile-tab-parameters'),
    model: useTourAnchor('mobile-tab-model'),
    all: useTourAnchor('mobile-tab-all'),
  };
  return (
    <nav
      aria-label='Workbench'
      data-slot='workbench-tab-bar'
      hidden={isHidden}
      data-state={isHidden ? 'hidden' : 'shown'}
      className={cn(tabBarClass, tabBarHeight, className)}
    >
      {shown.map((id) => {
        const { label, icon: Icon } = destinationById.get(id)!;
        const cue = cues?.[id];
        return (
          <ButtonBase
            key={id}
            ref={tourAnchors[id]}
            aria-current={active === id ? 'page' : undefined}
            aria-describedby={cue ? `${cueId}-${id}` : undefined}
            aria-haspopup={id === 'all' && isAllOpen !== undefined ? 'dialog' : undefined}
            aria-expanded={id === 'all' && isAllOpen !== undefined ? isAllOpen : undefined}
            data-destination={id}
            onClick={() => {
              onSelect(id);
            }}
            className={tabBarItemClass}
          >
            <span className='relative'>
              <Icon aria-hidden />
              {cue ? (
                <span
                  aria-hidden
                  data-slot='destination-cue'
                  data-tone={cue.tone}
                  className={cn(
                    'absolute -top-0.5 -right-1 size-2 rounded-full ring-2 ring-background',
                    // The sidebar's mark hues (status-mark.tsx): amber needs you, the feature hue failed.
                    cue.tone === 'failed' ? 'bg-feature/80' : 'bg-warning/80',
                  )}
                />
              ) : null}
            </span>
            {/* One line: the button is 36px for an icon and a line, so large text truncates the label, never the target. */}
            <span className='max-w-full truncate'>{label}</span>
            {cue ? (
              // Hidden from the name computation, still read as the description.
              <span hidden id={`${cueId}-${id}`}>
                {cue.description}
              </span>
            ) : null}
          </ButtonBase>
        );
      })}
    </nav>
  );
}
