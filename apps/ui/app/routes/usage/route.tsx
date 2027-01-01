import { useDeploymentMode, useRetryDeploymentMode } from '#cloud/use-deployment-mode.js';
import { PageNotFound } from '#components/page-not-found.js';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { MetaFunction } from 'react-router';
import { PageHeader } from '#components/layout/page-header.js';
import { PageContent } from '#components/layout/page-content.js';
import { Funnel, RefreshCw } from 'lucide-react';
import { CloseIcon } from '@taucad/ui/components/close-icon';
import { Badge } from '@taucad/ui/components/badge';
import { Button } from '@taucad/ui/components/button';
import { ControlSurface } from '@taucad/ui/components/control-surface';
import { DateRangePicker } from '@taucad/ui-kit/components/date-range-picker';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@taucad/ui/components/dropdown-menu';
import { Loader } from '@taucad/ui/components/loader';
import { useCredits } from '@taucad/billing/hooks/use-credits';
import { useUsageSnapshot } from '@taucad/billing/hooks/use-usage-snapshot';
import type { UsageSnapshotResult } from '@taucad/billing/hooks/use-usage-snapshot';
import type { WireUsageSnapshot } from '@taucad/billing';
import { UsageBarChart } from '@taucad/billing-ui/components/usage/charts/usage-bar-chart';
import { UsageLineChart } from '@taucad/billing-ui/components/usage/charts/usage-line-chart';
import { UsagePieChart } from '@taucad/billing-ui/components/usage/charts/usage-pie-chart';
import { UsageSummaryCards } from '@taucad/billing-ui/components/usage/usage-summary-cards';
import { UsageTable } from '@taucad/billing-ui/components/usage/usage-table';
import {
  usageActivityKinds,
  usageFilterOptions,
  useUsageFilters,
} from '@taucad/billing-ui/components/usage/use-usage-filters';
import { useCloudProjects } from '#hooks/use-cloud-projects.js';
import { useProjectManager } from '#hooks/use-project-manager.js';
import { useProjects } from '#hooks/use-projects.js';
import type { CreditTransactionId } from '@taucad/billing/billing-ids';
import type { ChatRecordsReader } from '@taucad/billing-ui/components/usage/use-chat-name';
import type { ProjectNames } from '@taucad/billing-ui/components/usage/activity-names';
import {
  useBillingRevisionMinimum,
  usePersistSavedUsage,
  useSavedUsage,
} from '@taucad/billing-ui/db/billing-snapshot-store';
import type { SavedUsageOutcome } from '@taucad/billing-ui/db/billing-snapshot-store';
import type { Handle } from '#types/matches.types.js';

/**
 * The usage document is prerendered as a neutral offline shell (B5 R2), so it
 * is reachable without a session and must never be indexed. `robots.txt`
 * disallows crawling; only this meta tag keeps an already-known URL out of the
 * index.
 */
export const meta: MetaFunction = () => [{ title: 'Usage · Tau' }, { name: 'robots', content: 'noindex, nofollow' }];

export const handle: Handle = {
  title: 'Tau usage',
};

const formatInstant = (value: string): string => new Date(value).toLocaleString();

/** The exclusive wire `toDate` is shown as the inclusive last day the reader picked. */
const appliedRange = (query: WireUsageSnapshot['query']): string => {
  if (query.fromDate === null || query.toDate === null) {
    return 'All time';
  }
  const lastDay = new Date(`${query.toDate}T00:00:00.000Z`);
  lastDay.setUTCDate(lastDay.getUTCDate() - 1);
  return `${query.fromDate} to ${lastDay.toISOString().slice(0, 10)} (${query.timeZone})`;
};

/**
 * Freshness and failure (B4 R6): every state is labelled, a failed read keeps
 * the last good snapshot, and nothing is ever rendered as zero usage.
 */
function UsageFreshness({
  usage,
  savedLabel,
  saveOutcome,
}: {
  readonly usage: UsageSnapshotResult;
  readonly savedLabel: string | undefined;
  readonly saveOutcome: SavedUsageOutcome | undefined;
}): React.JSX.Element {
  const labels: Record<UsageSnapshotResult['status'], string> = {
    'signed-out': 'Sign in to see your Tau usage.',
    loading: 'Loading your Tau usage…',
    refreshing: 'Refreshing…',
    ready: 'snapshot' in usage ? `Updated ${formatInstant(usage.snapshot.asOf)}` : '',
    'unable-to-refresh': 'Showing saved usage; unable to refresh',
    saved:
      'snapshot' in usage
        ? `Offline — saved usage for ${savedLabel ?? 'this account'}, last updated ${formatInstant(usage.snapshot.asOf)}. Go online for the latest usage.`
        : '',
    unavailable: 'No saved usage for this view',
  };
  const isFailed = usage.status === 'unable-to-refresh' || usage.status === 'unavailable';
  return (
    <div className='flex flex-wrap items-center touch-gap-3 touch-gap-y-3 text-sm' data-testid='usage-freshness'>
      {usage.status === 'loading' ? <Loader className='size-4' /> : undefined}
      <span className={isFailed ? 'text-warning' : 'text-muted-foreground'}>{labels[usage.status]}</span>
      {isFailed ? (
        <Button variant='outline' size='sm' glyph='sm' className='gap-2' onClick={usage.retry}>
          <RefreshCw />
          Retry
        </Button>
      ) : undefined}
      {saveOutcome === 'quota-exceeded' || saveOutcome === 'unavailable' ? (
        <span className='text-muted-foreground' data-testid='usage-offline-saving'>
          {saveOutcome === 'quota-exceeded'
            ? 'Not enough storage to keep this usage for offline viewing.'
            : 'Saving usage for offline viewing is unavailable on this device.'}
        </span>
      ) : undefined}
    </div>
  );
}

/** Filters are request state the server applies; offline there is nothing to re-request. */
const hidesFilters = (status: UsageSnapshotResult['status']): boolean => status === 'signed-out' || status === 'saved';

/** Only a live page can name a project: a saved or signed-out one has no listing to ask for. */
const resolvesNames = (status: UsageSnapshotResult['status']): boolean => status === 'ready' || status === 'refreshing';

/** One canonical filter dimension; the server, not the table, applies it. */
function FilterMenu<Value extends string>({
  label,
  options,
  selected,
  onToggle,
}: {
  readonly label: string;
  readonly options: ReadonlyArray<{ id: Value; label: string }>;
  readonly selected: readonly Value[];
  readonly onToggle: (value: Value) => void;
}): React.JSX.Element | undefined {
  if (options.length === 0) {
    return undefined;
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant='outline' className='gap-2'>
          <Funnel className='size-3.5' />
          {label}
          {selected.length > 0 ? (
            /* A count badge (OP44–OP46, D18): muted, at the one badge size, right after the label. */
            <Badge variant='muted'>{selected.length}</Badge>
          ) : undefined}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align='start' className='max-h-75 w-56 overflow-y-auto'>
        <DropdownMenuLabel>Filter by {label.toLowerCase()}</DropdownMenuLabel>
        <DropdownMenuSeparator />
        {options.map((option) => (
          <DropdownMenuCheckboxItem
            key={option.id}
            checked={selected.includes(option.id)}
            onSelect={(event) => {
              event.preventDefault();
            }}
            onCheckedChange={() => {
              onToggle(option.id);
            }}
          >
            <span className='max-w-45 truncate'>{option.label}</span>
          </DropdownMenuCheckboxItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function UsageContent(): React.JSX.Element {
  const { filters, query, setDateRange, toggleModel, toggleActivity, toggleProjects, clearFilters, hasActiveFilters } =
    useUsageFilters();
  const minimum = useBillingRevisionMinimum();
  const saved = useSavedUsage(query);
  const result = useUsageSnapshot(query, { minimum, saved: saved?.snapshot });
  const usage: UsageSnapshotResult =
    result.status === 'signed-out' && minimum !== undefined ? { status: 'unavailable', retry: result.retry } : result;
  const saveOutcome = usePersistSavedUsage(query, usage);
  const balance = useCredits(minimum);
  const [openEventId, setOpenEventId] = useState<CreditTransactionId>();
  const snapshot = 'snapshot' in usage ? usage.snapshot : undefined;
  /* Project names come from the account's own listing, never from local storage:
     this page is prerendered as a session-neutral offline shell, and a saved
     snapshot read with no API has nothing to resolve against anyway.
     `isSettled` is load-bearing: until the listing answers, nothing here knows
     whether a project has a name, and saying it has none is a claim the page
     cannot make yet. A listing that failed will not answer either, so it is
     unavailable rather than still being asked. */
  const asking = resolvesNames(usage.status);
  const { projects, isSettled, isFailed } = useCloudProjects({ enabled: asking });
  const projectNames = useMemo<ProjectNames>(() => {
    if (isSettled) {
      return new Map(projects.map((project) => [project.id, project.name]));
    }
    return asking && !isFailed ? 'asking' : 'unavailable';
  }, [projects, isSettled, isFailed, asking]);
  const options = usageFilterOptions(snapshot, filters, projectNames);
  /*
   * Passed down, not called: the table reads a project's chats only for the row a reader opens. A receipt names the
   * project, never a working copy (usage is the project's, audit row 26), so it reads every copy of that project this
   * device lists: a lookup by project id over the rows, not a search for a chat id.
   */
  const { getChatRecordsForResource } = useProjectManager();
  /* The listing the library already holds (its one cached query, every scope): opening a row runs no discovery pass. */
  const { projects: listedCopies, isListed, error: listingError } = useProjects({ scope: 'all' });
  /*
   * A row opened before the listing has answered waits for it: reading no copy would answer "not on this device", which
   * the name's query keeps. A failed listing answers too, with the copies it has (none), so a read never waits for ever.
   */
  const listing = useRef<{ copies: typeof listedCopies; answered: PromiseWithResolvers<void> }>({
    copies: listedCopies,
    answered: Promise.withResolvers<void>(),
  });
  useEffect(() => {
    listing.current.copies = listedCopies;
    if (isListed || listingError !== undefined) {
      listing.current.answered.resolve();
    }
  }, [isListed, listedCopies, listingError]);
  const readProjectChatRecords = useCallback<ChatRecordsReader>(
    async (projectId, readOptions) => {
      await listing.current.answered.promise;
      const copies = listing.current.copies.filter((copy) => copy.projectId === projectId);
      const perCopy = await Promise.all(copies.map(async (copy) => getChatRecordsForResource(copy.id, readOptions)));
      return perCopy.flat();
    },
    [getChatRecordsForResource],
  );

  return (
    /* The page's controls take the chrome look and the 36px control size at phone width (Mobile UI Policy, Rule 4). */
    <ControlSurface surface='chrome'>
      <PageContent className='space-y-6'>
        <div className='flex flex-col gap-1'>
          <PageHeader title='Tau usage' />
          <p className='text-muted-foreground'>
            Usage through the Tau LLM provider across your devices. Local and connected external providers are billed by
            them, not by Tau, and are not shown here.
          </p>
        </div>

        <UsageFreshness usage={usage} savedLabel={saved?.label} saveOutcome={saveOutcome} />

        {hidesFilters(usage.status) ? undefined : (
          <div className='flex flex-wrap items-center touch-gap-2 touch-gap-y-2'>
            <DateRangePicker withPresets value={filters.dateRange} onChange={setDateRange} />
            <FilterMenu label='Models' options={options.models} selected={filters.models} onToggle={toggleModel} />
            <FilterMenu
              label='Activities'
              options={usageActivityKinds.map((activity) => ({ id: activity, label: activity }))}
              selected={filters.activities}
              onToggle={toggleActivity}
            />
            <FilterMenu
              label='Projects'
              options={options.projects}
              selected={options.projects
                .filter((option) => option.ids.some((id) => filters.projects.includes(id)))
                .map((option) => option.id)}
              onToggle={(id) => {
                toggleProjects(options.projects.find((option) => option.id === id)?.ids ?? []);
              }}
            />
            {hasActiveFilters ? (
              <Button variant='ghost' size='sm' glyph='sm' className='gap-2' onClick={clearFilters}>
                <CloseIcon />
                Clear filters
              </Button>
            ) : undefined}
          </div>
        )}

        {snapshot ? (
          <>
            <p className='text-sm text-muted-foreground'>{appliedRange(snapshot.query)}</p>

            {snapshot.availability.state === 'available' ? undefined : (
              <p className='text-sm text-warning' data-testid='usage-availability'>
                {snapshot.availability.state === 'unavailable'
                  ? 'Usage is unavailable for this view'
                  : 'Partial usage for this view'}{' '}
                ({snapshot.availability.reason})
              </p>
            )}
            {snapshot.coverage.complete ? undefined : (
              <p className='text-sm text-muted-foreground'>
                Some earlier history is outside this account&apos;s recorded coverage.
              </p>
            )}

            <UsageSummaryCards snapshot={snapshot} balance={balance} />

            <div className='grid gap-4 lg:grid-cols-2'>
              <UsageLineChart days={snapshot.days?.items ?? []} description='Credits per day' />
              <UsageBarChart models={snapshot.models?.items ?? []} description='Top models by credits' />
              {snapshot.totals ? (
                <UsagePieChart
                  activities={snapshot.activities?.items ?? []}
                  totalCreditAtoms={snapshot.totals.netUsedCreditAtoms}
                  description='Credits by activity'
                />
              ) : undefined}
            </div>

            <UsageTable
              rows={snapshot.rows?.items ?? []}
              hasMore={snapshot.rows?.complete === false}
              projectNames={projectNames}
              description='Select an action to see its credit explanation'
              openEventId={openEventId}
              onOpenEventChange={setOpenEventId}
              getChatRecordsForResource={readProjectChatRecords}
            />
          </>
        ) : undefined}
      </PageContent>
    </ControlSurface>
  );
}

/**
 * `/usage`, guarded by the display mode (adaptive app deployment mode D8, BA19): the page while `funded`; the app's
 * not-found, inside the shell, when unfunded; while unknown, checking for at most the ask deadline, then a stated
 * "can't check" with Retry (I15). A pinned `cloud` build is always funded. Every state keeps the page's one `h1`
 * (Page Composition Policy, Rule 1): an unknown mode titles the page and states why it cannot show usage yet.
 *
 * @returns The page or its stand-in.
 */
export default function UsagePage(): React.JSX.Element {
  const mode = useDeploymentMode();
  const retry = useRetryDeploymentMode();
  if (mode.state === 'funded') {
    return <UsageContent />;
  }
  if (mode.state === 'unfunded') {
    return <PageNotFound />;
  }
  const failed = mode.problem !== 'pending' && mode.problem !== 'safe-mode';
  return (
    <ControlSurface surface='chrome'>
      <PageContent className='space-y-6'>
        <PageHeader title='Tau usage' />
        {/* Waiting is a status; a failed check is an error with its Retry (Rule 11). */}
        <div
          role={failed ? 'alert' : 'status'}
          className='flex flex-wrap items-center touch-gap-3 touch-gap-y-3 text-sm text-muted-foreground'
        >
          {mode.problem === 'pending' ? (
            <span>Checking this server…</span>
          ) : mode.problem === 'safe-mode' ? (
            <span>Usage is off in safe mode. Restart normally to see it.</span>
          ) : (
            <>
              <span>Can’t check this server’s billing right now.</span>
              <Button variant='outline' size='sm' glyph='sm' className='gap-2' onClick={retry}>
                <RefreshCw />
                Retry
              </Button>
            </>
          )}
        </div>
      </PageContent>
    </ControlSurface>
  );
}
