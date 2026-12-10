/**
 * The projects this account holds on Tau Cloud, as rows of the one library
 * (charter D20, W11; W18 DEF-2, architecture `:453`, AC17/AC21, D27).
 *
 * A second device cannot open a project it cannot name, and the name it needs
 * is the project's id, because the id *is* the repository path on the Tau
 * Hosted Remote. `GET /v1/projects` answers the caller's own ids **and the
 * projects shared with them**. The library lists them beside this device's own
 * projects in one list: a project this device holds and Tau Cloud also holds
 * carries the Tau Cloud glyph beside its location, and one only Tau Cloud holds
 * is a row of its own whose *Open* clones it under the remote's id.
 *
 * A collaboration says whose it is before it is opened: an owned row reads
 * exactly as it always did, a shared one carries the role held on it, and a
 * view-only one says so rather than looking like a project to change.
 */

import { useState } from 'react';
import { ProjectActionMenu } from '#components/project-library/project-cloud-delete.js';
import { ProjectCard } from '#components/project-card.js';
import { CloudProjectPreview } from '#components/project-library/cloud-project-preview.js';
import { ArrowRight, Cloud, Users } from 'lucide-react';
import { Badge } from '@taucad/ui/components/badge';
import { Button } from '@taucad/ui/components/button';
import { Loader } from '@taucad/ui/components/loader';
import { CardFooter, CardHeader } from '@taucad/ui/components/card';
import { isCloudProjectPending, getCloudDeletionState } from '#lib/tau-cloud-intent.js';
import type { CloudProject } from '#hooks/use-cloud-projects.js';
import type { ProjectListItem } from '@taucad/project-library/types/project-library.types';
import type { AwayCopyEntry } from '@taucad/project-library/runtime/project-library-storage';
import type { OtherCopy } from '#components/project-library/copies-mark.js';

/** A project only Tau Cloud holds, as a library row (D20). @public */
export type CloudOnlyRow = CloudProject & {
  readonly cloudOnly: true;
  /** `updatedAt`, so *Last Updated* sorts it among this device's projects. */
  readonly lastActivityAt: number;
  readonly description: string;
  /** Where this device's copies of it are, when every one is in a folder that is not connected (OQ5). */
  readonly awayPlaces?: readonly string[];
};

/** One row of the one library: this device's project (and whether Tau Cloud has it too), or Tau Cloud's alone. @public */
export type LibraryRow =
  | (ProjectListItem & {
      readonly onCloud?: boolean;
      readonly cloud?: CloudProject;
      /** The project's other working copies on this device, each by the place its URL names, or by where it is when its
       * folder is not connected (OQ2, OQ5). */
      readonly otherCopies?: readonly OtherCopy[];
    })
  | CloudOnlyRow;

/**
 * Whether a row is Tau Cloud's alone.
 *
 * @param row - A library row.
 * @returns `true` for a project this device does not hold.
 * @public
 */
export const isCloudOnly = (row: LibraryRow): row is CloudOnlyRow => 'cloudOnly' in row;

/**
 * The one list (D20): this device's projects, marked when Tau Cloud also holds
 * them, then the ones only Tau Cloud holds.
 *
 * @param input - The projects this view lists; every project this device holds,
 * the Trash included, so a trashed one is never offered as Tau Cloud's alone;
 * the account's Tau Cloud listing; and `includeCloudOnly`, `false` in the Trash.
 * @returns The rows.
 * @public
 */
export const toLibraryRows = ({
  projects,
  held: heldProjects,
  cloud,
  includeCloudOnly,
  away = [],
}: Readonly<{
  projects: readonly ProjectListItem[];
  held: readonly ProjectListItem[];
  cloud: readonly CloudProject[];
  includeCloudOnly: boolean;
  /** This device's copies whose folders are away, each by its place (OQ5). */
  away?: readonly AwayCopyEntry[];
}>): LibraryRow[] => {
  /* The cloud names projects, so a row meets its cloud entry, and counts as held, by its project id; the pending open
   * is this copy's own intent, keyed by the row. */
  const onCloud = new Set<string>(cloud.map((entry) => entry.id));
  const held = new Set<string>([...heldProjects, ...projects].map((project) => project.projectId));
  /* One row per working copy (OQ2): copies of one project are tied by the copies mark, which names the others. */
  const copies = new Map<string, OtherCopy[]>();
  for (const project of new Map([...heldProjects, ...projects].map((row) => [row.id, row] as const)).values()) {
    if (project.slugs !== undefined) {
      copies.set(project.projectId, [
        ...(copies.get(project.projectId) ?? []),
        { id: project.id, slugs: project.slugs },
      ]);
    }
  }
  /* A copy whose folder is away is another copy too, named by where it is; one the listing cannot read is not, since it
   * is not known to be "not connected" (OQ5). */
  for (const copy of away) {
    copies.set(copy.projectId, [...(copies.get(copy.projectId) ?? []), { id: copy.workingCopyId, place: copy.place }]);
  }
  const othersOf = (project: ProjectListItem): { readonly otherCopies?: readonly OtherCopy[] } => {
    const others = (copies.get(project.projectId) ?? []).filter((copy) => copy.id !== project.id);
    return others.length === 0 ? {} : { otherCopies: others };
  };
  return [
    ...projects.map((project): LibraryRow => {
      if (includeCloudOnly && isCloudProjectPending(project.id)) {
        const entry = cloud.find((candidate) => candidate.id === project.projectId);
        return {
          ...(entry ?? { id: project.projectId, name: project.name, role: 'owner' }),
          cloudOnly: true,
          lastActivityAt: entry?.updatedAt ?? project.lastActivityAt,
          description: '',
        };
      }
      /* The mark is this copy's own connection (OQ7); while the device has not read it, the catalogue's, so an unknown
       * connection is never shown as none. Neither says that two copies are in sync. */
      const isOnCloud = project.cloudRemote ?? onCloud.has(project.projectId);
      const entry = cloud.find((candidate) => candidate.id === project.projectId);
      return {
        ...project,
        ...othersOf(project),
        ...(isOnCloud ? { onCloud: true } : {}),
        ...(entry === undefined ? {} : { cloud: entry }),
      };
    }),
    ...(includeCloudOnly
      ? cloud
          .filter((entry) => !held.has(entry.id))
          .map((entry): CloudOnlyRow => {
            const awayPlaces = away.filter((copy) => copy.projectId === entry.id).map((copy) => copy.place);
            return {
              ...entry,
              cloudOnly: true,
              lastActivityAt: entry.updatedAt ?? 0,
              description: '',
              ...(awayPlaces.length === 0 ? {} : { awayPlaces }),
            };
          })
      : []),
  ];
};

/** What a shared row says it is. An owned row keeps its own sentence. */
const collaborationCopy = (role: CloudProject['role']): Readonly<{ badge: string; line: string }> | undefined => {
  if (role === 'write') {
    return { badge: 'Can edit', line: 'Shared with you. Not on this device yet.' };
  }
  if (role === 'read') {
    return { badge: 'Can view', line: 'Shared with you. You can open it but not change it.' };
  }
  return undefined;
};

/**
 * The glyph a row carries when Tau Cloud holds it too: the Sync region's own
 * `Cloud`, beside the location glyph that says this device holds it.
 *
 * @returns The glyph, with its words for a screen reader.
 * @public
 */
export function OnTauCloudMark(): React.JSX.Element {
  return (
    <span data-slot='on-tau-cloud' className='flex shrink-0 items-center'>
      <Cloud aria-hidden className='size-3 shrink-0' />
      <span className='sr-only'>Also in the cloud</span>
    </span>
  );
}

/**
 * *Open* for a project only Tau Cloud holds: clones it under the remote's id.
 * Drawn as the local project's *Open* beside it, with a trailing activity indicator.
 *
 * @param props - The row, the open verb, which reports its own failure, and
 * whether it sits on a card.
 * @returns The button.
 * @public
 */
export function OpenCloudProjectButton({
  entry,
  onOpen,
  className,
  isCard = false,
}: {
  readonly entry: CloudProject;
  readonly onOpen: (entry: CloudProject) => Promise<void>;
  readonly className?: string;
  readonly isCard?: boolean;
}): React.JSX.Element {
  const [isOpening, setIsOpening] = useState(false);
  return (
    <Button
      size={isCard ? 'default' : 'sm'}
      variant='outline'
      className={className}
      disabled={isOpening || entry.cloudState === 'deleting'}
      aria-busy={isOpening}
      onClick={async () => {
        if (entry.cloudState === 'deleting' || getCloudDeletionState(entry.id) !== undefined) {
          return;
        }
        setIsOpening(true);
        try {
          await onOpen(entry);
        } finally {
          setIsOpening(false);
        }
      }}
    >
      {/* While it opens the label stays Open and only the arrow turns into the spinner, so nothing shifts. */}
      {entry.cloudState === 'deleting' ? 'Deleting cloud copy…' : 'Open'}
      <span className='sr-only'> {entry.name}</span>
      {isOpening ? <Loader /> : <ArrowRight aria-hidden />}
    </Button>
  );
}

/** A Tau-Cloud-only row as its cells read it: the project, and where this device's away copies are (OQ5). */
type CloudOnlyEntry = CloudProject & Pick<CloudOnlyRow, 'awayPlaces'>;

/**
 * Where a Tau-Cloud-only row lives and whose it is: the glyph, `Cloud` or the places of this device's copies whose
 * folders are not connected (OQ5), and the role badge on a collaboration.
 *
 * @param props - The row.
 * @returns The line.
 */
function CloudOnlyWhere({ entry }: { readonly entry: CloudOnlyEntry }): React.JSX.Element {
  const shared = collaborationCopy(entry.role);
  const Glyph = shared === undefined ? Cloud : Users;
  return (
    <div className='flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground'>
      <Glyph aria-hidden className='size-3 shrink-0' />
      <span className='truncate' role={entry.cloudState === 'deleting' ? 'status' : undefined}>
        {entry.cloudState === 'deleting'
          ? entry.isCheckingDeletion
            ? 'Checking deletion…'
            : 'Deleting cloud copy…'
          : entry.awayPlaces === undefined
            ? 'Cloud'
            : `In ${entry.awayPlaces.join(', ')} · Not connected`}
      </span>
      {shared === undefined ? undefined : <Badge variant='secondary'>{shared.badge}</Badge>}
    </div>
  );
}

/**
 * The table's name cell for a project only Tau Cloud holds.
 *
 * @param props - The row.
 * @returns The cell.
 * @public
 */
export function CloudProjectNameCell({ entry }: { readonly entry: CloudOnlyEntry }): React.JSX.Element {
  return (
    <div className='flex items-center gap-3 pr-2'>
      <CloudProjectPreview isCompact projectId={entry.id} name={entry.name} />
      <div className='min-w-0 pl-2'>
        <div className='truncate font-medium'>{entry.name}</div>
        <CloudOnlyWhere entry={entry} />
      </div>
    </div>
  );
}

/**
 * The grid's cloud card uses a small saved preview without downloading project files.
 *
 * @param props - The row and the open verb.
 * @returns The card.
 * @public
 */
export function CloudProjectCard({
  entry,
  onOpen,
}: {
  readonly entry: CloudOnlyEntry;
  readonly onOpen: (entry: CloudProject) => Promise<void>;
}): React.JSX.Element {
  const [isOpening, setIsOpening] = useState(false);
  return (
    <ProjectCard
      data-slot='cloud-project-card'
      className='flex flex-col'
      linkLabel={`${isOpening ? 'Opening…' : 'Open'} ${entry.name}`}
      isOpening={isOpening || entry.cloudState === 'deleting'}
      onOpen={async () => {
        if (entry.cloudState === 'deleting' || getCloudDeletionState(entry.id) !== undefined) {
          return;
        }
        setIsOpening(true);
        try {
          await onOpen(entry);
        } finally {
          setIsOpening(false);
        }
      }}
    >
      <CloudProjectPreview projectId={entry.id} name={entry.name} />
      <CardHeader>
        <div className='flex min-w-0 flex-col gap-1 py-1'>
          <span className='truncate text-base font-semibold'>{entry.name}</span>
          <CloudOnlyWhere entry={entry} />
        </div>
      </CardHeader>
      <CardFooter className='mt-auto flex items-center justify-between'>
        <Button asChild variant='outline'>
          <span aria-hidden='true' className='pointer-events-none'>
            {entry.cloudState === 'deleting' ? 'Deleting…' : 'Open'}
            {isOpening ? <Loader /> : <ArrowRight />}
          </span>
        </Button>
        <div className='relative z-20'>
          <ProjectActionMenu name={entry.name} cloud={entry} isCloudOnly />
        </div>
      </CardFooter>
    </ProjectCard>
  );
}
