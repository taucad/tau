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
import { useProjects } from '#hooks/use-projects.js';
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
import type { WorkingCopyRow } from '@taucad/files-ui/filesystem/working-copy-row';

/** A copy of the project in a folder that is not connected, as the open's prompt names it (OQ5). @public */
export type AwayCopy = Readonly<{
  /** Where the copy is: its folder's name and its directory. */
  place: string;
  /** Its last session ended with changes Tau Cloud had not taken. */
  unsyncedAtClose: boolean;
}>;

/** What the open asks when every copy of the project on this device is in a folder that is not connected. @public */
export type AwayCopyPrompt = Readonly<{ name: string; copies: readonly AwayCopy[] }>;

/** The person's answer: **Reconnect** (the default), **Download another copy**, or neither. @public */
export type AwayCopyChoice = 'reconnect' | 'download' | undefined;

/** Ask the person about a project whose only copies are away; nothing is created until they choose. @public */
export type AskAwayCopy = (prompt: AwayCopyPrompt) => Promise<AwayCopyChoice>;

/** A listed row as the open table reads it. */
type ListedCopy = Pick<ProjectListItem, 'id' | 'lastActivityAt' | 'deletedAt' | 'slugs'>;

/**
 * What opening a project by its id does, by the rows for it on this device (project identity blueprint, the open
 * table): `open` the most recently active listed copy that is not in Trash, say every listed copy is in `trash`, ask
 * when only copies whose folder is `away` hold it, and `clone` when there are none. A listed copy is one whose root is
 * available: a root that is away contributes no entries, so a row the listing lacks is a copy whose folder is away.
 *
 * @param listed - The listed copies of the project.
 * @param rowCount - How many working-copy rows this device has for the project.
 * @returns The open's plan.
 * @public
 */
export const planCloudOpen = <T extends ListedCopy>(
  listed: readonly T[],
  rowCount: number,
):
  | Readonly<{ kind: 'open'; copy: T & { readonly slugs: NonNullable<T['slugs']> } }>
  | Readonly<{ kind: 'trash' | 'away' | 'clone' | 'unplaced' }> => {
  const live = listed.filter((copy) => copy.deletedAt === undefined);
  const placed = live
    .flatMap((copy) => (copy.slugs === undefined ? [] : [{ ...copy, slugs: copy.slugs }]))
    .toSorted((left, right) => right.lastActivityAt - left.lastActivityAt);
  const [copy] = placed;
  if (copy !== undefined) {
    return { kind: 'open', copy };
  }
  if (live.length > 0) {
    /* Available but its workspace row vanished mid-listing: the next listing places it. */
    return { kind: 'unplaced' };
  }
  if (listed.length > 0) {
    return { kind: 'trash' };
  }
  return rowCount > 0 ? { kind: 'away' } : { kind: 'clone' };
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
  const directory = row.providerBasePath.split('/').findLast(Boolean) ?? row.providerBasePath;
  const workspace =
    row.backend === 'webaccess' ? await getWorkspaceMetadata(row.workspaceId).catch(() => undefined) : undefined;
  const folder =
    row.backend === 'webaccess'
      ? workspace?.name
      : row.backend === 'node'
        ? row.path?.split(/[/\\]/u).findLast(Boolean)
        : 'Home';
  return {
    place: folder === undefined ? directory : `${folder}/${directory}`,
    unsyncedAtClose: row.unsyncedAtClose === true,
  };
};

/**
 * Reconnect the folders of a project's away copies: a browser folder whose handle is kept needs only a granted
 * permission, which the prompt's click supplies. Answers whether any folder was granted.
 */
const grantAwayFolders = async (rows: readonly WorkingCopyRow[]): Promise<boolean> => {
  let granted = false;
  for (const workspaceId of new Set(rows.flatMap((row) => (row.backend === 'webaccess' ? [row.workspaceId] : [])))) {
    // oxlint-disable-next-line no-await-in-loop -- one permission prompt at a time.
    const entry = await getWorkspace(workspaceId);
    // oxlint-disable-next-line no-await-in-loop -- one permission prompt at a time.
    if (entry !== undefined && (await requestHandlePermission(entry.handle))) {
      granted = true;
    }
  }
  return granted;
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
 * A project this device already holds follows the open table ({@link planCloudOpen}): its most recently active
 * available copy outside Trash is navigated to, which is what an invitation accepted twice lands in; one whose every
 * copy is in Trash says so and offers the Trash; one whose only copies are in folders that are not connected asks
 * (OQ5), and nothing is created until the person chooses **Download another copy**.
 *
 * @param askAwayCopy - Asks the person about a project whose only copies are away.
 * @returns The verb, which throws whatever `createProject` throws.
 * @public
 */
export const useOpenCloudProject = (askAwayCopy: AskAwayCopy): ((entry: CloudProject) => Promise<void>) => {
  const { projects } = useProjects({ scope: 'all' });
  const { createProject, getProjects, refreshWorkspaceCatalog } = useProjectManager();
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
      /* Held on this device: the cloud names a project, so a row holds it by its project id. */
      const listed = projects.filter((project) => project.projectId === entry.id);
      const rows = listed.length > 0 ? [] : await getWorkingCopiesOfProject(entry.id);
      const plan = planCloudOpen(listed, rows.length);
      if (plan.kind === 'trash') {
        toast.info(`${entry.name} is in Trash on this device`, {
          description: 'Restore it from Trash to open it.',
          action: {
            label: 'Show Trash',
            onClick() {
              void navigate(`${projectLibraryUrl}?trash=1`);
            },
          },
        });
        return;
      }
      if (plan.kind === 'open') {
        await openListed(plan.copy);
        return;
      }
      let anotherCopy = false;
      if (plan.kind === 'away') {
        const choice = await askAwayCopy({
          name: entry.name,
          copies: await Promise.all(rows.map(async (row) => awayCopyOf(row))),
        });
        if (choice === undefined) {
          return;
        }
        if (choice === 'reconnect') {
          if (await grantAwayFolders(rows)) {
            await refreshWorkspaceCatalog();
            const reconnected = planCloudOpen(
              listedCopiesOf(await getProjects({ includeDeleted: true }), entry.id),
              rows.length,
            );
            if (reconnected.kind === 'open') {
              await openListed(reconnected.copy);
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
        anotherCopy = true;
      }
      const created = await withNamedLock(`tau:open-cloud-project:${entry.id}`, async () => {
        /* Read again under the lock: a copy listed since the click is opened, never cloned beside (I11). */
        const current = planCloudOpen(
          listedCopiesOf(await getProjects({ includeDeleted: true }), entry.id),
          anotherCopy ? 1 : 0,
        );
        if (current.kind === 'trash') {
          throw new Error('Restore this project from Trash before opening it.');
        }
        if (current.kind === 'open') {
          return { id: current.copy.id, slugs: current.copy.slugs, asserted: false };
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
            anotherCopy ? { ...cloudProjectStub(entry), anotherCopy: true } : cloudProjectStub(entry),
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
    [askAwayCopy, createProject, getProjects, navigate, projects, refreshWorkspaceCatalog, runtime],
  );
};
