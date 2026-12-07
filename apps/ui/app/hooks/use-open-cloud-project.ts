/**
 * Opening a Tau Cloud project on this device.
 *
 * Split from `use-cloud-projects.ts` because it needs the project manager and
 * the local library, and the Sync region imports that module's read-only
 * predicate as a value — a heavy import here would be a heavy import there.
 */

import { useCallback } from 'react';
import { useNavigate } from 'react-router';
import { useProjectManager } from '#hooks/use-project-manager.js';
import { projectLibraryUrl, projectUrl } from '@taucad/files-ui/utils/project-url.utils';
import type { ProjectSlugs } from '@taucad/files-ui/utils/project-url.utils';
import { toast } from '@taucad/ui/components/sonner';
import { assertCloudProjectActive, CloudProjectUnavailableError } from '#hooks/use-cloud-projects.js';
import { tauCloudIntent } from '#lib/tau-cloud-intent.js';
import { withNamedLock } from '@taucad/ui-core/lib/named-lock';
import { getRevisionSessionUser } from '@taucad/revisions-ui/lib/revision-actor';
import { reportUiError } from '#lib/error-reporting.js';
import type { CloudProject } from '#hooks/use-cloud-projects.js';
import { useOptionalAppRuntime } from '#runtime/app-runtime-provider.js';
import { selectRuntimeOpenAhead } from '#runtime/app-runtime.js';
import type { AppRuntime } from '#runtime/app-runtime.js';
import type { CreateProjectOptions } from '@taucad/project-library/runtime/project-library-commands';
import type { ProjectLibraryEntry, ProjectListItem } from '@taucad/project-library/types/project-library.types';
import {
  getWorkingCopiesOfProject,
  getWorkspace,
  getWorkspaceMetadata,
  requestHandlePermission,
} from '@taucad/files-ui/filesystem/handle-store';
import { workingCopyPlace } from '@taucad/files-ui/filesystem/working-copy-row';
import type { WorkingCopyRow } from '@taucad/files-ui/filesystem/working-copy-row';
import type { WorkingCopyId } from '@taucad/project-core/project-id';

/** A copy of the project in a folder that is not connected, as the open's prompt names it (OQ5). @public */
export type AwayCopy = Readonly<{
  /** Where the copy is: its folder's name and its directory. */
  place: string;
  /** Its last session ended with changes Tau Cloud had not taken. */
  unsyncedAtClose: boolean;
}>;

/**
 * What the open asks when every copy of the project on this device it could open is in a folder that is not connected.
 * The copies come most recently active first, and **Reconnect** asks for the first one's folder. @public
 */
export type AwayCopyPrompt = Readonly<{ name: string; copies: readonly AwayCopy[] }>;

/** The person's answer: **Reconnect** (the default), **Download another copy**, or neither. @public */
export type AwayCopyChoice = 'reconnect' | 'download' | undefined;

/** Ask the person about a project whose only copies are away; nothing is created until they choose. @public */
export type AskAwayCopy = (prompt: AwayCopyPrompt) => Promise<AwayCopyChoice>;

/** A listed row as the open table reads it. */
type ListedCopy = Pick<ProjectListItem, 'id' | 'lastActivityAt' | 'deletedAt' | 'slugs'>;

/** A device row of the project as the open table reads it: only its key. */
type RowOfProject = Readonly<{ workingCopyId: WorkingCopyId }>;

/** What the open table reads of one project on this device, all from one fresh listing and one row read. @public */
export type CopiesOfProject<T extends ListedCopy, R extends RowOfProject> = Readonly<{
  /** The project's copies the listing holds, the Trash included. */
  listed: readonly T[];
  /** Every working-copy row this device has for the project. */
  rows: readonly R[];
  /** The keys of the rows the listing says are away: their root was inaccessible, or is not configured (OQ5). */
  away: ReadonlySet<WorkingCopyId>;
}>;

/** The open's plan (project identity blueprint, the open table). @public */
export type CloudOpenPlan<T extends ListedCopy, R extends RowOfProject> =
  | Readonly<{ kind: 'open'; copy: T & { readonly slugs: NonNullable<T['slugs']> } }>
  | Readonly<{ kind: 'away'; rows: readonly R[] }>
  | Readonly<{ kind: 'trash' | 'unknown' | 'clone' | 'unplaced' }>;

/**
 * What opening a project by its id does, by the rows for it on this device (project identity blueprint, the open
 * table): `open` the most recently active listed copy that is not in Trash; ask (`away`) when the only copies outside
 * Trash are rows whose folder is away; say every listed copy is in `trash`; and `clone` when there are no rows at all.
 *
 * A row is away only when the listing says so. A row that is neither listed nor away is `unknown`: its directory may be
 * invalid, need adoption, be route-blocked or hidden by an unfinished operation, so it is never called "not connected"
 * and nothing is cloned beside it. A listed copy outside Trash whose workspace row vanished mid-listing is `unplaced`:
 * the next listing places it.
 *
 * @param copies - The project's listed copies, its rows, and which rows are away.
 * @returns The open's plan.
 * @public
 */
export const planCloudOpen = <T extends ListedCopy, R extends RowOfProject>({
  listed,
  rows,
  away,
}: CopiesOfProject<T, R>): CloudOpenPlan<T, R> => {
  const live = listed.filter((copy) => copy.deletedAt === undefined);
  const placed = live
    .flatMap((copy) => (copy.slugs === undefined ? [] : [{ ...copy, slugs: copy.slugs }]))
    .toSorted((left, right) => right.lastActivityAt - left.lastActivityAt);
  const [copy] = placed;
  if (copy !== undefined) {
    return { kind: 'open', copy };
  }
  if (live.length > 0) {
    return { kind: 'unplaced' };
  }
  const listedKeys = new Set<WorkingCopyId>(listed.map((listedCopy) => listedCopy.id));
  const unlisted = rows.filter((row) => !listedKeys.has(row.workingCopyId));
  const awayRows = unlisted.filter((row) => away.has(row.workingCopyId));
  const unknown = awayRows.length < unlisted.length;
  if (listed.length > 0) {
    /* Every listed copy is in Trash: a copy whose folder is away may still hold the project outside it. */
    return awayRows.length > 0 && !unknown ? { kind: 'away', rows: awayRows } : { kind: 'trash' };
  }
  if (unknown) {
    return { kind: 'unknown' };
  }
  return awayRows.length > 0 ? { kind: 'away', rows: awayRows } : { kind: 'clone' };
};

/** The copies of a project in a fresh listing, as the open table reads them. */
const listedCopiesOf = (entries: readonly ProjectLibraryEntry[], projectId: string): ListedCopy[] =>
  entries
    .filter((project) => project.projectId === projectId)
    .map((project) => ({
      id: project.library.workingCopyId,
      lastActivityAt: project.library.lastActivityAt,
      ...(project.library.deletedAt === undefined ? {} : { deletedAt: project.library.deletedAt }),
      ...(project.slugs === undefined ? {} : { slugs: project.slugs }),
    }));

/** Where an away copy is, as the prompt says it: its folder's name and its directory. */
const awayCopyOf = async (row: WorkingCopyRow): Promise<AwayCopy> => {
  const workspace =
    row.backend === 'webaccess' ? await getWorkspaceMetadata(row.workspaceId).catch(() => undefined) : undefined;
  return { place: workingCopyPlace(row, workspace?.name), unsyncedAtClose: row.unsyncedAtClose === true };
};

/**
 * Ask for the permission of one away copy's browser folder whose handle is kept, from the prompt's click. A click's
 * user activation is spent by the first permission prompt, so one folder is asked for per click. A handle that cannot be
 * read, or a request that throws, is not granted.
 *
 * @param row - The away copy whose folder to reconnect.
 * @returns Whether the folder was granted.
 */
const grantAwayFolder = async (row: WorkingCopyRow | undefined): Promise<boolean> => {
  if (row?.backend !== 'webaccess') {
    return false;
  }
  try {
    const entry = await getWorkspace(row.workspaceId);
    return entry !== undefined && (await requestHandlePermission(entry.handle));
  } catch (error) {
    console.warn('[library] a folder could not be reconnected from the open’s prompt:', error);
    return false;
  }
};

/** Whether two row sets hold the same keys. */
const sameRows = (left: readonly RowOfProject[], right: readonly RowOfProject[]): boolean => {
  const keys = new Set(left.map((row) => row.workingCopyId));
  return keys.size === right.length && right.every((row) => keys.has(row.workingCopyId));
};

/**
 * What this device creates for a Tau Cloud project before its first pull: the
 * remote's id and name, no chat and no files — *Open*'s first half, and all
 * that materialize on sign-in (D20) creates.
 *
 * @param entry - The Tau Cloud project.
 * @returns The `createProject` options.
 * @public
 */
export const cloudProjectStub = (entry: CloudProject): CreateProjectOptions => ({
  /* The remote's id, because the id is the repository path there. */
  id: entry.id,
  /* Owes its first download from Tau Cloud. */
  cloudIntent: 'open',
  /* The chats come with the pull (W17), so creating one here would be an empty
     chat nobody asked for that the pull cannot remove and the next push offers
     to the account (review R5). */
  chat: false,
  deferInitialView: true,
  project: {
    name: entry.name,
    description: '',
    tags: [],
    /* A placeholder for one round trip: `tau.json` is versioned, so the
       remote's own manifest — its name and the file it opens with — arrives
       with the open pull and replaces this one. */
    assets: { main: { entryPath: 'main.scad' } },
  },
  files: {},
});

/**
 * Navigate to the project, with its open started first (STO-25 SP6): the registry's early open connects the project's
 * revision client, and its Tau Cloud open when one is owed, while the route's code loads; the project's session takes
 * both. A navigation that fails releases it. Outside an app runtime it navigates alone.
 *
 * @param input - The runtime, the project, its slugs, whether the gesture asserted it active, and the navigation.
 */
const navigateWithOpenAhead = async (
  input: Readonly<{
    runtime: AppRuntime | undefined;
    projectId: string;
    slugs: Readonly<{ workspaceSlug: string; projectSlug: string }>;
    asserted: boolean;
    navigate: () => Promise<void>;
  }>,
): Promise<void> => {
  const { runtime, projectId, slugs, asserted, navigate } = input;
  /* Best effort: whatever the early open does, the click navigates, and the session opens the project itself. */
  let release: (() => void) | undefined;
  try {
    release =
      runtime === undefined
        ? undefined
        : selectRuntimeOpenAhead(runtime)({ projectId, slugs, ...(asserted ? { asserted: true } : {}) });
  } catch (error) {
    console.error('[revisions] the open could not start ahead of its route:', error);
    void reportUiError(error);
  }
  try {
    await navigate();
  } catch (error) {
    release?.();
    throw error;
  }
};

/**
 * Open a Tau Cloud project on this device.
 *
 * Three things in one gesture, none of them new: the project is created locally
 * **under the remote's id**, the `tau` remote is connected through the same
 * worker command the Sync region sends, and W13's open pull materializes the
 * live checkout — files, history, named versions and the `.tau/chats`
 * projection — with no chat turn.
 *
 * A project this device already holds follows the open table ({@link planCloudOpen}), read from a fresh listing and
 * the project's rows, never from a listing still loading: its most recently active available copy outside Trash is
 * navigated to, which is what an invitation accepted twice lands in; one whose every copy is in Trash says so and
 * offers the Trash; one whose only copies are in folders that are not connected asks (OQ5), and nothing is created
 * until the person chooses **Download another copy**; one with a copy that cannot be read now says so, and nothing is
 * created.
 *
 * @param askAwayCopy - Asks the person about a project whose only copies are away.
 * @returns The verb, which throws whatever `createProject` throws.
 * @public
 */
export const useOpenCloudProject = (askAwayCopy: AskAwayCopy): ((entry: CloudProject) => Promise<void>) => {
  const { createProject, getProjectListing, getProjectLibraryState, refreshWorkspaceCatalog } = useProjectManager();
  const navigate = useNavigate();
  const runtime = useOptionalAppRuntime();

  return useCallback(
    async (entry: CloudProject): Promise<void> => {
      const account = getRevisionSessionUser()?.id;
      const openListed = async (copy: Readonly<{ id: string; slugs: ProjectSlugs }>): Promise<void> => {
        const { slugs } = copy;
        await navigateWithOpenAhead({
          runtime,
          projectId: copy.id,
          slugs,
          asserted: false,
          navigate: async () => navigate(projectUrl(slugs)),
        });
      };
      /* Held on this device: the cloud names a project, so a row holds it by its project id. The listing is read fresh,
       * as the lock reads it: the page's own listing is empty while it loads, which is not "no copy here". */
      const readPlan = async (): Promise<
        Readonly<{ plan: CloudOpenPlan<ListedCopy, WorkingCopyRow>; rows: readonly WorkingCopyRow[] }>
      > => {
        const [listing, rows] = await Promise.all([
          getProjectListing({ includeDeleted: true }),
          getWorkingCopiesOfProject(entry.id),
        ]);
        const plan = planCloudOpen({
          listed: listedCopiesOf(listing.projects, entry.id),
          rows,
          away: new Set((listing.awayCopies ?? []).map((copy) => copy.workingCopyId)),
        });
        return { plan, rows };
      };
      const showTrash = (): void => {
        toast.info(`${entry.name} is in Trash on this device`, {
          description: 'Restore it from Trash to open it.',
          action: {
            label: 'Show Trash',
            onClick() {
              void navigate(`${projectLibraryUrl}?trash=1`);
            },
          },
        });
      };
      /* A copy whose directory this device cannot read now: never "not connected", and nothing is cloned beside it. */
      const showUnknown = (): void => {
        toast.info(`${entry.name} can’t be opened right now`, {
          description: 'Its copy on this device can’t be read. Refresh the library, then open it again.',
          action: {
            label: 'Refresh',
            onClick() {
              void refreshWorkspaceCatalog();
            },
          },
        });
      };
      const showTryAgain = (): void => {
        toast.info(`${entry.name} couldn’t be opened`, { description: 'Try again in a moment.' });
      };
      /* The plans that need no prompt and create nothing; `false` for `away` and `clone`. */
      const answered = async (plan: CloudOpenPlan<ListedCopy, WorkingCopyRow>): Promise<boolean> => {
        switch (plan.kind) {
          case 'open': {
            await openListed(plan.copy);
            return true;
          }
          case 'trash': {
            showTrash();
            return true;
          }
          case 'unknown': {
            showUnknown();
            return true;
          }
          case 'unplaced': {
            showTryAgain();
            return true;
          }
          default: {
            return false;
          }
        }
      };

      let read = await readPlan();
      if (read.plan.kind === 'unplaced') {
        /* Available but its workspace row vanished mid-listing: the next listing places it. Never a create. */
        await refreshWorkspaceCatalog();
        read = await readPlan();
      }
      const { plan } = read;
      if (await answered(plan)) {
        return;
      }
      let besides: readonly WorkingCopyRow[] | undefined;
      if (plan.kind === 'away') {
        /* Most recently active first: **Reconnect** asks for the first one's folder. */
        const activity = await Promise.all(
          plan.rows.map(async (row) => {
            const state = await getProjectLibraryState(row.workingCopyId).catch(() => undefined);
            return state?.lastActivityAt ?? 0;
          }),
        );
        const awayRows = plan.rows
          .map((row, index) => ({ row, activity: activity[index] ?? 0 }))
          .toSorted((left, right) => right.activity - left.activity)
          .map(({ row }) => row);
        const choice = await askAwayCopy({
          name: entry.name,
          copies: await Promise.all(awayRows.map(async (row) => awayCopyOf(row))),
        });
        if (choice === undefined) {
          return;
        }
        if (choice === 'reconnect') {
          if (await grantAwayFolder(awayRows[0])) {
            await refreshWorkspaceCatalog();
            const reconnected = await readPlan();
            if (await answered(reconnected.plan)) {
              return;
            }
          }
          /* A folder whose access is gone, or a drive that is still away, reconnects where folders are managed. */
          toast.info(`Reconnect the folder that holds ${entry.name}`, {
            description: 'Then open the project again.',
          });
          void navigate('/files');
          return;
        }
        /* The rows the prompt was read from: under the lock, another copy is made only beside exactly these. */
        besides = read.rows;
      }
      const created = await withNamedLock(`tau:open-cloud-project:${entry.id}`, async () => {
        /* Read again under the lock: a copy listed since the click is opened, never cloned beside (I11), and a row that
         * another tab made or found since the prompt stops the download. */
        const { plan: current, rows } = await readPlan();
        if (current.kind === 'open') {
          return { id: current.copy.id, slugs: current.copy.slugs, asserted: false };
        }
        if (current.kind === 'trash') {
          throw new Error('Restore this project from Trash before opening it.');
        }
        const expected = besides === undefined ? 'clone' : 'away';
        if (current.kind !== expected || (besides !== undefined && !sameRows(besides, rows))) {
          throw new Error('This project’s copies on this device changed while it was opening. Open it again.');
        }
        await assertCloudProjectActive(entry.id);
        if (getRevisionSessionUser()?.id !== account) {
          throw new Error('You’re signed in to a different account now. Open the project again.');
        }
        /* `open` is set by the create, on the created row's minted key, once it is journaled and before its directory
         * is committed (audit row 19): a commit that fails part way leaves it with the stub its replay commits. */
        let createdKey: string | undefined;
        try {
          const created = await createProject(
            besides === undefined
              ? cloudProjectStub(entry)
              : { ...cloudProjectStub(entry), anotherCopy: { besides: rows.map((row) => row.workingCopyId) } },
          );
          createdKey = created.id;
          await assertCloudProjectActive(entry.id);
          if (getRevisionSessionUser()?.id !== account) {
            throw new Error('You’re signed in to a different account now. Open the project again.');
          }
          /* Asserted active just now, after its stub was created: the early open need not ask again. */
          return { id: created.id, slugs: created.slugs, asserted: true };
        } catch (error) {
          if (
            error instanceof CloudProjectUnavailableError &&
            createdKey !== undefined &&
            getRevisionSessionUser()?.id === account &&
            tauCloudIntent.get(createdKey) === 'open'
          ) {
            tauCloudIntent.set(createdKey, undefined, entry.id);
          }
          // A failure after creation still owes the first download; a create that failed after persisting its root
          // keeps the marker on the key it was journaled with, so the next open never treats that partial stub as a
          // usable checkout.
          throw error;
        }
      });
      /* The intent carries the gesture across navigation; the registry's early
         open starts the project's client and its Tau remote on the shared
         worker its session uses, so the session takes the same connection
         (STO-25 SP6) instead of a second root. */
      /* Open ahead by the row's key, as the held path does with `held.id`. */
      await navigateWithOpenAhead({
        runtime,
        projectId: created.id,
        slugs: created.slugs,
        asserted: created.asserted,
        navigate: async () => navigate(projectUrl(created.slugs)),
      });
    },
    [askAwayCopy, createProject, getProjectLibraryState, getProjectListing, navigate, refreshWorkspaceCatalog, runtime],
  );
};
