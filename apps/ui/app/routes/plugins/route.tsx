import { Heading } from '@taucad/ui/components/heading';
import { fileContentBytes } from '@taucad/fs-client/file-content-service';
import { z } from 'zod';
import { ObservationService } from '@taucad/fs-client/observation-service';
import { useObservation } from '@taucad/fs-client/react/use-observation';
import { useNavigate } from 'react-router';
import type { MetaFunction } from 'react-router';
import { PageContent } from '#components/layout/page-content.js';
import { useCallback, useMemo, useState, useRef } from 'react';
import type { RefCallback } from 'react';
import {
  Blocks,
  Check,
  GitPullRequest,
  Globe,
  Mail,
  MessagesSquare,
  PackageCheck,
  PackagePlus,
  PanelsTopLeft,
  Plus,
  Puzzle,
  Search,
  SearchX,
  Store,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { Badge } from '@taucad/ui/components/badge';
import { Button } from '@taucad/ui/components/button';
import { ControlSurface } from '@taucad/ui/components/control-surface';
import { Input } from '@taucad/ui/components/input';
import { PanelEmptyState } from '@taucad/ui/components/panel-empty-state';
import { Separator } from '@taucad/ui/components/separator';
import type { Handle } from '#types/matches.types.js';
import { PageHeader } from '#components/layout/page-header.js';
import { cn } from '@taucad/ui/utils/cn';
import { useFileManager } from '#hooks/use-file-manager.js';
import { useSkillsCatalogState } from '#hooks/use-skills-catalog.js';
import { systemSkillsCatalog } from '#lib/system-skills-catalog.js';
import { tauStoreSkills } from '@taucad/agent-tools/skills';
import type { SystemSkill } from '#lib/system-skills-catalog.js';
import type { TauStoreSkill } from '@taucad/agent-tools/skills';

export const meta: MetaFunction = () => [{ title: 'Plugins · Tau' }];

export const handle: Handle = {
  title: 'Plugins',
};

export type StoreItem = {
  readonly slug?: string;
  readonly name: string;
  readonly description: string;
  readonly icon: LucideIcon;
  readonly status?: 'available' | 'installed' | 'shadowed';
  readonly accent: string;
  /** Made and maintained by Tau, so the Built by Tau filter keeps it. */
  readonly builtByTau?: boolean;
};

const featuredPlugins: StoreItem[] = [
  {
    name: 'GitHub',
    description: 'Triage PRs, issues, CI, and publish flows',
    icon: GitPullRequest,
    accent: 'bg-neutral text-neutral-foreground',
  },
  {
    name: 'Chrome',
    description: 'Control Chrome with Tau',
    icon: Globe,
    accent: 'bg-information/10 text-information',
  },
  {
    name: 'Slack',
    description: 'Read and manage Slack',
    icon: MessagesSquare,
    accent: 'bg-feature/10 text-feature',
  },
  {
    name: 'Gmail',
    description: 'Read and manage Gmail',
    icon: Mail,
    accent: 'bg-alert/10 text-alert',
  },
  {
    name: 'Figma',
    description: 'Design-to-code workflows powered by Tau',
    icon: PanelsTopLeft,
    accent: 'bg-success/10 text-success',
  },
  {
    name: 'Tau Plugin Store',
    description: 'Shared plugins curated for CAD workflows',
    icon: Store,
    status: 'installed',
    accent: 'bg-primary/10 text-primary',
    builtByTau: true,
  },
];

const skillAccentClasses = [
  'bg-warning/10 text-warning',
  'bg-warning/10 text-warning',
  'bg-feature/10 text-feature',
  'bg-information/10 text-information',
];

type InstalledPluginManifest = {
  readonly skills?: Record<
    string,
    {
      readonly status: 'installed' | 'shadowed';
      readonly source: 'tau-store';
      readonly installedPath: string;
      readonly shadowPath?: string;
      readonly version: string;
      readonly updatedAt: string;
    }
  >;
};

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();
const manifestPath = '.agents/plugins/installed.json';

const installedPluginManifestSchema = z.object({
  skills: z
    .record(
      z.string(),
      z.object({
        status: z.enum(['installed', 'shadowed']),
        source: z.literal('tau-store'),
        installedPath: z.string(),
        shadowPath: z.string().optional(),
        version: z.string(),
        updatedAt: z.string(),
      }),
    )
    .optional(),
});

function parseManifest(bytes: Uint8Array<ArrayBuffer>): InstalledPluginManifest {
  return installedPluginManifestSchema.parse(JSON.parse(textDecoder.decode(bytes)));
}

function skillToStoreItem(skill: TauStoreSkill, index: number): StoreItem {
  return {
    slug: skill.slug,
    name: skill.name,
    description: skill.description,
    icon: Blocks,
    accent: skillAccentClasses[index % skillAccentClasses.length]!,
    builtByTau: true,
  };
}

function systemSkillToStoreItem(skill: SystemSkill): StoreItem {
  return {
    slug: skill.slug,
    name: skill.name,
    description: skill.description,
    icon: Blocks,
    status: 'installed',
    accent: 'bg-primary/10 text-primary',
    builtByTau: true,
  };
}

function StoreItemRow({
  item,
  status = item.status ?? 'available',
  onInstall,
}: {
  readonly item: StoreItem;
  readonly status?: 'available' | 'installed' | 'shadowed';
  readonly onInstall?: (slug: string) => void;
}): React.JSX.Element {
  const Icon = item.icon;
  const isInstalled = status === 'installed' || status === 'shadowed';
  const canInstall = item.slug !== undefined && status === 'available';
  // One phrase for the accessible name and the tooltip, true to each state.
  const label =
    status === 'shadowed'
      ? `${item.name} installed, shadowed by your own skill`
      : isInstalled
        ? `${item.name} installed`
        : canInstall
          ? `Install ${item.name}`
          : `${item.name} is not available yet`;

  return (
    <li className='flex min-w-0 items-center gap-3 py-3'>
      <span className={cn('flex size-8 shrink-0 items-center justify-center rounded-md border', item.accent)}>
        <Icon className='size-4' />
      </span>
      <span className='min-w-0 flex-1'>
        <span className='block truncate text-sm font-medium'>{item.name}</span>
        <span className='block truncate text-xs text-muted-foreground'>{item.description}</span>
      </span>
      {/* A row control (Mobile UI Policy, Rules 2–4): 36px and filled under a coarse pointer, its hit area 44px within
          the row's padding; the 24px control of a touch tablet reaches the 10px it needs there. */}
      <Button
        size='icon-xs'
        shape='round'
        surface='card'
        variant={isInstalled ? 'ghost' : 'secondary'}
        className='shrink-0 touch-reach-2.5'
        aria-label={label}
        disabled={!canInstall || onInstall === undefined}
        title={label}
        onClick={() => {
          if (canInstall && item.slug) {
            onInstall?.(item.slug);
          }
        }}
      >
        {isInstalled ? <Check className='size-3.5 text-muted-foreground' /> : <Plus className='size-3.5' />}
      </Button>
    </li>
  );
}

function StoreSection({
  title,
  items,
  columns = 2,
  getStatus,
  onInstall,
  notice,
}: {
  readonly title: string;
  readonly items: StoreItem[];
  readonly columns?: 1 | 2;
  readonly getStatus?: (item: StoreItem) => 'available' | 'installed' | 'shadowed';
  readonly onInstall?: (slug: string) => void;
  /** The state of what feeds this section, such as *Skill updates pending*, beside its heading. */
  readonly notice?: React.ReactNode;
}): React.JSX.Element {
  return (
    <section className='space-y-3'>
      <div>
        <div className='flex flex-wrap items-center justify-between gap-x-4 gap-y-1'>
          <Heading level={2} variant='label'>
            {title}
          </Heading>
          {notice ? <div className='flex flex-wrap items-center gap-x-3'>{notice}</div> : null}
        </div>
        <Separator className='mt-2' />
      </div>
      <ul className={cn('grid gap-x-10', columns === 2 ? 'md:grid-cols-2' : 'md:grid-cols-1')}>
        {items.map((item) => (
          <StoreItemRow key={item.name} item={item} status={getStatus?.(item)} onInstall={onInstall} />
        ))}
      </ul>
    </section>
  );
}

export default function PluginsRoute(): React.JSX.Element {
  const { writeFiles, exists, contentService } = useFileManager();
  const catalog = useSkillsCatalogState();
  const skillsCatalog = catalog.commands;
  const manifestService = useMemo(() => {
    if (!contentService) {
      return undefined;
    }
    return new ObservationService<InstalledPluginManifest>({
      resource: manifestPath,
      read: async (read) => {
        const result = await read.observe(contentService.observeContent(manifestPath));
        return result.kind === 'orphaned' ? {} : parseManifest(fileContentBytes({ path: manifestPath, result }));
      },
      equal: (previous, next) => JSON.stringify(previous) === JSON.stringify(next),
    });
  }, [contentService]);
  const manifestSnapshot = useObservation(manifestService);
  const manifest = manifestSnapshot.value ?? {};

  const getSkillInstallStatus = useCallback(
    (item: StoreItem): 'available' | 'installed' | 'shadowed' => {
      if (!item.slug) {
        return 'available';
      }

      const manifestStatus = manifest.skills?.[item.slug]?.status;
      if (manifestStatus) {
        return manifestStatus;
      }

      const catalogEntry = skillsCatalog.find((skill) => skill.name === item.slug);
      return catalogEntry?.source === 'tau-store' ? 'installed' : 'available';
    },
    [manifest, skillsCatalog],
  );

  const installSkill = useCallback(
    async (slug: string): Promise<void> => {
      if (catalog.status !== 'ready') {
        return;
      }
      if (manifestSnapshot.status !== 'ready') {
        return;
      }
      const skill = tauStoreSkills.find((entry) => entry.slug === slug);
      if (!skill) {
        return;
      }

      const canonicalPath = `.agents/skills/${skill.slug}/SKILL.md`;
      const shadowPath = `.agents/plugins/tau-store/shadowed/${skill.slug}/SKILL.md`;
      const hasExistingSkill = await exists(canonicalPath);
      const status = hasExistingSkill ? 'shadowed' : 'installed';
      const targetPath = hasExistingSkill ? shadowPath : canonicalPath;
      const nextManifest: InstalledPluginManifest = {
        skills: {
          ...manifest.skills,
          [skill.slug]: {
            status,
            source: 'tau-store',
            installedPath: canonicalPath,
            ...(hasExistingSkill && { shadowPath }),
            version: skill.version,
            updatedAt: new Date().toISOString(),
          },
        },
      };

      await writeFiles({
        [targetPath]: { content: textEncoder.encode(skill.skillMarkdown) },
        [manifestPath]: { content: textEncoder.encode(JSON.stringify(nextManifest, null, 2) + '\n') },
      });
      manifestService?.refresh();
    },
    [exists, manifest, manifestService, manifestSnapshot.status, writeFiles, catalog.status],
  );

  return (
    <PluginStoreView
      getSkillInstallStatus={getSkillInstallStatus}
      installSkill={installSkill}
      statusContent={
        <>
          {manifestSnapshot.error && (
            <p role='alert' className='text-sm text-destructive'>
              {manifestSnapshot.error}
            </p>
          )}
          {manifestService &&
          (manifestSnapshot.status === 'closed' ||
            manifestSnapshot.status === 'error' ||
            (manifestSnapshot.value !== undefined && manifestSnapshot.status !== 'ready')) ? (
            <div role='status' className='flex items-center justify-between gap-2 text-sm'>
              <span>
                {manifestSnapshot.status === 'registering' || manifestSnapshot.status === 'pending'
                  ? 'Plugin updates pending'
                  : 'Plugin updates unavailable'}
              </span>
              <Button
                variant='ghost'
                size='sm'
                aria-label='Retry plugin updates'
                onClick={() => {
                  manifestService.refresh();
                }}
              >
                Retry
              </Button>
            </div>
          ) : undefined}
          {catalog.status === 'ready' ? undefined : (
            <div role='status' className='flex items-center justify-between gap-2 text-sm'>
              <span>
                {catalog.status === 'registering' || catalog.status === 'pending'
                  ? 'Skill updates pending'
                  : 'Skill updates unavailable'}
              </span>
              <Button variant='ghost' size='sm' aria-label='Retry skill updates' onClick={catalog.retry}>
                Retry
              </Button>
            </div>
          )}
        </>
      }
    />
  );
}

/* The chrome look gives every resting control the same outlined fill at phone width, so a pressed filter keeps the
   accent fill there (Rule 4). */
const pressedOnChrome = 'max-md:aria-pressed:bg-accent max-md:dark:aria-pressed:bg-accent';

/** Shared store composition; hosts supply installation state and its effect. */
export function PluginStoreView({
  getSkillInstallStatus,
  installSkill,
  statusContent,
}: {
  readonly getSkillInstallStatus: (item: StoreItem) => 'available' | 'installed' | 'shadowed';
  readonly installSkill: (slug: string) => void;
  readonly statusContent?: React.ReactNode;
}): React.JSX.Element {
  const [query, setQuery] = useState('');
  // Each kind is an optional filter: neither pressed lists plugins and skills together.
  const [kind, setKind] = useState<'plugins' | 'skills' | undefined>(undefined);
  const [builtByTau, setBuiltByTau] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  // Native typing can precede hydration; carry that text into the filter's existing state.
  const adoptSearch = useCallback<RefCallback<HTMLInputElement>>((input) => {
    searchRef.current = input;
    if (input) {
      setQuery(input.value);
    }
  }, []);
  const navigate = useNavigate();
  const systemSkills = systemSkillsCatalog.map((item) => systemSkillToStoreItem(item));
  const storeSkills = tauStoreSkills.map((item, index) => skillToStoreItem(item, index));
  const matches = (item: StoreItem): boolean =>
    (!builtByTau || item.builtByTau === true) &&
    `${item.name} ${item.description}`.toLowerCase().includes(query.toLowerCase());
  const toggleKind = (next: 'plugins' | 'skills'): void => {
    setKind((current) => (current === next ? undefined : next));
  };
  const featuredMatches = kind === 'skills' ? [] : featuredPlugins.filter((item) => matches(item));
  const systemMatches = kind === 'plugins' ? [] : systemSkills.filter((item) => matches(item));
  const skillMatches = kind === 'plugins' ? [] : storeSkills.filter((item) => matches(item));
  const total = featuredPlugins.length + systemSkills.length + storeSkills.length;
  const matchCount = featuredMatches.length + systemMatches.length + skillMatches.length;
  const isFiltered = query.trim() !== '' || builtByTau || kind !== undefined;
  const clearFilters = (): void => {
    setQuery('');
    setKind(undefined);
    setBuiltByTau(false);
    searchRef.current?.focus();
  };
  /* The shared index shell (page composition Rule 14, as Community lays it out): the title carries the count, the
   * filters share its row, and the first collection follows at once. The match line sits in that row too, and the
   * update notices sit with the Skills they describe, so neither pushes the first row past its budget (#2291). */
  return (
    /* The page's controls take the chrome look and the 36px control size at phone width (Mobile UI Policy, Rule 4). */
    <ControlSurface surface='chrome'>
      <PageContent className='space-y-3'>
        <PageHeader
          title='Plugins'
          count={total}
          className='gap-x-4 gap-y-3'
          action={
            /* On a touch tablet the rows sit 12px apart, so a 32px control's block reach is 6px: 44 (Rule 1). */
            <div className='ml-auto flex w-full flex-wrap items-center touch-gap-2 touch-gap-y-2 sm:w-auto md:pointer-coarse:touch-gap-y-3'>
              <p
                role='status'
                className={cn('text-sm text-muted-foreground tabular-nums', isFiltered ? undefined : 'sr-only')}
              >
                {isFiltered ? `${matchCount} of ${total} match` : `${total} plugins and skills`}
              </p>
              {/* A bar inside the row's bar: the outer row gap's block reach stops at this wrapper, so it declares the
                  same 4px for its two buttons, 6px on a touch tablet (Rule 1). */}
              <div className='flex items-center touch-gap-1 touch-reach-y-1 max-md:touch-gap-2 md:pointer-coarse:touch-reach-y-1.5'>
                <Button
                  size='sm'
                  variant={kind === 'plugins' ? 'secondary' : 'ghost'}
                  aria-pressed={kind === 'plugins'}
                  className={pressedOnChrome}
                  onClick={() => {
                    toggleKind('plugins');
                  }}
                >
                  Plugins
                </Button>
                <Button
                  size='sm'
                  variant={kind === 'skills' ? 'secondary' : 'ghost'}
                  aria-pressed={kind === 'skills'}
                  className={pressedOnChrome}
                  onClick={() => {
                    toggleKind('skills');
                  }}
                >
                  Skills
                </Button>
              </div>
              <div className='relative min-w-0 grow sm:w-64'>
                {/* A page search: 44px with the row text and a 20px glyph inset 12px at phone width, and 44px under a
                    coarse pointer at every width (OP33). */}
                <Search className='pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground max-md:left-3 max-md:size-5 pointer-coarse:left-3 pointer-coarse:size-5' />
                <Input
                  ref={adoptSearch}
                  value={query}
                  onChange={(event) => {
                    setQuery(event.target.value);
                  }}
                  aria-label='Search plugins'
                  className='pl-8 max-md:h-(--chrome-size) max-md:pl-10 max-md:text-(length:--text-row) max-md:placeholder:text-(length:--text-row) pointer-coarse:h-(--chrome-size) pointer-coarse:pl-10 max-md:pointer-coarse:text-(length:--text-row)'
                  placeholder='Search plugins…'
                />
              </div>
              <Button
                variant={builtByTau ? 'secondary' : 'ghost'}
                size='sm'
                aria-pressed={builtByTau}
                className={pressedOnChrome}
                onClick={() => {
                  setBuiltByTau(true);
                }}
              >
                Built by Tau
              </Button>
              <Button
                variant={builtByTau ? 'ghost' : 'secondary'}
                size='sm'
                aria-pressed={!builtByTau}
                className={pressedOnChrome}
                onClick={() => {
                  setBuiltByTau(false);
                }}
              >
                All
              </Button>
            </div>
          }
        />

        {matchCount === 0 ? (
          <div className='h-64'>
            <PanelEmptyState
              icon={SearchX}
              titleLevel={2}
              title={query.trim() ? `No plugins match “${query.trim()}”` : 'No plugins match these filters'}
              description='Try another name or filter.'
            >
              <Button variant='outline' size='sm' onClick={clearFilters}>
                Clear filters
              </Button>
            </PanelEmptyState>
          </div>
        ) : null}
        {featuredMatches.length > 0 ? <StoreSection title='Featured' items={featuredMatches} /> : null}
        {systemMatches.length > 0 ? <StoreSection title='System' items={systemMatches} /> : null}
        {skillMatches.length > 0 ? (
          <StoreSection
            title='Skills'
            items={skillMatches}
            getStatus={getSkillInstallStatus}
            onInstall={installSkill}
            notice={statusContent}
          />
        ) : (
          statusContent
        )}

        {/* Below the collections: the first viewport belongs to the lists (page composition Rule 14). */}
        <ControlSurface surface='card'>
          <section className='flex h-40 items-center justify-center overflow-hidden rounded-md border bg-[linear-gradient(135deg,color-mix(in_oklab,var(--information)_18%,var(--background)),color-mix(in_oklab,var(--feature)_14%,var(--background)),color-mix(in_oklab,var(--warning)_12%,var(--background)))]'>
            <div className='flex flex-col items-center gap-4'>
              <Badge
                variant='secondary'
                className='h-8 gap-2 rounded-md border bg-background/80 px-3 font-normal shadow-xs'
              >
                <PackageCheck className='size-4 text-primary' />
                Computer Use
                <span className='text-muted-foreground'>Play a playlist to help me lock in</span>
              </Badge>
              <Button
                size='dense'
                glyph='sm'
                onClick={() => {
                  void navigate('/', { state: { focusChatComposer: true } });
                }}
              >
                <Puzzle />
                Try in chat
              </Button>
            </div>
          </section>

          <section className='flex items-center gap-3 rounded-md border border-dashed px-4 py-3'>
            <PackagePlus className='size-4 shrink-0 text-muted-foreground' />
            <div className='min-w-0 flex-1'>
              <p className='text-sm font-medium'>Install from the Tau Plugin Store</p>
              <p className='truncate text-xs text-muted-foreground'>
                Shared plugin and skill packs will install into the workspace filesystem.
              </p>
            </div>
            <Button
              variant='secondary'
              size='dense'
              onClick={() => {
                setKind('skills');
                setQuery('');
                searchRef.current?.focus();
              }}
            >
              Add
            </Button>
          </section>
        </ControlSurface>
      </PageContent>
    </ControlSurface>
  );
}
