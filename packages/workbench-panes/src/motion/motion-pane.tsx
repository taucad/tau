import { createContext, memo, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import {
  Anchor,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  CopyMinus,
  CopyPlus,
  GitFork,
  ListTree,
  Lock,
  OctagonAlert,
  Rotate3d,
  RotateCcw,
} from 'lucide-react';
import { useSelector } from '@xstate/react';
import type { PaneviewApi, PaneviewPanelApi } from 'dockview-react';
import type { DegreeOfFreedom, JointLimits, Mechanism } from '@taucad/kinematics';
import { PaneVirtualList } from '@taucad/ui/components/pane-virtual-list';
import { Button } from '@taucad/ui/components/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@taucad/ui/components/collapsible';
import { InfoTooltip } from '@taucad/ui/components/info-tooltip';
import { cn } from '@taucad/ui/utils/cn';
import { SearchInput } from '@taucad/ui/components/search-input';
import { PaneSearchRegion } from '@taucad/ui/components/pane-search';
import { HighlightText } from '@taucad/ui/components/highlight-text';
import { Loader } from '@taucad/ui/components/loader';
import { ModifiedIndicator } from '@taucad/ui/components/modified-indicator';
import { PanelEmptyState } from '@taucad/ui/components/panel-empty-state';
import { disclosureMotion } from '@taucad/ui/components/actions';
import {
  ParameterGroupCard,
  parameterPushPageBodyClass,
  useCanPushParameterPages,
} from '@taucad/viewer/parameters/parameter-group-card';
import {
  DrawerGroup,
  DrawerGroupLabel,
  DrawerPushPage,
  drawerRowAttributes,
  drawerRowClass,
} from '@taucad/ui/components/drawer';
import { ButtonBase } from '@taucad/ui/components/button-base';
import { useDensity } from '@taucad/ui/components/density-context';
import { ControlSurface } from '@taucad/ui/components/control-surface';
import { PaneButton } from '#components/pane-button.jsx';
import { HostedUnitPane } from '#paneview/hosted-unit.jsx';
import { PaneHeaderFill, useIsPaneHeaderHosted } from '#paneview/pane-header-slots.jsx';
import { ParametersNumberField } from '@taucad/viewer/parameters/parameters-number-field';
import { parameterFieldDensityClass } from '@taucad/viewer/parameters/parameter-select';
import {
  deriveModelInteractionUnitId,
  getModelInteractionUnitState,
} from '@taucad/viewer/machines/model-interaction.machine';
import { getKinematicsDragNotice } from '@taucad/viewer/machines/kinematics.machine';
import type { KinematicsDragNotice } from '@taucad/viewer/machines/kinematics.machine';
import { useWorkbenchPanesHost } from '#host/workbench-host.jsx';
import type { GraphicsRef, WorkbenchUnit } from '#host/workbench-host.jsx';
import { Paneview } from '#paneview/paneview.jsx';
import {
  PaneviewHeader,
  PaneviewHeaderAction,
  PaneviewHeaderActionGroup,
  PaneviewHeaderContentActions,
  PaneviewHeaderControls,
  paneviewAttachedBodyClassName,
  paneviewAttachedSurfaceStyleOverrides,
  paneviewHeaderSize,
} from '#paneview/paneview-header.jsx';
import type { MotionSource, MotionUnitStatus } from '#motion/motion-source.js';
import { findMotionJointByComponent, getMotionRootDriver, getMotionStructure } from '#motion/motion-structure.js';
import type { MotionStructure } from '#motion/motion-structure.js';
import { AngleDial, TravelTrack, curveRange } from '#motion/motion-instruments.jsx';
import { MotionPlayer, unitSelector } from '#motion/motion-player.jsx';
import { FieldClockBody, FieldClockPlayer } from '#motion/motion-clock.jsx';
import { selectFieldClockStatus } from '@taucad/viewer/machines/field-clock.machine';
import type { KinematicsRef } from '#motion/motion-player.jsx';
import {
  capitalize,
  displayByKind,
  dofLabel,
  formatNumber,
  getDisplayFactors,
  humanize,
  linkLabel,
  listParts,
  plural,
  quantityLabel,
  withSymbol,
} from '#motion/motion-format.js';
import { RelationBadge } from '#motion/motion-relation.jsx';
import { PaneSurface } from '#components/pane-surface.jsx';

/** The line that gives a WGSL field a clock, as an author writes it. */
const fieldClockDirective = '// @time';

/** A followers list shows this many rows before "Show N more", as the Revisions history does (`rowLimit`). */
const followerPageSize = 12;

const blockedReasonCopy: Record<KinematicsDragNotice, string> = {
  limit: 'a joint reached its limit',
  singular: 'the mechanism is at a singular pose',
  budget: 'the solver ran out of iterations',
};

const matchesTerm = (term: string, texts: readonly string[]): boolean =>
  term === '' || texts.some((text) => text.toLowerCase().includes(term));

const noop = (): void => undefined;

const idleUnitStatus: MotionUnitStatus = { isUpdating: false, mechanismIssue: undefined };

/** A host without build status: no entry is ever updating or rejected. */
const useIdleUnitStatus = (): MotionUnitStatus => idleUnitStatus;

/** A host without visibility: the pane counts as shown while mounted. */
const useAlwaysShown = (): boolean => true;

const emptySource: MotionSource = {};

type UseUnitStatus = (entryPath: string) => MotionUnitStatus;

/** Which groups are open, per unit: driver groups start open, Followers groups and full lists start closed. */
type MotionDisclosure = Readonly<{
  closedGroups: ReadonlySet<string>;
  openFollowers: ReadonlySet<string>;
  expandedLists: ReadonlySet<string>;
}>;

const initialDisclosure: MotionDisclosure = {
  closedGroups: new Set(),
  openFollowers: new Set(),
  expandedLists: new Set(),
};

const toggled = (set: ReadonlySet<string>, id: string, isMember: boolean): ReadonlySet<string> => {
  if (set.has(id) === isMember) {
    return set;
  }
  const next = new Set(set);
  if (isMember) {
    next.add(id);
  } else {
    next.delete(id);
  }
  return next;
};

type UpdateDisclosure = (entryPath: string, update: (disclosure: MotionDisclosure) => MotionDisclosure) => void;

/** A part the part menu's "Show motion" asked to see; `requestId` makes each request its own. */
type MotionReveal = Readonly<{ entryPath: string; componentId: string; requestId: number }>;

/** What every row of one unit reads: the actor, the loaded mechanism and how the pane organises it. */
type UnitContextValue = Readonly<{
  kinematicsRef: KinematicsRef;
  unitId: string;
  isShown: boolean;
  mechanism: Mechanism;
  dofs: readonly DegreeOfFreedom[];
  structure: MotionStructure;
  term: string;
  partNames: (componentIds: readonly string[]) => string[];
  /** Point the viewer at components; an empty list clears it. */
  pointAt: (componentIds: readonly string[]) => void;
}>;

const UnitContext = createContext<UnitContextValue | undefined>(undefined);

/**
 * Whether the rows sit in a phone page's cards (Mobile UI Policy, Rule 5): each row is a row of a `DrawerGroup` card,
 * which draws the hairline between rows, from the row text to the card's trailing edge, as every drawer card does.
 */
const CardRowContext = createContext(false);

/** A Motion card: a `DrawerGroup` whose rows carry the drawer row's 16px icons, so a divider starts at their text. */
const motionCardClass = '[--drawer-group-icon:1rem]';

/** A joint's row in a `DrawerGroup` card: the drawer row's 44px height and 16px inset; the card draws its hairline. */
const cardRowClass = 'relative min-h-touch-row px-4 py-1';

function useUnitContext(): UnitContextValue {
  const context = useContext(UnitContext);
  if (context === undefined) {
    throw new Error('Motion rows render inside a loaded unit.');
  }
  return context;
}

/** Hover and focus handlers that point the viewer at components and clear it on leave. */
function usePointerHandlers(componentIds: readonly string[]) {
  const { pointAt } = useUnitContext();
  return useMemo(
    () => ({
      onMouseEnter: () => {
        pointAt(componentIds);
      },
      onMouseLeave: () => {
        pointAt([]);
      },
      onFocus: () => {
        pointAt(componentIds);
      },
      onBlur: (event: React.FocusEvent<HTMLElement>) => {
        if (!event.currentTarget.contains(event.relatedTarget)) {
          pointAt([]);
        }
      },
    }),
    [componentIds, pointAt],
  );
}

/**
 * The row's glyph is its live instrument: an angle as its dial, a distance as its track over its limits (or over the
 * travel its coupling curve covers). It names the joint's kind and shows where the joint is at once.
 */
function LiveGlyph({ dof, value }: { readonly dof: DegreeOfFreedom; readonly value: number }): React.JSX.Element {
  const { mechanism } = useUnitContext();
  const factor = getDisplayFactors(mechanism)[dof.kind];
  const scaled = (range: Required<JointLimits>): Required<JointLimits> => ({
    lower: range.lower * factor,
    upper: range.upper * factor,
  });
  if (dof.kind === 'angle') {
    return <AngleDial value={value * factor} limits={dof.limits === undefined ? undefined : scaled(dof.limits)} />;
  }
  const range =
    dof.limits ?? (dof.coupling !== undefined && 'curve' in dof.coupling ? curveRange(dof.coupling.curve) : undefined);
  // ponytail: an unlimited linear distance draws over its ±extent scrub window; a dedicated glyph if that misleads.
  const { extent } = displayByKind.distance;
  return (
    <TravelTrack
      value={value * factor}
      range={{
        lower: range && Number.isFinite(range.lower) ? range.lower * factor : value * factor - extent,
        upper: range && Number.isFinite(range.upper) ? range.upper * factor : value * factor + extent,
      }}
    />
  );
}

/** A driver, laid out as a Parameters row with its live glyph. It subscribes to its own value, so playback re-renders only rows that move. */
const JointRow = memo(function JointRow({
  dof,
  label,
  componentIds,
}: {
  readonly dof: DegreeOfFreedom;
  readonly label: string;
  readonly componentIds: readonly string[];
}): React.JSX.Element {
  const { kinematicsRef, unitId, isShown, mechanism, term, partNames } = useUnitContext();
  const isCardRow = useContext(CardRowContext);
  const value = useSelector(
    kinematicsRef,
    unitSelector(unitId, (unit) => unit.pose?.coordinates[dof.id] ?? 0),
    (previous, next) => !isShown || previous === next,
  );
  const isAtLimit = useSelector(
    kinematicsRef,
    unitSelector(unitId, (unit) => unit.atLimit.includes(dof.id)),
  );
  // A playing clip crosses as built every cycle; a mark blinking with it is noise. The file's pose mark stays.
  const isPlaying = useSelector(
    kinematicsRef,
    unitSelector(unitId, (unit) => unit.playback.status === 'playing'),
  );
  const pointerHandlers = usePointerHandlers(componentIds);
  const scrubStart = useRef<number | undefined>(undefined);
  const display = displayByKind[dof.kind];
  const factor = getDisplayFactors(mechanism)[dof.kind];
  const { limits } = dof;
  const displayValue = value * factor;
  const min = limits && Number.isFinite(limits.lower) ? limits.lower * factor : displayValue - display.extent;
  const max = limits && Number.isFinite(limits.upper) ? limits.upper * factor : displayValue + display.extent;
  const name = dofLabel(dof, mechanism);
  const type = capitalize(mechanism.joints[dof.jointId]?.type ?? 'fixed');
  const parent = mechanism.joints[dof.jointId]?.parent;
  const parts = listParts(partNames(componentIds));
  const details = [
    `${type} joint · driver · ${dof.jointId}`,
    limits
      ? `Range ${Number.isFinite(limits.lower) ? withSymbol(limits.lower * factor, dof.kind) : 'unbounded'} to ${Number.isFinite(limits.upper) ? withSymbol(limits.upper * factor, dof.kind) : 'unbounded'}`
      : 'Unlimited range',
    ...(parent === undefined ? [] : [`On ${linkLabel(parent, mechanism)}`]),
    ...(parts === undefined ? [] : [parts]),
  ];

  const commit = (next: number): void => {
    kinematicsRef.send({ type: 'setCoordinate', unitId, id: dof.id, value: next / factor });
  };

  return (
    <div
      {...(isCardRow ? drawerRowAttributes : {})}
      data-slot='motion-joint'
      data-driver-control
      className={cn(
        '@container/parameter flex flex-col gap-0.5',
        isCardRow
          ? cn(cardRowClass, 'justify-center')
          : 'mx-1 my-0.5 rounded-md px-1.5 py-1 transition-colors duration-150 focus-within:bg-accent/50 hover:bg-accent/50 motion-reduce:transition-none',
      )}
      {...pointerHandlers}
    >
      <div
        className={cn(
          'flex min-w-0 flex-col gap-1 @[240px]/parameter:flex-row @[240px]/parameter:gap-2',
          /* A card row centres its name on the field beside it, as a Parameters row does. */
          isCardRow ? '@[240px]/parameter:items-center' : '@[240px]/parameter:items-start',
        )}
      >
        <div className='flex min-h-6 min-w-0 shrink-0 items-center gap-1.5 @[240px]/parameter:w-[40%]'>
          <span className='flex w-6 shrink-0 justify-center'>
            <LiveGlyph dof={dof} value={value} />
          </span>
          <span className={cn('min-w-0 truncate text-sm text-foreground', isCardRow ? 'font-normal' : 'font-medium')}>
            <HighlightText text={label} searchTerm={term} />
          </span>
          {value !== 0 && !isPlaying ? (
            <ModifiedIndicator
              tooltip={`Reset ${name}`}
              className='size-5'
              onReset={() => {
                kinematicsRef.send({ type: 'setCoordinate', unitId, id: dof.id, value: 0 });
              }}
            />
          ) : null}
        </div>
        <div data-testid={`motion-dof-${dof.id}`} className='flex min-w-0 flex-1 flex-col gap-0.5'>
          <ParametersNumberField
            value={displayValue}
            formattedValue={formatNumber(displayValue)}
            unit={display.symbol}
            details={details}
            rangeMin={min}
            rangeMax={max}
            // An unlimited joint's range is a scrub window, so Home and End have no limit to reach.
            hasMinimum={limits !== undefined && Number.isFinite(limits.lower)}
            hasMaximum={limits !== undefined && Number.isFinite(limits.upper)}
            step={display.step}
            aria-label={name}
            diagnostic={isAtLimit ? 'At limit' : undefined}
            // An unlimited driver's window has no bounds: no fill.
            className={limits ? undefined : '[&_[data-slot=slider-input-fill]]:hidden'}
            onSliderChange={(next) => {
              scrubStart.current ??= displayValue;
              commit(next);
            }}
            onSliderRelease={(next) => {
              scrubStart.current = undefined;
              commit(next);
            }}
            onSliderCancel={() => {
              if (scrubStart.current !== undefined) {
                commit(scrubStart.current);
                scrubStart.current = undefined;
              }
            }}
            onValueChange={commit}
            onTextChange={noop}
            onFocusChange={noop}
          />
        </div>
      </div>
    </div>
  );
});

/** A follower on one line: its live glyph, its name with the relation badge beside it, its value at the right. */
const FollowerRow = memo(function FollowerRow({
  dof,
  groupDriverId,
  componentIds,
}: {
  readonly dof: DegreeOfFreedom;
  readonly groupDriverId: string;
  readonly componentIds: readonly string[];
}): React.JSX.Element {
  const { kinematicsRef, unitId, isShown, mechanism, dofs, term, partNames } = useUnitContext();
  const driver = dofs.find((candidate) => candidate.id === dof.coupling?.driver);
  const value = useSelector(
    kinematicsRef,
    unitSelector(unitId, (unit) => unit.pose?.coordinates[dof.id] ?? 0),
    (previous, next) => !isShown || previous === next,
  );
  const driverValue = useSelector(
    kinematicsRef,
    unitSelector(unitId, (unit) =>
      dof.coupling === undefined ? 0 : (unit.pose?.coordinates[dof.coupling.driver] ?? 0),
    ),
    (previous, next) => !isShown || previous === next,
  );
  const isAtLimit = useSelector(
    kinematicsRef,
    unitSelector(unitId, (unit) => unit.atLimit.includes(dof.id)),
  );
  const pointerHandlers = usePointerHandlers(componentIds);
  const isCardRow = useContext(CardRowContext);
  return (
    <div
      {...(isCardRow ? drawerRowAttributes : {})}
      data-slot='motion-follower'
      data-testid={`motion-dof-${dof.id}`}
      className={cn(
        'flex items-center gap-2',
        isCardRow
          ? cardRowClass
          : 'mx-1 my-0.5 min-h-7 rounded-md px-1.5 transition-colors duration-150 focus-within:bg-accent/50 hover:bg-accent/50 motion-reduce:transition-none',
      )}
      {...pointerHandlers}
    >
      <span className='flex w-6 shrink-0 justify-center'>
        <LiveGlyph dof={dof} value={value} />
      </span>
      <span className='flex min-w-0 flex-1 items-center gap-2'>
        <span className='min-w-12 truncate text-sm text-foreground'>
          <HighlightText text={dofLabel(dof, mechanism)} searchTerm={term} />
        </span>
        {driver === undefined ? null : (
          <RelationBadge
            dof={dof}
            driver={driver}
            dofs={dofs}
            mechanism={mechanism}
            value={value}
            driverValue={driverValue}
            parts={partNames(componentIds)}
            isGroupDriver={driver.id === groupDriverId}
          />
        )}
      </span>
      <span className='flex min-w-14 shrink-0 items-center justify-end gap-1 text-sm text-muted-foreground tabular-nums'>
        {isAtLimit ? (
          <InfoTooltip
            label='Outside its limits'
            icon={<CircleAlert aria-hidden className='size-3.5 text-warning' />}
            className='size-auto'
          >
            Outside its limits
          </InfoTooltip>
        ) : null}
        <span>
          {formatNumber(value * getDisplayFactors(mechanism)[dof.kind])}
          <span className='ml-0.5 font-mono text-xs text-muted-foreground/60'>{displayByKind[dof.kind].symbol}</span>
        </span>
      </span>
    </div>
  );
});

/** A closed driver group still shows where its driver is. */
function CollapsedValue({ dof }: { readonly dof: DegreeOfFreedom }): React.JSX.Element {
  const { kinematicsRef, unitId, isShown, mechanism } = useUnitContext();
  const value = useSelector(
    kinematicsRef,
    unitSelector(unitId, (unit) => unit.pose?.coordinates[dof.id] ?? 0),
    (previous, next) => !isShown || previous === next,
  );
  return (
    <span className='shrink-0 text-xs text-muted-foreground tabular-nums'>
      {withSymbol(value * getDisplayFactors(mechanism)[dof.kind], dof.kind)}
    </span>
  );
}

const searchTexts = (dof: DegreeOfFreedom, context: UnitContextValue): string[] => [
  dofLabel(dof, context.mechanism),
  dof.jointId,
  ...context.partNames(context.structure.componentsByJoint.get(dof.jointId) ?? []),
];

/** A driver that moves followers: a Parameters group card holding its control and a nested Followers group. */
function DriverGroup({
  driver,
  followers,
  disclosure,
  onDisclosureChange,
  revealed,
}: {
  readonly driver: DegreeOfFreedom;
  readonly followers: readonly DegreeOfFreedom[];
  readonly disclosure: MotionDisclosure;
  readonly onDisclosureChange: (update: (disclosure: MotionDisclosure) => MotionDisclosure) => void;
  readonly revealed: Readonly<{ dofId: string; requestId: number }> | undefined;
}): React.JSX.Element | undefined {
  const context = useUnitContext();
  const { mechanism, structure, term } = context;
  const title = dofLabel(driver, mechanism);
  const driverComponents = structure.componentsByDriver.get(driver.id) ?? [];
  const followerComponents = useMemo(
    () => [...new Set(followers.flatMap((dof) => structure.componentsByJoint.get(dof.jointId) ?? []))],
    [followers, structure],
  );
  const headerHandlers = usePointerHandlers(driverComponents);
  const followersHeaderHandlers = usePointerHandlers(followerComponents);
  const isDriverMatch = matchesTerm(term, searchTexts(driver, context));
  const matching =
    term === '' || isDriverMatch ? followers : followers.filter((dof) => matchesTerm(term, searchTexts(dof, context)));
  if (term !== '' && !isDriverMatch && matching.length === 0) {
    return undefined;
  }
  // A search opens what it reaches into; at rest the person's own choice holds.
  const isSearching = term !== '';
  const isOpen = isSearching || !disclosure.closedGroups.has(driver.id);
  const isFollowersOpen = disclosure.openFollowers.has(driver.id) || (isSearching && !isDriverMatch);
  const isCountFiltered = isSearching && matching.length !== followers.length;
  const isPaged = !isSearching && !disclosure.expandedLists.has(driver.id) && matching.length > followerPageSize;
  const shown = isPaged ? matching.slice(0, followerPageSize) : matching;

  return (
    // The header lights while its control row is pointed at, as the viewer shows the same parts. The row sits in the
    // card's content, after the header, so the header tests its own later sibling (I7).
    <div data-slot='motion-driver-group'>
      <ParameterGroupCard
        title={title}
        searchTerm={term}
        isOpen={isOpen}
        trailing={isOpen ? null : <CollapsedValue dof={driver} />}
        headerProps={headerHandlers}
        headerClassName='[&:has(~*_[data-driver-control]:hover)]:bg-sidebar-accent [&:has(~*_[data-driver-control]:focus-within)]:bg-sidebar-accent'
        onOpenChange={(next) => {
          onDisclosureChange((current) => ({
            ...current,
            closedGroups: toggled(current.closedGroups, driver.id, !next),
          }));
        }}
      >
        <JointRow dof={driver} label={quantityLabel(driver)} componentIds={driverComponents} />
        {/* A flat list under a hairline, not a nested card: the followers belong to the driver above them. */}
        <Collapsible
          open={isFollowersOpen}
          className='group/followers mt-1 border-t border-border/70 pt-0.5'
          onOpenChange={(next) => {
            onDisclosureChange((current) => ({
              ...current,
              openFollowers: toggled(current.openFollowers, driver.id, next),
            }));
          }}
        >
          <div
            className='mx-1 rounded-md transition-colors duration-150 focus-within:bg-sidebar-accent hover:bg-sidebar-accent motion-reduce:transition-none'
            {...followersHeaderHandlers}
          >
            <CollapsibleTrigger
              aria-label={`Followers of ${title}`}
              className='flex min-h-7 w-full items-center gap-2 rounded-md px-1.5 text-left text-xs text-muted-foreground outline-none focus-visible:focus-outline'
            >
              <span className='flex-1 font-medium'>Followers</span>
              <span className={cn('tabular-nums', isCountFiltered && 'italic')}>
                {isCountFiltered ? `${matching.length} of ${followers.length}` : followers.length}
              </span>
              <ChevronDown
                aria-hidden
                className='size-3.5 shrink-0 transition-transform duration-150 ease-out group-data-[state=open]/followers:rotate-180 motion-reduce:transition-none'
              />
            </CollapsibleTrigger>
          </div>
          <CollapsibleContent className={disclosureMotion}>
            <div className='pb-0.5'>
              <FollowerList followers={shown} driverId={driver.id} revealed={revealed} />
              {isPaged ? (
                <Button
                  variant='ghost'
                  size='xs'
                  glyph='xs'
                  className='mx-1 mt-0.5 text-muted-foreground'
                  onClick={() => {
                    onDisclosureChange((current) => ({
                      ...current,
                      expandedLists: toggled(current.expandedLists, driver.id, true),
                    }));
                  }}
                >
                  <ChevronDown aria-hidden />
                  Show {matching.length - followerPageSize} more
                </Button>
              ) : null}
            </div>
          </CollapsibleContent>
        </Collapsible>
      </ParameterGroupCard>
    </div>
  );
}

const dofKey = (dof: DegreeOfFreedom): string => dof.id;

function FollowerList({
  followers,
  driverId,
  revealed,
}: {
  readonly followers: readonly DegreeOfFreedom[];
  readonly driverId: string;
  readonly revealed: Readonly<{ dofId: string; requestId: number }> | undefined;
}): React.JSX.Element {
  const { mechanism, dofs, structure } = useUnitContext();
  const renderItem = useCallback(
    (_index: number, dof: DegreeOfFreedom) => (
      <FollowerRow
        dof={dof}
        groupDriverId={driverId}
        componentIds={structure.componentsByJoint.get(dof.jointId) ?? []}
      />
    ),
    [driverId, structure],
  );
  const reveal = useMemo(
    () => (revealed ? { key: revealed.dofId, requestId: revealed.requestId } : undefined),
    [revealed],
  );
  return (
    <PaneVirtualList
      data={followers}
      getItemKey={dofKey}
      itemContent={renderItem}
      ariaLabel={`Followers of ${dofLabel(dofs.find((dof) => dof.id === driverId)!, mechanism)}`}
      reveal={reveal}
      focusSelector='[data-slot=motion-relation]'
      scrollParentSelector='[data-slot=motion-unit-scroller]'
    />
  );
}

/** Live regions stay mounted and empty until they speak: a region created with its message may go unread. */
function MotionLiveRegions({
  kinematicsRef,
  unitId,
  isUpdating,
  isBuilding,
  mechanismIssue,
}: {
  readonly kinematicsRef: KinematicsRef;
  readonly unitId: string;
  readonly isUpdating: boolean;
  readonly isBuilding: boolean;
  readonly mechanismIssue: MotionUnitStatus['mechanismIssue'];
}): React.JSX.Element {
  const mechanism = useSelector(
    kinematicsRef,
    unitSelector(unitId, (unit) => unit.mechanism),
  );
  const status = useSelector(
    kinematicsRef,
    unitSelector(unitId, (unit) => unit.playback.status),
  );
  const animationId = useSelector(
    kinematicsRef,
    unitSelector(unitId, (unit) => unit.playback.animationId),
  );
  // Only a paused time is announced, so playback does not re-render the region every frame.
  const pausedAt = useSelector(
    kinematicsRef,
    unitSelector(unitId, (unit) => (unit.playback.status === 'paused' ? unit.playback.time : undefined)),
  );
  const issue = useSelector(
    kinematicsRef,
    unitSelector(unitId, (unit) => unit.issues[0]?.message),
  );
  const dragNotice = useSelector(
    kinematicsRef,
    unitSelector(unitId, (unit) => getKinematicsDragNotice(unit.drag)),
  );
  const animationLabel = mechanism?.animations?.find(({ id }) => id === animationId)?.name ?? animationId;
  const statusText = isUpdating
    ? 'Model updating. Joints still show the previous render.'
    : status === 'playing'
      ? `Playing ${animationLabel ?? 'driver sweep'}`
      : status === 'paused'
        ? `Paused at ${(pausedAt ?? 0).toFixed(1)} s`
        : 'Ready';

  return (
    <>
      <div role='status' aria-label='Motion status' aria-busy={isBuilding || undefined} data-testid='motion-status'>
        {isBuilding ? (
          <PanelEmptyState
            icon={Loader}
            title='Building the model'
            description='Its joints appear here when the build finishes.'
            className='min-h-40'
          />
        ) : null}
        {/* The transport and the timeline already show playback; the words are for assistive technology. */}
        {mechanism === undefined ? null : <p className='sr-only'>{statusText}</p>}
      </div>
      <div role='alert' aria-label='Motion error'>
        {mechanism === undefined && mechanismIssue !== undefined ? (
          <PanelEmptyState
            icon={OctagonAlert}
            iconClassName='text-feature'
            title='The mechanism could not be loaded'
            description={mechanismIssue.message}
            className='min-h-40'
          />
        ) : null}
        {issue === undefined ? null : (
          <p className='flex items-start gap-1.5 px-2.5 pt-1 text-xs text-muted-foreground'>
            <CircleAlert aria-hidden className='mt-0.5 size-3.5 shrink-0 text-warning' />
            <span>Pose not applied: {issue} The last valid pose is kept.</span>
          </p>
        )}
      </div>
      <div role='status' aria-label='Drag notice'>
        {dragNotice === undefined ? null : (
          <p className='flex items-start gap-1.5 px-2.5 pt-1 text-xs text-muted-foreground'>
            <CircleAlert aria-hidden className='mt-0.5 size-3.5 shrink-0 text-warning' />
            <span>Drag blocked: {blockedReasonCopy[dragNotice]}. The part follows as far as the mechanism allows.</span>
          </p>
        )}
      </div>
    </>
  );
}

/** The drivers: a plain row for a driver that moves nothing else, a group card for one with followers. */
function MotionJointList({
  entryPath,
  disclosure,
  onDisclosureChange,
  revealed,
}: {
  readonly entryPath: string;
  readonly disclosure: MotionDisclosure;
  readonly onDisclosureChange: UpdateDisclosure;
  readonly revealed: Readonly<{ dofId: string; requestId: number }> | undefined;
}): React.JSX.Element {
  const context = useUnitContext();
  const { dofs, mechanism, structure, term } = context;
  const updateDisclosure = useCallback(
    (update: (current: MotionDisclosure) => MotionDisclosure) => {
      onDisclosureChange(entryPath, update);
    },
    [entryPath, onDisclosureChange],
  );
  const drivers = useMemo(
    () =>
      structure.drivers.filter(
        (driver) =>
          matchesTerm(term, searchTexts(driver, context)) ||
          (structure.followersByDriver.get(driver.id) ?? []).some((dof) =>
            matchesTerm(term, searchTexts(dof, context)),
          ),
      ),
    [context, structure, term],
  );
  const renderDriver = useCallback(
    (_index: number, driver: DegreeOfFreedom) => {
      const followers = structure.followersByDriver.get(driver.id) ?? [];
      return followers.length > 0 ? (
        <DriverGroup
          driver={driver}
          followers={followers}
          disclosure={disclosure}
          revealed={revealed}
          onDisclosureChange={updateDisclosure}
        />
      ) : (
        <JointRow
          dof={driver}
          label={dofLabel(driver, mechanism)}
          componentIds={structure.componentsByJoint.get(driver.jointId) ?? []}
        />
      );
    },
    [disclosure, mechanism, revealed, structure, updateDisclosure],
  );
  const reveal = useMemo(() => {
    const dof = dofs.find((candidate) => candidate.id === revealed?.dofId);
    return dof && revealed
      ? { key: getMotionRootDriver(dof, dofs), requestId: revealed.requestId, shouldFocus: dof.role !== 'follower' }
      : undefined;
  }, [dofs, revealed]);
  if (dofs.length === 0) {
    return (
      <p className='px-2.5 py-2 text-sm text-muted-foreground'>
        No movable joints. Every joint in this mechanism is fixed.
      </p>
    );
  }
  if (drivers.length === 0) {
    return <p className='px-2.5 py-2 text-sm text-muted-foreground'>No matching joints or parts</p>;
  }
  return (
    <section aria-label='Drivers' className='px-1.5 pt-2'>
      <PaneVirtualList
        data={drivers}
        getItemKey={dofKey}
        itemContent={renderDriver}
        itemSpacing='groups'
        ariaLabel='Joints and drivers'
        reveal={reveal}
        focusSelector='[role=spinbutton]'
        scrollParentSelector='[data-slot=motion-unit-scroller]'
      />
    </section>
  );
}

/** A joint's live glyph, subscribed to its own value for the Structure tree. */
function LiveJointGlyph({ dof }: { readonly dof: DegreeOfFreedom }): React.JSX.Element {
  const { kinematicsRef, unitId, isShown } = useUnitContext();
  const value = useSelector(
    kinematicsRef,
    unitSelector(unitId, (unit) => unit.pose?.coordinates[dof.id] ?? 0),
    (previous, next) => !isShown || previous === next,
  );
  return <LiveGlyph dof={dof} value={value} />;
}

/** A joint's live value in the Structure tree. */
function LiveJointValue({ dof }: { readonly dof: DegreeOfFreedom }): React.JSX.Element {
  const { kinematicsRef, unitId, isShown, mechanism } = useUnitContext();
  const value = useSelector(
    kinematicsRef,
    unitSelector(unitId, (unit) => unit.pose?.coordinates[dof.id] ?? 0),
    (previous, next) => !isShown || previous === next,
  );
  return (
    <span className='shrink-0 text-muted-foreground tabular-nums'>
      {withSymbol(value * getDisplayFactors(mechanism)[dof.kind], dof.kind)}
    </span>
  );
}

/** One link of the tree, under the joint that moves it, with what it carries indented on a rail. */
function StructureNode({ link, jointId }: { readonly link: string; readonly jointId: string | undefined }) {
  const { mechanism, dofs, structure } = useUnitContext();
  const jointDofs = useMemo(() => dofs.filter((dof) => dof.jointId === jointId), [dofs, jointId]);
  const componentIds =
    jointId === undefined
      ? (mechanism.links[link]?.components ?? [])
      : (structure.componentsByJoint.get(jointId) ?? []);
  const pointerHandlers = usePointerHandlers(componentIds);
  const children = Object.entries(mechanism.joints).filter(([, joint]) => joint.parent === link);
  const parts = mechanism.links[link]?.components.length ?? 0;
  const [firstDof] = jointDofs;
  return (
    <div>
      <div
        className='flex min-h-6 items-center gap-1.5 rounded-md px-1 text-xs transition-colors duration-150 hover:bg-accent/50 motion-reduce:transition-none'
        {...pointerHandlers}
      >
        <span className='flex w-6 shrink-0 justify-center text-muted-foreground'>
          {jointId === undefined ? (
            <Anchor aria-hidden className='size-3.5' />
          ) : firstDof === undefined ? (
            <Lock aria-hidden className='size-3.5' />
          ) : (
            <LiveJointGlyph dof={firstDof} />
          )}
        </span>
        <span className='min-w-0 flex-1 truncate'>
          {humanize(link)}
          <span className='ml-1.5 text-muted-foreground/70'>{plural(parts, 'part')}</span>
        </span>
        {jointDofs.length === 0 ? (
          <span className='shrink-0 text-muted-foreground'>{jointId === undefined ? 'Ground' : 'Fixed'}</span>
        ) : (
          jointDofs.map((dof) => <LiveJointValue key={dof.id} dof={dof} />)
        )}
      </div>
      {children.length > 0 ? (
        <div className='ml-2.5 border-l border-border/60 pl-2'>
          {children.map(([id, joint]) => (
            <StructureNode key={id} link={joint.child} jointId={id} />
          ))}
        </div>
      ) : null}
    </div>
  );
}

/**
 * The mechanism as a tree after the joints: links under the joints that move them, with live values, fixed joints
 * and the ground. The followers list groups by what sets a joint; this orders by what carries it.
 */
function StructureDisclosure(): React.JSX.Element {
  const { mechanism } = useUnitContext();
  // ponytail: open for the session; persist it with the other disclosure state if people ask.
  const [isOpen, setIsOpen] = useState(false);
  return (
    <Collapsible
      open={isOpen}
      className='group/structure mx-1.5 mt-2 border-t border-border/70 pt-1'
      onOpenChange={setIsOpen}
    >
      <CollapsibleTrigger className='flex min-h-8 w-full items-center gap-2 rounded-md px-2 text-left text-sm transition-colors duration-150 outline-none hover:bg-sidebar-accent focus-visible:focus-outline motion-reduce:transition-none'>
        <ListTree aria-hidden className='size-3.5 shrink-0 text-muted-foreground' />
        <span className='flex-1 font-medium text-muted-foreground'>Structure</span>
        <span className='text-xs text-muted-foreground tabular-nums'>
          {plural(Object.keys(mechanism.links).length, 'link')} ·{' '}
          {plural(Object.keys(mechanism.joints).length, 'joint')}
        </span>
        <ChevronDown
          aria-hidden
          className='size-4 shrink-0 text-muted-foreground transition-transform duration-150 ease-out group-data-[state=open]/structure:rotate-180 motion-reduce:transition-none'
        />
      </CollapsibleTrigger>
      <CollapsibleContent className={disclosureMotion}>
        <div className='px-1 pt-1 pb-2'>
          <StructureNode link={mechanism.root} jointId={undefined} />
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}

/**
 * A row of a phone Motion card that pushes a page (Mobile UI Policy, Rule 5): the shared drawer row, as a Settings or
 * Export row is drawn, with its icon, its name, a trailing status and a chevron; it lights while pressed. Back steps out
 * and focus returns to the row.
 *
 * @param props - The row's icon, title and status, and the page's content.
 * @returns The row and, while open, its page.
 */
function MotionPushRow({
  icon,
  title,
  trailing,
  reveal,
  children,
}: {
  readonly icon: React.ReactNode;
  readonly title: string;
  readonly trailing: React.ReactNode;
  /**
   * A "Show motion" request for a row of the page: each new request opens the page with that row (by its test id)
   * scrolled into view and its relation focused (the `subscribeReveal` contract).
   */
  readonly reveal?: Readonly<{ requestId: number; testId: string }>;
  readonly children: React.ReactNode;
}): React.JSX.Element {
  const [isOpen, setIsOpen] = useState(false);
  /* The row a request opened the page for; a tap on the row opens it at its top. */
  const [revealTestId, setRevealTestId] = useState<string>();
  const [seenRequestId, setSeenRequestId] = useState<number>();
  if (reveal !== undefined && reveal.requestId !== seenRequestId) {
    setSeenRequestId(reveal.requestId);
    setRevealTestId(reveal.testId);
    setIsOpen(true);
  }
  const triggerReference = useRef<HTMLButtonElement>(null);
  /* A workbench pane sets the pane tier (Rule 13): the row keeps the drawer row's shape at the pane's text size. */
  const isPane = useDensity() === 'pane';
  return (
    <>
      <ButtonBase
        ref={triggerReference}
        {...drawerRowAttributes}
        aria-haspopup='dialog'
        aria-expanded={isOpen}
        className={cn(
          'relative flex cursor-action items-center',
          drawerRowClass,
          isPane && 'text-(length:--text-pane) leading-(--text-pane--line-height)',
        )}
        onClick={() => {
          setRevealTestId(undefined);
          setIsOpen(true);
        }}
      >
        {icon}
        <span className='min-w-0 flex-1 truncate text-foreground'>{title}</span>
        <span className='shrink-0 text-muted-foreground tabular-nums'>{trailing}</span>
        <ChevronRight aria-hidden className='-mr-1 shrink-0 text-muted-foreground' />
      </ButtonBase>
      {isOpen ? (
        <DrawerPushPage
          data-slot='motion-push-page'
          title={title}
          initialFocus={
            revealTestId === undefined
              ? undefined
              : (page) => {
                  const row = [...page.querySelectorAll<HTMLElement>('[data-testid]')].find(
                    (candidate) => candidate.dataset['testid'] === revealTestId,
                  );
                  row?.scrollIntoView({ block: 'nearest' });
                  return row?.querySelector<HTMLElement>('[data-slot=motion-relation]') ?? undefined;
                }
          }
          returnFocus={() => triggerReference.current ?? undefined}
          onBack={() => {
            setIsOpen(false);
          }}
        >
          <div className={parameterPushPageBodyClass}>{children}</div>
        </DrawerPushPage>
      ) : null}
    </>
  );
}

/**
 * The joints as a phone page (Mobile UI Policy, Rule 5; the drawer-page layout every schema form takes), built from the
 * shared drawer cards and rows: drivers that move nothing else are rows of one card; a driver that moves followers is a
 * labelled card with its control open and a Followers row that pushes them as a page; the structure tree is a row that
 * pushes its page. Nothing on the page is a disclosure to open.
 */
function MotionJointPage({
  revealed,
}: {
  /** The latest "Show motion" request this unit answered, with the joint it found. */
  readonly revealed: Readonly<{ dofId: string; requestId: number }> | undefined;
}): React.JSX.Element {
  const context = useUnitContext();
  const { dofs, mechanism, structure, term } = context;
  const matching = structure.drivers.filter(
    (driver) =>
      matchesTerm(term, searchTexts(driver, context)) ||
      (structure.followersByDriver.get(driver.id) ?? []).some((dof) => matchesTerm(term, searchTexts(dof, context))),
  );
  /* A revealed follower opens its driver's Followers page, scrolled to it and focused. */
  const revealedDof = dofs.find((dof) => dof.id === revealed?.dofId);
  const revealedFollower =
    revealed !== undefined && revealedDof?.role === 'follower'
      ? { driverId: getMotionRootDriver(revealedDof, dofs), dofId: revealedDof.id, requestId: revealed.requestId }
      : undefined;
  /* Consecutive drivers without followers share one card; a driver with followers is a labelled card of its own. */
  const runs: Array<{ key: string; drivers: DegreeOfFreedom[]; followers: readonly DegreeOfFreedom[] }> = [];
  for (const driver of matching) {
    const followers = structure.followersByDriver.get(driver.id) ?? [];
    const last = runs.at(-1);
    if (followers.length === 0 && last !== undefined && last.followers.length === 0) {
      last.drivers.push(driver);
    } else {
      runs.push({ key: driver.id, drivers: [driver], followers });
    }
  }
  const linkCount = Object.keys(mechanism.links).length;
  const jointCount = Object.keys(mechanism.joints).length;
  /* With no joint to list, the page says why; the structure row stays under it, as fixed links still have a tree. */
  const emptyMessage =
    dofs.length === 0
      ? 'No movable joints. Every joint in this mechanism is fixed.'
      : matching.length === 0
        ? 'No matching joints or parts'
        : undefined;
  return (
    <CardRowContext value>
      <div data-slot='motion-page' className='flex flex-col gap-4 pt-2 pb-4'>
        {emptyMessage === undefined ? null : <p className='px-8 py-2 text-sm text-muted-foreground'>{emptyMessage}</p>}
        {runs.map(({ key, drivers, followers }) => {
          if (followers.length === 0) {
            return (
              <DrawerGroup key={key}>
                {drivers.map((driver) => (
                  <JointRow
                    key={driver.id}
                    dof={driver}
                    label={dofLabel(driver, mechanism)}
                    componentIds={structure.componentsByJoint.get(driver.jointId) ?? []}
                  />
                ))}
              </DrawerGroup>
            );
          }
          const [driver] = drivers as [DegreeOfFreedom];
          const title = dofLabel(driver, mechanism);
          const isDriverMatch = matchesTerm(term, searchTexts(driver, context));
          const shown =
            term === '' || isDriverMatch
              ? followers
              : followers.filter((dof) => matchesTerm(term, searchTexts(dof, context)));
          return (
            <section key={key} data-slot='motion-driver-section' aria-label={title} className='flex min-w-0 flex-col'>
              <DrawerGroupLabel className='mt-0'>
                <HighlightText text={title} searchTerm={term} />
              </DrawerGroupLabel>
              <DrawerGroup className={motionCardClass}>
                <JointRow
                  dof={driver}
                  label={quantityLabel(driver)}
                  componentIds={
                    structure.componentsByDriver.get(driver.id) ?? structure.componentsByJoint.get(driver.jointId) ?? []
                  }
                />
                <MotionPushRow
                  icon={<GitFork aria-hidden />}
                  title='Followers'
                  reveal={
                    revealedFollower?.driverId === driver.id
                      ? { requestId: revealedFollower.requestId, testId: `motion-dof-${revealedFollower.dofId}` }
                      : undefined
                  }
                  trailing={
                    shown.length === followers.length ? followers.length : `${shown.length} of ${followers.length}`
                  }
                >
                  <DrawerGroup>
                    {shown.map((dof) => (
                      <FollowerRow
                        key={dof.id}
                        dof={dof}
                        groupDriverId={driver.id}
                        componentIds={structure.componentsByJoint.get(dof.jointId) ?? []}
                      />
                    ))}
                  </DrawerGroup>
                </MotionPushRow>
              </DrawerGroup>
            </section>
          );
        })}
        {/* Engineering detail, after the joints: one row that pushes the tree. */}
        <DrawerGroup className={motionCardClass}>
          <MotionPushRow
            icon={<ListTree aria-hidden />}
            title='Structure'
            trailing={`${plural(linkCount, 'link')} · ${plural(jointCount, 'joint')}`}
          >
            <CardRowContext value={false}>
              <DrawerGroup className='px-3 py-2'>
                <StructureNode link={mechanism.root} jointId={undefined} />
              </DrawerGroup>
            </CardRowContext>
          </MotionPushRow>
        </DrawerGroup>
      </div>
    </CardRowContext>
  );
}

function LiveMotionUnit({
  entryPath,
  graphicsRef,
  useUnitStatus,
  filterTerm,
  isShown,
  disclosure,
  onDisclosureChange,
  reveal,
}: {
  readonly entryPath: string;
  readonly graphicsRef: GraphicsRef;
  /** The host's build status for the entry. */
  readonly useUnitStatus: UseUnitStatus;
  readonly filterTerm: string;
  /** Whether the pane is on screen; the viewer poses parts under the pointer only then. */
  readonly isShown: boolean;
  readonly disclosure: MotionDisclosure;
  readonly onDisclosureChange: UpdateDisclosure;
  readonly reveal: MotionReveal | undefined;
}): React.JSX.Element {
  const kinematicsRef = useSelector(graphicsRef, (state) => state.context.kinematicsRef);
  const modelInteractionRef = useSelector(graphicsRef, (state) => state.context.modelInteractionRef);
  const fieldClockRef = useSelector(graphicsRef, (state) => state.context.fieldClockRef);
  const hasFieldClock = useSelector(fieldClockRef, (state) => state.context.declared !== undefined);
  const unitId = deriveModelInteractionUnitId({ sourceFile: entryPath });
  // Structure only: each row, the toolbar and the regions subscribe to the values they show.
  const mechanism = useSelector(
    kinematicsRef,
    unitSelector(unitId, (unit) => unit.mechanism),
  );
  const dofs = useSelector(
    kinematicsRef,
    unitSelector(unitId, (unit) => unit.degreesOfFreedom),
  );
  const manifest = useSelector(
    modelInteractionRef,
    (state) => getModelInteractionUnitState(state.context, unitId).manifest,
  );
  const { isUpdating, mechanismIssue } = useUnitStatus(entryPath);
  const [revealed, setRevealed] = useState<Readonly<{ dofId: string; requestId: number }>>();
  const handledRevealRef = useRef<number | undefined>(undefined);

  // Viewer drags are armed while this section shows the unit (the viewer reads `dragEnabled`).
  useEffect(() => {
    if (!isShown) {
      return;
    }
    kinematicsRef.send({ type: 'setDragEnabled', unitId, enabled: true });
    return () => {
      // A closed viewer has already stopped its actor, and any drag with it.
      if (kinematicsRef.getSnapshot().status === 'active') {
        kinematicsRef.send({ type: 'setDragEnabled', unitId, enabled: false });
      }
    };
  }, [isShown, kinematicsRef, unitId]);

  const pointAt = useCallback(
    (componentIds: readonly string[]) => {
      if (kinematicsRef.getSnapshot().status === 'active') {
        kinematicsRef.send({ type: 'setHoveredComponents', unitId, componentIds });
      }
    },
    [kinematicsRef, unitId],
  );
  // A row that unmounts under the pointer (the pane closes, a search hides it) leaves no highlight behind.
  useEffect(
    () => () => {
      pointAt([]);
    },
    [pointAt],
  );

  // "Show motion" on a part: open its driver's group, and for a follower its Followers group and whole list.
  useEffect(() => {
    if (
      reveal === undefined ||
      reveal.entryPath !== entryPath ||
      mechanism === undefined ||
      handledRevealRef.current === reveal.requestId
    ) {
      return;
    }
    handledRevealRef.current = reveal.requestId;
    const jointId = findMotionJointByComponent(mechanism, reveal.componentId);
    const dof = dofs.find((candidate) => candidate.jointId === jointId);
    if (dof === undefined) {
      return;
    }
    const root = getMotionRootDriver(dof, dofs);
    const isFollower = dof.role === 'follower';
    onDisclosureChange(entryPath, (current) => ({
      closedGroups: toggled(current.closedGroups, root, false),
      openFollowers: isFollower ? toggled(current.openFollowers, root, true) : current.openFollowers,
      expandedLists: isFollower ? toggled(current.expandedLists, root, true) : current.expandedLists,
    }));
    // oxlint-disable-next-line react/set-state-in-effect -- A reveal is an external request answered once, by id.
    setRevealed({ dofId: dof.id, requestId: reveal.requestId });
  }, [dofs, entryPath, mechanism, onDisclosureChange, reveal]);

  const partNames = useCallback(
    (componentIds: readonly string[]) => componentIds.map((id) => manifest?.nodesById[id]?.name ?? id),
    [manifest],
  );
  const term = filterTerm.trim().toLowerCase();
  const context = useMemo<UnitContextValue | undefined>(
    () =>
      mechanism === undefined
        ? undefined
        : {
            kinematicsRef,
            unitId,
            isShown,
            mechanism,
            dofs,
            structure: getMotionStructure(mechanism, dofs),
            term,
            partNames,
            pointAt,
          },
    [dofs, isShown, kinematicsRef, mechanism, partNames, pointAt, term, unitId],
  );
  const isBuilding = mechanism === undefined && mechanismIssue === undefined && isUpdating;
  const isPhonePage = useCanPushParameterPages();

  return (
    <div
      className={cn(
        'flex h-full flex-col',
        paneviewAttachedBodyClassName,
        /* A phone page stands on the drawer's darker ground, its cards lighter on it, as every drawer page does. */
        isPhonePage && 'rounded-none border-0 bg-transparent',
      )}
    >
      {mechanism === undefined && hasFieldClock ? (
        <FieldClockPlayer clockRef={fieldClockRef} isShown={isShown} isCard={isPhonePage} />
      ) : null}
      {mechanism === undefined ? null : (
        <MotionPlayer
          isCard={isPhonePage}
          kinematicsRef={kinematicsRef}
          unitId={unitId}
          mechanism={mechanism}
          dofs={dofs}
          isShown={isShown}
        />
      )}
      <div
        data-slot='motion-unit-scroller'
        role='group'
        aria-label='Joints'
        // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- a scrollable column must be keyboard reachable (WCAG 2.1.1), even when it holds no control, as the empty state on a half-height phone sheet
        tabIndex={0}
        className='flex min-h-0 w-full flex-1 flex-col scroll-shadows-y overflow-y-auto pb-2 outline-none [--scroll-fade-end:transparent] [--scroll-fade-size:28px] focus-visible:focus-outline'
      >
        <MotionLiveRegions
          kinematicsRef={kinematicsRef}
          unitId={unitId}
          isUpdating={isUpdating}
          isBuilding={isBuilding}
          mechanismIssue={mechanismIssue}
        />
        {context === undefined ? (
          isBuilding || mechanismIssue !== undefined ? null : hasFieldClock ? (
            <FieldClockBody clockRef={fieldClockRef} />
          ) : (
            <PanelEmptyState
              icon={Rotate3d}
              title='This model declares no mechanism'
              description={
                <>
                  Export a mechanism from the entry file, for example <code>export function mechanism</code>, to move
                  its parts here, or give a WGSL field a clock with a <code>{fieldClockDirective}</code> line.
                </>
              }
              className='min-h-40'
            />
          )
        ) : (
          <UnitContext value={context}>
            {isPhonePage ? (
              <MotionJointPage revealed={revealed} />
            ) : (
              <>
                <MotionJointList
                  entryPath={entryPath}
                  disclosure={disclosure}
                  revealed={revealed}
                  onDisclosureChange={onDisclosureChange}
                />
                {/* Engineering detail, after the joints rather than above them. */}
                <StructureDisclosure />
              </>
            )}
          </UnitContext>
        )}
      </div>
    </div>
  );
}

type MotionPanelParams = {
  entryPath: string;
  graphicsRef?: GraphicsRef;
  useUnitStatus: UseUnitStatus;
  filterTerm: string;
  isShown: boolean;
  disclosure: MotionDisclosure;
  onDisclosureChange: UpdateDisclosure;
  reveal: MotionReveal | undefined;
};

function MotionPanel({ params }: { readonly params: MotionPanelParams }): React.JSX.Element {
  if (params.graphicsRef === undefined) {
    return (
      <div className={cn('h-full', paneviewAttachedBodyClassName)}>
        <PanelEmptyState icon={Rotate3d} title='Open renderer to pose this model' />
      </div>
    );
  }
  return (
    <LiveMotionUnit
      entryPath={params.entryPath}
      graphicsRef={params.graphicsRef}
      useUnitStatus={params.useUnitStatus}
      filterTerm={params.filterTerm}
      isShown={params.isShown}
      disclosure={params.disclosure}
      reveal={params.reveal}
      onDisclosureChange={params.onDisclosureChange}
    />
  );
}

/** The file's pose mark and Expand all / Collapse all, as the Parameters header carries its parameters' mark. */
function MotionHeaderControls({
  graphicsRef,
  entryPath,
  disclosure,
  onDisclosureChange,
}: {
  readonly graphicsRef: GraphicsRef;
  readonly entryPath: string;
  readonly disclosure: MotionDisclosure;
  readonly onDisclosureChange: UpdateDisclosure;
}): React.JSX.Element {
  const kinematicsRef = useSelector(graphicsRef, (state) => state.context.kinematicsRef);
  const fieldClockRef = useSelector(graphicsRef, (state) => state.context.fieldClockRef);
  // A clock that is playing or paused counts as moved from rest, as a posed joint does.
  const isClockMoved = useSelector(fieldClockRef, (state) => selectFieldClockStatus(state) !== 'stopped');
  const unitId = deriveModelInteractionUnitId({ sourceFile: entryPath });
  const mechanism = useSelector(
    kinematicsRef,
    unitSelector(unitId, (unit) => unit.mechanism),
  );
  const dofs = useSelector(
    kinematicsRef,
    unitSelector(unitId, (unit) => unit.degreesOfFreedom),
  );
  // Playing counts as posed, so the mark does not blink as a clip passes the as-built pose.
  const isPosed = useSelector(
    kinematicsRef,
    unitSelector(
      unitId,
      (unit) => unit.playback.status !== 'stopped' || Object.values(unit.coordinates).some((value) => value !== 0),
    ),
  );
  const grouped = useMemo(() => {
    if (mechanism === undefined) {
      return [];
    }
    const structure = getMotionStructure(mechanism, dofs);
    return structure.drivers
      .filter((driver) => (structure.followersByDriver.get(driver.id)?.length ?? 0) > 0)
      .map((driver) => driver.id);
  }, [dofs, mechanism]);
  const isAllExpanded = grouped.every((id) => !disclosure.closedGroups.has(id) && disclosure.openFollowers.has(id));

  return (
    <>
      {isPosed || isClockMoved ? (
        /* Status sits beside the file name, as a parameter's mark sits beside its label. */
        <PaneviewHeaderControls className='ml-0'>
          <ModifiedIndicator
            tooltip='Reset pose to as built'
            className='size-6 group-hover/paneview-header:**:data-[slot=dot]:opacity-0 group-hover/paneview-header:**:data-[slot=icon]:opacity-100'
            onReset={() => {
              // One action returns the model to rest: joints to as built, the clock to its default and stopped.
              kinematicsRef.send({ type: 'reset', unitId });
              fieldClockRef.send({ type: 'reset' });
            }}
          />
        </PaneviewHeaderControls>
      ) : null}
      {grouped.length > 0 ? (
        <PaneviewHeaderControls>
          <PaneviewHeaderActionGroup className='opacity-0 transition-opacity duration-150 group-focus-within/paneview-header:opacity-100 group-hover/paneview-header:opacity-100 motion-reduce:transition-none pointer-coarse:opacity-100 [@media(hover:none)]:opacity-100'>
            <PaneviewHeaderContentActions>
              <PaneviewHeaderAction
                aria-expanded={isAllExpanded}
                aria-label={isAllExpanded ? 'Collapse all' : 'Expand all'}
                tooltip={isAllExpanded ? 'Collapse all' : 'Expand all'}
                onClick={() => {
                  onDisclosureChange(entryPath, (current) => ({
                    ...current,
                    closedGroups: isAllExpanded ? new Set(grouped) : new Set(),
                    openFollowers: isAllExpanded ? new Set() : new Set(grouped),
                  }));
                }}
              >
                {isAllExpanded ? <CopyMinus /> : <CopyPlus />}
              </PaneviewHeaderAction>
            </PaneviewHeaderContentActions>
          </PaneviewHeaderActionGroup>
        </PaneviewHeaderControls>
      ) : null}
    </>
  );
}

function MotionPanelHeader({
  api,
  params,
}: {
  readonly api: PaneviewPanelApi;
  readonly params: MotionPanelParams;
}): React.JSX.Element {
  return (
    <PaneSurface surface='content'>
      <PaneviewHeader api={api} title={params.entryPath}>
        {params.graphicsRef === undefined ? null : (
          <MotionHeaderControls
            graphicsRef={params.graphicsRef}
            entryPath={params.entryPath}
            disclosure={params.disclosure}
            onDisclosureChange={params.onDisclosureChange}
          />
        )}
      </PaneviewHeader>
    </PaneSurface>
  );
}

const paneviewComponents = { motionPanel: MotionPanel };
const paneviewHeaderComponents = { motionHeader: MotionPanelHeader };

// ponytail: expansion and disclosure live for the session; a `motionPaneview` panel-state key would persist them.
function MotionPaneview({
  units,
  useUnitStatus,
  filterTerm,
  isShown,
  reveal,
}: {
  readonly units: readonly WorkbenchUnit[];
  readonly useUnitStatus: UseUnitStatus;
  readonly filterTerm: string;
  readonly isShown: boolean;
  readonly reveal: MotionReveal | undefined;
}): React.JSX.Element {
  const paneviewApiRef = useRef<PaneviewApi | undefined>(undefined);
  const paneviewKey = units.map(({ entryPath }) => entryPath).join('\0');
  // Disclosure is shared by each file's header (Expand all) and body (its groups), so it lives above both.
  const [disclosures, setDisclosures] = useState<Readonly<Record<string, MotionDisclosure>>>({});
  const handleDisclosureChange = useCallback<UpdateDisclosure>((entryPath, update) => {
    setDisclosures((current) => ({ ...current, [entryPath]: update(current[entryPath] ?? initialDisclosure) }));
  }, []);
  const panelParams = useCallback(
    (entryPath: string, graphicsRef: GraphicsRef | undefined): MotionPanelParams => ({
      entryPath,
      graphicsRef,
      useUnitStatus,
      filterTerm,
      isShown,
      disclosure: disclosures[entryPath] ?? initialDisclosure,
      onDisclosureChange: handleDisclosureChange,
      reveal,
    }),
    [disclosures, filterTerm, handleDisclosureChange, isShown, reveal, useUnitStatus],
  );

  const handleReady = useCallback(
    ({ api }: { api: PaneviewApi }) => {
      paneviewApiRef.current = api;
      for (const { entryPath, graphicsRef } of units) {
        api.addPanel({
          id: entryPath,
          title: entryPath,
          component: 'motionPanel',
          headerComponent: 'motionHeader',
          headerSize: paneviewHeaderSize,
          isExpanded: true,
          minimumBodySize: 80,
          params: panelParams(entryPath, graphicsRef),
        });
      }
    },
    [panelParams, units],
  );

  useEffect(() => {
    for (const { entryPath, graphicsRef } of units) {
      paneviewApiRef.current?.getPanel(entryPath)?.api.updateParameters(panelParams(entryPath, graphicsRef));
    }
  }, [panelParams, units]);

  // A revealed part's file panel opens so its row can show.
  useEffect(() => {
    if (reveal !== undefined) {
      paneviewApiRef.current?.getPanel(reveal.entryPath)?.api.setExpanded(true);
    }
  }, [reveal]);

  return (
    <Paneview
      key={paneviewKey}
      className={paneviewAttachedSurfaceStyleOverrides}
      components={paneviewComponents}
      headerComponents={paneviewHeaderComponents}
      onReady={handleReady}
    />
  );
}

/**
 * The pane under a host header (a phone drawer): one unit at a time, never one collapsible section per file (no tabs or
 * splits on a phone). With several units the header's title picks the unit; the pose reset sits in the header's end.
 */
function HostedMotion({
  units,
  useUnitStatus,
  filterTerm,
  isShown,
  reveal,
}: {
  readonly units: readonly WorkbenchUnit[];
  readonly useUnitStatus: UseUnitStatus;
  readonly filterTerm: string;
  readonly isShown: boolean;
  readonly reveal: MotionReveal | undefined;
}): React.JSX.Element {
  const [disclosures, setDisclosures] = useState<Readonly<Record<string, MotionDisclosure>>>({});
  const handleDisclosureChange = useCallback<UpdateDisclosure>((entryPath, update) => {
    setDisclosures((current) => ({ ...current, [entryPath]: update(current[entryPath] ?? initialDisclosure) }));
  }, []);
  // "Show motion" on a part shows that part's unit.
  return (
    <HostedUnitPane units={units} description='Choose the model whose joints to show.' request={reveal}>
      {(unit) => (
        <>
          {unit.graphicsRef === undefined ? null : (
            <PaneHeaderFill name='end'>
              <HostedPoseReset graphicsRef={unit.graphicsRef} entryPath={unit.entryPath} />
            </PaneHeaderFill>
          )}
          <MotionPanel
            params={{
              entryPath: unit.entryPath,
              graphicsRef: unit.graphicsRef,
              useUnitStatus,
              filterTerm,
              isShown,
              disclosure: disclosures[unit.entryPath] ?? initialDisclosure,
              onDisclosureChange: handleDisclosureChange,
              reveal,
            }}
          />
        </>
      )}
    </HostedUnitPane>
  );
}

/** The header's pose reset on a phone: shown while the unit is posed, as the desktop header's mark is. */
function HostedPoseReset({
  graphicsRef,
  entryPath,
}: {
  readonly graphicsRef: GraphicsRef;
  readonly entryPath: string;
}): React.JSX.Element | undefined {
  const kinematicsRef = useSelector(graphicsRef, (state) => state.context.kinematicsRef);
  const unitId = deriveModelInteractionUnitId({ sourceFile: entryPath });
  const isPosed = useSelector(
    kinematicsRef,
    unitSelector(
      unitId,
      (unit) => unit.playback.status !== 'stopped' || Object.values(unit.coordinates).some((value) => value !== 0),
    ),
  );
  if (!isPosed) {
    return undefined;
  }
  return (
    <ControlSurface surface='chrome' controlSize='chrome'>
      <PaneButton
        aria-label='Reset pose to as built'
        onClick={() => {
          kinematicsRef.send({ type: 'reset', unitId });
        }}
      >
        <RotateCcw aria-hidden />
      </PaneButton>
    </ControlSurface>
  );
}

function MotionContent({
  filterTerm,
  isShown,
  reveal,
  useUnitStatus,
}: {
  readonly filterTerm: string;
  readonly isShown: boolean;
  readonly reveal: MotionReveal | undefined;
  readonly useUnitStatus: UseUnitStatus;
}): React.JSX.Element {
  const { useUnits, claimUnits } = useWorkbenchPanesHost();
  const isHosted = useIsPaneHeaderHosted();
  // The unit posed here is the one a viewer shows: its graphics actor owns the kinematics actor.
  const units = useUnits();
  // Claims follow the listed entries, not their graphics: a viewer opening on an entry keeps its claim.
  const entryKey = units.map(({ entryPath }) => entryPath).join('\0');
  useEffect(() => {
    if (!isShown || claimUnits === undefined || entryKey === '') {
      return;
    }
    return claimUnits(entryKey.split('\0'));
  }, [claimUnits, entryKey, isShown]);

  if (units.length === 0) {
    return (
      <PanelEmptyState
        icon={Rotate3d}
        title='No geometry units'
        description='Joints appear here when an open model file declares a mechanism.'
        className='min-h-16'
      />
    );
  }
  if (isHosted) {
    return (
      <HostedMotion
        units={units}
        useUnitStatus={useUnitStatus}
        filterTerm={filterTerm}
        isShown={isShown}
        reveal={reveal}
      />
    );
  }
  return (
    <MotionPaneview
      units={units}
      useUnitStatus={useUnitStatus}
      filterTerm={filterTerm}
      isShown={isShown}
      reveal={reveal}
    />
  );
}

/**
 * The Motion pane body, drawn from the host's units and its {@link MotionSource}: a filter, then one panel per
 * entry with its player, its drivers and followers, and its structure.
 *
 * @returns The pane body for every unit the host lists.
 * @public
 */
export function MotionPane(): React.JSX.Element {
  const source = useWorkbenchPanesHost().motion ?? emptySource;
  const useIsShown = source.useIsShown ?? useAlwaysShown;
  const isShown = useIsShown();
  const { subscribeReveal } = source;
  const useUnitStatus = source.useUnitStatus ?? useIdleUnitStatus;
  const [filterTerm, setFilterTerm] = useState('');
  const [reveal, setReveal] = useState<MotionReveal>();

  // "Show motion" from the part menu: a search could hide the row, so it clears.
  useEffect(
    () =>
      subscribeReveal?.((request) => {
        setFilterTerm('');
        setReveal((current) => ({
          entryPath: request.entryPath,
          componentId: request.componentId,
          requestId: (current?.requestId ?? 0) + 1,
        }));
      }),
    [subscribeReveal],
  );

  return (
    <PaneSurface>
      <div
        data-slot='motion-panel-body'
        data-testid='motion-pane'
        /* Each joint's typed value takes the parameter field density, as a parameter does (PN-KIN-1, I3, Rule 10). */
        className={cn(
          'flex size-full min-h-0 flex-col overflow-hidden bg-sidebar max-md:bg-(--drawer-surface,var(--sidebar-background))',
          parameterFieldDensityClass,
        )}
      >
        <PaneSearchRegion
          data-slot='motion-filter'
          className='shrink-0 bg-sidebar px-2 pt-2 max-md:bg-transparent max-md:px-4'
        >
          <SearchInput
            aria-label='Filter joints and parts'
            placeholder='Filter joints and parts…'
            value={filterTerm}
            fieldSize='dense'
            className='min-w-0'
            onChange={(event) => {
              setFilterTerm(event.target.value);
            }}
            onClear={() => {
              setFilterTerm('');
            }}
          />
        </PaneSearchRegion>
        <div className='min-h-0 flex-1 overflow-hidden'>
          <MotionContent filterTerm={filterTerm} isShown={isShown} reveal={reveal} useUnitStatus={useUnitStatus} />
        </div>
      </div>
    </PaneSurface>
  );
}
