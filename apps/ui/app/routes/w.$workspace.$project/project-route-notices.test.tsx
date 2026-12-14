import { testChatId } from '#services/agent-ids.fixture.js';
import { routeKeyFixture } from '#machines/route-key.fixture.js';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { projectManifestSchemaUrl } from '@taucad/types';
import type { Project } from '@taucad/types';
import type { ProjectSessionCloseReason } from '#machines/project-session.machine.js';
import { ProjectRouteRetryContext } from '#routes/w.$workspace.$project/project-route-state.js';
import type { ProjectRouteState } from '#types/project-route-state.types.js';
import type { PendingProjectRecoveryReason } from '@taucad/project-library/types/pending-project-operation.types';
import { StepClock } from '@taucad/xstate-testing/clock';
import { startFocusHost } from '#runtime/app-runtime-focus.fixture.js';
import type { FocusHostFixture } from '#runtime/app-runtime-focus.fixture.js';
import { createSessionsActor } from '#services/sessions-store.js';
import { sessionRuntimeOpenerStandIn } from '#runtime/project-runtime.session.fixture.js';
import type { SessionRuntimeOpenerStandIn } from '#runtime/project-runtime.session.fixture.js';
import { openSessionFileManagerStandIn } from '#runtime/session-file-manager.fixture.js';
import { tauCloudIntent } from '#lib/tau-cloud-intent.js';
import { announcementOf, projectSessionOfflineCopy } from '#lib/project-open-copy.js';

const navigate = vi.fn();
vi.mock('react-router', () => ({
  useNavigate: () => navigate,
  useParams: () => ({ workspace: 'home', project: 'one' }),
}));

const send = vi.fn();
const focusSend = vi.fn();
/* Deliberately not 30 minutes: the idle copy must state the registry's window, not a literal. */
const idleWindowMilliseconds = 45 * 60 * 1000;
/* A row composes a real registry and focus here; the others read the doubles. */
const composed: { sessions: unknown; focus: unknown } = { sessions: undefined, focus: undefined };
vi.mock('#hooks/use-sessions.js', () => ({
  useSessions: () =>
    composed.sessions ?? { send, getSnapshot: () => ({ context: { idleWindowMilliseconds, status: {} } }) },
  useFocus: () => composed.focus ?? { focus: { send: focusSend }, bindings: {} },
}));

/* The registry's agent-host region is a real browser probe; unmocked it rejects in jsdom and every close fails. */
vi.mock('#services/project-agent-host-registration.js', () => ({
  registerProjectAgentHost: async () => ({ release: async () => undefined }),
}));

const restoreProject = vi.fn(async () => true);
const refreshWorkspaceCatalog = vi.fn(async () => undefined);
const getProjectLibraryState = vi.fn(async () => undefined);
vi.mock('#hooks/use-project-manager.js', () => ({
  useProjectManager: () => ({ restoreProject, refreshWorkspaceCatalog, getProjectLibraryState }),
}));

/* The listing a project-id address reads when it resolved to nothing, and the open by id it starts (the open table). */
const addressed = vi.hoisted(() => ({
  listing: { projects: [] as unknown[], awayCopies: [] as unknown[], unknownCopies: [] as unknown[] },
  opened: [] as Array<{ entry: unknown; choice: unknown }>,
  /* The person's Tau Cloud listing, and whether they are signed in (N3). */
  cloud: [] as unknown[],
  account: undefined as string | undefined,
  /* The device's rows of the project, and the folder handle Reconnect would ask for. */
  rows: [] as unknown[],
  folder: undefined as unknown,
  /* What happened, in order: the permission request and the open (N5). */
  events: [] as string[],
}));
vi.mock('#hooks/use-projects.js', () => ({ useProjects: () => addressed.listing }));
vi.mock('#hooks/use-open-cloud-project.js', () => ({
  awayRowsByRecency: async (rows: unknown[]) => rows,
  firstGrantableFolder: async (rows: unknown[]) => (rows.length > 0 ? addressed.folder : undefined),
  requestFolderNow: async () => {
    addressed.events.push('permission');
    return true;
  },
  useOpenCloudProject:
    (ask: (prompt: unknown) => Promise<unknown>) =>
    async (entry: unknown, choice?: { chosen: unknown; granted?: Promise<boolean> }): Promise<void> => {
      addressed.events.push(`open:${choice?.granted === undefined ? 'ungranted' : 'granted'}`);
      addressed.opened.push({ entry, choice: choice?.chosen ?? (await ask({ name: '', copies: [] })) });
    },
}));
vi.mock('#hooks/use-cloud-projects.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useCloudProjects: () => ({ projects: addressed.cloud, isSettled: true }),
}));
vi.mock('@taucad/revisions-ui/lib/revision-actor', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useRevisionSessionUser: () => (addressed.account === undefined ? undefined : { id: addressed.account }),
}));
vi.mock('@taucad/files-ui/filesystem/handle-store', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getWorkingCopiesOfProject: async () => addressed.rows,
}));

const { ProjectRouteNotice, describeProjectRouteNotice } =
  await import('#routes/w.$workspace.$project/project-route-notices.js');

const projectId = routeKeyFixture('proj_0123456789ABCDEFGHIJK');
const project: Project = {
  $schema: projectManifestSchemaUrl,
  id: projectId,
  name: 'planetary-gear',
  description: '',
  tags: [],
  assets: { main: { entryPath: 'main.ts' } },
};

type NoticeExpectation = {
  readonly state: ProjectRouteState;
  /** Undefined where the state has no heading: the editor and the loader. */
  readonly title: string | undefined;
  readonly primaryAction: string | undefined;
  readonly live: 'status' | 'alert' | undefined;
};

/*
 * The blueprint's copy table, one row per state kind. `satisfies` over the
 * union's kinds is the exhaustive check: a new member fails typecheck here
 * until its row exists.
 */
const expectations = {
  resolving: { state: { kind: 'resolving' }, title: undefined, primaryAction: undefined, live: 'status' },
  editor: {
    state: { kind: 'editor', routeKey: projectId, project },
    title: undefined,
    primaryAction: undefined,
    live: undefined,
  },
  closed: {
    state: { kind: 'closed', routeKey: projectId, project, reason: 'user' },
    title: 'Project closed',
    primaryAction: 'Reopen project',
    live: undefined,
  },
  /* A session that failed was not closed: its notice says the open failed, once, with one action. Offline is its own
   * row below. */
  'session-failed': {
    state: { kind: 'session-failed', routeKey: projectId, project },
    title: 'Couldn’t open this project',
    primaryAction: 'Try again',
    live: 'alert',
  },
  trashed: {
    state: { kind: 'trashed', routeKey: projectId, project },
    title: 'Project is in Trash',
    primaryAction: 'Restore project',
    live: undefined,
  },
  missing: {
    state: { kind: 'missing', slugs: { workspaceSlug: 'rifont', projectSlug: 'planetary-gear' } },
    title: 'Project not found',
    primaryAction: 'Go to projects',
    live: undefined,
  },
  conflict: {
    state: { kind: 'conflict', routeKey: projectId },
    title: 'Two folders claim this project',
    primaryAction: 'Open project library',
    live: undefined,
  },
  unavailable: {
    state: { kind: 'unavailable', routeKey: projectId },
    title: 'Storage unavailable',
    primaryAction: 'Try again',
    live: 'alert',
  },
  recovering: {
    state: { kind: 'recovering', routeKey: projectId },
    title: 'Finishing setup',
    primaryAction: undefined,
    live: 'status',
  },
  'recovery-failed': {
    state: { kind: 'recovery-failed', routeKey: projectId, reason: 'workspace-unavailable' },
    title: 'Setup paused',
    primaryAction: 'Try again',
    live: 'alert',
  },
  'native-kernel': {
    state: { kind: 'native-kernel', routeKey: projectId, project, kernelName: 'PicoGK' },
    title: 'PicoGK needs Tau Desktop',
    primaryAction: 'Get Tau Desktop',
    live: undefined,
  },
  'access-error': {
    state: { kind: 'access-error', routeKey: projectId, error: new Error('worker did not respond within 8000 ms') },
    title: "Couldn't check this project",
    primaryAction: 'Try again',
    live: 'alert',
  },
  'flush-error': {
    state: { kind: 'flush-error', error: new Error('flush rejected') },
    title: "Couldn't save the project view",
    primaryAction: 'Try again',
    live: 'alert',
  },
} satisfies Record<ProjectRouteState['kind'], NoticeExpectation>;

const rows = Object.entries(expectations) as ReadonlyArray<readonly [string, NoticeExpectation]>;

const closeReasons: ReadonlyArray<readonly [ProjectSessionCloseReason, string]> = [
  ['user', 'Its files and chats are saved. Reopen it to continue where you left off.'],
  ['quit', 'Its files and chats are saved. Reopen it to continue where you left off.'],
  ['budget', 'Closed to free memory for other projects. Its files and chats are saved.'],
  ['memory', 'Closed to save memory on this device. Its files and chats are saved.'],
];

const recoveryFailures: ReadonlyArray<readonly [PendingProjectRecoveryReason, string, string]> = [
  ['identity-conflict', 'Folder belongs to another project', 'Open project library'],
  ['local-state-error', 'Local state could not be restored', 'Try again'],
  ['filesystem-error', 'Setup did not finish', 'Try again'],
];

beforeEach(() => {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
  /* A non-prerelease desktop release exists, so the native-kernel notice offers it (Q56); the hidden case is its own test. */
  vi.stubEnv('TAU_DESKTOP_RELEASED', 'true');
  navigate.mockClear();
  send.mockClear();
  focusSend.mockClear();
  restoreProject.mockClear();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('ProjectRouteNotice', () => {
  // ── The copy table ─────────────────────────────────────────────────────────

  it.each(rows)('should render the %s row as the blueprint states it', (_kind, expectation) => {
    const { container } = render(<ProjectRouteNotice state={expectation.state} />);

    if (expectation.title === undefined) {
      expect(screen.queryByRole('heading')).toBeNull();
    } else {
      expect(screen.getByRole('heading', { level: 3, name: expectation.title })).toBeInTheDocument();
    }

    if (expectation.primaryAction === undefined) {
      expect(screen.queryByRole('button')).toBeNull();
    } else {
      /* The primary is the first button in the action row, as the table orders it. */
      expect(screen.getAllByRole('button')[0]).toHaveAccessibleName(expectation.primaryAction);
    }

    if (expectation.live === undefined) {
      expect(screen.queryByRole('status')).toBeNull();
      expect(screen.queryByRole('alert')).toBeNull();
      /* The editor is not a notice at all. */
      expect(container.firstChild === null).toBe(expectation.state.kind === 'editor');
    } else {
      const region = screen.getByRole(expectation.live);
      if (expectation.live === 'status') {
        expect(region).toHaveAttribute('aria-busy', 'true');
      } else {
        expect(region).not.toHaveAttribute('aria-busy');
      }
    }
  });

  it('should return no notice for the editor state', () => {
    expect(describeProjectRouteNotice({ kind: 'editor', routeKey: projectId, project })).toBeUndefined();
  });

  /* Nothing to say yet is the workspace arriving: the same skeleton the session gate shows next. */
  it('should stand the workspace in while access resolves', () => {
    render(<ProjectRouteNotice state={{ kind: 'resolving' }} />);

    const skeleton = screen.getByRole('status');
    expect(skeleton).toHaveAccessibleName('Opening project');
    expect(skeleton).toHaveAttribute('data-testid', 'workspace-opening');
    expect(screen.queryByRole('button', { name: 'Toggle Sidebar' })).not.toBeInTheDocument();
  });

  it.each(closeReasons)('should describe a %s close', (reason, description) => {
    render(<ProjectRouteNotice state={{ kind: 'closed', routeKey: projectId, project, reason }} />);

    expect(screen.getByText(description)).toBeInTheDocument();
  });

  it("should state the registry's real idle window in the idle close", () => {
    render(<ProjectRouteNotice state={{ kind: 'closed', routeKey: projectId, project, reason: 'idle' }} />);

    expect(
      screen.getByText('Closed to save memory after 45 min idle. Its files and chats are saved.'),
    ).toBeInTheDocument();
  });

  it.each(recoveryFailures)('should describe the %s recovery failure', (reason, title, primaryAction) => {
    render(<ProjectRouteNotice state={{ kind: 'recovery-failed', routeKey: projectId, reason }} />);

    expect(screen.getByRole('heading', { level: 3, name: title })).toBeInTheDocument();
    expect(screen.getAllByRole('button')[0]).toHaveAccessibleName(primaryAction);
    expect(screen.getByRole('alert')).toBeInTheDocument();
  });

  /* QA: offline right after Create, the open failed and read "Project closed", which the person did not do, and nothing
   * announced it. Offline it is the open's offline notice, said once, with one action (Progressive Loading Policy rules
   * 19, 21 and 22). A cloud project whose files are still owed (its intent is `open`) is not on this device yet. */
  it('should say a failed open of a project not yet on this device is offline, once, with one action', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    tauCloudIntent.set(projectId, 'open');
    onTestFinished(() => {
      tauCloudIntent.set(projectId, undefined);
    });
    const reload = vi.fn();
    vi.stubGlobal('location', { ...globalThis.location, reload });
    render(<ProjectRouteNotice state={{ kind: 'session-failed', routeKey: projectId, project }} />);

    const alert = screen.getByRole('alert');
    expect(within(alert).getByRole('heading', { level: 3, name: 'You’re offline' })).toBeInTheDocument();
    expect(alert).toHaveTextContent('This project isn’t on this device yet. Go online, then try again.');
    expect(screen.queryByText('Project closed')).toBeNull();
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.getAllByRole('button')).toHaveLength(1);

    /* Code that failed to load stays failed for the page's life: the one action that can finish the open reloads. */
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(reload).toHaveBeenCalledOnce();
    expect(focusSend).not.toHaveBeenCalled();
  });

  /* Back online the same failed open keeps its words and its one action, never "Project closed" and a reopen that
   * cannot load the code that failed. */
  it('should say a failed open failed once the page reads online, with the same one action', async () => {
    const reload = vi.fn();
    vi.stubGlobal('location', { ...globalThis.location, reload });
    render(<ProjectRouteNotice state={{ kind: 'session-failed', routeKey: projectId, project }} />);

    expect(screen.queryByText('Project closed')).toBeNull();
    /* Staging QA (2026-11-27 recheck 4): a local project whose session passed its start bound under main-thread load
     * read "The download didn’t finish", but the session's regions are local startup and no open of it downloads. */
    const alert = screen.getByRole('alert');
    expect(within(alert).getByRole('heading', { level: 3, name: 'Couldn’t open this project' })).toBeInTheDocument();
    expect(alert).not.toMatchTextContent(/download|device|network|sync/iu);
    expect(screen.getAllByRole('button')).toHaveLength(1);
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(reload).toHaveBeenCalledOnce();
  });

  /* Wording analysis 2026-12-02: a project whose files are on this device can still fail to open offline, and the cause
   * may be local, so the notice says the open failed and that the page is offline, never that the files are missing. */
  it('should say a failed open of a project on this device failed, and that the page is offline', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    const reload = vi.fn();
    vi.stubGlobal('location', { ...globalThis.location, reload });
    render(<ProjectRouteNotice state={{ kind: 'session-failed', routeKey: projectId, project }} />);

    const alert = screen.getByRole('alert');
    expect(within(alert).getByRole('heading', { level: 3, name: 'Couldn’t open this project' })).toBeInTheDocument();
    expect(alert).toHaveTextContent('You’re offline. Go online, then try again.');
    expect(alert).not.toMatchTextContent(/device|needs a connection|once you’re online/iu);
    expect(alert.querySelector('.lucide-wifi-off')).not.toBeNull();
    expect(screen.getAllByRole('button')).toHaveLength(1);
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(reload).toHaveBeenCalledOnce();
  });

  it.each([
    {
      name: 'offline, files still owed',
      isOffline: true,
      isCloudPending: true,
      copy: 'You’re offline. This project isn’t on this device yet. Go online, then try again.',
    },
    {
      name: 'offline, files on this device',
      isOffline: true,
      isCloudPending: false,
      copy: 'Couldn’t open this project. You’re offline. Go online, then try again.',
    },
    {
      name: 'online, files still owed',
      isOffline: false,
      isCloudPending: true,
      copy: 'Couldn’t open this project. Try again.',
    },
    {
      name: 'online, files on this device',
      isOffline: false,
      isCloudPending: false,
      copy: 'Couldn’t open this project. Try again.',
    },
  ])('should describe a failed open $name', ({ isOffline, isCloudPending, copy }) => {
    const spec = describeProjectRouteNotice(
      { kind: 'session-failed', routeKey: projectId, project },
      idleWindowMilliseconds,
      {
        isOffline,
        isCloudPending,
      },
    );
    expect(announcementOf([spec!.title, spec!.description])).toBe(copy);
    expect(spec!.actions).toEqual([expect.objectContaining({ label: 'Try again', run: 'reload', isPrimary: true })]);
  });

  it('should take the on-device offline words from the copy module', () => {
    expect(projectSessionOfflineCopy).toEqual([
      'Couldn’t open this project',
      'You’re offline. Go online, then try again.',
    ]);
  });

  it('should keep a closed project closed while the page reads offline', () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    render(<ProjectRouteNotice state={{ kind: 'closed', routeKey: projectId, project, reason: 'user' }} />);

    expect(screen.getByRole('heading', { level: 3, name: 'Project closed' })).toBeInTheDocument();
  });

  it('should name the project in the pane header, and the address when it is missing', () => {
    const { rerender } = render(
      <ProjectRouteNotice state={{ kind: 'closed', routeKey: projectId, project, reason: 'user' }} />,
    );
    expect(screen.getByText('planetary-gear')).toBeInTheDocument();

    rerender(
      <ProjectRouteNotice
        state={{ kind: 'missing', slugs: { workspaceSlug: 'rifont', projectSlug: 'planetary-gear' } }}
      />,
    );
    expect(screen.getByText('rifont/planetary-gear')).toBeInTheDocument();
  });

  // ── Actions ────────────────────────────────────────────────────────────────

  it('should reopen a closed project through focus, and send the registry nothing itself', async () => {
    render(<ProjectRouteNotice state={{ kind: 'closed', routeKey: projectId, project, reason: 'user' }} />);

    await userEvent.click(screen.getByRole('button', { name: 'Reopen project' }));

    expect(focusSend.mock.calls).toEqual([[{ type: 'openRequested', routeKey: projectId }]]);
    expect(send).not.toHaveBeenCalled();
  });

  it('should restore a trashed project and offer its Trash view', async () => {
    render(<ProjectRouteNotice state={{ kind: 'trashed', routeKey: projectId, project }} />);

    /* Finding 2: deleting the open project closes its session too, so both
     * facts are true at once. Reopen must not be reachable here, or it would
     * re-mount a project that is in the Trash. */
    expect(screen.queryByRole('button', { name: 'Reopen project' })).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Restore project' }));
    expect(restoreProject).toHaveBeenCalledWith(projectId);

    await userEvent.click(screen.getByRole('button', { name: 'Open Trash' }));
    expect(navigate).toHaveBeenCalledWith('/projects?trash=1');
  });

  it('should run the retry the gate supplies', async () => {
    const retry = vi.fn();
    render(
      <ProjectRouteRetryContext.Provider value={retry}>
        <ProjectRouteNotice state={{ kind: 'unavailable', routeKey: projectId }} />
      </ProjectRouteRetryContext.Provider>,
    );

    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));

    expect(retry).toHaveBeenCalledTimes(1);
  });

  it('should navigate back and to the project library', async () => {
    render(<ProjectRouteNotice state={{ kind: 'missing', slugs: { workspaceSlug: 'rifont', projectSlug: 'gear' } }} />);

    await userEvent.click(screen.getByRole('button', { name: 'Go to projects' }));
    expect(navigate).toHaveBeenCalledWith('/projects');

    await userEvent.click(screen.getByRole('button', { name: 'Go back' }));
    expect(navigate).toHaveBeenCalledWith(-1);
  });

  it('should offer only the projects for a native kernel while no non-prerelease desktop exists (DSK-7)', () => {
    vi.stubEnv('TAU_DESKTOP_RELEASED', 'false');
    render(
      <ProjectRouteNotice state={{ kind: 'native-kernel', routeKey: projectId, project, kernelName: 'PicoGK' }} />,
    );

    expect(screen.queryByRole('button', { name: 'Get Tau Desktop' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Go to projects' })).toBeInTheDocument();
  });

  it('should open Tau Desktop in a new tab for a native kernel', async () => {
    const open = vi.spyOn(globalThis, 'open').mockReturnValue(null);
    try {
      render(
        <ProjectRouteNotice state={{ kind: 'native-kernel', routeKey: projectId, project, kernelName: 'PicoGK' }} />,
      );

      await userEvent.click(screen.getByRole('button', { name: 'Get Tau Desktop' }));

      expect(open).toHaveBeenCalledWith(
        'https://github.com/taucad/tau/releases/latest',
        '_blank',
        'noopener,noreferrer',
      );
    } finally {
      open.mockRestore();
    }
  });

  it('should disclose the access error message', async () => {
    const error = new Error('worker did not respond within 8000 ms');
    render(<ProjectRouteNotice state={{ kind: 'access-error', routeKey: projectId, error }} />);

    const details = screen.getByRole('button', { name: 'Details' });
    expect(details).toHaveAttribute('aria-expanded', 'false');

    await userEvent.click(details);

    expect(screen.getByText(error.message)).toBeVisible();
  });

  // ── Accessibility ──────────────────────────────────────────────────────────

  it('should have no automated accessibility violations', async () => {
    const { baseElement: container } = render(
      <main>
        <ProjectRouteNotice state={{ kind: 'unavailable', routeKey: projectId }} />
      </main>,
    );

    const results = await axe.run(container);

    expect(results.violations).toEqual([]);
  });
});

/*
 * A0.2 (row S39): the notice's reopen is the other sender of `open`. Since A5b it asks focus (`openRequested`), which
 * re-sends the request it kept (I4, pinned over the route gate harness in `project-route.test.tsx`). These rows run it
 * over a real registry and focus.
 */
describe('ProjectRouteNotice — the reopen and the reopened session (A0.2 S39)', () => {
  const nativeProject: Project = { ...project, assets: { main: { entryPath: 'main.py' } } };
  let stop: (() => void) | undefined;
  /** Whether the session's runtime closes; a refusal leaves the session `failed`, holding its slot. */
  /** Whether the session's runs cancel; a refusal leaves the session `failed` with its runs still listed. */
  /* A7c: each session's runtime is a stand-in a row can hold or refuse; its close steps run over it. */
  let opener: SessionRuntimeOpenerStandIn = sessionRuntimeOpenerStandIn();
  /** How many times the project's latest runtime was asked to flush for a close. */
  const closeFlushes = (): number =>
    opener.latest(projectId)?.signals.filter((signal) => signal === 'flush:close').length ?? 0;

  /**
   * A real registry and focus, and the route's visit that opened the project: focus knows its slugs only from a route
   * (a person's open names a project the route showed). Resolves once the visit's session is up.
   */
  const compose = async (
    opened: Project = project,
  ): Promise<Readonly<{ registry: ReturnType<typeof createSessionsActor>; host: FocusHostFixture }>> => {
    opener = sessionRuntimeOpenerStandIn();
    const registry = createSessionsActor({
      clock: new StepClock(),
      openRuntime: opener,
      openFileManager: (id) => openSessionFileManagerStandIn(id),
    }).start();
    const host = startFocusHost({
      sessions: registry,
      library: {
        routeAccess: async () => ({ status: 'ready', project: opened }),
        epoch: () => 0,
        onEpochChanged: () => () => undefined,
      },
      loadModule: async () => undefined,
    });
    composed.sessions = registry;
    composed.focus = host;
    stop = () => {
      host.stop();
      registry.stop();
    };
    host.focus.send({
      type: 'routeRequested',
      requestId: 'route:1',
      slugs: { workspaceSlug: 'rifont', projectSlug: 'planetary-gear' },
      routeKey: projectId,
    });
    await vi.waitFor(() => {
      expect(registry.getSnapshot().context.refs[projectId]).toBeDefined();
    });
    return { registry, host };
  };

  /** Close the project's session and wait for its slot to settle in `state`, or to be dropped. */
  const closeTo = async (
    registry: ReturnType<typeof createSessionsActor>,
    state: 'failed' | undefined,
  ): Promise<void> => {
    const session = registry.getSnapshot().context.refs[projectId];
    registry.send({ type: 'close', routeKey: projectId, reason: 'user' });
    session?.send({ type: 'confirmClose' });
    await vi.waitFor(() => {
      expect(registry.getSnapshot().context.status[projectId]?.state).toBe(state);
    });
  };

  afterEach(() => {
    stop?.();
    stop = undefined;
    composed.sessions = undefined;
    composed.focus = undefined;
  });

  it('should spawn a session for the project it reopens and touch it', async () => {
    const { registry } = await compose(nativeProject);
    await closeTo(registry, undefined);
    render(
      <ProjectRouteNotice state={{ kind: 'closed', routeKey: projectId, project: nativeProject, reason: 'user' }} />,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Reopen project' }));

    await vi.waitFor(() => {
      expect(registry.getSnapshot().context.refs[projectId]?.getSnapshot().context.routeKey).toBe(projectId);
    });
    expect(registry.getSnapshot().context.touchOrder[projectId]).toBeGreaterThan(0);
  });

  /*
   * A named behaviour change (programme control's ruling): a session whose close failed holds its slot, and an open of
   * it was only a touch, so Reopen left the failed child in place. The reopen now closes it and opens it again.
   */
  it('should neither restart nor re-flush a close still in flight when Reopen is pressed (round 10)', async () => {
    const { registry } = await compose();
    const closing = registry.getSnapshot().context.refs[projectId];
    const release = opener.latest(projectId)!.hold((signal) => signal === 'flush:close');
    registry.send({ type: 'close', routeKey: projectId, reason: 'memory' });
    closing?.send({ type: 'confirmClose' });
    await vi.waitFor(() => {
      expect(closeFlushes()).toBe(1);
    });
    expect(registry.getSnapshot().context.status[projectId]?.state).toBe('closing');

    render(<ProjectRouteNotice state={{ kind: 'closed', routeKey: projectId, project, reason: undefined }} />);
    await userEvent.click(screen.getByRole('button', { name: 'Reopen project' }));
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 50);
    });

    /* The close in flight is the memory policy's: the reopen waits behind it and does not take it over. */
    expect(closeFlushes()).toBe(1);
    expect(closing?.getSnapshot().context.closeReason).toBe('memory');
    release();
    /* The reopen it waited behind then opens the project again. */
    await vi.waitFor(() => {
      const reopened = registry.getSnapshot().context.refs[projectId];
      expect(reopened).toBeDefined();
      expect(reopened).not.toBe(closing);
    });
  });

  it('should close a failed session and open the project again as one reopen', async () => {
    const { registry } = await compose();
    opener.latest(projectId)!.refuse('runtime would not close', 'closeRuntime');
    const failed = registry.getSnapshot().context.refs[projectId];
    await closeTo(registry, 'failed');
    opener.latest(projectId)!.refuse(undefined, 'closeRuntime');

    render(<ProjectRouteNotice state={{ kind: 'closed', routeKey: projectId, project, reason: 'user' }} />);
    await userEvent.click(screen.getByRole('button', { name: 'Reopen project' }));

    await vi.waitFor(() => {
      const reopened = registry.getSnapshot().context.refs[projectId];
      expect(reopened).toBeDefined();
      expect(reopened).not.toBe(failed);
    });
    expect(registry.getSnapshot().context.status[projectId]?.state).not.toBe('failed');
  });

  it('should reopen a failed session whose refused close left its runs listed, without a confirm dialog', async () => {
    const { registry } = await compose();
    const failed = registry.getSnapshot().context.refs[projectId];
    failed?.send({ type: 'projectedRunsChanged', runs: [testChatId('run')], stoppableRuns: [] });
    /* A7c: the run lists no stoppable run, so its cancel has nothing to refuse; the runtime's close refuses instead. */
    opener.latest(projectId)!.refuse('runtime would not close', 'closeRuntime');
    await closeTo(registry, 'failed');
    expect(failed?.getSnapshot().context.runs).toEqual(['run']);
    opener.latest(projectId)!.refuse(undefined, 'closeRuntime');

    render(<ProjectRouteNotice state={{ kind: 'closed', routeKey: projectId, project, reason: 'user' }} />);
    await userEvent.click(screen.getByRole('button', { name: 'Reopen project' }));

    await vi.waitFor(() => {
      const reopened = registry.getSnapshot().context.refs[projectId];
      expect(reopened).toBeDefined();
      expect(reopened).not.toBe(failed);
    });
    expect(registry.getSnapshot().context.status[projectId]?.state).not.toBe('failed');
  });
});

/* Project identity W8: a project-id address whose only copies here are not listed answers as the open table does. */
describe('a project-id address held only by copies the library does not list', () => {
  const addressedId = 'proj_twinshaft000000000000';
  const state: ProjectRouteState = { kind: 'missing', slugs: { workspaceSlug: 'home', projectSlug: addressedId } };
  const awayCopy = { workingCopyId: 'wc_awaycopy0000000000000', projectId: addressedId, place: 'Drive/twin-shaft' };

  const cloudEntry = { id: addressedId, name: 'Twin Shaft', role: 'owner' };
  const unknownCopy = { workingCopyId: 'wc_unknowncopy0000000000', projectId: addressedId, place: 'Home/twin-shaft' };

  beforeEach(() => {
    addressed.listing = { projects: [], awayCopies: [], unknownCopies: [] };
    addressed.opened = [];
    addressed.cloud = [cloudEntry];
    addressed.account = 'account-a';
    addressed.rows = [];
    addressed.folder = undefined;
    addressed.events = [];
    refreshWorkspaceCatalog.mockClear();
  });

  it('should say where an away copy is and offer Reconnect and Download another copy', () => {
    const spec = describeProjectRouteNotice(state, idleWindowMilliseconds, {
      copies: { away: [{ ...awayCopy, unsyncedAtClose: true }] as never, unknown: [], cloudHeld: true },
    });

    expect(spec?.title).toBe('This project is in a folder that isn’t connected');
    expect(spec?.description).toContain('Drive/twin-shaft');
    expect(spec?.description).toContain('may hold changes that aren’t backed up');
    /* UX policy rule 13: the place is the cloud, never "Tau Cloud". */
    expect(spec?.description).toContain('download another copy from the cloud.');
    expect(spec?.actions.map(({ run, isPrimary }) => ({ run, isPrimary }))).toEqual([
      { run: 'reconnect-copy', isPrimary: true },
      { run: 'download-copy', isPrimary: undefined },
    ]);
  });

  it('should never call a copy it cannot read "not connected", nor offer a download', () => {
    const spec = describeProjectRouteNotice(state, idleWindowMilliseconds, {
      copies: { away: [awayCopy] as never, unknown: [unknownCopy] as never, cloudHeld: true },
    });

    expect(spec?.title).toBe('This project can’t be opened right now');
    expect(spec?.actions.map(({ run }) => run)).toEqual(['refresh-library', 'projects']);
  });

  /* Re-review N2: the notice names the place of a copy it cannot read and links its library entry. */
  it('should say where a copy it cannot read is and link the library, offering no download for a failed read', () => {
    const spec = describeProjectRouteNotice(state, idleWindowMilliseconds, {
      copies: { away: [], unknown: [unknownCopy] as never, cloudHeld: true },
    });

    expect(spec?.description).toContain('Home/twin-shaft');
    expect(spec?.actions.map(({ label, run }) => ({ label, run }))).toEqual([
      { label: 'Refresh', run: 'refresh-library' },
      { label: 'Show in library', run: 'projects' },
    ]);
  });

  it('should offer another copy beside a copy that reads invalid, only when the cloud holds the project', () => {
    const invalid = [{ ...unknownCopy, invalid: true }] as never;
    const held = describeProjectRouteNotice(state, idleWindowMilliseconds, {
      copies: { away: [], unknown: invalid, cloudHeld: true },
    });
    const notHeld = describeProjectRouteNotice(state, idleWindowMilliseconds, {
      copies: { away: [], unknown: invalid, cloudHeld: false },
    });

    expect(held?.description).toContain('Home/twin-shaft');
    expect(held?.description).toContain('download another copy from the cloud.');
    expect(held?.actions.map(({ run, isPrimary }) => ({ run, isPrimary }))).toEqual([
      { run: 'projects', isPrimary: true },
      { run: 'download-copy', isPrimary: undefined },
    ]);
    expect(notHeld?.actions.map(({ run }) => run)).toEqual(['refresh-library', 'projects']);
  });

  /* Re-review N3: another copy comes from Tau Cloud only for a signed-in person whose listing holds the project. */
  it.each([
    { label: 'the cloud listing does not hold the project', cloud: [], account: 'account-a' },
    { label: 'the person is signed out', cloud: undefined, account: undefined },
  ])('should not offer Download another copy when $label', ({ cloud, account }) => {
    addressed.cloud = cloud ?? [cloudEntry];
    addressed.account = account;
    addressed.listing = { projects: [], awayCopies: [awayCopy], unknownCopies: [] };
    render(<ProjectRouteNotice state={state} />);

    expect(screen.getByRole('button', { name: 'Reconnect' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Download another copy' })).toBeNull();
    expect(screen.getByText(/Drive\/twin-shaft/u)).not.toMatchTextContent(/download/iu);
  });

  /* Re-review N5: the folder's permission is asked within the click, before the open lists anything. */
  it('should ask the folder’s permission on the click, before the open starts', async () => {
    addressed.listing = { projects: [], awayCopies: [awayCopy], unknownCopies: [] };
    addressed.rows = [{ workingCopyId: awayCopy.workingCopyId, projectId: addressedId, backend: 'webaccess' }];
    addressed.folder = { name: 'Drive' };
    render(<ProjectRouteNotice state={state} />);
    /* The folder is found before the click. */
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0);
    });

    await userEvent.click(screen.getByRole('button', { name: 'Reconnect' }));

    await vi.waitFor(() => {
      expect(addressed.events).toEqual(['permission', 'open:granted']);
    });
    expect(addressed.opened).toEqual([{ entry: cloudEntry, choice: 'reconnect' }]);
  });

  it('should ask about an away copy when every listed copy of the project is in Trash (N4)', () => {
    addressed.listing = {
      projects: [{ id: 'wc_trashedcopy00000000000', projectId: addressedId, deletedAt: 2 }],
      awayCopies: [awayCopy],
      unknownCopies: [],
    };
    render(<ProjectRouteNotice state={state} />);

    expect(
      screen.getByRole('heading', { level: 3, name: 'This project is in a folder that isn’t connected' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reconnect' })).toBeInTheDocument();
  });

  it('should open the addressed project with the choice the person made on the notice', async () => {
    addressed.listing = { projects: [], awayCopies: [awayCopy], unknownCopies: [] };
    render(<ProjectRouteNotice state={state} />);

    expect(screen.getByText(/Drive\/twin-shaft/u)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Download another copy' }));

    await vi.waitFor(() => {
      expect(addressed.opened).toEqual([{ entry: cloudEntry, choice: 'download' }]);
    });
  });

  it('should refresh the library for a copy it cannot read', async () => {
    addressed.listing = {
      projects: [],
      awayCopies: [],
      unknownCopies: [{ workingCopyId: 'wc_unknowncopy0000000000', projectId: addressedId, place: 'Home/twin-shaft' }],
    };
    render(<ProjectRouteNotice state={state} />);

    await userEvent.click(screen.getByRole('button', { name: 'Refresh' }));

    expect(refreshWorkspaceCatalog).toHaveBeenCalledOnce();
    expect(addressed.opened).toEqual([]);
  });

  it('should stay "not found" when no copy of the project is on this device', () => {
    render(<ProjectRouteNotice state={state} />);

    expect(screen.getByText('Project not found')).toBeInTheDocument();
  });
});
