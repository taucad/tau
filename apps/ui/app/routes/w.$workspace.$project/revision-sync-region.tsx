import type { ProjectId, WorkingCopyId } from '@taucad/project-core/project-id';
import type { GithubConnectionId } from '@taucad/types/github-connection-id';
import { GithubRepositoryWriteSettings } from '#components/github/github-repository-write-settings.js';
import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import {
  CircleAlert,
  Cloud,
  CloudAlert,
  CloudOff,
  ExternalLink,
  GitBranch,
  RefreshCw,
  RotateCw,
  Unplug,
  WifiOff,
} from 'lucide-react';
import { Link } from 'react-router';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@taucad/ui/components/alert-dialog';
import { Button, buttonVariants } from '@taucad/ui/components/button';
import { Popover, PopoverContent, PopoverTrigger } from '@taucad/ui/components/popover';
import { Input } from '@taucad/ui/components/input';
import { Label } from '@taucad/ui/components/label';
import { RadioGroup, RadioGroupItem } from '@taucad/ui/components/radio-group';
import { cn } from '@taucad/ui/utils/cn';
import { githubRepositoryIdSchema, gitRemoteUrlProblem, isCeilingRefusal, isGithubRemoteUrl } from '@taucad/revisions';
import type {
  GithubRepositoryId,
  RemoteFacet,
  RemoteRefusedReplacement,
  SyncFacet,
  SyncFailureReason,
} from '@taucad/revisions';
/* The machine's own subpath: `SyncFailureReason` is not on the package barrel,
   and a second copy of the union here would be exactly the dual vocabulary the
   contract forbids (§3). */
import { CommercialUpgradeLabel } from '#cloud/commercial-features.js';
import type { PlanWait } from '#cloud/plan-facts.types.js';
import { GithubRepositoryPicker, useGithubConnectionAvailable } from '#components/github/github-repository-picker.js';
import {
  configureGithubAccess,
  githubConnections,
  githubErrorMessage,
  GithubRequestError,
} from '#lib/github-connections.js';
import type { GithubRepository } from '#lib/github-connections.js';
import { githubProjectBinding } from '@taucad/ui-core/lib/github-project-binding';
import { formatStorageLimit } from '@taucad/billing';
import { ENV } from '#environment.config.js';
import { Spinner } from '@taucad/ui-kit/components/spinner';
import { SwitchRow } from '@taucad/ui/components/switch';
import { useSharedCount } from '#routes/w.$workspace.$project/revision-collaborators.js';
import { ActionButton } from '@taucad/ui/components/actions';
import { describeRevisionFailure } from '@taucad/ui-core/lib/revision-failure-copy';
import {
  cloudUnavailableSentence,
  engineUnavailableSentence,
  engineWaitingSentence,
  showsEngineState,
  asksTauSignIn,
  backupCopy,
  isGithubRemote,
} from '#routes/w.$workspace.$project/revision-vocabulary.js';
import type { RevisionWhere } from '#routes/w.$workspace.$project/revision-vocabulary.js';
import { isSyncReadOnly } from '#hooks/use-cloud-projects.js';
import type { ProjectAccessRole } from '#hooks/use-cloud-projects.js';

/** Which remote a person can pick. @public */
export type RemoteChoice = 'none' | 'tau' | 'git';

type PendingConnection =
  | Readonly<{ kind: 'tau' }>
  | Readonly<{ kind: 'git'; url: string }>
  | Readonly<{ kind: 'github'; connectionId: GithubConnectionId; repository: GithubRepository }>;

export type RevisionSyncRegionProps = {
  /** The remote facet from the project's `RevisionStatus` projection. */
  readonly remote: RemoteFacet;
  /**
   * Whether this project is backed up, from the same projection (S26, W13).
   *
   * Settled values only, and the row says the same thing the header chip says —
   * one facet, two renderers, because two readers of two sources would
   * eventually disagree in front of the person.
   */
  readonly sync: SyncFacet;
  readonly onConnect: (
    kind: RemoteChoice,
    url?: string,
    options?: Readonly<{
      authorization?: string;
      provider?: 'github';
      repositoryId?: GithubRepositoryId;
      connectionId?: GithubConnectionId;
      generation?: number;
      expiresAt?: string;
      fetchOnly?: boolean;
    }>,
  ) => void | Promise<void>;
  readonly onDisconnect: () => void;
  readonly onCancel: () => void;
  readonly onSync: () => void;
  readonly onPushGithub?: () => Promise<void>;
  // oxlint-disable-next-line react-js/boolean-prop-naming -- mirrors the persisted project manifest field `syncChats`.
  readonly syncChats: boolean;
  readonly onSyncChatsChange: (enabled: boolean) => void;
  /**
   * Whether this account may back a project up at all (N4).
   *
   * Read once by the pane from `useCommercialFeatures`, because this component
   * is presentational and a plan is a session fact, not a projection fact. The
   * default is "entitled", which is what a self-host build always answers.
   */
  // oxlint-disable-next-line react-js/boolean-prop-naming -- mirrors the `useCommercialFeatures()` entitlement field.
  readonly canSyncFiles?: boolean;
  /**
   * Take the owner to the plan surface; the pane supplies it only when a larger
   * plan exists, so an owner on the top tier and a self-host build are offered
   * none (D17).
   */
  readonly onUpgrade?: () => void;
  /**
   * The account's Tau Cloud allowance, when the plan is known (D16): the Tau
   * Cloud choice says what is included instead of what is withheld.
   */
  readonly storageLimitBytes?: number;
  /**
   * The plan has not resolved (adaptive app deployment mode C2, I3, I15): the Tau option keeps its preselection but
   * cannot be confirmed, and says which wait it is; Git destinations stay usable. No allowance, gate label or upgrade.
   */
  readonly planWait?: Readonly<{ wait: PlanWait; retry: () => void }>;
  /** Where *Sign in* goes when the remote answered 401 (N3). */
  readonly signInHref?: string;
  /**
   * What this account may do with the Tau Cloud project (D27).
   *
   * Read from `GET /v1/projects` by the pane, because a role is an account fact
   * and not a projection fact. `revoked` is a settled listing that no longer
   * names the project — deletion and removed access both produce this result.
   * `undefined` is nothing known at all, and folds every affordance away.
   */
  readonly role?: ProjectAccessRole;
  /**
   * The viewer is signed out of Tau, so this device withholds its GitHub
   * credential and a refusal asks for *Sign in*, not GitHub (D100).
   */
  readonly isSignedOut?: boolean;
  /**
   * The project id: the owner's collaborator surface needs it, and so does a
   * moved GitHub repository, whose binding it keys (D11).
   */
  readonly projectId?: WorkingCopyId;
  /**
   * The Tau Cloud project the open copy holds, when it is known: the owner's collaborator count is read by it, never by
   * the route key in `projectId` (route-key cloud identity S2). Unknown, no count is read.
   */
  readonly cloudProjectId?: ProjectId;
  /**
   * The projection has named the line (HQ7). Until it has, Change backup and
   * Disconnect wait: a verb offered over a checkout nobody has located yet could
   * only fail after the gesture.
   */
  readonly isLineKnown?: boolean;
  /** The branch the pane is on, which *Open on GitHub* opens; the repository root when absent (D92). */
  readonly branch?: string;
  readonly className?: string;
};

/**
 * What the *reconnect* row says, keyed on whose credential was refused (D18).
 *
 * The remote's own sentence wins wherever it sent one (rule 19). A github.com
 * address linked anonymously has no connection to renew, so it is pointed at
 * connecting GitHub instead (ruling G2).
 *
 * @param remote - The connection in `reconnectRequired`.
 * @returns The sentence to show.
 */
const reconnectCopy = (remote: RemoteFacet): string => {
  if (remote.provider === 'github') {
    return remote.error ?? 'Your GitHub connection needs to be renewed.';
  }
  if (isGithubRemote(remote)) {
    return 'GitHub needs a connected account to reach this repository. Reconnect GitHub, then pick it from your repositories.';
  }
  /* D94: every other Git remote is anonymous, so it had no saved credentials to reject. */
  return (
    remote.error ?? 'This Git host asked for a sign-in Tau doesn’t have, or there’s no repository at this address.'
  );
};

/**
 * The one action a failure class implies (N3).
 *
 * Keyed on the machine's own `reason`, never on the sentence: the text is the
 * server's and changes with it, while the class is a contract (contract §3).
 * `Open History` is deliberately absent — this *is* History.
 *
 * @param reason - The failure class the sync machine recorded.
 * @param remote - The connection, so a credential problem names its provider.
 * @param viewer - The viewer's relationship to the project, which decides whether a plan action is
 *   theirs, and whether they are signed out of Tau, which makes a GitHub refusal a sign-in (D100).
 * @returns Which action to render, or `undefined` when there is nothing to do.
 */
const syncFailureAction = (
  { reason, error }: Readonly<{ reason?: SyncFailureReason | undefined; error?: string | undefined }>,
  remote: RemoteFacet,
  { role, isSignedOut }: Pick<RevisionWhere, 'role' | 'isSignedOut'> = {},
): 'signIn' | 'upgrade' | 'reconnectGithub' | 'moved' | 'syncNow' | 'retry' | undefined => {
  switch (reason) {
    case 'unauthorized': {
      /* Only Tau Cloud is reached with this device's own session, and GitHub only once signed in (D18, D100). */
      return asksTauSignIn({ reason }, remote, isSignedOut)
        ? 'signIn'
        : isGithubRemote(remote)
          ? 'reconnectGithub'
          : 'retry';
    }
    /* D17: a plan is the owner's to change. A collaborator's refusal is the
       owner-directed sentence alone; an owner with no larger plan gets none
       either, because the pane withholds `onUpgrade` and the file list is what
       they can act on. D20's ceiling is the same on every plan, so it offers
       no plan action to anyone (RV-W8 F2). */
    case 'notEntitled':
    case 'quota': {
      return role === 'write' || role === 'read' || isCeilingRefusal(error) ? undefined : 'upgrade';
    }
    case 'forbidden':
    case 'notFound': {
      return isGithubRemote(remote) ? 'reconnectGithub' : 'retry';
    }
    /* D11: only the proxy's refused GitHub redirect raises this class. */
    case 'moved': {
      return 'moved';
    }
    /* A plan cannot carry large files to a Git remote (D18): the sentence names
       the files to move, and the push is tried again once they are gone. */
    /* The engine states too (I8): *Try again* makes one real attempt even while the host waits git out (M4 M2 (b)). */
    case 'largeFiles':
    case 'rejected':
    case 'offline':
    case 'engineWaiting':
    case 'engineUnavailable': {
      return 'syncNow';
    }
    case 'unknown': {
      return 'retry';
    }
    default: {
      return undefined;
    }
  }
};

/**
 * The one action a refused replacement implies (R2, rule 19).
 *
 * The refusal is the new remote's, so the kept remote's own fixes (*Reconnect
 * GitHub*, *Sync now*) do not apply: a plan refusal is the plan's action, and
 * anything else is picking a backup again.
 *
 * @param refusal - What the new remote answered.
 * @param remote - The connection that stayed.
 * @param viewer - The viewer's relationship to the project, which decides whether a plan action is theirs.
 * @returns Which action to render, or `undefined` when there is nothing to do.
 */
const refusedReplacementAction = (
  refusal: RemoteRefusedReplacement,
  remote: RemoteFacet,
  viewer: Pick<RevisionWhere, 'role' | 'isSignedOut'>,
): ReturnType<typeof syncFailureAction> =>
  refusal.reason === 'notEntitled' || refusal.reason === 'quota' ? syncFailureAction(refusal, remote, viewer) : 'retry';

const connectingCopy = (remote: RemoteFacet): string =>
  remote.phase === 'disconnecting' ? 'Disconnecting…' : remote.kind === 'tau' ? 'Starting backup…' : 'Connecting…';

/**
 * The most specific true name for a Git remote (R3).
 *
 * A GitHub repository is its `owner/name`; any other host is named with its
 * path too (`gitlab.example.com/o/r`), because two repositories on one host
 * would otherwise read as the same backup in a *Replace* confirmation.
 *
 * @param url - The remote's address.
 * @param github - Whether the address is a GitHub repository.
 * @returns The name to show.
 */
const gitRemoteLabel = (url: string | undefined, github = false): string => {
  if (url === undefined) {
    return github ? 'GitHub repository' : 'Git repository';
  }
  try {
    const parsed = new URL(url);
    const path = parsed.pathname.replaceAll(/^\/+|\/+$/gu, '').replace(/\.git$/u, '');
    return path === '' ? parsed.host : github ? path : `${parsed.host}/${path}`;
  } catch {
    return github ? 'GitHub repository' : 'Git repository';
  }
};

/**
 * What Tau is about to ask for, in the words of the thing being asked (A18).
 *
 * The sentence is written before the consent screen appears, never after, and
 * it names the authority rather than the mechanism: a person deciding whether
 * to grant `repo` is deciding whether Tau may read their private repositories.
 *
 * @param githubAvailable - `false` when this deployment has no GitHub
 *   connection, so there is no picker to point at (D8).
 * @returns The sentence to show under the field.
 */
const authoritySentence = (githubAvailable: boolean | undefined): string =>
  githubAvailable === false
    ? 'Tau doesn’t sign in to a repository added by address, so a GitHub address here is read-only.'
    : 'Tau doesn’t sign in to a repository added by address, so a GitHub address here is read-only. Pick it from GitHub above for private repositories or to back up to it.';

/**
 * *Available on Pro*, with the route the rest of the app already uses (N4).
 *
 * Only an account the plan refuses sees it; an entitled account, Free
 * included, is told its allowance instead (D16).
 *
 * @param props - The upgrade verb the pane supplied, when this build has one.
 * @returns The label, or nothing on a build with no plans to sell.
 */
/**
 * What an unresolved plan says beside the Tau option (adaptive app deployment mode C2, I15): checking for at most one
 * deadline, then a stated "can't check" with Retry and the way to Settings' notice; in safe mode, that it is off.
 */
function PlanWaitNote({ wait, onRetry }: { readonly wait: PlanWait; readonly onRetry: () => void }): React.JSX.Element {
  if (wait === 'checking') {
    return <span className='text-xs text-muted-foreground'>Checking your plan</span>;
  }
  if (wait === 'safe-mode') {
    return <span className='text-xs text-muted-foreground'>Not available in safe mode</span>;
  }
  return (
    <span className='text-xs text-muted-foreground'>
      Tau backup isn’t available right now: Tau can’t check your plan with this server.{' '}
      <Button type='button' variant='link' size='inline' onClick={onRetry}>
        Retry
      </Button>{' '}
      <Button asChild variant='link' size='inline'>
        <Link to='?settings=billing'>Settings</Link>
      </Button>
    </span>
  );
}

function PlanGate({ onUpgrade }: { readonly onUpgrade: (() => void) | undefined }): React.JSX.Element | undefined {
  if (onUpgrade === undefined) {
    return undefined;
  }
  return (
    <span className='text-xs text-muted-foreground'>
      <Button type='button' variant='link' size='inline' onClick={onUpgrade}>
        Available on Pro · <CommercialUpgradeLabel />
      </Button>
    </span>
  );
}

/**
 * The *Git remote* half of the choice: an address, a visibility, and what
 * connecting will ask GitHub for.
 *
 * Its own component because the region is the one file W13 also edits, and a
 * self-contained block is the difference between two lanes reading one
 * 29-branch function and two small ones (review R12).
 *
 * @param props - The address so far, the visibility, and the three callbacks.
 * @returns The form.
 */
function GitRemoteForm({
  url,
  onUrlChange,
  onConnect,
}: {
  readonly url: string;
  readonly onUrlChange: (url: string) => void;
  readonly onConnect: () => void;
}): React.JSX.Element {
  /* P50: what this deployment allows, read from the page's own environment —
   * the server never tells the page to relax a client-side guard. */
  const allowPrivate = ENV.TAU_GIT_REMOTE_ALLOW_PRIVATE;
  const githubAvailable = useGithubConnectionAvailable();
  const problem = url === '' ? undefined : gitRemoteUrlProblem(url, { allowPrivate });
  return (
    <div className='flex flex-col gap-2'>
      <Label htmlFor='remote-git-url' className='text-sm font-normal'>
        Repository address
      </Label>
      <Input
        id='remote-git-url'
        type='url'
        inputMode='url'
        placeholder='https://github.com/owner/repository.git'
        value={url}
        aria-describedby='remote-git-authority'
        aria-invalid={problem === undefined ? undefined : true}
        onChange={(event) => {
          onUrlChange(event.target.value);
        }}
      />
      <p id='remote-git-authority' className='text-xs text-muted-foreground'>
        {authoritySentence(githubAvailable)}
      </p>
      {/*
        Large objects do not cross this wire, and the port refuses the push by
        name before anything is offered (P20). Saying so here is the difference
        between a person choosing Tau Cloud now and meeting `LFS_REMOTE_UNSUPPORTED`
        at the first push.
      */}
      <p className='text-xs text-muted-foreground'>
        GitHub repositories picked above keep large files in GitHub’s Git LFS storage. Other Git hosts may not accept
        large files.
      </p>
      {problem === undefined ? undefined : (
        <p role='alert' className='text-sm'>
          {problem}
        </p>
      )}
      <Button size='sm' className='self-start' disabled={url === '' || problem !== undefined} onClick={onConnect}>
        Connect
      </Button>
    </div>
  );
}

/**
 * *Repository moved* (D11).
 *
 * The API's git proxy will not follow a renamed or transferred repository with
 * the project's credential, so the repository is looked up again by its stable
 * id on the connection it was picked from. A new address is offered, and the
 * remote is re-pointed only once the person confirms it (policy rule 11).
 *
 * D99: GitHub serves a renamed repository's old address to an authorized git
 * client without redirecting, so a rename never fails a sync. A healthy GitHub
 * row asks too, with no sentence, and says nothing until the address differs.
 *
 * @param props - The project, the remote's own sentence (none on a healthy
 *   row), the re-point verb and the fallback action for when there is no new
 *   address to offer.
 * @returns The row, or nothing on a healthy row whose address still holds.
 */
function MovedRepository({
  projectId,
  sentence,
  onUpdate,
  fallback,
}: {
  readonly projectId: WorkingCopyId | undefined;
  readonly sentence: string | undefined;
  readonly onUpdate: (connectionId: GithubConnectionId, repository: GithubRepository) => void;
  readonly fallback: ReactNode;
}): React.JSX.Element | undefined {
  const binding = projectId === undefined ? undefined : githubProjectBinding.get(projectId);
  const lookup = useQuery({
    queryKey: ['github', 'repository', binding?.connectionId, binding?.repositoryId],
    enabled: binding !== undefined,
    retry: false,
    queryFn: async () =>
      binding === undefined ? undefined : githubConnections.repository(binding.connectionId, binding.repositoryId),
  });
  const [confirming, setConfirming] = useState(false);
  /* The confirmation's buttons unmount on *Keep*; focus returns to *Use new address*. */
  const [kept, setKept] = useState(false);
  const moved = lookup.data !== undefined && lookup.data.cloneUrl !== binding?.repositoryUrl ? lookup.data : undefined;
  if (binding === undefined || moved === undefined) {
    if (sentence === undefined) {
      return undefined;
    }
    return (
      <span className='flex flex-wrap items-center gap-2 text-xs'>
        <span className='min-w-0 flex-1'>{lookup.isError ? githubErrorMessage(lookup.error) : sentence}</span>
        {fallback}
      </span>
    );
  }
  if (confirming) {
    return (
      <div className='flex flex-col gap-2'>
        <p className='text-sm'>{`Back up to ${moved.fullName} from now on? Your history stays on this device.`}</p>
        <div className='flex flex-wrap items-center gap-2'>
          <Button
            autoFocus
            size='sm'
            onClick={() => {
              setConfirming(false);
              onUpdate(binding.connectionId, moved);
            }}
          >
            Use new address
          </Button>
          <Button
            size='sm'
            variant='ghost'
            onClick={() => {
              setConfirming(false);
              setKept(true);
            }}
          >
            Cancel
          </Button>
        </div>
      </div>
    );
  }
  return (
    <span className='flex flex-wrap items-center gap-2 text-xs'>
      <span className='min-w-0 flex-1'>{`This repository moved to ${moved.fullName}.`}</span>
      <Button
        autoFocus={kept}
        size='xs'
        variant='outline'
        onClick={() => {
          setConfirming(true);
        }}
      >
        Use new address
      </Button>
    </span>
  );
}

/**
 * The backup line — the History pane's last line (C4; S26, S34, S35).
 *
 * One line says where the backup is and how it is doing, a second says why
 * and offers the fix, and **Manage** holds the rest. No card and no Details
 * (M8); Collaborators lives in Share (Q5). Disconnecting is the one
 * action that asks first (I11).
 *
 * Presentational on purpose: it takes the projection's remote facet and three
 * callbacks, so the pane can render it, a test can script it, and nothing here
 * mounts a revision actor (which is what made earlier revision components hang
 * in jsdom). The one GitHub step it owns is minting the picked repository's
 * token; consent itself is a full-page navigation the picker starts (D28).
 *
 * The copy names the authority a connection asks for before it asks (A18), the
 * storage row reads as a plan rather than as LFS (EQ7), and a refused push
 * names the files rather than a number (D16).
 *
 * @param props - The facet and the three verbs.
 * @returns The backup line.
 */
export function RevisionSyncRegion({
  remote,
  sync,
  onConnect,
  onDisconnect,
  onCancel,
  onSync,
  onPushGithub,
  syncChats,
  onSyncChatsChange,
  canSyncFiles = true,
  onUpgrade,
  storageLimitBytes,
  planWait,
  signInHref,
  role,
  isSignedOut,
  projectId,
  cloudProjectId,
  isLineKnown = true,
  branch,
  className,
}: RevisionSyncRegionProps): React.JSX.Element {
  const githubBinding = projectId === undefined ? undefined : githubProjectBinding.get(projectId);
  const busy = remote.phase === 'connecting' || remote.phase === 'disconnecting';
  /*
   * A `read` collaborator is fetch-only for exactly the reason a read-only
   * GitHub link is: the push would be refused. The shared predicate, so this
   * region and the command palette can never disagree about it (F1).
   */
  const readOnly = isSyncReadOnly(remote, role);
  /* The radio is a *choice*, and picking *Git remote* asks a question rather
   * than connecting: there is no remote until an address has been typed. Until
   * somebody picks, the projection is the answer — so a reopened project shows
   * what it is actually connected to. */
  const [picked, setChoice] = useState<RemoteChoice | undefined>(undefined);
  const choice = picked ?? remote.kind;
  const [url, setUrl] = useState(remote.kind === 'git' ? (remote.url ?? '') : '');
  const [confirmingDisconnect, setConfirmingDisconnect] = useState(false);
  const [pendingConnection, setPendingConnection] = useState<PendingConnection>();
  /* A project on this device only shows its line and Back up; the chooser opens from there (C2). */
  const [changingBackup, setChangingBackup] = useState(remote.phase !== 'connected' && remote.phase !== 'none');
  const [reconnecting, setReconnecting] = useState(false);
  /* A connect in flight from this region: *Replace backup* waits for it. */
  const [committing, setCommitting] = useState(false);
  const [shouldConnect, setShouldConnect] = useState(false);
  const handleConnectRequest = (): void => {
    setShouldConnect(false);
  };
  const viewer = { role, isSignedOut };
  const syncState = backupCopy(sync, viewer, remote);
  const failureAction = syncFailureAction(sync, remote, viewer);
  /* W2a: a damaged cloud copy is terminal; the client has nothing to offer but the truth (I12). */
  /* I8: the engine states are said in the page's words only; offline says why first and the engine waits (M2 (f)). */
  const isEngineReason = sync.reason === 'engineUnavailable' || sync.reason === 'engineWaiting';
  const failureSentence =
    sync.reason === 'damaged'
      ? describeRevisionFailure('backup', 'REMOTE_DAMAGED').description
      : isEngineReason
        ? showsEngineState(sync)
          ? sync.reason === 'engineUnavailable'
            ? engineUnavailableSentence
            : engineWaitingSentence
          : undefined
        : sync.error;
  const manageRef = useRef<HTMLButtonElement>(null);
  const backUpRef = useRef<HTMLButtonElement>(null);
  const [isManaging, setIsManaging] = useState(false);
  /* Manage is 288 px, or the pane's width less its inset when the pane is narrower (C2). */
  const [manageWidth, setManageWidth] = useState<number>();
  const openManage = (isOpen: boolean): void => {
    if (isOpen) {
      const line = manageRef.current?.closest('[data-slot="backup-line"]');
      setManageWidth(line === null || line === undefined ? undefined : Math.min(288, line.clientWidth - 16));
    }
    setIsManaging(isOpen);
  };
  /* A fetch-only link can still be changed for a writable one; a view-only or removed collaborator cannot. */
  const canManage = role !== 'read' && role !== 'revoked' && isLineKnown;
  /* Backup is continuous, so only GitHub's fetch is a verb of its own; Try again follows a failure (M8). */
  const canSyncNow = role !== 'revoked' && ['manual', 'failed', 'queued'].includes(sync.state);
  /*
   * One renderer for rule 19's action, because there are now two surfaces that
   * must offer exactly one: the Sync row's refused push, and a refused connect.
   * They differ only in what *Retry* does — a push retries the push, a connect
   * reopens the draft — so that is the one parameter.
   */
  const renderFailureAction = (
    action: ReturnType<typeof syncFailureAction>,
    onRetry: () => void = onSync,
  ): ReactNode => {
    switch (action) {
      case 'signIn': {
        return signInHref === undefined ? undefined : (
          <Button asChild size='xs' variant='outline'>
            <Link to={signInHref}>Sign in</Link>
          </Button>
        );
      }
      case 'upgrade': {
        return onUpgrade === undefined ? undefined : (
          <Button size='xs' variant='outline' onClick={onUpgrade}>
            <CommercialUpgradeLabel />
          </Button>
        );
      }
      /* Where there is no new address to offer, picking the repository again is the fix. */
      case 'moved':
      case 'reconnectGithub': {
        return (
          <ActionButton
            verb='Reconnect GitHub'
            icon={GitBranch}
            disabled={reconnecting}
            onClick={() => {
              void reconnectGithub();
            }}
          />
        );
      }
      case 'syncNow': {
        return <ActionButton verb='Try again' icon={RefreshCw} onClick={onSync} />;
      }
      case 'retry': {
        return <ActionButton verb='Try again' icon={RotateCw} onClick={onRetry} />;
      }
      default: {
        return undefined;
      }
    }
  };
  const [connectionError, setConnectionError] = useState<string | undefined>(undefined);
  const percentage =
    remote.storage === undefined || remote.storage.quota <= 0
      ? 0
      : Math.min((remote.storage.used / remote.storage.quota) * 100, 100);

  /* Symmetric on purpose (C9): the draft is open exactly while there is no
   * settled connection. An effect that only ever *closed* it left a connection
   * that fell out of `connected` rendering three radios and no verb at all —
   * no Connect, no Cancel, no summary — with focus on `<body>`. */
  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- C9: the draft mirrors the external connection phase, which no render-time derivation sees.
    setChangingBackup(remote.phase !== 'connected' && remote.phase !== 'none');
    if (remote.phase === 'connected') {
      setChoice(undefined);
    }
  }, [remote.phase]);

  /* D92: *Open on GitHub* opens the branch, each segment encoded and its separators kept. */
  const branchPath =
    branch === undefined
      ? ''
      : `/tree/${branch
          .split('/')
          .map((segment) => encodeURIComponent(segment))
          .join('/')}`;
  /* Rule 10: the label form (`Cloud`) is never the sentence form (`the cloud`). */
  const connectedRemoteLabel = remote.kind === 'tau' ? undefined : gitRemoteLabel(remote.url, isGithubRemote(remote));
  const connectedLabel = connectedRemoteLabel ?? 'Cloud';
  const connectedName = connectedRemoteLabel ?? 'the cloud';
  const connectedWhere = connectedRemoteLabel === undefined ? 'in the cloud' : `on ${connectedRemoteLabel}`;
  const labelOf = (pending: PendingConnection): string =>
    pending.kind === 'tau'
      ? 'the cloud'
      : pending.kind === 'github'
        ? pending.repository.fullName
        : gitRemoteLabel(pending.url, isGithubRemoteUrl(pending.url));
  const pendingLabel = pendingConnection === undefined ? undefined : labelOf(pendingConnection);

  /* D11: a moved repository keeps its id, so the address decides sameness too. */
  const isSameDestination = (pending: PendingConnection): boolean =>
    pending.kind === 'tau'
      ? remote.kind === 'tau'
      : pending.kind === 'github'
        ? remote.kind === 'git' &&
          remote.provider === 'github' &&
          remote.repositoryId === String(pending.repository.id) &&
          remote.url === pending.repository.cloneUrl
        : remote.kind === 'git' && remote.provider === undefined && remote.url === pending.url;

  /*
   * R2: the platform asks a replacing remote for its advertisement before it
   * records it, and a refusal leaves the old remote recorded and backing the
   * project up (`remote.refusedReplacement`). The hook's `connectRemote` owns
   * the binding and credential across that answer, so it survives this region
   * unmounting mid-probe; the region only sends the pick.
   */
  const commitConnection = async (pending: PendingConnection): Promise<void> => {
    /* C2: the plan is read again at commit, so a Tau choice made under one plan is not sent under another. */
    if (pending.kind === 'tau' && (planWait !== undefined || !canSyncFiles)) {
      return;
    }
    setConnectionError(undefined);
    setCommitting(true);
    try {
      if (pending.kind === 'tau') {
        await onConnect('tau');
      } else if (pending.kind === 'git') {
        await onConnect('git', pending.url);
      } else {
        const { connectionId, repository } = pending;
        const token = await githubConnections.token(connectionId, { repositoryId: repository.id, operation: 'read' });
        const authorization = `Basic ${globalThis.btoa(`x-access-token:${token.accessToken}`)}`;
        await onConnect('git', repository.cloneUrl, {
          authorization,
          provider: 'github',
          repositoryId: githubRepositoryIdSchema.parse(String(repository.id)),
          connectionId,
          generation: token.generation,
          expiresAt: token.expiresAt,
          fetchOnly: repository.access !== 'write',
        });
      }
      setPendingConnection(undefined);
      setChangingBackup(false);
      setChoice(undefined);
    } catch (error) {
      setConnectionError(error instanceof Error ? error.message : 'Couldn’t start backing up. Try again.');
    } finally {
      setCommitting(false);
    }
  };

  const requestConnection = async (pending: PendingConnection): Promise<void> => {
    /* N4: an account without Tau Cloud sync issues **no** Tau connect. The
     * radio is already disabled; this is the one funnel every kind passes
     * through. A Git remote, GitHub included, is on every plan. */
    if (pending.kind === 'tau' && planWait !== undefined) {
      return; // C2: an unresolved plan neither connects nor offers an upgrade; the option says why.
    }
    if (pending.kind === 'tau' && !canSyncFiles) {
      onUpgrade?.();
      return;
    }
    const same = isSameDestination(pending);
    /* R-U6: the same repository with changed access is re-sent with it. */
    const accessChanged = pending.kind === 'github' && remote.fetchOnly !== (pending.repository.access !== 'write');
    /* D3: the same remote picked while its credential is refused is the
     * reconnect itself. It re-mints and re-sends, with nothing to replace. */
    if (same && (remote.phase === 'reconnectRequired' || failureAction === 'reconnectGithub' || accessChanged)) {
      await commitConnection(pending);
      return;
    }
    if (same) {
      setChangingBackup(false);
      setChoice(undefined);
      return;
    }
    if (remote.phase === 'connected' && remote.kind !== 'none') {
      setPendingConnection(pending);
      return;
    }
    await commitConnection(pending);
  };

  /*
   * D48: *Reconnect GitHub* reconnects. Opening the picker was all it did, so
   * with the picker already open — where a disconnect leaves it — the click
   * changed nothing. An account that still reaches this repository re-mints
   * for it (the D3 route, no picking); an account that works but cannot see
   * it goes to GitHub to share it with the app (D67); with none, GitHub's own
   * consent starts, and it returns here with the account listed.
   */
  const reconnectGithub = async (): Promise<void> => {
    setChoice('git');
    setChangingBackup(true);
    setReconnecting(true);
    try {
      const repositoryId = Number(remote.repositoryId);
      const connections = Number.isSafeInteger(repositoryId) ? await githubConnections.list().catch(() => []) : [];
      /* D67: an account that answers but cannot see the repository is not
       * fixed by signing in again, which only returned to the same refusal:
       * the repository has to be shared with the app on GitHub. */
      let unshared = false;
      for (const connection of connections) {
        let repository: GithubRepository;
        try {
          // oxlint-disable-next-line no-await-in-loop -- the first account that reaches the repository is the reconnect.
          repository = await githubConnections.repository(connection.id, repositoryId);
        } catch (error) {
          unshared ||= error instanceof GithubRequestError && error.code === 'GITHUB_NOT_FOUND_OR_DENIED';
          continue;
        }
        // oxlint-disable-next-line no-await-in-loop -- this is the reconnect; the loop ends here.
        await requestConnection({ kind: 'github', connectionId: connection.id, repository });
        return;
      }
      if (unshared) {
        const { installUrl } = await githubConnections.configuration();
        configureGithubAccess(installUrl, globalThis.location.pathname);
        return;
      }
      setShouldConnect(true);
    } finally {
      setReconnecting(false);
    }
  };

  const selectRemote = (value: string): void => {
    const next = value as RemoteChoice;
    setPendingConnection(undefined);
    setChoice(next);
  };

  const applyRemote = async (): Promise<void> => {
    if (choice === 'git') {
      return;
    }
    if (choice === 'none' && remote.kind !== 'none') {
      setConfirmingDisconnect(true);
      return;
    }
    if (choice === 'none') {
      return;
    }
    await requestConnection({ kind: 'tau' });
  };

  const showMeter = remote.storage !== undefined && (percentage >= 75 || remote.overQuota.length > 0);
  /* WifiOff leads while offline; removed access is calm; red only for a damaged copy (A1 item 12). */
  const GlyphIcon =
    role === 'revoked' || sync.reason === 'safeMode'
      ? CloudOff
      : sync.online
        ? sync.reason === 'damaged' || (sync.reason === 'engineUnavailable' && showsEngineState(sync))
          ? CircleAlert
          : sync.state === 'failed' || sync.state === 'queued'
            ? CloudAlert
            : remote.kind === 'tau'
              ? Cloud
              : GitBranch
        : WifiOff;
  const glyphTone =
    GlyphIcon === CircleAlert ? 'text-feature' : GlyphIcon === CloudAlert ? 'text-warning' : 'text-muted-foreground';
  const isConnected = remote.phase === 'connected';
  const showsAccess = readOnly && role !== 'revoked' && remote.kind !== 'none';
  /* Q5: the owner's listing, read where the owner sees it; the pane keeps one line about it. */
  const sharedCount = useSharedCount(cloudProjectId, role === 'owner' && remote.kind === 'tau' && isConnected);
  const sharedLine =
    sharedCount === undefined || sharedCount === 0
      ? undefined
      : `Shared with ${String(sharedCount)} ${sharedCount === 1 ? 'person' : 'people'}`;

  /*
    Why the line says what it says, and the one fix for it (S26, S41, AC21; N3, C4).

    The reason is the server's sentence; the action is chosen from
    `sync.reason`, which is a contract.
  */
  const reasonLine =
    role === 'revoked' ? (
      <span className='text-muted-foreground'>
        {sync.reason === 'notFound' && failureSentence !== undefined
          ? `${failureSentence} Your history is still on this device.`
          : cloudUnavailableSentence}
      </span>
    ) : failureSentence === undefined ? (
      remote.provider === 'github' ? (
        <MovedRepository
          projectId={projectId}
          sentence={undefined}
          fallback={undefined}
          onUpdate={(connectionId, repository) => {
            void commitConnection({ kind: 'github', connectionId, repository });
          }}
        />
      ) : undefined
    ) : failureAction === 'moved' ? (
      <MovedRepository
        projectId={projectId}
        sentence={failureSentence}
        fallback={renderFailureAction(failureAction)}
        onUpdate={(connectionId, repository) => {
          void commitConnection({ kind: 'github', connectionId, repository });
        }}
      />
    ) : (
      <span className='flex flex-wrap items-center gap-2'>
        <span className='min-w-0 flex-auto text-muted-foreground'>{failureSentence}</span>
        {renderFailureAction(failureAction)}
      </span>
    );
  const hasSettings = remote.provider === 'github' || canManage;
  const branchHref =
    remote.provider === 'github' && remote.url !== undefined
      ? `${remote.url.replace(/\.git$/u, '')}${branchPath}`
      : undefined;
  const openChange = (): void => {
    setIsManaging(false);
    setPendingConnection(undefined);
    setChoice(remote.kind);
    setChangingBackup(true);
  };

  /* Manage (M8): what the ⋮ and Details held, behind one labelled button. */
  const manage =
    isConnected && !changingBackup && hasSettings ? (
      <Popover open={isManaging} onOpenChange={openManage}>
        <PopoverTrigger asChild>
          <Button ref={manageRef} size='xs' variant='ghost' className='-my-0.5 -mr-2 shrink-0'>
            Manage
          </Button>
        </PopoverTrigger>
        <PopoverContent
          align='end'
          side='top'
          aria-label='Manage backup'
          className='flex w-72 flex-col gap-3 p-3'
          style={manageWidth === undefined ? undefined : { width: manageWidth }}
        >
          <div className='flex min-w-0 flex-col'>
            <span className='text-sm font-medium break-words'>{connectedLabel}</span>
            <span className='text-xs text-muted-foreground tabular-nums'>
              {[
                syncState,
                remote.storage === undefined
                  ? undefined
                  : `${formatStorageLimit(remote.storage.used)} of ${formatStorageLimit(remote.storage.quota)}`,
              ]
                .filter((part) => part !== undefined)
                .join(' · ')}
            </span>
          </div>
          {remote.storage === undefined || !showMeter ? undefined : (
            <div
              role='meter'
              aria-label='Cloud storage used'
              aria-valuenow={Math.round(percentage)}
              aria-valuemin={0}
              aria-valuemax={100}
              className='h-1.5 w-full overflow-hidden rounded-full bg-muted'
            >
              <div className='h-full rounded-full bg-primary' style={{ width: `${percentage.toFixed(1)}%` }} />
            </div>
          )}
          {remote.provider === 'github' && githubBinding !== undefined ? (
            <GithubRepositoryWriteSettings
              connectionId={githubBinding.connectionId}
              repositoryId={githubBinding.repositoryId}
              onPush={onPushGithub}
              pushUnavailable={
                sync.online
                  ? sync.state === 'manual'
                    ? undefined
                    : 'Get the latest changes and choose what to keep before backing up to GitHub.'
                  : 'Go online before backing up to GitHub.'
              }
            />
          ) : null}
          {remote.kind === 'tau' && canManage ? (
            <SwitchRow isChecked={syncChats} onIsCheckedChange={onSyncChatsChange}>
              Include chats
            </SwitchRow>
          ) : null}
          <div className='flex flex-col border-t pt-2'>
            {remote.provider === 'github' && canSyncNow ? (
              <Button
                size='xs'
                variant='ghost'
                className='-ml-2 justify-start'
                onClick={() => {
                  setIsManaging(false);
                  onSync();
                }}
              >
                <RefreshCw aria-hidden />
                Get latest changes
              </Button>
            ) : null}
            {branchHref === undefined ? null : (
              <Button asChild size='xs' variant='ghost' className='-ml-2 justify-start'>
                <a href={branchHref} target='_blank' rel='noreferrer'>
                  <ExternalLink aria-hidden />
                  Open on GitHub
                </a>
              </Button>
            )}
            {canManage ? (
              <>
                <Button size='xs' variant='ghost' className='-ml-2 justify-start' onClick={openChange}>
                  <Cloud aria-hidden />
                  Change…
                </Button>
                <Button
                  size='xs'
                  variant='ghost'
                  className='-ml-2 justify-start'
                  onClick={() => {
                    setIsManaging(false);
                    setConfirmingDisconnect(true);
                  }}
                >
                  <Unplug aria-hidden />
                  Disconnect…
                </Button>
              </>
            ) : null}
          </div>
        </PopoverContent>
      </Popover>
    ) : undefined;

  /* The chooser: where to back up, opened by Change… or by the header's Back up (D26). */
  const chooser =
    changingBackup && !busy ? (
      <div className='flex flex-col gap-3'>
        <RadioGroup aria-label='Where to back up' value={choice} onValueChange={selectRemote} className='gap-2'>
          <div className='flex items-center gap-2'>
            <RadioGroupItem id='remote-none' value='none' />
            <CloudOff aria-hidden className='size-4 shrink-0 text-muted-foreground' />
            <Label htmlFor='remote-none' className='font-normal'>
              This device only
            </Label>
          </div>
          {/* N4: a plan that cannot back files up is not offered a backup. The
              row still exists — hiding it would make the capability invisible
              — but it says what it costs and routes to the plan surface, the
              way `project-share-panel` already gates private shares. */}
          <div className='flex flex-wrap items-center gap-2'>
            <RadioGroupItem id='remote-tau' value='tau' disabled={planWait === undefined && !canSyncFiles} />
            <Cloud aria-hidden className='size-4 shrink-0 text-muted-foreground' />
            <Label
              htmlFor='remote-tau'
              className={cn('font-normal', (planWait !== undefined || !canSyncFiles) && 'text-muted-foreground')}
            >
              Tau
            </Label>
            {planWait === undefined ? null : <PlanWaitNote wait={planWait.wait} onRetry={planWait.retry} />}
            {planWait === undefined ? (
              canSyncFiles ? (
                storageLimitBytes === undefined ? null : (
                  <span className='text-xs text-muted-foreground'>
                    {formatStorageLimit(storageLimitBytes)} included
                  </span>
                )
              ) : (
                <PlanGate onUpgrade={onUpgrade} />
              )
            ) : null}
          </div>
          <div className='flex items-center gap-2'>
            <RadioGroupItem id='remote-git' value='git' />
            <GitBranch aria-hidden className='size-4 shrink-0 text-muted-foreground' />
            <Label htmlFor='remote-git' className='font-normal'>
              GitHub or another Git host
            </Label>
          </div>
        </RadioGroup>

        {choice === 'tau' ? (
          <>
            <p className='text-xs text-muted-foreground'>Backs up this project’s files and history.</p>
            <SwitchRow
              description='Turn off to keep chats on this device.'
              isChecked={syncChats}
              onIsCheckedChange={onSyncChatsChange}
            >
              Include chats
            </SwitchRow>
          </>
        ) : null}

        {choice !== 'git' && pendingConnection === undefined ? (
          <div className='flex flex-wrap gap-2'>
            <Button
              size='sm'
              disabled={
                (remote.kind === 'none' && choice === 'none') ||
                (choice === 'tau' && (planWait !== undefined || !canSyncFiles))
              }
              onClick={() => {
                void applyRemote();
              }}
            >
              {remote.kind === 'none' ? 'Back up to the cloud' : 'Change backup'}
            </Button>
            {isConnected || remote.kind === 'none' ? (
              <Button
                size='sm'
                variant='ghost'
                onClick={() => {
                  setChoice(undefined);
                  setChangingBackup(false);
                  /* Back to the line's Back up, which renders again once the chooser closes. */
                  globalThis.requestAnimationFrame(() => {
                    backUpRef.current?.focus();
                  });
                }}
              >
                Cancel
              </Button>
            ) : null}
          </div>
        ) : null}

        {choice === 'git' ? (
          <div className='flex flex-col gap-4'>
            <GithubRepositoryPicker
              actionLabel='Connect repository'
              returnTo={globalThis.location.pathname}
              shouldConnect={shouldConnect}
              onConnectRequestHandled={handleConnectRequest}
              onSelect={async (selection) =>
                requestConnection({
                  kind: 'github',
                  connectionId: selection.connection.id,
                  repository: selection.repository,
                })
              }
            />
            <details>
              <summary className='text-sm text-muted-foreground'>Another Git host</summary>
              <div className='mt-3'>
                <GitRemoteForm
                  url={url}
                  onUrlChange={setUrl}
                  onConnect={() => {
                    void requestConnection({ kind: 'git', url });
                  }}
                />
              </div>
            </details>
            {isConnected && pendingConnection === undefined ? (
              <Button
                variant='ghost'
                size='sm'
                className='self-start'
                onClick={() => {
                  setChoice(undefined);
                  setPendingConnection(undefined);
                  setChangingBackup(false);
                }}
              >
                Cancel
              </Button>
            ) : undefined}
          </div>
        ) : undefined}

        {pendingConnection === undefined || pendingLabel === undefined ? null : (
          <div className='flex flex-col gap-2'>
            <p className='text-xs'>{`Replace ${connectedName} with ${pendingLabel}? What’s already ${connectedWhere} stays there, and your history stays on this device.`}</p>
            <div className='flex flex-wrap items-center gap-2'>
              <Button
                autoFocus
                size='sm'
                disabled={committing}
                onClick={() => {
                  void commitConnection(pendingConnection);
                }}
              >
                Replace backup
              </Button>
              <Button
                size='sm'
                variant='ghost'
                onClick={() => {
                  setPendingConnection(undefined);
                }}
              >
                Cancel
              </Button>
            </div>
          </div>
        )}
      </div>
    ) : undefined;

  /*
    The credential, not the remote (charter W12). An `AUTH_SECRET` rotation
    leaves the address, the history and the intent exactly right and only
    the stored GitHub token unreadable, so this row asks for the one thing
    that fixes it rather than reporting a failed push.
  */
  const reconnectRow =
    remote.phase === 'reconnectRequired' ? (
      <div className='flex flex-col gap-2'>
        <p
          role='alert'
          /* R11: named by what it asks for. An anonymous remote holds no credentials (D94). */
          aria-label={isGithubRemote(remote) ? 'GitHub connection' : 'Git host sign-in'}
          className='flex items-center gap-2 text-xs'
        >
          <CloudAlert aria-hidden className='size-3.5 shrink-0 text-warning' />
          <span>{reconnectCopy(remote)}</span>
        </p>
        {isGithubRemote(remote) ? (
          <Button
            size='sm'
            className='self-start'
            disabled={reconnecting}
            onClick={() => {
              void reconnectGithub();
            }}
          >
            Reconnect GitHub
          </Button>
        ) : (
          <Button
            size='sm'
            variant='outline'
            className='self-start'
            onClick={() => {
              if (remote.url !== undefined) {
                void requestConnection({ kind: 'git', url: remote.url });
              }
            }}
          >
            Try again
          </Button>
        )}
      </div>
    ) : undefined;

  /*
    R2: the new remote refused, so nothing was replaced. Its own sentence,
    the backup that stays, and one action: *Upgrade* for a plan refusal,
    otherwise reopening the choice.
  */
  const refusedRow =
    remote.refusedReplacement === undefined || busy || changingBackup ? undefined : (
      <div role='alert' aria-label='Backup not changed' className='flex flex-wrap items-center gap-2 text-xs'>
        <CircleAlert aria-hidden className='size-3.5 shrink-0 text-feature' />
        <span className='min-w-0 flex-1'>
          {`${remote.refusedReplacement.error} ${connectedRemoteLabel ?? 'The cloud'} is still this project’s backup.`}
        </span>
        {renderFailureAction(refusedReplacementAction(remote.refusedReplacement, remote, viewer), () => {
          setPendingConnection(undefined);
          setChoice(remote.kind);
          setChangingBackup(true);
        })}
      </div>
    );

  const connectionErrorRow =
    connectionError === undefined ? undefined : (
      <div role='alert' aria-label='Couldn’t start backing up' className='flex flex-wrap items-center gap-2 text-xs'>
        <CircleAlert aria-hidden className='size-3.5 shrink-0 text-feature' />
        <span className='min-w-0 flex-1'>{connectionError}</span>
        <Button
          size='xs'
          variant='outline'
          onClick={() => {
            setConnectionError(undefined);
            setChangingBackup(true);
          }}
        >
          Try again
        </Button>
      </div>
    );

  const overQuotaRow =
    remote.overQuota.length > 0 ? (
      <div className='flex flex-col gap-1.5'>
        <p className='flex items-center gap-2 text-xs'>
          <CircleAlert aria-hidden className='size-3.5 shrink-0 text-feature' />
          <span>
            {role === 'write' || role === 'read'
              ? 'These files don’t fit in the project owner’s plan and aren’t backed up:'
              : 'These files don’t fit in your plan and aren’t backed up:'}
          </span>
        </p>
        <ul className='flex flex-col gap-1'>
          {remote.overQuota.map((path) => (
            <li key={path} className='truncate font-mono text-xs text-muted-foreground'>
              {path}
            </li>
          ))}
        </ul>
      </div>
    ) : undefined;

  /*
    A refused *connect*, classified the same way a refused push is (rule 19).

    `remote.reason` comes from the one classifier `sync.machine` owns, so the
    `403 GIT_SYNC_NOT_ENTITLED` that opened this closeout offers *Upgrade*
    here exactly as it does on the backup line, instead of the unclassified
    *Retry* this block could once offer for every class alike.
  */
  const connectFailureRow =
    remote.phase === 'failed' && remote.error !== undefined ? (
      <div role='alert' aria-label='Couldn’t start backing up' className='flex flex-wrap items-center gap-2 text-xs'>
        <CircleAlert aria-hidden className='size-3.5 shrink-0 text-feature' />
        <span className='min-w-0 flex-1'>{remote.error}</span>
        {renderFailureAction(syncFailureAction(remote, remote, viewer) ?? 'retry', () => {
          setChangingBackup(true);
        })}
      </div>
    ) : undefined;

  const above = [chooser, reconnectRow, refusedRow, connectionErrorRow, connectFailureRow, overQuotaRow].filter(
    (node) => node !== undefined,
  );

  /*
    The line itself (C4): where the backup is and how it is doing, why, and
    Manage. A `status` live region, because it changes on its own.
  */
  const line = busy ? (
    <div
      role='status'
      aria-label='Starting backup'
      aria-busy='true'
      className='flex min-w-0 flex-1 items-center gap-1.5'
    >
      {/* The region's own `status` carries the message; the glyph is decoration. */}
      {/* oxlint-disable-next-line jsx-a11y/aria-role -- `undefined` removes Spinner's default status role; the region announces */}
      <Spinner role={undefined} aria-hidden aria-label={undefined} className='size-3.5' />
      <span className='min-w-0 flex-1'>{connectingCopy(remote)}</span>
      {remote.phase === 'connecting' ? (
        <Button variant='ghost' size='xs' className='-my-0.5 -mr-2' onClick={onCancel}>
          Cancel
        </Button>
      ) : undefined}
    </div>
  ) : remote.kind === 'none' ? (
    <>
      {/* The sentence keeps one line; Back up wraps under it in a narrow pane (canvas `state-narrow`). */}
      <span className='flex flex-1 items-start gap-1.5 whitespace-nowrap'>
        <CloudOff aria-hidden className='mt-px size-3.5 shrink-0 text-muted-foreground' />
        <span>This device only</span>
      </span>
      {/* The header's Back up moved here (C2): it opens the chooser above the line. */}
      {canManage && !changingBackup ? (
        <Button
          ref={backUpRef}
          size='xs'
          variant='outline'
          className='-my-0.5 shrink-0'
          onClick={() => {
            setChoice(canSyncFiles || planWait !== undefined ? 'tau' : undefined);
            setChangingBackup(true);
          }}
        >
          Back up to the cloud
        </Button>
      ) : undefined}
    </>
  ) : (
    <>
      <span className='flex min-w-0 flex-1 items-start gap-1.5'>
        <GlyphIcon aria-hidden className={cn('mt-px size-3.5 shrink-0', glyphTone)} />
        <span role='status' aria-label='Backup status' className='flex min-w-0 flex-1 flex-col gap-0.5'>
          <span className='flex min-w-0 flex-wrap items-baseline gap-x-1'>
            <span className='min-w-0 break-words'>{connectedLabel}</span>
            {syncState === undefined ? undefined : (
              <>
                <span aria-hidden className='text-muted-foreground'>
                  ·
                </span>
                <span>{syncState}</span>
              </>
            )}
          </span>
          {sync.online ? undefined : (
            <span className='text-muted-foreground'>Offline · backs up when you’re back online</span>
          )}
          {/* A push this viewer cannot make is said on the line, not discovered after a gesture (F1). */}
          {showsAccess ? (
            <span className='text-muted-foreground'>{remote.fetchOnly ? 'Read-only' : 'View only'}</span>
          ) : undefined}
          {reasonLine}
          {sharedLine === undefined ? undefined : <span className='text-muted-foreground'>{sharedLine}</span>}
        </span>
      </span>
      {manage}
    </>
  );

  return (
    <section
      aria-label='Backup'
      data-slot='backup-line'
      className={cn('flex shrink-0 flex-col border-t border-border bg-sidebar text-xs', className)}
    >
      {above.length === 0 ? null : <div className='flex flex-col gap-3 border-b px-3 py-2'>{above}</div>}
      {/* The status and its trailing action (Manage, Back up) share one centre line, as a phone row does. */}
      <div className='flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 px-3 py-1.5'>{line}</div>
      {/* I11: disconnecting is the one backup action that asks first. */}
      <AlertDialog
        open={confirmingDisconnect && isConnected}
        onOpenChange={(isOpen) => {
          if (!isOpen) {
            setConfirmingDisconnect(false);
          }
        }}
      >
        <AlertDialogContent
          onCloseAutoFocus={(event) => {
            /* The control the request came from sits in a closed popover or a closed chooser (review R15). */
            event.preventDefault();
            manageRef.current?.focus();
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>
              {connectedRemoteLabel === undefined ? 'Disconnect cloud backup?' : `Disconnect ${connectedRemoteLabel}?`}
            </AlertDialogTitle>
            <AlertDialogDescription>Your history stays on this device.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel
              onClick={() => {
                setChoice(undefined);
                setChangingBackup(false);
              }}
            >
              Cancel
            </AlertDialogCancel>
            <AlertDialogAction
              className={buttonVariants({ variant: 'destructive' })}
              onClick={() => {
                setChoice('none');
                onDisconnect();
              }}
            >
              Disconnect
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
