/**
 * What the person sees when the project route is not the editor (blueprint W3).
 *
 * One flat table turns a `ProjectRouteState` into copy, one wrapper renders
 * every row the same way inside the retained app shell, and one hook binds the
 * table's closed set of action verbs to their real effects. The table never
 * learns an effect and the wrapper never learns a state kind, so a future state
 * is a union member, a case in `describeProjectRouteNotice` and a test row.
 */
import type { WorkingCopyId, ProjectId } from '@taucad/project-core/project-id';
import { useCallback, useContext, useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import {
  ArrowLeft,
  DatabaseZap,
  Files,
  FolderClosed,
  FolderX,
  Hammer,
  MonitorDown,
  OctagonAlert,
  RefreshCw,
  Trash2,
  TriangleAlert,
  Unplug,
  WifiOff,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { Button } from '@taucad/ui/components/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@taucad/ui/components/collapsible';
import { useIsMobile } from '@taucad/ui/hooks/use-mobile';
import { cn } from '@taucad/ui/utils/cn';
import { isTauDesktopReleased, tauDesktopDownloadUrl } from '#lib/desktop-release.js';
import { Loader } from '@taucad/ui/components/loader';
import { PanelEmptyState } from '@taucad/ui/components/panel-empty-state';
import { SidebarTrigger } from '#components/ui/sidebar.js';
import { toast } from '@taucad/ui/components/sonner';
import { useProjectManager } from '#hooks/use-project-manager.js';
import { useFocus, useSessions } from '#hooks/use-sessions.js';
import { useNetworkConnectivity } from '#hooks/use-network-connectivity.js';
import { projectFilesCopy, projectSessionFailedCopy, projectSessionOfflineCopy } from '#lib/project-open-copy.js';
import { useCloudProjects, useTauCloudIntent } from '#hooks/use-cloud-projects.js';
import {
  awayRowsByRecency,
  firstGrantableFolder,
  requestFolderNow,
  useOpenCloudProject,
} from '#hooks/use-open-cloud-project.js';
import type { AskAwayCopy, AwayCopyChoice } from '#hooks/use-open-cloud-project.js';
import { getWorkingCopiesOfProject } from '@taucad/files-ui/filesystem/handle-store';
import { useRevisionSessionUser } from '@taucad/revisions-ui/lib/revision-actor';
import { useProjects } from '#hooks/use-projects.js';
import { cloudProjectOf } from '@taucad/files-ui/filesystem/working-copy-row';
import type { AwayCopyEntry } from '@taucad/project-library/runtime/project-library-storage';
import type { SessionsActorRef } from '#machines/sessions.machine.js';
import { projectSessionIdleWindowMilliseconds } from '#machines/project-session.machine.js';
import type { ProjectSessionActorRef, ProjectSessionCloseReason } from '#machines/project-session.machine.js';
import { ProjectRouteRetryContext } from '#routes/w.$workspace.$project/project-route-state.js';
import type { ProjectRouteState } from '#types/project-route-state.types.js';
import { WorkspaceOpening } from '#routes/w.$workspace.$project/workspace-frame.js';
import type { PendingProjectRecoveryReason } from '@taucad/project-library/types/pending-project-operation.types';

/** Every verb a notice may offer. Closed on purpose: the table cannot invent an effect. @public */
export type NoticeActionRun =
  | 'reopen'
  | 'restore'
  | 'retry'
  | 'reload'
  | 'back'
  | 'projects'
  | 'trash-view'
  | 'desktop'
  /* A project-id address whose only copies here are away or cannot be read (the open table). */
  | 'reconnect-copy'
  | 'download-copy'
  | 'refresh-library';

/** One button in a notice's action row. Exactly one row member is primary. @public */
export type ProjectRouteNoticeAction = Readonly<{
  label: string;
  run: NoticeActionRun;
  icon?: LucideIcon;
  isPrimary?: boolean;
}>;

/** What one state looks like on screen. @public */
export type ProjectRouteNoticeSpec = Readonly<{
  /** `Loader` stands in for progress, which is why `PanelEmptyState.icon` widened. */
  icon: React.ComponentType<{ readonly className?: string }>;
  /** Colour lives on the glyph only: neutral = muted, soft-error = the feature ramp (DESIGN). */
  tone: 'neutral' | 'soft-error';
  /** `status` for progress, `alert` for a failure with an action, none for orientation. */
  live?: 'status' | 'alert';
  title: string;
  description: string;
  actions: readonly ProjectRouteNoticeAction[];
  details?: string;
}>;

const projectsPath = '/projects';
/* D1: the trashed view behind one query parameter. W6 replaces this literal with the shared helper. */
const projectsTrashPath = '/projects?trash=1';

const projectsAction: ProjectRouteNoticeAction = {
  label: 'Go to projects',
  run: 'projects',
  icon: Hammer,
};
const backAction: ProjectRouteNoticeAction = {
  label: 'Go back',
  run: 'back',
  icon: ArrowLeft,
};
const retryAction: ProjectRouteNoticeAction = {
  label: 'Try again',
  run: 'retry',
  icon: RefreshCw,
  isPrimary: true,
};
const libraryAction: ProjectRouteNoticeAction = {
  label: 'Open project library',
  run: 'projects',
  icon: Hammer,
};

const closedDescription = (reason: ProjectSessionCloseReason | undefined, idleWindowMilliseconds: number): string => {
  if (reason === 'idle') {
    /* The registry's real window, as the sidebar row already states it. */
    return `Closed to save memory after ${String(Math.round(idleWindowMilliseconds / 60_000))} min idle. Its files and chats are saved.`;
  }
  if (reason === 'budget') {
    return 'Closed to free memory for other projects. Its files and chats are saved.';
  }
  if (reason === 'memory') {
    return 'Closed to save memory on this device. Its files and chats are saved.';
  }
  return 'Its files and chats are saved. Reopen it to continue where you left off.';
};

const recoveryFailure: Record<
  PendingProjectRecoveryReason,
  Omit<ProjectRouteNoticeSpec, 'tone' | 'live' | 'details'>
> = {
  'workspace-unavailable': {
    icon: Unplug,
    title: 'Setup paused',
    description: 'The project workspace is disconnected. Reconnect it and try again so Tau can finish setup.',
    actions: [retryAction, projectsAction],
  },
  'identity-conflict': {
    icon: Files,
    title: 'Folder belongs to another project',
    description: 'The directory holds different or unidentifiable content, so Tau did not finish this project.',
    actions: [{ ...libraryAction, isPrimary: true }, backAction],
  },
  'local-state-error': {
    icon: DatabaseZap,
    title: 'Local state could not be restored',
    description: "The project files were written, but Tau's local record of the project could not be restored.",
    actions: [retryAction, libraryAction],
  },
  'filesystem-error': {
    icon: TriangleAlert,
    title: 'Setup did not finish',
    description: 'Tau could not finish writing the project files. Try again, or remove it from the project library.',
    actions: [retryAction, libraryAction],
  },
};

/**
 * The copies this device holds of the project a project-id address names, when none of them is listed: those whose
 * folder is away and those that cannot be read now, each by its place (the open table), and whether another copy can
 * be downloaded: the person is signed in and their Tau Cloud listing holds the project (re-review N3).
 *
 * @public
 */
export type MissingProjectCopies = Readonly<{
  away: readonly AwayCopyEntry[];
  unknown: readonly AwayCopyEntry[];
  cloudHeld: boolean;
}>;

const showInLibraryAction: ProjectRouteNoticeAction = {
  label: 'Show in library',
  run: 'projects',
  icon: Hammer,
};
const downloadCopyAction: ProjectRouteNoticeAction = {
  label: 'Download another copy',
  run: 'download-copy',
};

/** Where the copies are, as a sentence's start. */
const copiesIn = (copies: readonly AwayCopyEntry[]): string =>
  `${copies.length === 1 ? 'Its copy on this device is in' : 'Its copies on this device are in'} ${copies
    .map((copy) => copy.place)
    .join(', ')}`;

/**
 * The open table's answer for a project-id address held only by copies the library does not list. A copy that cannot
 * be read is never called "not connected"; it says where it is and links the library. When every unlisted copy was read
 * and holds an invalid project, a refresh cannot help, so another copy is offered when the cloud holds the project
 * (N2). Copies whose folders are away offer **Reconnect**, and **Download another copy** when the cloud holds the
 * project (OQ5, N3).
 */
const heldCopiesNotice = ({ away, unknown, cloudHeld }: MissingProjectCopies): ProjectRouteNoticeSpec | undefined => {
  if (unknown.length > 0) {
    const invalidOnly = away.length === 0 && unknown.every((copy) => copy.invalid === true);
    if (invalidOnly && cloudHeld) {
      return {
        icon: FolderX,
        tone: 'neutral',
        title: 'This project can’t be opened from this device',
        description: `${copiesIn(unknown)}, and Tau can’t read it as a project. See what’s wrong in the project library, or download another copy from the cloud.`,
        actions: [{ ...showInLibraryAction, isPrimary: true }, downloadCopyAction],
      };
    }
    return {
      icon: FolderX,
      tone: 'neutral',
      title: 'This project can’t be opened right now',
      description: `${copiesIn(unknown)}, and can’t be read. Refresh the library, then try again.`,
      actions: [
        {
          label: 'Refresh',
          run: 'refresh-library',
          icon: RefreshCw,
          isPrimary: true,
        },
        showInLibraryAction,
      ],
    };
  }
  if (away.length === 0) {
    return undefined;
  }
  const unsynced = away.some((copy) => copy.unsyncedAtClose === true);
  return {
    icon: Unplug,
    tone: 'neutral',
    title: 'This project is in a folder that isn’t connected',
    description: `${copiesIn(away)}. ${
      cloudHeld
        ? 'Reconnect the folder to open it, or download another copy from the cloud.'
        : 'Reconnect the folder to open it.'
    }${unsynced ? ' That copy may hold changes that aren’t backed up.' : ''}`,
    actions: [
      { label: 'Reconnect', run: 'reconnect-copy', isPrimary: true },
      ...(cloudHeld ? [downloadCopyAction] : []),
    ],
  };
};

/**
 * The copy table: one case per state kind, and nothing else.
 *
 * @param state - What the route is showing.
 * @param idleWindowMilliseconds - The registry's idle window, for the closed-on-idle line.
 * @param connection - What names why an open failed: whether the page reads offline, and whether the project's files
 *   are still owed to this device (its cloud intent is `open`).
 * @returns The notice to render, or undefined for the editor, which is not a notice.
 * @public
 */
export const describeProjectRouteNotice = (
  state: ProjectRouteState,
  idleWindowMilliseconds: number = projectSessionIdleWindowMilliseconds,
  {
    isOffline = false,
    isCloudPending = false,
    copies,
  }: Readonly<{
    isOffline?: boolean;
    isCloudPending?: boolean;
    copies?: MissingProjectCopies;
  }> = {},
): ProjectRouteNoticeSpec | undefined => {
  switch (state.kind) {
    case 'editor': {
      return undefined;
    }
    case 'resolving': {
      /* Nothing to say yet: an empty title is what tells the renderer to show the workspace skeleton. */
      return {
        icon: Loader,
        tone: 'neutral',
        live: 'status',
        title: '',
        description: '',
        actions: [],
      };
    }
    case 'closed': {
      return {
        icon: FolderClosed,
        tone: 'neutral',
        title: 'Project closed',
        description: closedDescription(state.reason, idleWindowMilliseconds),
        actions: [{ label: 'Reopen project', run: 'reopen', isPrimary: true }],
      };
    }
    case 'session-failed': {
      /* Nobody closed this project: its open failed. The open's own words, offline or not, said once by this region
       * with its one action (Progressive Loading Policy rules 19, 21 and 22). The action reloads: code that failed to
       * load stays failed for the page's life, so a reopen in place cannot finish the open (`code-loading.ts`).
       * Offline the reload shows this notice again from the offline shell; online it opens the project. Online, the
       * session's own failure is no download (its regions are local startup, `project-session.machine.ts`), so it
       * never says the files' "download didn't finish". Offline, only a project whose files are still owed is "not on
       * this device yet"; one whose files are here failed for a cause that may be local, so it says the open failed and
       * that the page is offline. */
      const offlineCopy = isCloudPending ? projectFilesCopy('offline', undefined) : projectSessionOfflineCopy;
      const [title, description] = isOffline ? offlineCopy : projectSessionFailedCopy;
      return {
        icon: isOffline ? WifiOff : TriangleAlert,
        tone: 'neutral',
        live: 'alert',
        title,
        description,
        actions: [
          {
            label: 'Try again',
            run: 'reload',
            icon: RefreshCw,
            isPrimary: true,
          },
        ],
      };
    }
    case 'trashed': {
      return {
        icon: Trash2,
        tone: 'neutral',
        title: 'Project is in Trash',
        description: 'Its files stay in place. Restore it to reopen the editor, or delete it permanently from Trash.',
        actions: [
          { label: 'Restore project', run: 'restore', isPrimary: true },
          { label: 'Open Trash', run: 'trash-view', icon: Trash2 },
        ],
      };
    }
    case 'missing': {
      const held = copies === undefined ? undefined : heldCopiesNotice(copies);
      if (held !== undefined) {
        return held;
      }
      return {
        icon: FolderX,
        tone: 'neutral',
        title: 'Project not found',
        description:
          'There is no project at this address in this workspace. It may have been renamed, moved or removed.',
        actions: [{ ...projectsAction, isPrimary: true }, backAction],
      };
    }
    case 'conflict': {
      return {
        icon: Files,
        tone: 'neutral',
        title: 'Two folders claim this project',
        description:
          'The same project id exists in more than one directory. Resolve it in the project library before opening.',
        actions: [{ ...libraryAction, isPrimary: true }, backAction],
      };
    }
    case 'unavailable': {
      return {
        icon: Unplug,
        tone: 'soft-error',
        live: 'alert',
        title: 'Storage unavailable',
        description:
          "The location holding this project's files is not reachable. Reconnect the drive or folder, then try again.",
        actions: [retryAction, projectsAction],
      };
    }
    case 'recovering': {
      return {
        icon: Loader,
        tone: 'neutral',
        live: 'status',
        title: 'Finishing setup',
        description: "Tau is still writing this project's files. The editor opens when it is done.",
        actions: [],
      };
    }
    case 'recovery-failed': {
      return {
        tone: 'soft-error',
        live: 'alert',
        ...recoveryFailure[state.reason],
      };
    }
    case 'native-kernel': {
      return {
        icon: MonitorDown,
        tone: 'neutral',
        title: `${state.kernelName} needs Tau Desktop`,
        description:
          'This project runs native code that the web runtime does not include. Open it in Tau Desktop to continue.',
        /* The download is offered only once a non-prerelease exists (Q56, DSK-7). */
        actions: isTauDesktopReleased()
          ? [
              {
                label: 'Get Tau Desktop',
                run: 'desktop',
                icon: MonitorDown,
                isPrimary: true,
              },
              projectsAction,
            ]
          : [{ ...projectsAction, isPrimary: true }],
      };
    }
    case 'access-error': {
      return {
        icon: OctagonAlert,
        tone: 'soft-error',
        live: 'alert',
        title: "Couldn't check this project",
        description: 'Tau could not read the project library. Try again.',
        actions: [retryAction, backAction],
        details: state.error.message,
      };
    }
    case 'flush-error': {
      return {
        icon: TriangleAlert,
        tone: 'soft-error',
        live: 'alert',
        title: "Couldn't save the project view",
        description: 'The current project view was not saved before leaving. Try again before navigating on.',
        actions: [retryAction],
      };
    }
  }
};

/**
 * Restore, then let the gate re-resolve access from the library revision.
 * Nothing about the route state is patched here.
 */
const restoreFromTrash = async (
  projectManager: ReturnType<typeof useProjectManager>,
  routeKey: WorkingCopyId,
): Promise<void> => {
  try {
    await projectManager.restoreProject(routeKey);
  } catch (error) {
    toast.error('Could not restore this project');
    console.error('Error restoring project:', error);
  }
};

/** The project's session child when its close failed: it holds its slot until a reopen closes it again. */
const selectFailedSession = (
  sessions: SessionsActorRef,
  projectId: WorkingCopyId,
): ProjectSessionActorRef | undefined => {
  const { status, refs } = sessions.getSnapshot().context;
  return status[projectId]?.state === 'failed' ? refs[projectId] : undefined;
};

/**
 * Bind the table's verbs to their effects.
 *
 * @param routeKey - The project the notice is about, when it has one.
 * @returns A runner for any `NoticeActionRun`.
 * @public
 */
export const useProjectRouteNoticeActions = (
  routeKey: WorkingCopyId | undefined,
  openAddressed?: (choice: Exclude<AwayCopyChoice, undefined>) => void,
): ((run: NoticeActionRun) => void) => {
  const navigate = useNavigate();
  const sessions = useSessions();
  const { focus } = useFocus();
  const projectManager = useProjectManager();
  const retry = useContext(ProjectRouteRetryContext);

  return useCallback(
    (run: NoticeActionRun): void => {
      switch (run) {
        case 'reopen': {
          if (routeKey !== undefined) {
            /* A session whose close failed holds its slot, and an open of it is only a touch: the reopen closes it
             * and opens it again as one action (programme control's ruling on a failed child, a named change). */
            const failed = selectFailedSession(sessions, routeKey);
            if (failed !== undefined) {
              sessions.send({ type: 'close', routeKey, reason: 'user' });
              /* The person already chose Reopen on a closed project: a failed child that still lists runs (its
               * cancellation was refused) would otherwise wait in `closing.asking` for a dialog nobody shows. */
              failed.send({ type: 'confirmClose' });
            }
            /* A person's open goes through focus, which re-sends the request it kept for the project (D7, S39). */
            focus.send({ type: 'openRequested', routeKey });
          }
          return;
        }
        case 'restore': {
          if (routeKey !== undefined) {
            void restoreFromTrash(projectManager, routeKey);
          }
          return;
        }
        case 'retry': {
          retry();
          return;
        }
        case 'reload': {
          globalThis.location.reload();
          return;
        }
        case 'back': {
          void navigate(-1);
          return;
        }
        case 'projects': {
          void navigate(projectsPath);
          return;
        }
        case 'trash-view': {
          void navigate(projectsTrashPath);
          return;
        }
        case 'desktop': {
          globalThis.open(tauDesktopDownloadUrl, '_blank', 'noopener,noreferrer');
          return;
        }
        case 'reconnect-copy': {
          openAddressed?.('reconnect');
          return;
        }
        case 'download-copy': {
          openAddressed?.('download');
          return;
        }
        case 'refresh-library': {
          void projectManager.refreshWorkspaceCatalog();
        }
      }
    },
    [focus, navigate, openAddressed, routeKey, projectManager, retry, sessions],
  );
};

/** The pane header's label: the project by name, or the address that resolved to nothing. */
const noticeHeading = (state: ProjectRouteState): string => {
  if ('project' in state) {
    return state.project.name;
  }
  if (state.kind === 'missing' && state.slugs !== undefined) {
    return `${state.slugs.workspaceSlug}/${state.slugs.projectSlug}`;
  }
  return '';
};

/**
 * Render the notice for a non-editor project-route state.
 *
 * The route sets `enablePageHeader: false`, so this header owns the only
 * sidebar trigger on mobile.
 *
 * @param properties - The state the gate derived.
 * @returns The notice, or undefined for the editor state.
 * @public
 */
export const ProjectRouteNotice = ({ state }: { readonly state: ProjectRouteState }): React.JSX.Element | undefined => {
  const segment = state.kind === 'missing' ? state.slugs?.projectSlug : undefined;
  /* The address names a project through the row its key names, or as a migrated row's own key; never by a guess. */
  const addressed = segment === undefined ? undefined : cloudProjectOf(segment);
  return addressed === undefined ? (
    <RouteNotice state={state} />
  ) : (
    <AddressedProjectNotice state={state} projectId={addressed} />
  );
};

/**
 * A project-id address that resolved to nothing: the open table's answer when this device holds copies of the project
 * that the library does not list, and "not found" otherwise.
 */
function AddressedProjectNotice({
  state,
  projectId,
}: {
  readonly state: ProjectRouteState;
  readonly projectId: ProjectId;
}): React.JSX.Element | undefined {
  const { projects, awayCopies, unknownCopies } = useProjects({ scope: 'all' });
  const { getProjectLibraryState } = useProjectManager();
  /* Another copy comes from Tau Cloud only for a signed-in person whose listing holds the project (N3). */
  const account = useRevisionSessionUser()?.id;
  const { projects: cloudProjects, isSettled: isCloudSettled } = useCloudProjects();
  const cloudEntry =
    account !== undefined && isCloudSettled
      ? cloudProjects.find((entry) => entry.id === projectId && entry.cloudState !== 'deleting')
      : undefined;
  /* The person chose on the notice, so the verb takes that choice instead of asking. */
  const open = useOpenCloudProject(useCallback<AskAwayCopy>(async () => undefined, []));
  const away = awayCopies.filter((copy) => copy.projectId === projectId);
  const unknown = unknownCopies.filter((copy) => copy.projectId === projectId);
  /* The folder **Reconnect** asks for, found before the click: a browser grants a folder only within the click, so its
   * request must start before anything is awaited (N5). */
  const awayKeys = away.map((copy) => copy.workingCopyId).join(',');
  const [folder, setFolder] = useState<FileSystemDirectoryHandle | undefined>();
  useEffect(() => {
    const effect = { isCurrent: true };
    const keys = new Set(awayKeys.split(','));
    // async-iife: bootstrap -- the effect reads the device's rows and handles, and keeps none it finds stale.
    void (async (): Promise<void> => {
      const rows = await getWorkingCopiesOfProject(projectId).catch(() => []);
      const ordered = await awayRowsByRecency(
        rows.filter((row) => keys.has(row.workingCopyId)),
        getProjectLibraryState,
      );
      const found = await firstGrantableFolder(ordered);
      if (effect.isCurrent) {
        setFolder(found);
      }
    })();
    return () => {
      effect.isCurrent = false;
    };
  }, [awayKeys, getProjectLibraryState, projectId]);
  /* The stub's name until the open pull brings the project's own; the copy's directory names it meanwhile. */
  const name = cloudEntry?.name ?? (away[0] ?? unknown[0])?.place.split('/').at(-1) ?? 'This project';
  const openAddressed = useCallback(
    (chosen: Exclude<AwayCopyChoice, undefined>): void => {
      /* Before any await, within the click (N5). No folder to ask for sends the person where folders are managed. */
      const granted =
        chosen === 'reconnect' ? (folder === undefined ? Promise.resolve(false) : requestFolderNow(folder)) : undefined;
      // async-iife: bootstrap -- a click starts the open, which reports its own failure.
      void (async (): Promise<void> => {
        try {
          await open(cloudEntry ?? { id: projectId, name, role: 'owner' }, {
            chosen,
            ...(granted === undefined ? {} : { granted }),
          });
        } catch (error) {
          toast.error(error instanceof Error ? error.message : 'Could not open this project');
        }
      })();
    },
    [cloudEntry, folder, name, open, projectId],
  );
  /* A copy in Trash does not answer the address while a copy elsewhere may hold it outside Trash (N4). */
  const held =
    !projects.some((project) => project.projectId === projectId && project.deletedAt === undefined) &&
    (away.length > 0 || unknown.length > 0);
  return (
    <RouteNotice
      state={state}
      {...(held
        ? {
            copies: { away, unknown, cloudHeld: cloudEntry !== undefined },
            openAddressed,
          }
        : {})}
    />
  );
}

/**
 * The notice for a route state, with the open table's answer for an address held only by copies the library does not
 * list.
 */
function RouteNotice({
  state,
  copies,
  openAddressed,
}: {
  readonly state: ProjectRouteState;
  readonly copies?: MissingProjectCopies;
  readonly openAddressed?: (choice: Exclude<AwayCopyChoice, undefined>) => void;
}): React.JSX.Element | undefined {
  const sessions = useSessions();
  const isMobile = useIsMobile();
  const routeKey = 'routeKey' in state ? state.routeKey : undefined;
  const runAction = useProjectRouteNoticeActions(routeKey, openAddressed);
  const isOnline = useNetworkConnectivity();
  /* The files are still owed to this device: the same signal the status control reads (`project-navigation.tsx`). */
  const isCloudPending = useTauCloudIntent(routeKey) === 'open';
  const spec = describeProjectRouteNotice(state, sessions.getSnapshot().context.idleWindowMilliseconds, {
    isOffline: !isOnline,
    isCloudPending,
    ...(copies === undefined ? {} : { copies }),
  });

  if (spec === undefined) {
    return undefined;
  }

  const heading = noticeHeading(state);
  const isProgressOnly = spec.title === '';

  /* Nothing to say yet, so this is the workspace arriving, not a notice about it: the workspace frame above shows
   * through, as it does under every gate that follows, rather than a spinner and a header that both vanish. */
  if (isProgressOnly) {
    return <WorkspaceOpening />;
  }

  return (
    <div data-slot='project-route-notice' className='flex h-full min-h-0 flex-col bg-background'>
      <header
        className={cn(
          'flex h-9 shrink-0 items-center gap-1 border-b bg-sidebar pr-1 pl-2 text-sm font-medium text-muted-foreground',
          // Same clearance the page header takes under the fixed titlebar controls.
          'md:sidebar-closed:pl-(--titlebar-controls-width)',
          isMobile && 'h-10',
        )}
      >
        {isMobile ? <SidebarTrigger /> : null}
        {heading === '' ? null : <span className='truncate'>{heading}</span>}
      </header>
      <div className='flex min-h-0 flex-1 flex-col' role={spec.live} aria-busy={spec.live === 'status' || undefined}>
        <PanelEmptyState
          icon={spec.icon}
          iconClassName={cn(spec.tone === 'soft-error' && 'text-feature')}
          title={spec.title}
          description={spec.description}
          /* D2: PanelEmptyState's own mt-3 is tuned for small panes; a full route surface needs more air. */
          className='p-6 [&_[data-slot=panel-empty-state-copy]]:mt-6'
        >
          <div className='flex w-full max-w-sm flex-col items-center gap-4'>
            {spec.actions.length > 0 ? (
              <div className='flex flex-wrap items-center justify-center gap-2'>
                {spec.actions.map((action) => (
                  <Button
                    key={action.label}
                    type='button'
                    variant={action.isPrimary === true ? 'default' : 'outline'}
                    onClick={() => {
                      runAction(action.run);
                    }}
                  >
                    {action.icon ? <action.icon /> : null}
                    {action.label}
                  </Button>
                ))}
              </div>
            ) : null}
            {spec.details === undefined ? null : (
              <Collapsible className='w-full'>
                <CollapsibleTrigger asChild>
                  <Button type='button' variant='ghost' size='xs' className='text-muted-foreground'>
                    Details
                  </Button>
                </CollapsibleTrigger>
                <CollapsibleContent>
                  <pre className='mt-2 max-h-40 overflow-auto rounded-md border bg-muted/30 p-2 text-left font-mono text-xs whitespace-pre-wrap text-muted-foreground'>
                    {spec.details}
                  </pre>
                </CollapsibleContent>
              </Collapsible>
            )}
          </div>
        </PanelEmptyState>
      </div>
    </div>
  );
}
