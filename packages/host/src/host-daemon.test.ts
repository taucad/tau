import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

import { jobRunnerIdSchema } from '@taucad/jobs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebSocket, WebSocketServer } from 'ws';
import { NodeFsChannel, NodeFsProviderClient } from '@taucad/filesystem/backend';
import { acquireNodeAuthorityWriter } from '@taucad/filesystem/backend/node';
import type { NodeFsWatchEvent } from '@taucad/filesystem/backend/node';
import { parseProjectIdentityBytes } from '@taucad/project-core/identity';
import { projectIdSchema } from '@taucad/project-core/project-id';
import { revisionBranchName, tauRemoteUrl } from '@taucad/revisions';
import workbenchBundles from '@taucad/workbench/agent/resources.js';
import { defineConfiguration } from '@taucad/runtime/schema';
import {
  connectMachineChannel,
  defineMachine,
  machineOperationIdSchema,
  machineIdSchema,
  hostActorIdSchema,
} from '@taucad/runtime/machine';
import type { MachineArtifactReference } from '@taucad/runtime/machine';
import type { RuntimeClient } from '@taucad/runtime/client';
import { createFileSystemBridgeProxy } from '@taucad/runtime/filesystem';
import type { FileSystemBridgeConnection } from '@taucad/runtime/filesystem';
import type * as runtimeFilesystem from '@taucad/runtime/filesystem';
import type * as runtimeHost from '@taucad/runtime/host';
import type * as runtimeHostNode from '@taucad/runtime/host/node';
import { modelAttemptIdSchema, storedRunIdSchema } from '@taucad/agent-host/wire';
import { z } from 'zod';

import { startHostDaemon } from '#host-daemon.js';
import { createNodeLauncher } from '#node-launcher.fixture.js';
import type { HostDaemonEvent } from '#host-daemon.js';
import { writeHostCredential } from '#credential-store.js';
import * as revisions from '#revisions.js';
import * as agentTools from '#agent-tools.js';
import type { HostPrepareKernel } from '#agent-tools.js';
import * as agentServer from '#agent-server.js';
import { nodeFsPortOfSocket } from '#files-socket.js';
import * as machineHost from '#machine-host.js';
import * as projectHosts from '#project-host.js';
import type { HostJobWorkerFactory } from '#job-worker.js';
import type * as runtimeChildSupervisor from '#runtime-child-supervisor.js';
import type { RuntimeChildHandle } from '#runtime-child-supervisor.js';
import { testChatId, testCommandId, testMessageId, testRunId, testToolCallId } from '#wire-ids.fixture.js';
import { checkoutIdSchema } from '@taucad/project-core/checkout-id';
import { pairedDeviceIdSchema } from '@taucad/project-core/paired-device-id';
import { userIdSchema } from '@taucad/project-core/user-id';
import { modelRouteIdSchema } from '@taucad/project-core/model-route-id';

/* The project the checkouts below name; the daemon reads its own from the workspace. */
const workspaceProject = projectIdSchema.parse('proj_DaemonWorkspace000001');

/* Observe the filesystem the daemon binds to its runtime child, without changing
 * it: the captured thunk is the connection that child's bridge opens. */
/* Every session the daemon's machine admission revokes, so a case sees a closed channel give its session back. */
const revokedSessions = vi.hoisted(() => [] as unknown[]);
vi.mock('@taucad/runtime/host', async (importOriginal) => {
  const original = await importOriginal<typeof runtimeHost>();
  return {
    ...original,
    createHostAdmissionAuthority: (input: Parameters<typeof original.createHostAdmissionAuthority>[0]) => {
      const admission = original.createHostAdmissionAuthority(input);
      return {
        ...admission,
        revoke: (session: Parameters<typeof admission.revoke>[0]) => {
          revokedSessions.push(session);
          return admission.revoke(session);
        },
      };
    },
  };
});
/* A machine host whose quiesce a case times out with a start still in flight, counting the resumes it hands out. */
const machineQuiesce = vi.hoisted(() => ({ isStartInFlight: false, resumes: 0 }));
/* What the machine host answers when asked which machines a streamed run feeds, in place of its own answer (the host
 * owns that read and its tests). */
const machineStreaming = vi.hoisted(() => ({
  machines: undefined as undefined | ReadonlyArray<Readonly<{ machineId: string; name: string }>>,
}));
vi.mock('@taucad/runtime/host/node', async (importOriginal) => {
  const original = await importOriginal<typeof runtimeHostNode>();
  return {
    ...original,
    createNodeMachineHost: async (input: Parameters<typeof original.createNodeMachineHost>[0]) => {
      const host = await original.createNodeMachineHost(input);
      return {
        ...host,
        quiesce: async (options?: Parameters<typeof host.quiesce>[0]) => {
          if (machineQuiesce.isStartInFlight) {
            throw new original.MachineHostStartInFlightError(() => {
              machineQuiesce.resumes += 1;
            });
          }
          return host.quiesce(options);
        },
        streamingMachines: async () => machineStreaming.machines ?? host.streamingMachines(),
      };
    },
  };
});
const runtimeFileSystemOpens = vi.hoisted(() => [] as Array<() => FileSystemBridgeConnection>);
vi.mock('@taucad/runtime/filesystem', async (importOriginal) => {
  const original = await importOriginal<typeof runtimeFilesystem>();
  return {
    ...original,
    fromFileSystemBridge: (open: () => FileSystemBridgeConnection) => {
      runtimeFileSystemOpens.push(open);
      return original.fromFileSystemBridge(open);
    },
  };
});

/* Observe every runtime child the daemon starts and each frame it posts to one, without changing either. A case
 * can act at the instant a start begins through `runtimeChildStart.hook`. */
const runtimeChildren = vi.hoisted(
  () => [] as Array<{ readonly handle: RuntimeChildHandle; readonly frames: Array<{ readonly type: string }> }>,
);
const runtimeChildStart = vi.hoisted(() => ({
  hook: undefined as (() => void) | undefined,
  /** Holds each started child's `closed` after its exit, as a slow temp-directory removal does. */
  holdClosed: undefined as Promise<void> | undefined,
}));
vi.mock('#runtime-child-supervisor.js', async (importOriginal) => {
  const original = await importOriginal<typeof runtimeChildSupervisor>();
  return {
    ...original,
    startRuntimeChild: async (
      options: Parameters<typeof original.startRuntimeChild>[0],
    ): Promise<RuntimeChildHandle> => {
      runtimeChildStart.hook?.();
      const handle = await original.startRuntimeChild(options);
      const frames: Array<{ readonly type: string }> = [];
      runtimeChildren.push({ handle, frames });
      const hold = runtimeChildStart.holdClosed;
      return {
        ...handle,
        ...(hold
          ? {
              closed: (async () => {
                const result = await handle.closed;
                await hold;
                return result;
              })(),
            }
          : {}),
        post: (frame) => {
          frames.push(frame);
          handle.post(frame);
        },
      };
    },
  };
});

/* Observe the tool-surface decision the daemon forwards, without changing it. */
const registrySpy = vi.spyOn(agentTools, 'createHostToolRegistry');
/* Observe the artifact reader the daemon hands its machine runtime, without changing it. */
const machineRuntimeSpy = vi.spyOn(machineHost, 'createNodeMachineRuntime');
/* Captured before the spy replaces it: a case that counts subscriptions still
 * has to build the real revision tree around the real launcher. */
const realCreateProjectRevisions = revisions.createProjectRevisions;
const revisionsSpy = vi.spyOn(revisions, 'createProjectRevisions');
/* Observe the launcher the daemon serves on its agent channel, without changing it. */
const agentServerSpy = vi.spyOn(agentServer, 'startAgentServer');
/* Observe the credential port and model transport the daemon gives its project host. */
const projectHostSpy = vi.spyOn(projectHosts, 'createProjectHost');

let temporaryDirectory: string | undefined;
const originalWorkingDirectory = process.cwd();
const resources: Array<{ close(): void }> = [];

afterEach(async () => {
  delete process.env['TAU_CONFIG_DIR'];
  delete process.env['TAU_SECRET_VAULT'];
  process.chdir(originalWorkingDirectory);
  for (const resource of resources.splice(0)) {
    resource.close();
  }
  if (temporaryDirectory) {
    await rm(temporaryDirectory, { recursive: true });
    temporaryDirectory = undefined;
  }
});

const agentToken = 'daemon-agent-token-with-at-least-32-characters';

const fixtureConfiguration = defineConfiguration({
  id: 'fixture.configuration',
  version: '1',
  schema: z.strictObject({}),
  ui: { version: 1, rjsf: {} },
});

/* The daemon only lists what `--machines` admitted; the host names no real provider. */
const fixtureMachineDefinition = {
  id: 'fixture-printer',
  name: 'Fixture printer',
  version: '1',
  protocolVersion: 2,
  vendor: 'fixture',
  manifest: {
    version: 3,
    identity: {
      typeId: 'fixture.printer',
      vendor: 'fixture',
      model: 'fixture-printer',
      displayName: 'Fixture printer',
    },
    connection: { transport: 'network', exclusive: false, opening: 'nothing', identity: 'authenticated' },
    axes: [],
    components: [{ id: 'controller', label: 'Controller', kind: 'controller' }],
    processes: [
      {
        type: 'fff',
        version: 1,
        geometry: {
          unit: 'mm',
          buildVolume: { x: 200, y: 200, z: 200 },
          enclosure: { outer: { x: 300, y: 300, z: 400 }, enclosed: false, doors: [] },
          kinematics: 'cartesian-bedslinger',
          bedMotion: 'y',
          origin: 'front-left',
          toolheadHome: { x: 1, y: 1, z: 200 },
          materialSystemMount: 'none',
        },
        filamentDiameter: { value: 1.75, unit: 'mm' },
        bed: { maximumTemperature: { value: 100, unit: 'Cel' }, plates: [{ id: 'smooth', label: 'Smooth plate' }] },
        chamber: { enclosed: false, heated: false },
        speedProfiles: [],
        slicing: {
          recommended: {
            layerHeight: { value: 0.2, unit: 'mm' },
            walls: 2,
            infillPercent: 15,
            nozzleTemperature: { value: 210, unit: 'Cel' },
            bedTemperature: { value: 60, unit: 'Cel' },
          },
          presets: [
            { id: 'fast', label: 'Fast', layerHeight: { value: 0.28, unit: 'mm' } },
            { id: 'standard', label: 'Standard', layerHeight: { value: 0.2, unit: 'mm' } },
            { id: 'fine', label: 'Fine', layerHeight: { value: 0.12, unit: 'mm' } },
          ],
        },
      },
    ],
    actions: [],
    holds: [],
    jobs: { type: 'unsupported' },
    stop: { motion: 'halts', spindle: 'none', heaters: 'off', position: 'may-be-lost', recovery: [] },
    observations: [],
    qualifications: [],
  },
  bindingConfiguration: fixtureConfiguration,
  submissionConfiguration: fixtureConfiguration,
  async *discover() {
    yield* [];
  },
  async connect() {
    throw new Error('The fixture printer does not connect.');
  },
} satisfies Parameters<typeof defineMachine>[0];
const fixtureMachine = defineMachine(fixtureMachineDefinition);
/* The same machine on a serial port, which a daemon without serial access lists unavailable. */
const fixtureSerialMachine = defineMachine({
  ...fixtureMachineDefinition,
  id: 'fixture-router',
  manifest: {
    ...fixtureMachineDefinition.manifest,
    connection: { ...fixtureMachineDefinition.manifest.connection, transport: 'serial' },
  },
});

/** A machine with no `git` records nothing, so the native rows sit out. */
const hasGit = ((): boolean => {
  try {
    execFileSync('git', ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

type StubRelay = {
  readonly url: URL;
  readonly control: Promise<WebSocket>;
  /** Every control frame the daemon has sent, parsed. */
  readonly controlFrames: unknown[];
  /** Every plain HTTP request the daemon made: method, path and query, and its `authorization`. */
  readonly requests: Array<{ readonly line: string; readonly authorization: string | undefined }>;
  /** The route socket the daemon spliced onto `pathname`. */
  route(pathname: string): Promise<WebSocket>;
  /** The first frame the daemon pushed *through* that route. */
  firstFrame(pathname: string): Promise<WebSocket.RawData>;
};

/**
 * A relay that accepts the control socket and every session route, and hands
 * each one back by path. Unlike the real API it reaps nothing on its own, so a
 * test decides exactly when a peerless route dies.
 */
const startRelay = async (
  options: {
    readonly refuse?: (pathname: string) => boolean;
    readonly onRequest?: (pathname: string) => void;
  } = {},
): Promise<StubRelay> => {
  const httpServer = createServer();
  resources.push(httpServer);
  const socketServer = new WebSocketServer({ noServer: true });
  resources.push(socketServer);
  const control = Promise.withResolvers<WebSocket>();
  const controlFrames: unknown[] = [];
  const requests: StubRelay['requests'] = [];
  const routeSockets = new Map<string, PromiseWithResolvers<WebSocket>>();
  const routeFrames = new Map<string, PromiseWithResolvers<WebSocket.RawData>>();
  const slotFor = <T>(slots: Map<string, PromiseWithResolvers<T>>, key: string): PromiseWithResolvers<T> => {
    const existing = slots.get(key);
    if (existing) {
      return existing;
    }
    const created = Promise.withResolvers<T>();
    slots.set(key, created);
    return created;
  };
  /* Anything that is not an upgrade is refused rather than left hanging: this
   * origin is also the Tau API, so a daemon may ask it for a Git advertisement,
   * and a socket that never answers would hold the close cut open. */
  httpServer.on('request', (request, response) => {
    requests.push({
      line: `${request.method ?? ''} ${request.url ?? ''}`,
      authorization: request.headers.authorization,
    });
    options.onRequest?.(new URL(request.url ?? '/', 'http://relay.invalid').pathname);
    response.statusCode = 404;
    response.end();
  });
  httpServer.on('upgrade', (request, socket, head) => {
    if (options.refuse?.(new URL(request.url ?? '/', 'http://relay.invalid').pathname)) {
      socket.destroy();
      return;
    }
    socketServer.handleUpgrade(request, socket, head, (accepted) => {
      const { pathname } = new URL(request.url ?? '/', 'http://relay.invalid');
      if (pathname === '/v1/agents/control') {
        accepted.on('message', (raw) => {
          controlFrames.push(JSON.parse(Buffer.from(raw as Uint8Array<ArrayBuffer>).toString('utf8')));
        });
        control.resolve(accepted);
        return;
      }
      /* Listen before resolving the socket: the daemon's agent channel posts its
       * hello the instant the splice opens, and `ws` drops a message that lands
       * with no listener attached. */
      accepted.on('message', (raw) => {
        slotFor(routeFrames, pathname).resolve(raw);
      });
      slotFor(routeSockets, pathname).resolve(accepted);
    });
  });
  await new Promise<void>((resolve) => {
    httpServer.listen(0, '127.0.0.1', resolve);
  });
  const address = httpServer.address();
  if (!address || typeof address === 'string') {
    throw new TypeError('Expected a TCP relay address.');
  }
  return {
    url: new URL(`http://127.0.0.1:${String(address.port)}`),
    control: control.promise,
    controlFrames,
    requests,
    route: async (pathname) => slotFor(routeSockets, pathname).promise,
    firstFrame: async (pathname) => slotFor(routeFrames, pathname).promise,
  };
};

/** An offer carrying all three routes, exactly as the API mints one for an agent-capable device. */
const agentOffer = (relayUrl: URL, sessionId: string, lifetimeMs = 60_000): Record<string, unknown> => {
  const route = (name: string): string =>
    new URL(`/v1/agents/sessions/${sessionId}/host/${name}`, relayUrl).href.replace('http:', 'ws:');
  return {
    v: 1,
    type: 'offer',
    sessionId,
    runtimeVersion: 'test-version',
    runtimeUrl: route('runtime'),
    fileSystemUrl: route('fs'),
    agentUrl: route('agent'),
    runtimeAuthorization: 'r'.repeat(32),
    fileSystemAuthorization: 'f'.repeat(32),
    agentAuthorization: 'a'.repeat(32),
    expiresAt: new Date(Date.now() + lifetimeMs).toISOString(),
  };
};

const routePath = (sessionId: string, name: string): string => `/v1/agents/sessions/${sessionId}/host/${name}`;

/** The API's 15 s reap of a route whose browser peer never connected. */
const reapRoute = async (relay: StubRelay, sessionId: string, name: string): Promise<void> => {
  const socket = await relay.route(routePath(sessionId, name));
  socket.close(1008, 'route peer did not connect');
};

/** Launcher-1 options over a workspace inside the test's own temporary directory. */
const agentOptionsIn = async (root: string) => {
  const workspaceRoot = join(root, 'workspace');
  await mkdir(workspaceRoot, { recursive: true });
  return {
    workspaceRoot,
    /* Never contacted: no test here runs a model turn. */
    gatewayBaseUrl: 'http://127.0.0.1:1',
    model: { id: 'fixture-model', contextWindow: 1000 },
    systemPrompt: 'You are a fixture.',
    token: agentToken,
    port: 0,
  } as const;
};

/** A paired daemon with the agent capability on, over a stub relay. */
const startPairedAgentDaemon = async (
  root: string,
  relay: StubRelay,
  events: HostDaemonEvent[],
): Promise<ReturnType<typeof startHostDaemon>> => {
  await writeHostCredential({
    v: 1,
    deviceId: pairedDeviceIdSchema.parse('device-1'),
    credential: 'secret-credential-value-that-never-enters-a-url',
  });
  return startHostDaemon({
    relayUrl: relay.url,
    runtimeHost: { modulePath: fileURLToPath(new URL('fixtures/runtime-host-proof-child.mjs', import.meta.url)) },
    agent: await agentOptionsIn(root),
    onEvent: (event) => events.push(event),
  });
};

/** Arm the real host watch, including the macOS FSEvents liveness handshake. */
const armDaemonWatch = async (
  reader: NodeFsProviderClient,
  writer: NodeFsProviderClient,
): Promise<{ readonly events: NodeFsWatchEvent[]; readonly unsubscribe: () => void }> => {
  const events: NodeFsWatchEvent[] = [];
  const unsubscribe = await reader.watch({ paths: [''], recursive: true }, (event) => events.push(event));
  const deadline = Date.now() + 10_000;
  while (!events.some((event) => event.type === 'change' && event.path === '.authority-watch-probe')) {
    if (Date.now() > deadline) {
      throw new Error(`Daemon authority watch never became live: ${JSON.stringify(events)}`);
    }
    // oxlint-disable-next-line no-await-in-loop -- a real macOS watcher needs a delivered probe before the observed write.
    await writer.writeFile('.authority-watch-probe', String(Date.now()));
    // oxlint-disable-next-line no-await-in-loop -- liveness probing is deliberately paced.
    await delay(100);
  }
  events.length = 0;
  return { events, unsubscribe };
};

/** Return the real daemon composition captured by the two narrow observation spies. */
const requiredDaemonComposition = () => {
  const registryResult = registrySpy.mock.results.at(-1);
  const revisionCall = revisionsSpy.mock.calls.at(-1)?.[0];
  const filesystem = revisionCall?.filesystem;
  const useFileSystem = revisionCall?.useFileSystem;
  const checkoutMutation = revisionCall?.checkoutMutation;
  const checkouts = revisionCall?.checkouts;
  if (registryResult?.type !== 'return' || !filesystem || !useFileSystem || !checkoutMutation || !checkouts) {
    throw new TypeError('Expected the daemon filesystem composition.');
  }
  return {
    registry: registryResult.value,
    filesystem,
    useFileSystem,
    checkoutMutation,
    checkouts,
  };
};

type ShutdownRuntimeClient = agentTools.HostRuntimeClient & {
  shutdown(options?: { drain?: boolean }): Promise<void>;
};

/** Whether the tool-facing projection retains the daemon-owned shutdown method. */
const isShutdownRuntimeClient = (client: agentTools.HostRuntimeClient): client is ShutdownRuntimeClient =>
  'shutdown' in client && typeof client.shutdown === 'function';

/** Narrow the tool-facing runtime projection back to the daemon-owned lifecycle handle. */
const requireShutdownRuntimeClient = (client: agentTools.HostRuntimeClient): ShutdownRuntimeClient => {
  if (!isShutdownRuntimeClient(client)) {
    throw new TypeError('Expected the daemon runtime lifecycle handle.');
  }
  return client;
};

type TerminableRuntimeClient = agentTools.HostRuntimeClient & Pick<RuntimeClient, 'lifecycleState' | 'terminate'>;

/** Whether the tool-facing projection retains the client's own termination state. */
const isTerminableRuntimeClient = (client: agentTools.HostRuntimeClient): client is TerminableRuntimeClient =>
  'terminate' in client && typeof client.terminate === 'function';

/** Narrow the tool-facing runtime projection back to the client's own termination state. */
const requireTerminableRuntimeClient = (client: agentTools.HostRuntimeClient): TerminableRuntimeClient => {
  if (!isTerminableRuntimeClient(client)) {
    throw new TypeError('Expected the daemon runtime client.');
  }
  return client;
};

describe('startHostDaemon', () => {
  it('forwards the published workbench skill into its real tool registry', async () => {
    temporaryDirectory = await mkdtemp(join(tmpdir(), 'tau-host-daemon-workbench-'));
    process.env['TAU_CONFIG_DIR'] = temporaryDirectory;
    process.chdir(fileURLToPath(new URL('../../..', import.meta.url)));
    const relay = await startRelay();
    registrySpy.mockClear();
    await writeHostCredential({
      v: 1,
      deviceId: pairedDeviceIdSchema.parse('device-1'),
      credential: 'secret-credential-value-that-never-enters-a-url',
    });
    const daemon = startHostDaemon({
      relayUrl: relay.url,
      runtimeHost: { modulePath: fileURLToPath(new URL('fixtures/runtime-host-proof-child.mjs', import.meta.url)) },
      agent: await agentOptionsIn(temporaryDirectory),
      systemSkillBundles: workbenchBundles,
    });
    try {
      await daemon.ready;
      expect(registrySpy.mock.lastCall?.[0]?.systemSkillBundles).toEqual(workbenchBundles);
      const { registry } = requiredDaemonComposition();
      const activated = await registry.invoke({
        toolCallId: testToolCallId('workbench-skill'),
        toolName: 'use_skill',
        input: { skillName: 'workbench' },
        signal: new AbortController().signal,
      });
      expect(activated.isError).toBe(false);
      expect(JSON.stringify(activated.content)).toContain('Read before you rearrange');
    } finally {
      await daemon.close();
    }
  });

  it('should bind the real runtime child to the daemon filesystem authority', async () => {
    temporaryDirectory = await mkdtemp(join(tmpdir(), 'tau-host-daemon-runtime-authority-'));
    process.env['TAU_CONFIG_DIR'] = temporaryDirectory;
    process.chdir(fileURLToPath(new URL('../../..', import.meta.url)));
    const originalExecArgv = process.execArgv;
    process.execArgv = [...originalExecArgv, '--import', 'tsx'];
    registrySpy.mockClear();
    const relay = await startRelay();
    await writeHostCredential({
      v: 1,
      deviceId: pairedDeviceIdSchema.parse('device-1'),
      credential: 'secret-credential-value-that-never-enters-a-url',
    });
    const daemon = startHostDaemon({
      relayUrl: relay.url,
      runtimeHost: { modulePath: fileURLToPath(new URL('../../cli/src/host-runtime-child.ts', import.meta.url)) },
      agent: { ...(await agentOptionsIn(temporaryDirectory)), testModel: false },
    });

    let outcome: Awaited<ReturnType<ReturnType<typeof agentTools.createHostToolRegistry>['invoke']>>;
    try {
      await daemon.ready;
      const registryResult = registrySpy.mock.results.at(-1);
      if (registryResult?.type !== 'return') {
        throw new TypeError('Expected the daemon tool registry.');
      }
      const registry = registryResult.value;
      const create = await registry.invoke({
        toolCallId: testToolCallId('runtime-authority-create'),
        toolName: 'create_file',
        input: {
          targetFile: 'main.scad',
          content: 'difference(){ cylinder(d=34,h=14,$fn=6); cylinder(d=8,h=16,$fn=32); }\n',
        },
        signal: new AbortController().signal,
      });
      expect(create.isError).toBe(false);
      outcome = await registry.invoke({
        toolCallId: testToolCallId('runtime-authority-render'),
        toolName: 'evaluate_model',
        input: { targetFile: 'main.scad' },
        signal: new AbortController().signal,
      });
    } finally {
      await daemon.close();
      process.execArgv = originalExecArgv;
    }

    const serialized = JSON.stringify(outcome.content);
    expect(outcome.isError, serialized).toBe(false);
    expect(serialized).toContain('"success":true');
    expect(serialized).toContain('"status":"ready"');
  }, 120_000);

  it('should keep tool and revision checkout writes on one daemon authority until close', async () => {
    temporaryDirectory = await mkdtemp(join(tmpdir(), 'tau-host-daemon-authority-'));
    process.env['TAU_CONFIG_DIR'] = temporaryDirectory;
    process.chdir(fileURLToPath(new URL('../../..', import.meta.url)));
    registrySpy.mockClear();
    revisionsSpy.mockClear();
    const relay = await startRelay();
    const events: HostDaemonEvent[] = [];
    const daemon = await startPairedAgentDaemon(temporaryDirectory, relay, events);
    await daemon.ready;

    const { registry, filesystem, useFileSystem, checkouts } = requiredDaemonComposition();
    expect(filesystem).toBeTypeOf('function');
    expect(useFileSystem).toBeTypeOf('function');
    const agentConfiguration = await agentOptionsIn(temporaryDirectory);
    const { workspaceRoot } = agentConfiguration;
    const candidateRoot = join(temporaryDirectory, 'candidate');
    await mkdir(candidateRoot);
    const candidate = {
      id: checkoutIdSchema.parse('candidate-1'),
      projectId: workspaceProject,
      root: candidateRoot,
      kind: 'linked',
      branch: revisionBranchName('candidate'),
      baseRevisionId: undefined,
    } as const;

    await useFileSystem(candidate, async (provider) => {
      await provider.writeFile('prepared.txt', 'prepared\n');
    });
    expect(await readFile(join(candidateRoot, 'prepared.txt'), 'utf8')).toBe('prepared\n');
    expect(() => {
      void filesystem(candidate);
    }).toThrow(/unadmitted/u);

    checkouts.set(testRunId('run-candidate'), {
      cwd: candidateRoot,
      mode: 'candidate',
    });
    checkouts.set(storedRunIdSchema.parse('run-candidate-2'), {
      cwd: candidateRoot,
      mode: 'candidate',
    });
    const candidateWrite = await registry.invoke({
      toolCallId: testToolCallId('candidate-write'),
      toolName: 'create_file',
      input: { targetFile: 'agent.txt', content: 'candidate\n' },
      runId: testRunId('run-candidate'),
      signal: new AbortController().signal,
    });
    expect(candidateWrite.isError).toBe(false);
    expect(await readFile(join(candidateRoot, 'agent.txt'), 'utf8')).toBe('candidate\n');
    checkouts.delete(testRunId('run-candidate'));
    expect(await Promise.resolve(filesystem(candidate))).toBeDefined();
    checkouts.delete('run-candidate-2');
    expect(() => {
      void filesystem(candidate);
    }).toThrow(/unadmitted/u);

    const live = {
      id: checkoutIdSchema.parse('live'),
      projectId: workspaceProject,
      root: workspaceRoot,
      kind: 'live',
      branch: revisionBranchName('main'),
      baseRevisionId: undefined,
    } as const;
    const [first, second] = await Promise.all([Promise.resolve(filesystem(live)), Promise.resolve(filesystem(live))]);
    expect(first).toBeInstanceOf(NodeFsProviderClient);
    expect(second).toBeInstanceOf(NodeFsProviderClient);
    if (!(first instanceof NodeFsProviderClient) || !(second instanceof NodeFsProviderClient)) {
      throw new TypeError('Expected daemon authority clients.');
    }
    const expected = new TextEncoder().encode('before\n');
    await first.writeFile('record.json', expected);
    const { events: watchEvents, unsubscribe } = await armDaemonWatch(first, second);
    const watchedWrite = await registry.invoke({
      toolCallId: testToolCallId('live-watch-write'),
      toolName: 'create_file',
      input: { targetFile: 'watched.txt', content: 'watched\n' },
      signal: new AbortController().signal,
    });
    expect(watchedWrite.isError).toBe(false);
    await vi.waitFor(
      () => {
        expect(watchEvents).toContainEqual({ type: 'change', path: 'watched.txt', kind: 'file' });
      },
      { timeout: 10_000 },
    );
    unsubscribe();
    const outcomes = await Promise.all([
      first.writeFileChecked({
        path: 'record.json',
        data: 'first\n',
        preconditions: [{ path: 'record.json', expected }],
      }),
      second.writeFileChecked({
        path: 'record.json',
        data: 'second\n',
        preconditions: [{ path: 'record.json', expected }],
      }),
    ]);
    expect(outcomes.map(({ status }) => status).sort()).toEqual(['applied', 'conflict']);
    const committed = outcomes[0].status === 'applied' ? 'first\n' : 'second\n';

    const canonicalWorkspaceRoot = await realpath(workspaceRoot);
    const authorityRoot = join(
      temporaryDirectory,
      'filesystem-authority',
      createHash('sha256').update(canonicalWorkspaceRoot).digest('hex'),
    );
    await expect(acquireNodeAuthorityWriter({ authorityRoot })).rejects.toMatchObject({
      code: 'AUTHORITY_ALREADY_OWNED',
    });

    await daemon.close();
    const replacement = await acquireNodeAuthorityWriter({ authorityRoot });
    await replacement.release();
    expect(await daemon.closed).toEqual({ cause: 'requested' });

    await expect(first.readFile('record.json', 'utf8')).rejects.toBeInstanceOf(Error);
    revisionsSpy.mockClear();
    const restarted = await startPairedAgentDaemon(temporaryDirectory, relay, events);
    await restarted.ready;
    const restartedRevisionCall = revisionsSpy.mock.calls.at(-1)?.[0];
    if (!restartedRevisionCall?.filesystem) {
      throw new TypeError('Expected restarted daemon filesystem composition.');
    }
    const restartedProvider = await Promise.resolve(restartedRevisionCall.filesystem(live));
    expect(await restartedProvider.readFile('record.json', 'utf8')).toBe(committed);
    await restarted.close();
    expect(await restarted.closed).toEqual({ cause: 'requested' });
  }, 30_000);

  it('should serve its folder to its own page on the tools authority, and nothing beside it', async () => {
    /* The configuration directory is the served folder's parent here, as it is for a folder directly under a
     * home directory: the authority's own directory sits beside the folder and stays outside every claim. */
    temporaryDirectory = await realpath(await mkdtemp(join(tmpdir(), 'tau-host-daemon-files-')));
    process.env['TAU_CONFIG_DIR'] = temporaryDirectory;
    process.chdir(fileURLToPath(new URL('../../..', import.meta.url)));
    registrySpy.mockClear();
    const uiRoot = join(temporaryDirectory, 'ui');
    await mkdir(uiRoot);
    await writeFile(join(uiRoot, 'index.html'), '<!doctype html><title>Tau</title>');
    await writeFile(join(temporaryDirectory, 'sibling.txt'), 'sibling secret');
    const relay = await startRelay();
    const events: HostDaemonEvent[] = [];
    await writeHostCredential({
      v: 1,
      deviceId: pairedDeviceIdSchema.parse('device-1'),
      credential: 'secret-credential-value-that-never-enters-a-url',
    });
    const agentConfiguration = await agentOptionsIn(temporaryDirectory);
    const daemon = startHostDaemon({
      relayUrl: relay.url,
      runtimeHost: { modulePath: fileURLToPath(new URL('fixtures/runtime-host-proof-child.mjs', import.meta.url)) },
      agent: { ...agentConfiguration, uiRoot },
      onEvent: (event) => events.push(event),
    });
    let socket: WebSocket | undefined;
    try {
      await daemon.ready;
      const ready = events.find((event) => event.type === 'agent' && event.state === 'ready');
      if (ready?.type !== 'agent' || ready.url === undefined) {
        throw new TypeError('Expected the agent channel URL.');
      }
      const origin = new URL(ready.url);
      const cookie = `${agentServer.hostSessionCookieName}=${agentToken}`;

      const answered = await fetch(new URL(agentServer.hostWorkspacePath, origin), { headers: { cookie } });
      const workspace = (await answered.json()) as { v: number; root: string; directory: string; projectId: string };
      const identity = parseProjectIdentityBytes(
        new Uint8Array(await readFile(join(agentConfiguration.workspaceRoot, '.tau', 'project.json'))),
      );
      expect(workspace).toStrictEqual({
        v: 1,
        root: temporaryDirectory,
        directory: 'workspace',
        projectId: identity.projectId,
      });

      socket = new WebSocket(new URL('/files', origin).href.replace('http:', 'ws:'), {
        headers: { origin: origin.origin, cookie },
      });
      const channel = new NodeFsChannel(nodeFsPortOfSocket(socket));
      await once(socket, 'open');
      const page = new NodeFsProviderClient(channel, workspace.root);

      await expect(page.readdir('')).resolves.toEqual(['workspace']);
      await expect(page.readFile('sibling.txt')).rejects.toMatchObject({ code: 'ENOENT' });
      await expect(page.readdir('filesystem-authority')).rejects.toMatchObject({ code: 'ENOENT' });
      await expect(page.writeFile('sibling.txt', 'changed')).rejects.toMatchObject({ code: 'EACCES' });
      await expect(
        new NodeFsProviderClient(channel, agentConfiguration.workspaceRoot).readdir(''),
      ).rejects.toMatchObject({ code: 'EACCES' });

      await page.writeFile('workspace/page.txt', 'from the page\n');
      expect(await readFile(join(agentConfiguration.workspaceRoot, 'page.txt'), 'utf8')).toBe('from the page\n');
      const pageEvents: NodeFsWatchEvent[] = [];
      await page.watch({ paths: [''], recursive: true }, (event) => pageEvents.push(event));
      const registryResult = registrySpy.mock.results.at(-1);
      if (registryResult?.type !== 'return') {
        throw new TypeError('Expected the daemon tool registry.');
      }
      const agentWrite = await registryResult.value.invoke({
        toolCallId: testToolCallId('page-watch-write'),
        toolName: 'create_file',
        input: { targetFile: 'agent.txt', content: 'from the agent\n' },
        signal: new AbortController().signal,
      });
      expect(agentWrite.isError).toBe(false);
      await vi.waitFor(
        () => {
          expect(pageEvents).toContainEqual({ type: 'change', path: 'workspace/agent.txt', kind: 'file' });
        },
        { timeout: 10_000 },
      );
      await expect(page.readFile('workspace/agent.txt', 'utf8')).resolves.toBe('from the agent\n');
      /* One authority: a checked write by the page conflicts with what the agent's tool just wrote. */
      await expect(
        page.writeFileChecked({
          path: 'workspace/agent.txt',
          data: 'stale\n',
          preconditions: [{ path: 'workspace/agent.txt', expected: null }],
        }),
      ).resolves.toMatchObject({ status: 'conflict' });
      expect(await readFile(join(temporaryDirectory, 'sibling.txt'), 'utf8')).toBe('sibling secret');

      /* The page's socket and its watch are still open: the stop settles them before the authority is released. */
      await daemon.close();
      expect(await daemon.closed).toEqual({ cause: 'requested' });
      const authorityRoot = join(
        temporaryDirectory,
        'filesystem-authority',
        createHash('sha256')
          .update(await realpath(agentConfiguration.workspaceRoot))
          .digest('hex'),
      );
      const replacement = await acquireNodeAuthorityWriter({ authorityRoot });
      await replacement.release();
    } finally {
      socket?.terminate();
      await daemon.close().catch(() => undefined);
    }
  }, 30_000);

  it('should serve no files and no workspace endpoint without a UI of its own', async () => {
    temporaryDirectory = await mkdtemp(join(tmpdir(), 'tau-host-daemon-no-files-'));
    process.env['TAU_CONFIG_DIR'] = temporaryDirectory;
    process.chdir(fileURLToPath(new URL('../../..', import.meta.url)));
    const relay = await startRelay();
    const events: HostDaemonEvent[] = [];
    const daemon = await startPairedAgentDaemon(temporaryDirectory, relay, events);
    try {
      await daemon.ready;
      const ready = events.find((event) => event.type === 'agent' && event.state === 'ready');
      if (ready?.type !== 'agent' || ready.url === undefined) {
        throw new TypeError('Expected the agent channel URL.');
      }
      const origin = new URL(ready.url);
      const cookie = `${agentServer.hostSessionCookieName}=${agentToken}`;

      const answered = await fetch(new URL(agentServer.hostWorkspacePath, origin), { headers: { cookie } });
      expect(answered.status).toBe(404);
      const socket = new WebSocket(new URL('/files', origin).href.replace('http:', 'ws:'), {
        headers: { origin: origin.origin, cookie },
      });
      await expect(once(socket, 'open')).rejects.toThrow(/404/u);
    } finally {
      await daemon.close();
    }
  }, 30_000);

  it('should keep filesystem authority until revision shutdown settles', async () => {
    temporaryDirectory = await mkdtemp(join(tmpdir(), 'tau-host-daemon-revision-drain-'));
    process.env['TAU_CONFIG_DIR'] = temporaryDirectory;
    process.chdir(fileURLToPath(new URL('../../..', import.meta.url)));
    registrySpy.mockClear();
    const revisionCloseEntered = Promise.withResolvers<void>();
    const allowRevisionClose = Promise.withResolvers<void>();
    revisionsSpy.mockImplementationOnce((options) => {
      const tree = realCreateProjectRevisions(options);
      return {
        ...tree,
        release: async (): Promise<void> => {
          revisionCloseEntered.resolve();
          await allowRevisionClose.promise;
          await tree.release();
          throw new Error('revision close failed after drain');
        },
      };
    });
    const relay = await startRelay();
    const daemon = await startPairedAgentDaemon(temporaryDirectory, relay, []);

    try {
      await daemon.ready;
      const registryResult = registrySpy.mock.results.at(-1);
      if (registryResult?.type !== 'return') {
        throw new TypeError('Expected the daemon tool registry.');
      }
      const write = await registryResult.value.invoke({
        toolCallId: testToolCallId('revision-drain-write'),
        toolName: 'create_file',
        input: { targetFile: 'pending.txt', content: 'accepted\n' },
        signal: new AbortController().signal,
      });
      expect(write.isError).toBe(false);

      const closing = daemon.close();
      await revisionCloseEntered.promise;
      const observeClose = async (): Promise<'closed'> => {
        await closing;
        return 'closed';
      };
      await expect(Promise.race([observeClose(), delay(50, 'pending')])).resolves.toBe('pending');

      const workspaceRoot = join(temporaryDirectory, 'workspace');
      const authorityRoot = join(
        temporaryDirectory,
        'filesystem-authority',
        createHash('sha256')
          .update(await realpath(workspaceRoot))
          .digest('hex'),
      );
      await expect(acquireNodeAuthorityWriter({ authorityRoot })).rejects.toMatchObject({
        code: 'AUTHORITY_ALREADY_OWNED',
      });
      allowRevisionClose.resolve();
      await expect(closing).rejects.toThrow('revision close failed after drain');
      /* The launcher refused its own release, so it is not retired — and neither
       * is the authority its retried close cut still has to read through (C70).
       * Release on a settled shutdown is pinned by the checked-write case above.
       */
      await expect(acquireNodeAuthorityWriter({ authorityRoot })).rejects.toMatchObject({
        code: 'AUTHORITY_ALREADY_OWNED',
      });
      const result = await daemon.closed;
      expect(result.cause).toBe('fatal');
      if (result.cause === 'fatal') {
        expect(result.error).toBeInstanceOf(AggregateError);
        expect(result.error.message).toBe('Tau Host shutdown did not release every accepted resource.');
      }
    } finally {
      allowRevisionClose.resolve();
      /* The launcher keeps refusing, so every re-attempt refuses with it. */
      await daemon.close().catch(() => undefined);
    }
  }, 30_000);

  it('should let the process exit while it keeps a project whose close was refused', async () => {
    temporaryDirectory = await mkdtemp(join(tmpdir(), 'tau-host-daemon-refused-close-'));
    process.env['TAU_CONFIG_DIR'] = temporaryDirectory;
    process.chdir(fileURLToPath(new URL('../../..', import.meta.url)));
    revisionsSpy.mockImplementationOnce((options) => {
      const tree = realCreateProjectRevisions(options);
      return {
        ...tree,
        release: async (): Promise<void> => {
          await tree.release();
          throw new Error('revision close refused');
        },
      };
    });
    const messagePorts = (): number =>
      process.getActiveResourcesInfo().filter((resource) => resource === 'MessagePort').length;
    const before = messagePorts();
    const relay = await startRelay();
    const daemon = await startPairedAgentDaemon(temporaryDirectory, relay, []);
    try {
      await daemon.ready;

      await expect(daemon.close()).rejects.toThrow('revision close refused');

      /* R5: the kept authority's channel no longer holds the event loop, so a
       * `tau serve` that closes once and reports the refusal exits. */
      expect(messagePorts()).toBe(before);
    } finally {
      await daemon.close().catch(() => undefined);
    }
  }, 30_000);

  it('should fail to start when the workspace store refuses to open', async () => {
    temporaryDirectory = await mkdtemp(join(tmpdir(), 'tau-host-daemon-refused-open-'));
    process.env['TAU_CONFIG_DIR'] = temporaryDirectory;
    process.chdir(fileURLToPath(new URL('../../..', import.meta.url)));
    const main = join(temporaryDirectory, 'main');
    const linked = join(temporaryDirectory, 'linked');
    execFileSync('git', ['init', '--quiet', '--initial-branch=main', main]);
    await writeFile(join(main, 'a.txt'), 'a\n');
    execFileSync('git', ['-C', main, 'add', 'a.txt']);
    execFileSync('git', [
      '-C',
      main,
      '-c',
      'user.name=Ada',
      '-c',
      'user.email=ada@example.com',
      'commit',
      '--quiet',
      '-m',
      'A',
    ]);
    execFileSync('git', ['-C', main, 'worktree', 'add', '--quiet', '-b', 'side', linked]);
    const events: HostDaemonEvent[] = [];
    const relay = await startRelay();
    await writeHostCredential({
      v: 1,
      deviceId: pairedDeviceIdSchema.parse('device-1'),
      credential: 'secret-credential-value-that-never-enters-a-url',
    });
    const daemon = startHostDaemon({
      relayUrl: relay.url,
      runtimeHost: { modulePath: fileURLToPath(new URL('fixtures/runtime-host-proof-child.mjs', import.meta.url)) },
      agent: { ...(await agentOptionsIn(temporaryDirectory)), workspaceRoot: linked },
      onEvent: (event) => events.push(event),
    });
    try {
      /* R3: refused at start, never served and then refused at close. */
      await expect(daemon.ready).rejects.toMatchObject({ code: 'INVALID_REPOSITORY' });
      expect(events).not.toContainEqual(expect.objectContaining({ type: 'agent', state: 'ready' }));
      await expect(daemon.close()).resolves.toBeUndefined();
    } finally {
      await daemon.close().catch(() => undefined);
    }
  }, 30_000);

  /*
   * The agent channel is not a client of the compute child: it needs one only
   * for the geometry tools, which answer a typed refusal without it. A child
   * that cannot start must therefore be a retriable warning — never the fatal
   * outcome that takes `tau serve --ui` down with it.
   */
  it('serves the agent channel and stays up when the runtime child cannot start', async () => {
    temporaryDirectory = await mkdtemp(join(tmpdir(), 'tau-host-daemon-child-down-'));
    process.env['TAU_CONFIG_DIR'] = temporaryDirectory;
    process.chdir(fileURLToPath(new URL('../../..', import.meta.url)));
    await writeHostCredential({
      v: 1,
      deviceId: pairedDeviceIdSchema.parse('device-1'),
      credential: 'secret-credential-value-that-never-enters-a-url',
    });

    const events: HostDaemonEvent[] = [];
    const daemon = startHostDaemon({
      /* Nothing listens here: with the child down no control connection is
       * attempted, which is exactly the loop shape under test. */
      relayUrl: new URL('http://127.0.0.1:1'),
      runtimeHost: { modulePath: fileURLToPath(new URL('fixtures/runtime-host-failing-child.mjs', import.meta.url)) },
      agent: await agentOptionsIn(temporaryDirectory),
      onEvent: (event) => events.push(event),
    });

    // `ready` no longer waits on a control connection when the agent channel is on.
    await daemon.ready;
    const agentReady = events.find(
      (event): event is Extract<HostDaemonEvent, { readonly type: 'agent' }> => event.type === 'agent',
    );
    expect(agentReady?.state).toBe('ready');
    const origin = new URL(agentReady?.url ?? 'http://127.0.0.1:0');

    // The channel is serving: it greets an admitted client with its hello frame.
    const client = new WebSocket(new URL('/agent', origin).href.replace('http:', 'ws:'), {
      headers: { authorization: `Bearer ${agentToken}` },
    });
    /* Listen before awaiting `open`: the channel posts its hello the instant the
     * upgrade completes, and `ws` drops a message that lands with no listener. */
    const hello = once(client, 'message');
    try {
      await once(client, 'open');
      await expect(Promise.race([hello, delay(5000, 'no-hello')])).resolves.not.toBe('no-hello');
    } finally {
      client.close();
    }

    await vi.waitFor(() => {
      expect(events).toContainEqual(expect.objectContaining({ type: 'warning', code: 'RUNTIME_CHILD_FAILED' }));
    });
    await expect(Promise.race([daemon.closed, delay(50).then(() => 'still-running')])).resolves.toBe('still-running');

    await daemon.close();
    expect(await daemon.closed).toEqual({ cause: 'requested' });
  }, 20_000);

  it("should open the machine store under the config directory, serve the machines route and read only its own project's artifacts by digest", async () => {
    temporaryDirectory = await mkdtemp(join(tmpdir(), 'tau-host-daemon-machines-'));
    process.env['TAU_CONFIG_DIR'] = temporaryDirectory;
    /* The daemon picks the keychain on macOS; no test may touch a person's keychain. */
    process.env['TAU_SECRET_VAULT'] = 'memory';
    process.chdir(fileURLToPath(new URL('../../..', import.meta.url)));
    await writeHostCredential({
      v: 1,
      deviceId: pairedDeviceIdSchema.parse('device-1'),
      credential: 'secret-credential-value-that-never-enters-a-url',
    });

    const events: HostDaemonEvent[] = [];
    const agentOptions = await agentOptionsIn(temporaryDirectory);
    const projectId = 'proj_000000000000000000001';
    await mkdir(join(agentOptions.workspaceRoot, '.tau'), { recursive: true });
    await writeFile(join(agentOptions.workspaceRoot, '.tau/project.json'), JSON.stringify({ version: 1, projectId }));
    await writeFile(
      join(agentOptions.workspaceRoot, 'tau.json'),
      JSON.stringify({
        $schema: 'https://tau.new/schemas/tau-v1.json',
        name: 'Test',
        description: '',
        tags: [],
        assets: { main: { entryPath: 'main.scad' } },
      }),
    );
    machineRuntimeSpy.mockClear();
    /* T19: the store's refused admissions reach the daemon's runtime telemetry. */
    const onAdmissionRefusal = vi.fn();
    const daemon = startHostDaemon({
      relayUrl: new URL('http://127.0.0.1:1'),
      runtimeHost: { modulePath: fileURLToPath(new URL('fixtures/runtime-host-failing-child.mjs', import.meta.url)) },
      agent: { ...agentOptions, machines: { providers: [fixtureMachine(), fixtureSerialMachine()] } },
      machineTelemetry: { onAdmissionRefusal },
      onEvent: (event) => events.push(event),
    });
    await daemon.ready;
    const agentReady = events.find(
      (event): event is Extract<HostDaemonEvent, { readonly type: 'agent' }> => event.type === 'agent',
    );
    const origin = new URL(agentReady?.url ?? 'http://127.0.0.1:0');
    /* The per-user store every Tau host on this computer shares, not a workspace's. */
    expect(JSON.parse(await readFile(join(temporaryDirectory, 'machines', 'store.json'), 'utf8'))).toMatchObject({
      version: 1,
    });

    /* `tau serve --machines`: the probe answers, the socket upgrades, the host
     * lists what the flag admitted — and the tool registry was offered the
     * same facet, with the served project's id for `request_job`. */
    const probe = await fetch(new URL('/machines', origin), { headers: { authorization: `Bearer ${agentToken}` } });
    expect(probe.status).toBe(204);
    const socket = new WebSocket(new URL('/machines', origin).href.replace('http:', 'ws:'), {
      headers: { authorization: `Bearer ${agentToken}` },
    });
    /* Wrapped before `open`, as the browser transport does: the host greets
     * the socket the instant the upgrade completes, and `ws` drops a frame
     * that lands with no listener. */
    const client = connectMachineChannel(socket);
    try {
      const providers = await client.listProviders({});
      /* The daemon has no serial driver, so it says why it cannot serve a serial machine. */
      expect(providers.map(({ id, unavailable }) => ({ id, unavailable }))).toEqual([
        { id: 'fixture-printer', unavailable: undefined },
        { id: 'fixture-router', unavailable: { reason: expect.stringContaining('serial ports') as string } },
      ]);
      await expect(client.list({})).resolves.toMatchObject({ entries: [] });
    } finally {
      client.close();
    }
    expect(registrySpy.mock.calls.at(-1)?.[0]).toMatchObject({ projectId, machines: { available: true } });
    /* The tools' facet rides an agent session of its own: it reads machines, but a person's own acts are not its to
     * call, whatever the payload claims. */
    const agentFacet = registrySpy.mock.calls.at(-1)?.[0].machines;
    if (agentFacet?.available !== true) {
      throw new Error('The daemon offered its tools no machines facet.');
    }
    await expect(agentFacet.list({})).resolves.toMatchObject({ entries: [] });
    /* Admitted calls report nothing. */
    expect(onAdmissionRefusal).not.toHaveBeenCalled();
    const person = { kind: 'user', id: hostActorIdSchema.parse('person'), label: 'Person' } as const;
    await expect(
      agentFacet.setTesting({ machineId: machineIdSchema.parse('any'), enabled: true, requestedBy: person }),
    ).rejects.toThrow('ROUTE_DENIED');
    /* An agent never approves its own action: approving is a person's act on the person's session. */
    await expect(
      agentFacet.approveAction({
        machineId: machineIdSchema.parse('any'),
        operationId: machineOperationIdSchema.parse('op-1'),
        intent: {
          componentId: 'controller',
          action: 'controller.wake',
          version: 1,
          expectedRunId: null,
          parameters: {},
        },
        decision: 'approve',
        approvedBy: person,
      }),
    ).rejects.toThrow('ROUTE_DENIED');
    /* Each refused admission is reported once, with its closed code and the session's actor kind only. */
    expect(onAdmissionRefusal.mock.calls).toEqual([
      [{ code: 'ROUTE_DENIED', actor: 'agent' }],
      [{ code: 'ROUTE_DENIED', actor: 'agent' }],
    ]);
    /* The agent's session lives only as long as its channel. */
    const revokedBefore = revokedSessions.length;
    const closable = (facet: typeof agentFacet): facet is typeof agentFacet & Readonly<{ close(): void }> =>
      'close' in facet && typeof facet.close === 'function';
    if (!closable(agentFacet)) {
      throw new Error('The daemon offered its tools a machines facet it cannot close.');
    }
    agentFacet.close();
    await vi.waitFor(() => {
      expect(revokedSessions.length).toBe(revokedBefore + 1);
    });

    const readArtifact = machineRuntimeSpy.mock.calls.at(-1)?.[0].readArtifact;
    if (readArtifact === undefined) {
      throw new Error('The daemon composed no machine runtime.');
    }
    const digestOf = (bytes: Uint8Array<ArrayBuffer>): string =>
      `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
    const plate = new TextEncoder().encode('sliced plate');
    await writeFile(join(agentOptions.workspaceRoot, 'plate.gcode.3mf'), plate);
    /* A candidate turn slices into its checkout, which this daemon keeps under its config directory. */
    const candidateSlice = new TextEncoder().encode('candidate slice');
    const candidateArtifacts = join(
      temporaryDirectory,
      'checkouts',
      projectId,
      'candidate-1',
      '.tau',
      'artifacts',
      'a1',
    );
    await mkdir(candidateArtifacts, { recursive: true });
    await writeFile(join(candidateArtifacts, 'slice.gcode.3mf'), candidateSlice);
    const artifact = (overrides: Partial<Record<'projectId' | 'path' | 'digest', string>>): MachineArtifactReference =>
      // oxlint-disable-next-line typescript-eslint/consistent-type-assertions -- plain fixture data; the reader reads only the project, path and digest.
      ({
        projectId,
        path: 'plate.gcode.3mf',
        digest: digestOf(plate),
        length: plate.byteLength,
        ...overrides,
      }) as MachineArtifactReference;
    const { signal } = new AbortController();
    const read = await readArtifact(artifact({}), signal);
    expect(Buffer.from(read).toString('utf8')).toBe('sliced plate');
    const fromCheckout = await readArtifact(
      artifact({ path: '.tau/artifacts/a1/slice.gcode.3mf', digest: digestOf(candidateSlice) }),
      signal,
    );
    expect(Buffer.from(fromCheckout).toString('utf8')).toBe('candidate slice');
    await expect(readArtifact(artifact({ digest: `sha256:${'0'.repeat(64)}` }), signal)).rejects.toThrow(
      'MACHINE_ARTIFACT_NOT_FOUND',
    );
    await expect(readArtifact(artifact({ path: 'missing.gcode.3mf' }), signal)).rejects.toThrow(
      'MACHINE_ARTIFACT_NOT_FOUND',
    );
    /* The same path and bytes, named by another project, are never this root's to hand out. */
    await expect(readArtifact(artifact({ projectId: 'proj_000000000000000000002' }), signal)).rejects.toThrow(
      'MACHINE_ARTIFACT_NOT_FOUND',
    );

    await daemon.close();
    expect(await daemon.closed).toEqual({ cause: 'requested' });
  }, 20_000);

  it('should stop, saying so, when a machine job is still starting as the machine host closes', async () => {
    temporaryDirectory = await mkdtemp(join(tmpdir(), 'tau-host-daemon-machines-starting-'));
    process.env['TAU_CONFIG_DIR'] = temporaryDirectory;
    process.env['TAU_SECRET_VAULT'] = 'memory';
    process.chdir(fileURLToPath(new URL('../../..', import.meta.url)));
    await writeHostCredential({
      v: 1,
      deviceId: pairedDeviceIdSchema.parse('device-1'),
      credential: 'secret-credential-value-that-never-enters-a-url',
    });
    const events: HostDaemonEvent[] = [];
    machineQuiesce.resumes = 0;
    machineQuiesce.isStartInFlight = true;
    try {
      const daemon = startHostDaemon({
        relayUrl: new URL('http://127.0.0.1:1'),
        runtimeHost: { modulePath: fileURLToPath(new URL('fixtures/runtime-host-failing-child.mjs', import.meta.url)) },
        agent: { ...(await agentOptionsIn(temporaryDirectory)), machines: { providers: [fixtureMachine()] } },
        onEvent: (event) => events.push(event),
      });
      await daemon.ready;
      await daemon.close();
      expect(await daemon.closed).toEqual({ cause: 'requested' });
      /* The gate stays up through the close: nothing admits starts again on the way out. */
      expect(machineQuiesce.resumes).toBe(0);
      expect(events).toContainEqual(
        expect.objectContaining({
          type: 'warning',
          code: 'MACHINE_HOST',
          message: 'A machine job was still starting when Tau Host stopped; check the machine.',
        }),
      );
    } finally {
      machineQuiesce.isStartInFlight = false;
    }
  }, 20_000);

  it('should keep the computer awake while a streamed run feeds a machine, and let go when it ends or Tau Host stops', async () => {
    temporaryDirectory = await mkdtemp(join(tmpdir(), 'tau-host-daemon-machines-awake-'));
    process.env['TAU_CONFIG_DIR'] = temporaryDirectory;
    process.env['TAU_SECRET_VAULT'] = 'memory';
    process.chdir(fileURLToPath(new URL('../../..', import.meta.url)));
    await writeHostCredential({
      v: 1,
      deviceId: pairedDeviceIdSchema.parse('device-1'),
      credential: 'secret-credential-value-that-never-enters-a-url',
    });
    /* A stub, so no test holds the real computer awake. */
    const release = vi.fn();
    const keepAwake = { hold: vi.fn(() => release) };
    const router = [{ machineId: 'router', name: 'Router' }];
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      const daemon = startHostDaemon({
        relayUrl: new URL('http://127.0.0.1:1'),
        runtimeHost: { modulePath: fileURLToPath(new URL('fixtures/runtime-host-failing-child.mjs', import.meta.url)) },
        agent: {
          ...(await agentOptionsIn(temporaryDirectory)),
          machines: { providers: [fixtureMachine()], keepAwake },
        },
      });
      await daemon.ready;
      /* The host's own answer: nothing streams. */
      await vi.advanceTimersByTimeAsync(20_000);
      expect(keepAwake.hold).not.toHaveBeenCalled();

      machineStreaming.machines = router;
      await vi.advanceTimersByTimeAsync(20_000);
      expect(keepAwake.hold).toHaveBeenCalledOnce();
      machineStreaming.machines = [];
      await vi.advanceTimersByTimeAsync(20_000);
      expect(release).toHaveBeenCalledOnce();

      machineStreaming.machines = router;
      await vi.advanceTimersByTimeAsync(20_000);
      expect(keepAwake.hold).toHaveBeenCalledTimes(2);
      await daemon.close();
      expect(release).toHaveBeenCalledTimes(2);
      expect(await daemon.closed).toEqual({ cause: 'requested' });
    } finally {
      vi.useRealTimers();
      machineStreaming.machines = undefined;
    }
  }, 20_000);

  it('should warn and keep serving without machines while another Tau app owns the machine store', async () => {
    temporaryDirectory = await mkdtemp(join(tmpdir(), 'tau-host-daemon-machines-owned-'));
    process.env['TAU_CONFIG_DIR'] = temporaryDirectory;
    process.env['TAU_SECRET_VAULT'] = 'memory';
    process.chdir(fileURLToPath(new URL('../../..', import.meta.url)));
    await writeHostCredential({
      v: 1,
      deviceId: pairedDeviceIdSchema.parse('device-1'),
      credential: 'secret-credential-value-that-never-enters-a-url',
    });
    /* The desktop app, say, already holds the store's writer lock. */
    const authorityRoot = join(temporaryDirectory, 'machines', 'authority');
    await mkdir(authorityRoot, { recursive: true, mode: 0o700 });
    const owner = await acquireNodeAuthorityWriter({ authorityRoot });
    try {
      const events: HostDaemonEvent[] = [];
      registrySpy.mockClear();
      const daemon = startHostDaemon({
        relayUrl: new URL('http://127.0.0.1:1'),
        runtimeHost: { modulePath: fileURLToPath(new URL('fixtures/runtime-host-failing-child.mjs', import.meta.url)) },
        agent: { ...(await agentOptionsIn(temporaryDirectory)), machines: { providers: [fixtureMachine()] } },
        onEvent: (event) => events.push(event),
      });
      await daemon.ready;
      expect(events).toContainEqual(
        expect.objectContaining({
          type: 'warning',
          code: 'MACHINE_STORE_OWNED_ELSEWHERE',
          message: expect.stringContaining('machines.unavailable (owned-elsewhere)') as string,
        }),
      );
      const agentReady = events.find(
        (event): event is Extract<HostDaemonEvent, { readonly type: 'agent' }> => event.type === 'agent',
      );
      const origin = new URL(agentReady?.url ?? 'http://127.0.0.1:0');
      /* No machines route and no machine tools; the agent channel still answers. */
      const probe = await fetch(new URL('/machines', origin), { headers: { authorization: `Bearer ${agentToken}` } });
      expect(probe.status).toBe(404);
      expect(registrySpy.mock.calls.at(-1)?.[0].machines).toBeUndefined();
      const agent = new WebSocket(new URL('/agent', origin).href.replace('http:', 'ws:'), {
        headers: { authorization: `Bearer ${agentToken}` },
      });
      const hello = once(agent, 'message');
      try {
        await once(agent, 'open');
        await expect(Promise.race([hello, delay(5000, 'no-hello')])).resolves.not.toBe('no-hello');
      } finally {
        agent.close();
      }
      await expect(Promise.race([daemon.closed, delay(50).then(() => 'still-running')])).resolves.toBe('still-running');

      await daemon.close();
      expect(await daemon.closed).toEqual({ cause: 'requested' });
    } finally {
      await owner.release();
    }
  }, 20_000);

  it('forwards testModel as the host-owned geospecRunner decision, defaulting to on', async () => {
    temporaryDirectory = await mkdtemp(join(tmpdir(), 'tau-host-daemon-test-model-'));
    process.env['TAU_CONFIG_DIR'] = temporaryDirectory;
    process.chdir(fileURLToPath(new URL('../../..', import.meta.url)));
    await writeHostCredential({
      v: 1,
      deviceId: pairedDeviceIdSchema.parse('device-1'),
      credential: 'secret-credential-value-that-never-enters-a-url',
    });
    const runtimeHost = {
      modulePath: fileURLToPath(new URL('fixtures/runtime-host-failing-child.mjs', import.meta.url)),
    };
    const relayUrl = new URL('http://127.0.0.1:1');

    registrySpy.mockClear();
    const withheld = startHostDaemon({
      relayUrl,
      runtimeHost,
      agent: { ...(await agentOptionsIn(join(temporaryDirectory, 'withheld'))), testModel: false },
      onEvent: () => undefined,
    });
    await withheld.ready;
    await withheld.close();
    expect(registrySpy).toHaveBeenLastCalledWith(expect.objectContaining({ geospecRunner: false }));

    registrySpy.mockClear();
    const offered = startHostDaemon({
      relayUrl,
      runtimeHost,
      agent: await agentOptionsIn(join(temporaryDirectory, 'offered')),
      onEvent: () => undefined,
    });
    await offered.ready;
    await offered.close();
    expect(registrySpy.mock.lastCall?.[0]?.geospecRunner).toBeUndefined();
  }, 20_000);

  it('advertises the agent capability on the control ready frame', async () => {
    temporaryDirectory = await mkdtemp(join(tmpdir(), 'tau-host-daemon-capability-'));
    process.env['TAU_CONFIG_DIR'] = temporaryDirectory;
    process.chdir(fileURLToPath(new URL('../../..', import.meta.url)));
    await writeHostCredential({
      v: 1,
      deviceId: pairedDeviceIdSchema.parse('device-1'),
      credential: 'secret-credential-value-that-never-enters-a-url',
    });

    const httpServer = createServer();
    resources.push(httpServer);
    const socketServer = new WebSocketServer({ noServer: true });
    resources.push(socketServer);
    const control = Promise.withResolvers<WebSocket>();
    httpServer.on('upgrade', (request, socket, head) => {
      socketServer.handleUpgrade(request, socket, head, (accepted) => {
        control.resolve(accepted);
      });
    });
    await new Promise<void>((resolve) => {
      httpServer.listen(0, '127.0.0.1', resolve);
    });
    const address = httpServer.address();
    if (!address || typeof address === 'string') {
      throw new TypeError('Expected a TCP relay address.');
    }
    const agent = await agentOptionsIn(temporaryDirectory);
    const daemon = startHostDaemon({
      relayUrl: new URL(`http://127.0.0.1:${String(address.port)}`),
      runtimeHost: { modulePath: fileURLToPath(new URL('fixtures/runtime-host-proof-child.mjs', import.meta.url)) },
      agent,
    });
    const controlSocket = await control.promise;
    const [readyFrame] = (await once(controlSocket, 'message')) as [Uint8Array<ArrayBuffer>];
    const ready = Buffer.from(readyFrame).toString();
    expect(JSON.parse(ready)).toMatchObject({
      type: 'ready',
      capabilities: { agent: { workspaceRoot: agent.workspaceRoot } },
    });
    /* Placement is not a mode any more (S11): the client learns where its chat
       works from the checkout registry, never from a capability array. */
    expect(ready).not.toContain('"revisions"');

    await daemon.close();
  }, 20_000);

  /* G0-2/W14: the runtime child executes project code the agent wrote, so the
   * daemon binds it the agent's view. The trusted planes beside it — the
   * parameter authority and the revisions engine — keep the working copy. */
  /* W8b-f1: a stored credential is read before the agent channel opens, so a Tau run sent the instant the channel is
   * ready is admitted rather than told to pair a host that already is. */
  it('should admit a Tau run sent as soon as the agent channel is ready on a stored credential', async () => {
    temporaryDirectory = await mkdtemp(join(tmpdir(), 'tau-host-daemon-stored-pairing-'));
    process.env['TAU_CONFIG_DIR'] = temporaryDirectory;
    process.chdir(fileURLToPath(new URL('../../..', import.meta.url)));
    const relay = await startRelay();
    await writeHostCredential({
      v: 1,
      deviceId: pairedDeviceIdSchema.parse('device-1'),
      credential: 'secret-credential-value-that-never-enters-a-url',
    });
    agentServerSpy.mockClear();
    let started: ReturnType<agentServer.AgentServerOptions['launcher']['execute']> | undefined;
    const daemon = startHostDaemon({
      relayUrl: relay.url,
      runtimeHost: { modulePath: fileURLToPath(new URL('fixtures/runtime-host-proof-child.mjs', import.meta.url)) },
      agent: { ...(await agentOptionsIn(temporaryDirectory)), testModel: false },
      onEvent: (event) => {
        /* Synchronously inside the channel's `ready` event: no later turn of the daemon has run yet. */
        if (event.type === 'agent' && event.state === 'ready') {
          started = agentServerSpy.mock.calls.at(-1)?.[0].launcher.execute({
            type: 'start',
            commandId: testCommandId('start-on-channel-ready'),
            payload: {
              trigger: 'submit',
              chatId: testChatId('chat-channel-ready'),
              runId: testRunId('run-channel-ready'),
              message: { id: testMessageId('message-1'), role: 'user', content: 'Model a bracket.' },
            },
          });
        }
      },
    });
    try {
      await daemon.ready;
      if (started === undefined) {
        throw new TypeError('Expected a start sent on the agent channel ready event.');
      }

      await expect(started).resolves.toMatchObject({ status: 'applied' });
    } finally {
      await daemon.close();
    }
  }, 30_000);

  /* RH-A14 (RH-S6): the relay revoked the stored credential; until pairing returns a new one the daemon admits no
   * Tau run on it, so the served launcher refuses a start with HOST_NOT_PAIRED. */
  it('should refuse start with HOST_NOT_PAIRED while the daemon re-pairs', async () => {
    temporaryDirectory = await mkdtemp(join(tmpdir(), 'tau-host-daemon-repair-'));
    process.env['TAU_CONFIG_DIR'] = temporaryDirectory;
    process.chdir(fileURLToPath(new URL('../../..', import.meta.url)));
    await writeHostCredential({
      v: 1,
      deviceId: pairedDeviceIdSchema.parse('device-1'),
      credential: 'revoked-credential-value-that-never-enters-a-url',
    });

    /* A relay that rejects the stored credential and then never approves the new pairing. */
    const httpServer = createServer((request, response) => {
      const { pathname } = new URL(request.url ?? '/', 'http://relay.invalid');
      if (request.method === 'POST' && pathname === '/v1/agents/pairings') {
        response.writeHead(200, { 'content-type': 'application/json' }).end(
          JSON.stringify({
            deviceCode: 'device-code-0123456789',
            userCode: 'ABCD-1234',
            verificationUri: 'https://tau.example/pair',
            expiresAt: new Date(Date.now() + 60_000).toISOString(),
            pollInterval: 250,
          }),
        );
        return;
      }
      if (request.method === 'POST' && pathname === '/v1/agents/pairings/token') {
        response.writeHead(202).end();
        return;
      }
      response.writeHead(404).end();
    });
    resources.push(httpServer);
    httpServer.on('upgrade', (_request, socket) => {
      socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
    });
    await new Promise<void>((resolve) => {
      httpServer.listen(0, '127.0.0.1', resolve);
    });
    const address = httpServer.address();
    if (!address || typeof address === 'string') {
      throw new TypeError('Expected a TCP relay address.');
    }
    const events: HostDaemonEvent[] = [];
    agentServerSpy.mockClear();
    const daemon = startHostDaemon({
      relayUrl: new URL(`http://127.0.0.1:${String(address.port)}`),
      runtimeHost: { modulePath: fileURLToPath(new URL('fixtures/runtime-host-proof-child.mjs', import.meta.url)) },
      agent: { ...(await agentOptionsIn(temporaryDirectory)), testModel: false },
      onEvent: (event) => events.push(event),
    });
    await daemon.ready;
    await vi.waitFor(
      () => {
        expect(events).toContainEqual(expect.objectContaining({ type: 'pairing', userCode: 'ABCD-1234' }));
      },
      { timeout: 10_000 },
    );
    const launcher = agentServerSpy.mock.calls.at(-1)?.[0].launcher;
    if (launcher === undefined) {
      throw new TypeError('Expected the daemon to serve its launcher.');
    }

    await expect(
      launcher.execute({
        type: 'start',
        commandId: testCommandId('start-while-repairing'),
        payload: {
          trigger: 'submit',
          chatId: testChatId('chat-repair'),
          runId: testRunId('run-repair'),
          message: { id: testMessageId('message-1'), role: 'user', content: 'Model a bracket.' },
        },
      }),
    ).resolves.toMatchObject({ status: 'refused', effect: 'not-applied', code: 'HOST_NOT_PAIRED' });

    await daemon.close();
    expect(await daemon.closed).toEqual({ cause: 'requested' });
  }, 30_000);

  /* A relay that cannot pair yet (a 404 from an API without the pairing route) once closed the channel the daemon had
   * already reported ready, and the process lived on with nothing listening. Pairing retries instead. */
  it('should keep the agent channel listening while a failed pairing retries', async () => {
    temporaryDirectory = await mkdtemp(join(tmpdir(), 'tau-host-daemon-pairing-retry-'));
    process.env['TAU_CONFIG_DIR'] = temporaryDirectory;
    process.chdir(fileURLToPath(new URL('../../..', import.meta.url)));
    let pairingRequests = 0;
    const httpServer = createServer((request, response) => {
      const { pathname } = new URL(request.url ?? '/', 'http://relay.invalid');
      if (request.method === 'POST' && pathname === '/v1/agents/pairings') {
        pairingRequests += 1;
        if (pairingRequests === 1) {
          response.writeHead(404).end();
          return;
        }
        response.writeHead(200, { 'content-type': 'application/json' }).end(
          JSON.stringify({
            deviceCode: 'device-code-0123456789',
            userCode: 'WXYZ-9876',
            verificationUri: 'https://tau.example/pair',
            expiresAt: new Date(Date.now() + 60_000).toISOString(),
            pollInterval: 250,
          }),
        );
        return;
      }
      if (request.method === 'POST' && pathname === '/v1/agents/pairings/token') {
        response.writeHead(202).end();
        return;
      }
      response.writeHead(404).end();
    });
    resources.push(httpServer);
    await new Promise<void>((resolve) => {
      httpServer.listen(0, '127.0.0.1', resolve);
    });
    const address = httpServer.address();
    if (!address || typeof address === 'string') {
      throw new TypeError('Expected a TCP relay address.');
    }
    const events: HostDaemonEvent[] = [];
    agentServerSpy.mockClear();
    const daemon = startHostDaemon({
      relayUrl: new URL(`http://127.0.0.1:${String(address.port)}`),
      runtimeHost: { modulePath: fileURLToPath(new URL('fixtures/runtime-host-proof-child.mjs', import.meta.url)) },
      agent: { ...(await agentOptionsIn(temporaryDirectory)), testModel: false },
      onEvent: (event) => events.push(event),
    });
    await daemon.ready;
    await vi.waitFor(
      () => {
        expect(events).toContainEqual(expect.objectContaining({ type: 'pairing', userCode: 'WXYZ-9876' }));
      },
      { timeout: 10_000 },
    );

    expect(events).toContainEqual(expect.objectContaining({ type: 'warning', code: 'PAIRING_FAILED' }));
    expect(events).not.toContainEqual(expect.objectContaining({ type: 'agent', state: 'stopped' }));
    const served = agentServerSpy.mock.results.at(-1);
    if (served?.type !== 'return') {
      throw new TypeError('Expected the daemon to serve its agent channel.');
    }
    await expect(fetch(served.value.url())).resolves.toBeInstanceOf(Response);

    await daemon.close();
    expect(await daemon.closed).toEqual({ cause: 'requested' });
  }, 30_000);

  /* Charter D29: `tau serve` without `--relay` is local-first. The daemon serves its agent channel and never pairs or
   * opens a control connection, so an unreachable relay origin costs nothing and closing it is an ordinary stop. */
  it('should serve its agent channel without pairing or dialling the relay when the relay is off', async () => {
    temporaryDirectory = await mkdtemp(join(tmpdir(), 'tau-host-daemon-local-first-'));
    process.env['TAU_CONFIG_DIR'] = temporaryDirectory;
    process.chdir(fileURLToPath(new URL('../../..', import.meta.url)));
    let relayRequests = 0;
    const httpServer = createServer((_request, response) => {
      relayRequests += 1;
      response.writeHead(404).end();
    });
    resources.push(httpServer);
    await new Promise<void>((resolve) => {
      httpServer.listen(0, '127.0.0.1', resolve);
    });
    const address = httpServer.address();
    if (!address || typeof address === 'string') {
      throw new TypeError('Expected a TCP relay address.');
    }
    const events: HostDaemonEvent[] = [];
    agentServerSpy.mockClear();
    const daemon = startHostDaemon({
      relayUrl: new URL(`http://127.0.0.1:${String(address.port)}`),
      relay: false,
      runtimeHost: { modulePath: fileURLToPath(new URL('fixtures/runtime-host-proof-child.mjs', import.meta.url)) },
      agent: { ...(await agentOptionsIn(temporaryDirectory)), testModel: false },
      onEvent: (event) => events.push(event),
    });
    await daemon.ready;
    const served = agentServerSpy.mock.results.at(-1);
    if (served?.type !== 'return') {
      throw new TypeError('Expected the daemon to serve its agent channel.');
    }
    await expect(fetch(served.value.url())).resolves.toBeInstanceOf(Response);
    await delay(500);

    expect(relayRequests).toBe(0);
    expect(events.map((event) => event.type)).not.toContain('pairing');
    expect(events).not.toContainEqual(expect.objectContaining({ code: 'TRUSTED_PROJECTS_ONLY' }));
    expect(events).not.toContainEqual(expect.objectContaining({ type: 'control' }));

    await daemon.close();
    expect(await daemon.closed).toEqual({ cause: 'requested' });
  }, 30_000);

  it.each([
    {
      relayEnabled: false,
      paired: false,
      session: 'cli-account-session',
      expected: 'Bearer cli-account-session',
      mode: 'session',
    },
    {
      relayEnabled: false,
      paired: true,
      session: 'cli-account-session',
      expected: 'Bearer cli-account-session',
      mode: 'session',
    },
    { relayEnabled: false, paired: false, session: undefined, expected: undefined, mode: 'unpaired' },
    {
      relayEnabled: false,
      paired: true,
      session: undefined,
      expected: 'Bearer paired-device-credential-with-32-characters',
      mode: 'paired',
    },
    {
      relayEnabled: true,
      paired: true,
      session: 'cli-account-session',
      expected: 'Bearer paired-device-credential-with-32-characters',
      mode: 'paired',
    },
  ])(
    'should authenticate model requests for relay=$relayEnabled paired=$paired with session=$session',
    async ({ relayEnabled, paired, session, expected, mode }) => {
      temporaryDirectory = await mkdtemp(join(tmpdir(), 'tau-host-daemon-model-auth-'));
      process.env['TAU_CONFIG_DIR'] = temporaryDirectory;
      process.chdir(fileURLToPath(new URL('../../..', import.meta.url)));
      const relay = await startRelay();
      if (paired) {
        await writeHostCredential({
          v: 1,
          deviceId: pairedDeviceIdSchema.parse('device-1'),
          credential: 'paired-device-credential-with-32-characters',
        });
      }
      const requests: Array<{ path: string | undefined; authorization: string | undefined }> = [];
      const gateway = createServer((request, response) => {
        requests.push({ path: request.url, authorization: request.headers.authorization });
        response.writeHead(401, { 'content-type': 'application/json' });
        response.end(
          JSON.stringify({ code: 'UNAUTHENTICATED', message: 'Fixture response after inspecting authorization.' }),
        );
      });
      resources.push(gateway);
      await new Promise<void>((resolve) => {
        gateway.listen(0, '127.0.0.1', resolve);
      });
      const address = gateway.address();
      if (!address || typeof address === 'string') {
        throw new TypeError('Expected a TCP gateway address.');
      }
      projectHostSpy.mockClear();
      const daemon = startHostDaemon({
        relayUrl: relay.url,
        relay: relayEnabled,
        runtimeHost: { modulePath: fileURLToPath(new URL('fixtures/runtime-host-proof-child.mjs', import.meta.url)) },
        agent: {
          ...(await agentOptionsIn(temporaryDirectory)),
          tauApiToken: session,
          gatewayBaseUrl: `http://127.0.0.1:${String(address.port)}`,
        },
      });
      try {
        await daemon.ready;
        const project = projectHostSpy.mock.calls.at(-1)?.[0];
        if (!project) {
          throw new TypeError('Expected the daemon to open a project host.');
        }
        expect(project.credential()).toMatchObject({ mode });
        /* A call is made only on its run's transport; the mode does not change how the call authenticates. */
        const stream = project.modelTransport.deployment!.forRun('unfunded').stream({
          attemptId: modelAttemptIdSchema.parse('attempt-model-auth'),
          invocationPurpose: 'generation',
          modelId: modelRouteIdSchema.parse('fixture-model'),
          providerKind: 'vertexai',
          systemPrompt: 'Reply briefly.',
          messages: [{ id: testMessageId('user-1'), role: 'user', content: 'Hello' }],
          tools: [],
          signal: AbortSignal.timeout(10_000),
        });
        const consume = async () => {
          const events = [];
          for await (const event of stream) {
            events.push(event);
          }
          return events;
        };
        await expect(consume()).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
        expect(requests).toEqual([{ path: '/v1/llm/openai/v1/chat/completions', authorization: expected }]);
      } finally {
        await daemon.close();
      }
    },
    30_000,
  );

  /* LW17: every model call names the host and build the composition was given, and its model, as headers. */
  it.each([false, true])(
    'should send the host labels it was given with each model call with tauCloudEnabled=%s',
    async (tauCloudEnabled) => {
      temporaryDirectory = await mkdtemp(join(tmpdir(), 'tau-host-daemon-labels-'));
      process.env['TAU_CONFIG_DIR'] = temporaryDirectory;
      process.chdir(fileURLToPath(new URL('../../..', import.meta.url)));
      const relay = await startRelay();
      const labels: Array<Readonly<Record<string, string | string[] | undefined>>> = [];
      const gateway = createServer((request, response) => {
        labels.push({
          host: request.headers['x-tau-host-kind'],
          build: request.headers['x-tau-host-build'],
          kernel: request.headers['x-tau-kernel'],
          model: request.headers['x-tau-model'],
        });
        response.writeHead(401, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ code: 'UNAUTHENTICATED', message: 'Fixture response after reading labels.' }));
      });
      resources.push(gateway);
      await new Promise<void>((resolve) => {
        gateway.listen(0, '127.0.0.1', resolve);
      });
      const address = gateway.address();
      if (!address || typeof address === 'string') {
        throw new TypeError('Expected a TCP gateway address.');
      }
      projectHostSpy.mockClear();
      const daemon = startHostDaemon({
        relayUrl: relay.url,
        relay: false,
        runtimeHost: { modulePath: fileURLToPath(new URL('fixtures/runtime-host-proof-child.mjs', import.meta.url)) },
        agent: {
          ...(await agentOptionsIn(temporaryDirectory)),
          tauCloudEnabled,
          tauApiToken: 'cli-account-session',
          gatewayBaseUrl: `http://127.0.0.1:${String(address.port)}`,
          hostLabels: { kind: 'daemon', build: '1.2.3' },
        },
      });
      try {
        await daemon.ready;
        const project = projectHostSpy.mock.calls.at(-1)?.[0];
        if (!project) {
          throw new TypeError('Expected the daemon to open a project host.');
        }
        const stream = project.modelTransport.deployment!.forRun(tauCloudEnabled ? 'funded' : 'unfunded').stream({
          attemptId: modelAttemptIdSchema.parse('attempt-host-labels'),
          invocationPurpose: 'generation',
          modelId: modelRouteIdSchema.parse('fixture-model'),
          providerKind: 'vertexai',
          systemPrompt: 'Reply briefly.',
          messages: [{ id: testMessageId('user-1'), role: 'user', content: 'Hello' }],
          tools: [],
          signal: AbortSignal.timeout(10_000),
        });
        const consume = async () => {
          for await (const event of stream) {
            void event;
          }
        };
        await expect(consume()).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
        expect(labels.at(-1)).toEqual({ host: 'daemon', build: '1.2.3', kernel: undefined, model: 'fixture-model' });
      } finally {
        await daemon.close();
      }
    },
    30_000,
  );

  /* D1: the gateway API's deployment answer, not TAU_CLOUD_ENABLED, chooses each run's billing mode; only a 404 or an
   * explicit answer is unfunded, and a failure is unknown (I1, I2). */
  it.each([
    {
      tauCloudEnabled: undefined,
      status: 200,
      body: { version: 1, edition: 'cloud', billing: { funded: true }, maxAgeSeconds: 300 },
      expected: 'funded',
    },
    {
      tauCloudEnabled: true,
      status: 200,
      body: { version: 1, edition: 'self-host', billing: { funded: false }, maxAgeSeconds: 300 },
      expected: 'unfunded',
    },
    { tauCloudEnabled: true, status: 404, body: { message: 'Not Found' }, expected: 'unfunded' },
    { tauCloudEnabled: false, status: 503, body: { message: 'unavailable' }, expected: 'unknown' },
  ] as const)(
    "should take a run's billing mode from the gateway's deployment answer ($status) with tauCloudEnabled=$tauCloudEnabled",
    async ({ tauCloudEnabled, status, body, expected }) => {
      temporaryDirectory = await mkdtemp(join(tmpdir(), 'tau-host-daemon-deployment-'));
      process.env['TAU_CONFIG_DIR'] = temporaryDirectory;
      process.chdir(fileURLToPath(new URL('../../..', import.meta.url)));
      const relay = await startRelay();
      const paths: Array<string | undefined> = [];
      const gateway = createServer((request, response) => {
        paths.push(request.url);
        response.writeHead(status, { 'content-type': 'application/json' });
        response.end(JSON.stringify(body));
      });
      resources.push(gateway);
      await new Promise<void>((resolve) => {
        gateway.listen(0, '127.0.0.1', resolve);
      });
      const address = gateway.address();
      if (!address || typeof address === 'string') {
        throw new TypeError('Expected a TCP gateway address.');
      }
      projectHostSpy.mockClear();
      const daemon = startHostDaemon({
        relayUrl: relay.url,
        relay: false,
        runtimeHost: { modulePath: fileURLToPath(new URL('fixtures/runtime-host-proof-child.mjs', import.meta.url)) },
        agent: {
          ...(await agentOptionsIn(temporaryDirectory)),
          ...(tauCloudEnabled === undefined ? {} : { tauCloudEnabled }),
          gatewayBaseUrl: `http://127.0.0.1:${String(address.port)}/v1/llm`,
        },
      });
      try {
        await daemon.ready;
        const project = projectHostSpy.mock.calls.at(-1)?.[0];
        if (!project) {
          throw new TypeError('Expected the daemon to open a project host.');
        }

        await expect(project.modelTransport.deployment?.resolve()).resolves.toBe(expected);
        expect(paths).toEqual(['/v1/deployment']);
      } finally {
        await daemon.close();
      }
    },
    30_000,
  );

  /* Each daemon asks its own API: a later daemon on a reused origin never reads an earlier daemon's cached answer. */
  it('should not share a cached deployment answer between daemons on the same origin', async () => {
    temporaryDirectory = await mkdtemp(join(tmpdir(), 'tau-host-daemon-deployment-cache-'));
    process.env['TAU_CONFIG_DIR'] = temporaryDirectory;
    process.chdir(fileURLToPath(new URL('../../..', import.meta.url)));
    const relay = await startRelay();
    const answering = async (status: number, body: unknown, port = 0) => {
      const server = createServer((_request, response) => {
        response.writeHead(status, { 'content-type': 'application/json' });
        response.end(JSON.stringify(body));
      });
      resources.push(server);
      await new Promise<void>((resolve) => {
        server.listen(port, '127.0.0.1', resolve);
      });
      const address = server.address();
      if (!address || typeof address === 'string') {
        throw new TypeError('Expected a TCP gateway address.');
      }
      return { server, port: address.port };
    };
    const modeFrom = async (port: number) => {
      projectHostSpy.mockClear();
      const daemon = startHostDaemon({
        relayUrl: relay.url,
        relay: false,
        runtimeHost: { modulePath: fileURLToPath(new URL('fixtures/runtime-host-proof-child.mjs', import.meta.url)) },
        agent: { ...(await agentOptionsIn(temporaryDirectory!)), gatewayBaseUrl: `http://127.0.0.1:${String(port)}` },
      });
      try {
        await daemon.ready;
        return await projectHostSpy.mock.calls.at(-1)?.[0].modelTransport.deployment?.resolve();
      } finally {
        await daemon.close();
      }
    };
    const cloud = await answering(200, { version: 1, edition: 'cloud', billing: { funded: true }, maxAgeSeconds: 300 });
    await expect(modeFrom(cloud.port)).resolves.toBe('funded');
    await new Promise<void>((resolve) => {
      cloud.server.close(() => {
        resolve();
      });
    });
    const selfHost = await answering(404, { message: 'Not Found' }, cloud.port);

    await expect(modeFrom(selfHost.port)).resolves.toBe('unfunded');
  }, 30_000);

  /* GI-Q6 on a local-only `tau serve` signed in with `tau login`: a funded run names the CLI session's account, so a
   * prepared attempt is stamped with it and another account's later resume is refused, not voided. */
  it('should stamp a local-account run with the session account and refuse another account resuming it', async () => {
    temporaryDirectory = await mkdtemp(join(tmpdir(), 'tau-host-daemon-local-principal-'));
    process.env['TAU_CONFIG_DIR'] = temporaryDirectory;
    process.chdir(fileURLToPath(new URL('../../..', import.meta.url)));
    const relay = await startRelay();
    /* A Cloud API: it answers funded and never finishes a model call, so the run stays mid-call. */
    const gateway = createServer((request, response) => {
      if (request.url === '/v1/deployment') {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ version: 1, edition: 'cloud', billing: { funded: true }, maxAgeSeconds: 300 }));
      }
    });
    resources.push({
      close: () => {
        gateway.closeAllConnections();
        gateway.close();
      },
    });
    await new Promise<void>((resolve) => {
      gateway.listen(0, '127.0.0.1', resolve);
    });
    const address = gateway.address();
    if (!address || typeof address === 'string') {
      throw new TypeError('Expected a TCP gateway address.');
    }
    const launcherModel = { id: 'fixture-model', providerKind: 'vertexai', contextWindow: 200_000 } as const;
    const tools = { list: () => [], invoke: async () => ({ content: 'no tools', isError: true }) };
    const signedIn = async (accountId: string, launcherRoot: string) => {
      projectHostSpy.mockClear();
      const daemon = startHostDaemon({
        relayUrl: relay.url,
        relay: false,
        runtimeHost: { modulePath: fileURLToPath(new URL('fixtures/runtime-host-proof-child.mjs', import.meta.url)) },
        agent: {
          ...(await agentOptionsIn(join(temporaryDirectory!, accountId))),
          tauApiToken: `${accountId}-session`,
          revisionActor: { kind: 'user', id: accountId },
          gatewayBaseUrl: `http://127.0.0.1:${String(address.port)}`,
        },
      });
      await daemon.ready;
      const options = projectHostSpy.mock.calls.at(-1)?.[0];
      if (options === undefined) {
        throw new TypeError('Expected the daemon to open a project host.');
      }
      const launcher = createNodeLauncher({
        workspaceRoot: launcherRoot,
        model: launcherModel,
        systemPrompt: 'You are Tau.',
        toolRegistry: tools,
        modelTransport: options.modelTransport,
        credential: options.credential,
      });
      return { daemon, launcher, options };
    };
    const events = (root: string): string => join(root, '.tau', 'chats', 'chat-account', 'events.jsonl');
    const firstRoot = await mkdtemp(join(temporaryDirectory, 'first-'));
    const survivorRoot = await mkdtemp(join(temporaryDirectory, 'survivor-'));
    const first = await signedIn('user_a', firstRoot);
    let second: Awaited<ReturnType<typeof signedIn>> | undefined;
    try {
      expect(first.options.credential()).toEqual({ mode: 'session', principal: 'user_a' });
      await first.launcher.execute({
        type: 'start',
        commandId: testCommandId('cmd-local-account'),
        payload: {
          trigger: 'submit',
          chatId: testChatId('chat-account'),
          runId: testRunId('run-account'),
          message: { id: testMessageId('user-1'), role: 'user', content: 'hello' },
        },
      });
      await vi.waitFor(
        async () => {
          expect(await readFile(events(firstRoot), 'utf8')).toContain('"type":"model.invocation-prepared"');
        },
        { timeout: 10_000 },
      );
      const log = await readFile(events(firstRoot), 'utf8');
      const prepared = log
        .split('\n')
        .filter((line) => line.includes('"type":"model.invocation-prepared"'))
        .map((line) => JSON.parse(line) as { readonly principal?: string });
      expect(prepared.map((row) => row.principal)).toEqual(['user_a']);

      /* The crash: the durable state mid-call, under a daemon signed in as another account. */
      await mkdir(join(survivorRoot, '.tau', 'chats', 'chat-account'), { recursive: true });
      await writeFile(events(survivorRoot), log);
      second = await signedIn('user_b', survivorRoot);
      await vi.waitFor(
        async () => {
          const answer = await second!.launcher.execute({
            type: 'attach',
            commandId: testCommandId(`attach-${String(Date.now())}`),
            payload: { chatId: testChatId('chat-account') },
          });
          expect(answer).toMatchObject({ details: { snapshot: { state: 'failed' } } });
        },
        { timeout: 10_000 },
      );

      await expect(
        second.launcher.execute({
          type: 'resume',
          commandId: testCommandId('cmd-local-account-resume'),
          payload: { chatId: testChatId('chat-account'), runId: testRunId('run-account') },
        }),
      ).resolves.toMatchObject({ status: 'refused', code: 'MODEL_ATTEMPT_OTHER_ACCOUNT' });
    } finally {
      await first.launcher.close();
      await second?.launcher.close();
      await first.daemon.close();
      await second?.daemon.close();
    }
  }, 60_000);

  /* GI-Q6, I1: a local-only daemon given a session token but no account (the CLI's startup lookup failed) never runs
   * funded unstamped: it looks the account up when a funded run is admitted, and refuses the run when it still cannot. */
  it.each([
    ['stamps the account it looks up', 200],
    ['refuses DEPLOYMENT_UNKNOWN without a gateway call when the account stays unknown', 503],
  ] as const)(
    'should keep a local-account run with no revision actor off unstamped funding: %s',
    async (_name, sessionStatus) => {
      temporaryDirectory = await mkdtemp(join(tmpdir(), 'tau-host-daemon-lazy-principal-'));
      process.env['TAU_CONFIG_DIR'] = temporaryDirectory;
      process.chdir(fileURLToPath(new URL('../../..', import.meta.url)));
      const relay = await startRelay();
      const requests: string[] = [];
      /* A Cloud API: it answers funded and never finishes a model call, so a funded run stays mid-call. */
      const gateway = createServer((request, response) => {
        requests.push(request.url ?? '');
        if (request.url === '/v1/deployment') {
          response.writeHead(200, { 'content-type': 'application/json' });
          response.end(JSON.stringify({ version: 1, edition: 'cloud', billing: { funded: true }, maxAgeSeconds: 300 }));
        } else if (request.url === '/v1/auth/get-session') {
          response.writeHead(sessionStatus, { 'content-type': 'application/json' });
          response.end(
            JSON.stringify(sessionStatus === 200 ? { user: { id: 'user_lazy' } } : { message: 'unavailable' }),
          );
        }
      });
      resources.push({
        close: () => {
          gateway.closeAllConnections();
          gateway.close();
        },
      });
      await new Promise<void>((resolve) => {
        gateway.listen(0, '127.0.0.1', resolve);
      });
      const address = gateway.address();
      if (!address || typeof address === 'string') {
        throw new TypeError('Expected a TCP gateway address.');
      }
      projectHostSpy.mockClear();
      const daemon = startHostDaemon({
        relayUrl: relay.url,
        relay: false,
        runtimeHost: { modulePath: fileURLToPath(new URL('fixtures/runtime-host-proof-child.mjs', import.meta.url)) },
        agent: {
          ...(await agentOptionsIn(join(temporaryDirectory, 'agent'))),
          tauApiToken: 'lazy-session',
          gatewayBaseUrl: `http://127.0.0.1:${String(address.port)}`,
        },
      });
      await daemon.ready;
      const options = projectHostSpy.mock.calls.at(-1)?.[0];
      if (options === undefined) {
        throw new TypeError('Expected the daemon to open a project host.');
      }
      const root = await mkdtemp(join(temporaryDirectory, 'root-'));
      const launcher = createNodeLauncher({
        workspaceRoot: root,
        model: { id: 'fixture-model', providerKind: 'vertexai', contextWindow: 200_000 },
        systemPrompt: 'You are Tau.',
        toolRegistry: { list: () => [], invoke: async () => ({ content: 'no tools', isError: true }) },
        modelTransport: options.modelTransport,
        credential: options.credential,
      });
      const events = join(root, '.tau', 'chats', 'chat-lazy', 'events.jsonl');
      try {
        await launcher.execute({
          type: 'start',
          commandId: testCommandId('cmd-lazy'),
          payload: {
            trigger: 'submit',
            chatId: testChatId('chat-lazy'),
            runId: testRunId('run-lazy'),
            message: { id: testMessageId('user-1'), role: 'user', content: 'hello' },
          },
        });
        const settled = sessionStatus === 200 ? '"type":"model.invocation-prepared"' : '"code":"DEPLOYMENT_UNKNOWN"';
        await vi.waitFor(
          async () => {
            expect(await readFile(events, 'utf8')).toContain(settled);
          },
          { timeout: 10_000 },
        );
        const log = await readFile(events, 'utf8');
        const prepared = log
          .split('\n')
          .filter((line) => line.includes('"type":"model.invocation-prepared"'))
          .map((line) => JSON.parse(line) as { readonly principal?: string });
        if (sessionStatus === 200) {
          expect(prepared.map((row) => row.principal)).toEqual(['user_lazy']);
          expect(options.credential()).toEqual({ mode: 'session', principal: 'user_lazy' });
        } else {
          expect(prepared).toEqual([]);
          expect(requests.filter((url) => url !== '/v1/deployment' && url !== '/v1/auth/get-session')).toEqual([]);
        }
      } finally {
        await launcher.close();
        await daemon.close();
      }
    },
    60_000,
  );

  /* W6.r1 round 3 (GI-Q6): the account the pairing exchange returned, stored with the credential, is the principal
   * the daemon's credential port and its funded transport name. */
  it.each([true, false])(
    'should name the stored account as the funded principal with relay=%s',
    async (relayEnabled) => {
      temporaryDirectory = await mkdtemp(join(tmpdir(), 'tau-host-daemon-principal-'));
      process.env['TAU_CONFIG_DIR'] = temporaryDirectory;
      process.chdir(fileURLToPath(new URL('../../..', import.meta.url)));
      const relay = await startRelay();
      await writeHostCredential({
        v: 1,
        deviceId: pairedDeviceIdSchema.parse('device-1'),
        credential: 'secret-credential-value-that-never-enters-a-url',
        accountId: userIdSchema.parse('account-1'),
      });
      projectHostSpy.mockClear();
      const daemon = startHostDaemon({
        relayUrl: relay.url,
        relay: relayEnabled,
        runtimeHost: { modulePath: fileURLToPath(new URL('fixtures/runtime-host-proof-child.mjs', import.meta.url)) },
        agent: {
          ...(await agentOptionsIn(temporaryDirectory)),
          tauCloudEnabled: true,
          tauApiToken: 'other-account-session',
        },
      });
      await daemon.ready;
      const options = projectHostSpy.mock.calls.at(-1)?.[0];
      if (options === undefined) {
        throw new TypeError('Expected the daemon to open a project host.');
      }

      await vi.waitFor(() => {
        expect(options.credential()).toMatchObject({ mode: 'paired', principal: 'account-1' });
      });
      const { funding } = options.modelTransport as { readonly funding?: { principal: () => Promise<unknown> } };
      await expect(funding?.principal()).resolves.toBe('account-1');

      await daemon.close();
    },
    30_000,
  );

  it('should bind the runtime child a masked view and keep the revisions filesystem raw', async () => {
    temporaryDirectory = await mkdtemp(join(tmpdir(), 'tau-host-daemon-runtime-view-'));
    process.env['TAU_CONFIG_DIR'] = temporaryDirectory;
    process.chdir(fileURLToPath(new URL('../../..', import.meta.url)));
    const relay = await startRelay();
    registrySpy.mockClear();
    runtimeFileSystemOpens.length = 0;
    const daemon = await startPairedAgentDaemon(temporaryDirectory, relay, []);
    await daemon.ready;

    const workspaceRoot = join(temporaryDirectory, 'workspace');
    await Promise.all([
      mkdir(join(workspaceRoot, '.git'), { recursive: true }),
      mkdir(join(workspaceRoot, '.tau'), { recursive: true }),
      mkdir(join(workspaceRoot, 'vendor', 'dep', '.git'), { recursive: true }),
    ]);
    await Promise.all([
      writeFile(join(workspaceRoot, '.git', 'config'), '[remote "origin"]\n'),
      writeFile(join(workspaceRoot, 'vendor', 'dep', '.git', 'config'), '[remote "vendored"]\n'),
      writeFile(join(workspaceRoot, '.tau', 'binding.json'), '{}\n'),
      writeFile(join(workspaceRoot, 'main.ts'), 'export const main = 1;\n'),
    ]);

    const runtimeClient = registrySpy.mock.lastCall?.[0]?.runtimeClient;
    if (!runtimeClient) {
      throw new TypeError('Expected the daemon to build its tool registry over a runtime client.');
    }
    await runtimeClient(workspaceRoot);

    const open = runtimeFileSystemOpens.at(-1);
    if (!open) {
      throw new TypeError('Expected the daemon to bind the runtime child a filesystem.');
    }
    const child = createFileSystemBridgeProxy(open());
    try {
      await expect(child.readFile('.git/config', 'utf8')).rejects.toMatchObject({ code: 'EPERM' });
      await expect(child.readFile('vendor/dep/.git/config', 'utf8')).rejects.toMatchObject({ code: 'EPERM' });
      await expect(child.exists('.tau/binding.json')).resolves.toBe(false);
      await expect(child.readFile('main.ts', 'utf8')).resolves.toBe('export const main = 1;\n');
    } finally {
      child.dispose();
    }

    /* The revisions engine owns `.git/**`, so its provider is still the checkout. */
    const { filesystem } = requiredDaemonComposition();
    const revisionProvider = await Promise.resolve(
      filesystem({
        id: checkoutIdSchema.parse('live'),
        projectId: workspaceProject,
        root: workspaceRoot,
        kind: 'live',
        branch: revisionBranchName('main'),
        baseRevisionId: undefined,
      }),
    );
    /* `toContain`, because the daemon's own `git init` writes its `[core]` block
     * into the same file this fixture seeded. */
    await expect(revisionProvider.readFile('.git/config', 'utf8')).resolves.toContain('[remote "origin"]');

    await daemon.close();
  }, 20_000);

  it('should retain candidate admission across overlapping revision and runtime shutdown', async () => {
    temporaryDirectory = await mkdtemp(join(tmpdir(), 'tau-host-daemon-checkout-runtime-'));
    process.env['TAU_CONFIG_DIR'] = temporaryDirectory;
    process.chdir(fileURLToPath(new URL('../../..', import.meta.url)));
    const relay = await startRelay();
    registrySpy.mockClear();
    const daemon = await startPairedAgentDaemon(temporaryDirectory, relay, []);
    await daemon.ready;

    const registryOptions = registrySpy.mock.lastCall?.[0];
    const runtimeClient = registryOptions?.runtimeClient;
    if (!runtimeClient) {
      throw new TypeError('Expected the daemon to build its tool registry over a runtime client.');
    }
    const { checkouts, filesystem, useFileSystem } = requiredDaemonComposition();
    const root = join(temporaryDirectory, 'checkouts', 'workspace', 'checkout-1');
    await mkdir(root, { recursive: true });
    const checkout = {
      id: checkoutIdSchema.parse('checkout-1'),
      projectId: workspaceProject,
      root,
      kind: 'linked',
      branch: revisionBranchName('candidate'),
      baseRevisionId: undefined,
    } as const;
    checkouts.set(storedRunIdSchema.parse('run-1'), { cwd: root, mode: 'candidate' });
    const provider = await Promise.resolve(filesystem(checkout));
    const client = requireShutdownRuntimeClient(await runtimeClient(root));
    expect(await runtimeClient(root)).toBe(client);
    const shutdownEntered = Promise.withResolvers<void>();
    const allowShutdown = Promise.withResolvers<void>();
    const actualShutdown = client.shutdown.bind(client);
    const shutdown = vi.spyOn(client, 'shutdown').mockImplementation(async (options) => {
      shutdownEntered.resolve();
      await allowShutdown.promise;
      await actualShutdown(options);
    });

    try {
      checkouts.delete('run-1');
      await shutdownEntered.promise;
      await useFileSystem(checkout, async (temporaryProvider) => {
        await temporaryProvider.writeFile('revision-settled-during-runtime-close.txt', 'settled\n');
      });
      expect(await readFile(join(root, 'revision-settled-during-runtime-close.txt'), 'utf8')).toBe('settled\n');
      expect(await Promise.resolve(filesystem(checkout))).toBeDefined();
      const closing = daemon.close();
      await expect(Promise.race([closing.then(() => 'closed'), delay(50, 'pending')])).resolves.toBe('pending');
      await provider.writeFile('during-runtime-close.txt', 'still admitted\n');
      allowShutdown.resolve();
      await closing;
      expect(shutdown).toHaveBeenCalledOnce();
      expect(await daemon.closed).toEqual({ cause: 'requested' });
      await expect(provider.readFile('during-runtime-close.txt', 'utf8')).rejects.toBeInstanceOf(Error);
    } finally {
      allowShutdown.resolve();
      await daemon.close();
    }
  }, 20_000);

  it('should reconnect the agent runtime after its socket closes while the child lives', async () => {
    temporaryDirectory = await mkdtemp(join(tmpdir(), 'tau-host-daemon-runtime-reconnect-'));
    process.env['TAU_CONFIG_DIR'] = temporaryDirectory;
    process.chdir(fileURLToPath(new URL('../../..', import.meta.url)));
    const relay = await startRelay();
    registrySpy.mockClear();
    const daemon = await startPairedAgentDaemon(temporaryDirectory, relay, []);
    await daemon.ready;

    const runtimeClient = registrySpy.mock.lastCall?.[0]?.runtimeClient;
    if (!runtimeClient) {
      throw new TypeError('Expected the daemon to build its tool registry over a runtime client.');
    }
    const root = join(temporaryDirectory, 'workspace');
    try {
      const client = requireTerminableRuntimeClient(await runtimeClient(root));
      expect(await runtimeClient(root)).toBe(client);

      /* A dropped web socket with the child still alive terminates the client
       * and evicts nothing: `agentRuntimes` is cleared only on a child exit or
       * on the last candidate delete, so every later tool call would be handed
       * this same dead client. */
      client.terminate();
      const replacement = requireTerminableRuntimeClient(await runtimeClient(root));

      expect(replacement).not.toBe(client);
      expect(replacement.lifecycleState).not.toBe('terminated');

      /* Two tool calls waking from the same corpse share one reconnect: the
       * loser of that race would otherwise hold a live client no map can
       * reach, and nothing would ever terminate it. */
      replacement.terminate();
      const [first, second] = await Promise.all([runtimeClient(root), runtimeClient(root)]);

      expect(first).toBe(second);
      expect(requireTerminableRuntimeClient(first).lifecycleState).not.toBe('terminated');
    } finally {
      await daemon.close();
    }
  }, 20_000);

  /*
   * C67: a project `tau serve --ui` serves shows the Sync region, so *Connect
   * Tau Cloud* must be able to take. The daemon is already talking to the Tau
   * API — the relay it paired against — and that is the origin this project's
   * Hosted Remote hangs off; without it the connect actor throws
   * `INVALID_TRANSPORT` and the project can never be backed up.
   */
  it.runIf(hasGit)(
    'configures the Tau Cloud remote a served project connects to',
    async () => {
      temporaryDirectory = await mkdtemp(join(tmpdir(), 'tau-host-daemon-connect-tau-'));
      process.env['TAU_CONFIG_DIR'] = temporaryDirectory;
      process.chdir(fileURLToPath(new URL('../../..', import.meta.url)));
      const configPath = join(temporaryDirectory, 'workspace', '.git', 'config');
      let advertisedConfig: string | undefined;
      const relay = await startRelay({
        onRequest(pathname) {
          if (pathname.startsWith('/v1/git/proj_') && pathname.endsWith('.git/info/refs')) {
            advertisedConfig = readFileSync(configPath, 'utf8');
          }
        },
      });
      let project: ReturnType<typeof realCreateProjectRevisions> | undefined;
      revisionsSpy.mockImplementationOnce((options) => {
        project = realCreateProjectRevisions(options);
        return project;
      });

      const daemon = await startPairedAgentDaemon(temporaryDirectory, relay, []);
      try {
        await daemon.ready;
        await project!.channel.request({ command: 'connectRemote', kind: 'tau' });

        // Observe the recorded URL before the fixture's refusal makes the actor remove it.
        const identity = parseProjectIdentityBytes(
          new Uint8Array(await readFile(join(temporaryDirectory, 'workspace', '.tau/project.json'))),
        );
        const remoteUrl = tauRemoteUrl(relay.url.origin, identity.projectId);
        await expect.poll(() => advertisedConfig, { timeout: 10_000 }).toContain(remoteUrl);
        await expect.poll(async () => readFile(configPath, 'utf8'), { timeout: 10_000 }).not.toContain(remoteUrl);
      } finally {
        await daemon.close();
      }
    },
    30_000,
  );

  /*
   * D21: a cloud host serves the clone its entrypoint made, as the project that
   * clone is, and backs it up with the push credential it was provisioned —
   * over that project's git routes, from the remote the clone already has,
   * without the *Connect Tau Cloud* registration a push credential cannot make.
   */
  it.runIf(hasGit)(
    'syncs a cloned Tau Cloud project over its own git route with the push credential',
    async () => {
      temporaryDirectory = await mkdtemp(join(tmpdir(), 'tau-host-daemon-cloud-clone-'));
      process.env['TAU_CONFIG_DIR'] = temporaryDirectory;
      process.chdir(fileURLToPath(new URL('../../..', import.meta.url)));
      const relay = await startRelay();
      const projectId = projectIdSchema.parse('proj_Cl0udCl0udCl0udCl0udC');
      const pushCredential = 'taugit_push-credential-for-proj-cloud';
      const workspaceRoot = join(temporaryDirectory, projectId);
      await mkdir(workspaceRoot);
      execFileSync('git', ['init', '--quiet', '--initial-branch=main'], { cwd: workspaceRoot });
      execFileSync('git', ['remote', 'add', 'tau', tauRemoteUrl(relay.url.origin, projectId)], { cwd: workspaceRoot });
      await writeHostCredential({
        v: 1,
        deviceId: pairedDeviceIdSchema.parse('agent_cloud'),
        credential: 'device-credential-for-the-relay-only',
      });

      const agentOptions = await agentOptionsIn(temporaryDirectory);
      const daemon = startHostDaemon({
        relayUrl: relay.url,
        runtimeHost: { modulePath: fileURLToPath(new URL('fixtures/runtime-host-proof-child.mjs', import.meta.url)) },
        agent: { ...agentOptions, workspaceRoot, tauApiToken: pushCredential },
      });
      await daemon.ready;

      await expect
        .poll(() => relay.requests.find((request) => request.line.includes('/info/refs')), { timeout: 15_000 })
        .toEqual({
          line: `GET /v1/git/${projectId}.git/info/refs?service=git-upload-pack`,
          authorization: `Bearer ${pushCredential}`,
        });
      expect(relay.requests.filter((request) => request.line.startsWith('PUT /v1/projects'))).toEqual([]);
      expect(relay.requests.map((request) => request.authorization)).not.toContain(
        'Bearer device-credential-for-the-relay-only',
      );

      await daemon.close();
    },
    30_000,
  );

  /*
   * W9 with OQ11 on the daemon: a stock clone carries no identity record, so the daemon names it by the project its
   * cloud remote names, and the check every cloud call makes (the remote is this project's) passes.
   */
  it.runIf(hasGit)(
    'names a stock clone by the project its remote names and syncs it over that project’s git route',
    async () => {
      temporaryDirectory = await mkdtemp(join(tmpdir(), 'tau-host-daemon-stock-clone-'));
      process.env['TAU_CONFIG_DIR'] = temporaryDirectory;
      process.chdir(fileURLToPath(new URL('../../..', import.meta.url)));
      const relay = await startRelay();
      const projectId = projectIdSchema.parse('proj_W9StockCloneAAAAAAAAA');
      const pushCredential = 'taugit_push-credential-for-the-stock-clone';
      const workspaceRoot = join(temporaryDirectory, 'clone');
      await mkdir(workspaceRoot);
      execFileSync('git', ['init', '--quiet', '--initial-branch=main'], { cwd: workspaceRoot });
      execFileSync('git', ['remote', 'add', 'tau', tauRemoteUrl(relay.url.origin, projectId)], { cwd: workspaceRoot });
      await writeHostCredential({
        v: 1,
        deviceId: pairedDeviceIdSchema.parse('agent_cloud'),
        credential: 'device-credential-for-the-relay-only',
      });

      const agentOptions = await agentOptionsIn(temporaryDirectory);
      const daemon = startHostDaemon({
        relayUrl: relay.url,
        runtimeHost: { modulePath: fileURLToPath(new URL('fixtures/runtime-host-proof-child.mjs', import.meta.url)) },
        agent: { ...agentOptions, workspaceRoot, tauApiToken: pushCredential },
      });
      await daemon.ready;

      await expect
        .poll(() => relay.requests.find((request) => request.line.includes('/info/refs'))?.line, { timeout: 15_000 })
        .toBe(`GET /v1/git/${projectId}.git/info/refs?service=git-upload-pack`);
      expect(
        parseProjectIdentityBytes(new Uint8Array(await readFile(join(workspaceRoot, '.tau/project.json')))).projectId,
      ).toBe(projectId);

      await daemon.close();
    },
    30_000,
  );

  /*
   * W9: a copy made a separate project that kept its original's cloud remote never syncs into the original from
   * `tau serve`, which keys no working copy: its open unlinks the remote (N3), and every cloud call checks it.
   */
  it.runIf(hasGit)(
    'never syncs a separated copy into its original over the remote it kept',
    async () => {
      temporaryDirectory = await mkdtemp(join(tmpdir(), 'tau-host-daemon-separated-'));
      process.env['TAU_CONFIG_DIR'] = temporaryDirectory;
      process.chdir(fileURLToPath(new URL('../../..', import.meta.url)));
      const relay = await startRelay();
      const original = projectIdSchema.parse('proj_W9OriginalAAAAAAAAAAA');
      const separated = 'proj_W9SeparatedAAAAAAAAAA';
      const workspaceRoot = join(temporaryDirectory, 'copy');
      await mkdir(join(workspaceRoot, '.tau'), { recursive: true });
      await writeFile(
        join(workspaceRoot, '.tau/project.json'),
        `${JSON.stringify({ version: 1, projectId: separated })}\n`,
      );
      execFileSync('git', ['init', '--quiet', '--initial-branch=main'], { cwd: workspaceRoot });
      execFileSync('git', ['remote', 'add', 'tau', tauRemoteUrl(relay.url.origin, original)], { cwd: workspaceRoot });
      await writeHostCredential({
        v: 1,
        deviceId: pairedDeviceIdSchema.parse('agent_cloud'),
        credential: 'device-credential-for-the-relay-only',
      });

      const agentOptions = await agentOptionsIn(temporaryDirectory);
      const daemon = startHostDaemon({
        relayUrl: relay.url,
        runtimeHost: { modulePath: fileURLToPath(new URL('fixtures/runtime-host-proof-child.mjs', import.meta.url)) },
        agent: { ...agentOptions, workspaceRoot, tauApiToken: 'taugit_push-credential-for-the-original' },
      });
      await daemon.ready;

      await expect
        .poll(async () => readFile(join(workspaceRoot, '.git', 'config'), 'utf8'), { timeout: 15_000 })
        .not.toContain(original);
      await delay(500);
      expect(relay.requests.filter((request) => request.line.includes(original))).toEqual([]);

      await daemon.close();
    },
    30_000,
  );

  /*
   * C70: R13's pattern on the leg R13 did not cover.
   *
   * The close cut is the last thing that records what a served project changed,
   * and a store that refuses it rejects `launcher.close()`. A daemon that had
   * already dropped its launcher could never re-attempt that cut, so the bytes
   * were gone with the process; the ownership is retired only once the release
   * itself succeeded.
   */
  it.runIf(hasGit)(
    'keeps the project until its close cut succeeds, and re-attempts it',
    async () => {
      temporaryDirectory = await mkdtemp(join(tmpdir(), 'tau-host-daemon-close-cut-'));
      process.env['TAU_CONFIG_DIR'] = temporaryDirectory;
      process.chdir(fileURLToPath(new URL('../../..', import.meta.url)));
      const relay = await startRelay();
      let attempts = 0;
      revisionsSpy.mockImplementationOnce((options) => {
        const port = revisions.createProjectRevisionPort({
          workspaceRoot: options.workspaceRoot,
          projectId: options.projectId,
        });
        return realCreateProjectRevisions({
          ...options,
          port: {
            ...port,
            writeRevision: async () => {
              attempts += 1;
              throw new Error('the store is out of space');
            },
          },
        });
      });

      const daemon = await startPairedAgentDaemon(temporaryDirectory, relay, []);
      await daemon.ready;
      /* Something to record: a clean checkout has nothing to cut, and the
       * refusal under test is the cut's. */
      await writeFile(join(temporaryDirectory, 'workspace', 'part.ts'), 'export const part = 1;\n');

      await expect(daemon.close()).rejects.toThrow('out of space');
      const afterFirst = attempts;
      await expect(daemon.close()).rejects.toThrow('out of space');

      expect(afterFirst).toBeGreaterThan(0);
      expect(attempts).toBeGreaterThan(afterFirst);
    },
    60_000,
  );

  /*
   * One `POST /v1/agents/sessions` mints three routes; an *agent* placement
   * dials exactly one of them, and the API closes a route whose browser peer
   * never connects after 15 s (`1008 route peer did not connect`). Racing all
   * three splices made that reap fatal to the whole session — every rung-2
   * session of the G4 proof died ~15 s in, reported as `RELAY_CLOSED`. A route
   * now lives and dies on its own sockets.
   */
  it('keeps a relayed agent session alive when the relay reaps a route the page never dialled', async () => {
    temporaryDirectory = await mkdtemp(join(tmpdir(), 'tau-host-daemon-peerless-'));
    process.env['TAU_CONFIG_DIR'] = temporaryDirectory;
    process.chdir(fileURLToPath(new URL('../../..', import.meta.url)));

    const relay = await startRelay();
    const events: HostDaemonEvent[] = [];
    const daemon = await startPairedAgentDaemon(temporaryDirectory, relay, events);
    const control = await relay.control;
    await vi.waitFor(() => {
      expect(relay.controlFrames).toContainEqual(expect.objectContaining({ type: 'ready' }));
    });

    control.send(JSON.stringify(agentOffer(relay.url, 'session-1')));
    await vi.waitFor(() => {
      expect(events).toContainEqual({ type: 'session', sessionId: 'session-1', state: 'connected' });
    });

    // The agent splice carries: the daemon's channel hello arrives through the relay.
    await expect(
      Promise.race([relay.firstFrame(routePath('session-1', 'agent')), delay(5000, 'no-hello')]),
    ).resolves.not.toBe('no-hello');

    // Nobody dialled these two, so the API reaps them. That is not this session's death.
    await reapRoute(relay, 'session-1', 'runtime');
    await reapRoute(relay, 'session-1', 'fs');
    await delay(300);
    expect(events.filter((event) => event.type === 'session' && event.state === 'disconnected')).toEqual([]);
    const agentSocket = await relay.route(routePath('session-1', 'agent'));
    expect(agentSocket.readyState).toBe(WebSocket.OPEN);

    // The session ends with its own socket instead.
    agentSocket.close(1000, 'page closed');
    await vi.waitFor(() => {
      expect(events).toContainEqual({
        type: 'session',
        sessionId: 'session-1',
        state: 'disconnected',
        code: 'RELAY_CLOSED',
      });
    });

    await daemon.close();
  }, 20_000);

  /*
   * The API closes a route with 4003 when the device behind it is revoked —
   * the code the control socket already treats as final. The session ends with
   * it, now, rather than idling its other routes until the 15 s reap.
   */
  it('ends the whole session as REVOKED when the relay closes one route with 4003', async () => {
    temporaryDirectory = await mkdtemp(join(tmpdir(), 'tau-host-daemon-revoked-route-'));
    process.env['TAU_CONFIG_DIR'] = temporaryDirectory;
    process.chdir(fileURLToPath(new URL('../../..', import.meta.url)));

    const relay = await startRelay();
    const events: HostDaemonEvent[] = [];
    const daemon = await startPairedAgentDaemon(temporaryDirectory, relay, events);
    const control = await relay.control;
    await vi.waitFor(() => {
      expect(relay.controlFrames).toContainEqual(expect.objectContaining({ type: 'ready' }));
    });
    control.send(JSON.stringify(agentOffer(relay.url, 'session-1')));
    await vi.waitFor(() => {
      expect(events).toContainEqual({ type: 'session', sessionId: 'session-1', state: 'connected' });
    });
    const agentSocket = await relay.route(routePath('session-1', 'agent'));

    const runtimeSocket = await relay.route(routePath('session-1', 'runtime'));
    runtimeSocket.close(4003, 'device revoked');
    await vi.waitFor(() => {
      expect(events).toContainEqual({
        type: 'session',
        sessionId: 'session-1',
        state: 'disconnected',
        code: 'REVOKED',
      });
    });
    expect(agentSocket.readyState).not.toBe(WebSocket.OPEN);

    await daemon.close();
  }, 20_000);

  /*
   * `sessionLifetimeSeconds` bounds an *unclaimed* offer — the API refreshes a
   * session's record for as long as it has a parked socket
   * (`HostsService.touchSession`). The daemon's own hard close at the offer's
   * expiry was the last thing capping a claimed session at 120 s, for a reason
   * that has nothing to do with its sockets.
   */
  it('stops enforcing the offer expiry once every route is spliced', async () => {
    temporaryDirectory = await mkdtemp(join(tmpdir(), 'tau-host-daemon-expiry-'));
    process.env['TAU_CONFIG_DIR'] = temporaryDirectory;
    process.chdir(fileURLToPath(new URL('../../..', import.meta.url)));

    const relay = await startRelay();
    const events: HostDaemonEvent[] = [];
    const daemon = await startPairedAgentDaemon(temporaryDirectory, relay, events);
    const control = await relay.control;
    await vi.waitFor(() => {
      expect(relay.controlFrames).toContainEqual(expect.objectContaining({ type: 'ready' }));
    });
    control.send(JSON.stringify(agentOffer(relay.url, 'session-1', 400)));
    await vi.waitFor(() => {
      expect(events).toContainEqual({ type: 'session', sessionId: 'session-1', state: 'connected' });
    });

    await delay(900);
    expect(events.filter((event) => event.type === 'session' && event.state === 'disconnected')).toEqual([]);
    const agentSocket = await relay.route(routePath('session-1', 'agent'));
    expect(agentSocket.readyState).toBe(WebSocket.OPEN);

    await daemon.close();
  }, 20_000);

  /*
   * A session nobody ever dialled is a different outcome from a relay that
   * dropped a live wire, and the daemon's log must say which.
   */
  it('reports a session no browser ever dialled as ROUTE_UNUSED, not RELAY_CLOSED', async () => {
    temporaryDirectory = await mkdtemp(join(tmpdir(), 'tau-host-daemon-unused-'));
    process.env['TAU_CONFIG_DIR'] = temporaryDirectory;
    process.chdir(fileURLToPath(new URL('../../..', import.meta.url)));

    const relay = await startRelay();
    const events: HostDaemonEvent[] = [];
    const daemon = await startPairedAgentDaemon(temporaryDirectory, relay, events);
    const control = await relay.control;
    await vi.waitFor(() => {
      expect(relay.controlFrames).toContainEqual(expect.objectContaining({ type: 'ready' }));
    });
    control.send(JSON.stringify(agentOffer(relay.url, 'session-1')));
    await vi.waitFor(() => {
      expect(events).toContainEqual({ type: 'session', sessionId: 'session-1', state: 'connected' });
    });

    for (const name of ['runtime', 'fs', 'agent']) {
      // oxlint-disable-next-line no-await-in-loop -- three reaps in the relay's own order.
      await reapRoute(relay, 'session-1', name);
    }
    await vi.waitFor(() => {
      expect(events).toContainEqual({
        type: 'session',
        sessionId: 'session-1',
        state: 'disconnected',
        code: 'ROUTE_UNUSED',
      });
    });

    await daemon.close();
  }, 20_000);

  /*
   * `maxSessions` defaults to 1 and the slot was released only once every splice
   * had drained — a relay round trip plus the child-exit attribution grace after
   * the client had already gone. Two dials 325 ms apart from one page hit 409 in
   * the live proof; the second must be admitted.
   */
  it('frees the capacity slot the moment a session loses a route', async () => {
    temporaryDirectory = await mkdtemp(join(tmpdir(), 'tau-host-daemon-capacity-'));
    process.env['TAU_CONFIG_DIR'] = temporaryDirectory;
    process.chdir(fileURLToPath(new URL('../../..', import.meta.url)));

    const relay = await startRelay();
    const events: HostDaemonEvent[] = [];
    const daemon = await startPairedAgentDaemon(temporaryDirectory, relay, events);
    const control = await relay.control;
    await vi.waitFor(() => {
      expect(relay.controlFrames).toContainEqual(expect.objectContaining({ type: 'ready' }));
    });
    control.send(JSON.stringify(agentOffer(relay.url, 'session-1')));
    await vi.waitFor(() => {
      expect(relay.controlFrames).toContainEqual({ v: 1, type: 'accept', sessionId: 'session-1' });
    });

    /* The page closed one route; session-1's other routes stay open, so its drain
     * (and its `disconnected` event) cannot finish. The slot must free anyway.
     * A loaded runner can take longer than any fixed delay to deliver the close,
     * so re-offer on BUSY and require the accept before session-1 disconnects. */
    const agentSocket = await relay.route(routePath('session-1', 'agent'));
    agentSocket.close(1000, 'page closed');
    const session2Frames = (): unknown[] =>
      relay.controlFrames.filter((frame) => (frame as { sessionId?: string }).sessionId === 'session-2');
    await vi.waitFor(
      async () => {
        const answered = session2Frames().length;
        control.send(JSON.stringify(agentOffer(relay.url, 'session-2')));
        await vi.waitFor(() => {
          expect(session2Frames().length).toBeGreaterThan(answered);
        });
        expect(session2Frames().at(-1)).toEqual({ v: 1, type: 'accept', sessionId: 'session-2' });
      },
      { timeout: 10_000, interval: 20 },
    );
    expect(events).not.toContainEqual(
      expect.objectContaining({ type: 'session', sessionId: 'session-1', state: 'disconnected' }),
    );

    await daemon.close();
  }, 20_000);

  it('contains a fatal job worker without terminating the chat control plane', async () => {
    temporaryDirectory = await mkdtemp(join(tmpdir(), 'tau-host-daemon-job-crash-'));
    process.env['TAU_CONFIG_DIR'] = temporaryDirectory;
    process.chdir(fileURLToPath(new URL('../../..', import.meta.url)));
    const credential = 'secret-credential-value-that-never-enters-a-url';
    await writeHostCredential({ v: 1, deviceId: pairedDeviceIdSchema.parse('device-1'), credential });

    const httpServer = createServer();
    resources.push(httpServer);
    const socketServer = new WebSocketServer({ noServer: true });
    resources.push(socketServer);
    const control = Promise.withResolvers<WebSocket>();
    httpServer.on('upgrade', (request, socket, head) => {
      socketServer.handleUpgrade(request, socket, head, (accepted) => {
        control.resolve(accepted);
      });
    });
    await new Promise<void>((resolve) => {
      httpServer.listen(0, '127.0.0.1', resolve);
    });
    const address = httpServer.address();
    if (!address || typeof address === 'string') {
      throw new TypeError('Expected a TCP relay address.');
    }
    const workerClosed = Promise.withResolvers<{
      readonly cause: 'fatal';
      readonly error: Error;
    }>();
    const events: HostDaemonEvent[] = [];
    const daemon = startHostDaemon({
      relayUrl: new URL(`http://127.0.0.1:${String(address.port)}`),
      runtimeHost: { modulePath: fileURLToPath(new URL('fixtures/runtime-host-proof-child.mjs', import.meta.url)) },
      jobWorker: {
        start: async () => ({
          registration: { runnerId: jobRunnerIdSchema.parse('device-1'), capabilities: {}, slots: 1 },
          profiles: [],
          ready: Promise.resolve(),
          closed: workerClosed.promise,
          close: async () => undefined,
        }),
      },
      onEvent: (event) => events.push(event),
    });
    const controlSocket = await control.promise;
    await once(controlSocket, 'message');
    await daemon.ready;

    workerClosed.resolve({ cause: 'fatal', error: new Error('solver worker crashed') });
    await vi.waitFor(() => {
      const warning = events.find(
        (event): event is Extract<HostDaemonEvent, { readonly type: 'warning' }> =>
          event.type === 'warning' && event.code === 'JOB_WORKER_FAILED',
      );
      expect(warning?.message).toContain('crashed');
    });
    expect(controlSocket.readyState).toBe(WebSocket.OPEN);
    await expect(Promise.race([daemon.closed, delay(50).then(() => 'still-running')])).resolves.toBe('still-running');

    await daemon.close();
    expect(await daemon.closed).toEqual({ cause: 'requested' });
  });

  /*
   * FX7 D3: a provisioned (cloud) host was never paired, so a refused device
   * credential means it was revoked. It exits rather than offering a pairing
   * code from a container that still holds a clone; a paired laptop keeps
   * re-pairing as before.
   */
  const revokeAndClose = async (pair: boolean | undefined) => {
    temporaryDirectory = await mkdtemp(join(tmpdir(), 'tau-host-daemon-revoked-'));
    process.env['TAU_CONFIG_DIR'] = temporaryDirectory;
    process.chdir(fileURLToPath(new URL('../../..', import.meta.url)));
    await writeHostCredential({
      v: 1,
      deviceId: pairedDeviceIdSchema.parse('device-1'),
      credential: 'revoked-credential-value-32-chars-min',
    });
    const relay = await startRelay();
    const daemon = startHostDaemon({
      relayUrl: relay.url,
      runtimeHost: { modulePath: fileURLToPath(new URL('fixtures/runtime-host-proof-child.mjs', import.meta.url)) },
      ...(pair === undefined ? {} : { pair }),
    });
    await daemon.ready;
    const control = await relay.control;
    control.close(4401, 'device revoked');
    const pairingRequests = () => relay.requests.filter(({ line }) => line.includes('/v1/agents/pairings'));
    if (pair !== false) {
      /* A failed pairing retries rather than ending the daemon, so it is closed once pairing has started. */
      await vi.waitFor(() => {
        expect(pairingRequests()).not.toEqual([]);
      });
      await daemon.close().catch(() => undefined);
    }
    const closed = await daemon.closed;
    await daemon.close().catch(() => undefined);
    return { closed, pairingRequests: pairingRequests() };
  };

  it('should exit on a refused credential and never pair when it is a provisioned host', async () => {
    const { closed, pairingRequests } = await revokeAndClose(false);

    expect(closed.cause).toBe('fatal');
    expect(closed.cause === 'fatal' ? closed.error.message : '').toContain('revoked');
    expect(pairingRequests).toEqual([]);
  }, 15_000);

  it('should still start pairing on a refused credential when it is a paired host', async () => {
    const { pairingRequests } = await revokeAndClose(undefined);

    expect(pairingRequests.map(({ line }) => line)).toEqual(['POST /v1/agents/pairings']);
  }, 15_000);

  it('keeps control alive across a child crash and reconnects after relay loss', async () => {
    temporaryDirectory = await mkdtemp(join(tmpdir(), 'tau-host-daemon-'));
    process.env['TAU_CONFIG_DIR'] = temporaryDirectory;
    process.chdir(fileURLToPath(new URL('../../..', import.meta.url)));
    const credential = 'secret-credential-value-that-never-enters-a-url';
    await writeHostCredential({ v: 1, deviceId: pairedDeviceIdSchema.parse('device-1'), credential });

    const httpServer = createServer();
    resources.push(httpServer);
    const socketServer = new WebSocketServer({ noServer: true });
    resources.push(socketServer);
    const controls: WebSocket[] = [];
    const routes = new Map<string, WebSocket>();
    const nextControl = Promise.withResolvers<WebSocket>();
    const reconnectedControl = Promise.withResolvers<WebSocket>();
    httpServer.on('upgrade', (request, socket, head) => {
      socketServer.handleUpgrade(request, socket, head, (accepted) => {
        const { url } = request;
        const { pathname } = new URL(url ?? '/', 'http://relay.invalid');
        if (pathname === '/v1/agents/control') {
          const { authorization } = request.headers;
          expect(authorization).toBe(`Bearer ${credential}`);
          controls.push(accepted);
          (controls.length === 1 ? nextControl : reconnectedControl).resolve(accepted);
          return;
        }
        expect(request.headers.authorization).toMatch(/^Bearer [A-Za-z\d_-]{32,}$/u);
        routes.set(pathname, accepted);
      });
    });
    await new Promise<void>((resolve) => {
      httpServer.listen(0, '127.0.0.1', resolve);
    });
    const address = httpServer.address();
    if (!address || typeof address === 'string') {
      throw new TypeError('Expected a TCP relay address.');
    }
    const relayUrl = new URL(`http://127.0.0.1:${String(address.port)}`);
    const events: HostDaemonEvent[] = [];
    const childModule = fileURLToPath(new URL('fixtures/runtime-host-proof-child.mjs', import.meta.url));
    const drainStarted = Promise.withResolvers<void>();
    const allowDrain = Promise.withResolvers<void>();
    const jobWorkerClosed = Promise.withResolvers<{ readonly cause: 'requested' }>();
    const startJobWorker = vi.fn<HostJobWorkerFactory['start']>(async (input) => ({
      registration: {
        runnerId: jobRunnerIdSchema.parse(`${input.credential.deviceId}-jobs`),
        capabilities: { 'container.engine': 'docker' },
        slots: 2,
      },
      profiles: [
        {
          name: 'profile-1',
          slotCost: 1,
          maxAttempts: 1,
          executionTimeout: '1h',
          scheduleTimeout: '1h',
          idempotencyTtl: 60_000,
        },
      ],
      ready: Promise.resolve(),
      closed: jobWorkerClosed.promise,
      async close() {
        drainStarted.resolve();
        await allowDrain.promise;
        jobWorkerClosed.resolve({ cause: 'requested' });
      },
    }));
    const daemon = startHostDaemon({
      relayUrl,
      runtimeHost: { modulePath: childModule },
      jobWorker: { start: startJobWorker },
      onEvent: (event) => events.push(event),
    });

    const firstControl = await nextControl.promise;
    const [readyFrame] = (await once(firstControl, 'message')) as [Uint8Array<ArrayBuffer>];
    const ready: unknown = JSON.parse(Buffer.from(readyFrame).toString());
    expect(ready).toMatchObject({ type: 'ready', deviceId: 'device-1' });
    // A compute-only daemon advertises no agent capability, so the API mints no agent grant.
    expect(ready).not.toHaveProperty('capabilities');
    await daemon.ready;

    const offer = (sessionId: string) => ({
      v: 1,
      type: 'offer',
      sessionId,
      runtimeVersion: 'test-version',
      runtimeUrl: new URL(`/v1/agents/sessions/${sessionId}/host/runtime`, relayUrl).href.replace('http:', 'ws:'),
      fileSystemUrl: new URL(`/v1/agents/sessions/${sessionId}/host/fs`, relayUrl).href.replace('http:', 'ws:'),
      runtimeAuthorization: 'r'.repeat(32),
      fileSystemAuthorization: 'f'.repeat(32),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    });
    firstControl.send(JSON.stringify(offer('session-1')));
    const [acceptedFrame] = (await once(firstControl, 'message')) as [Uint8Array<ArrayBuffer>];
    expect(JSON.parse(Buffer.from(acceptedFrame).toString())).toMatchObject({ type: 'accept', sessionId: 'session-1' });
    const runtimeRoute = '/v1/agents/sessions/session-1/host/runtime';
    await vi.waitFor(() => {
      expect(routes.has(runtimeRoute)).toBe(true);
    });
    routes.get(runtimeRoute)?.send('crash');
    await vi.waitFor(() => {
      expect(events).toContainEqual({
        type: 'session',
        sessionId: 'session-1',
        state: 'disconnected',
        code: 'CHILD_EXIT',
      });
    });
    expect(firstControl.readyState).toBe(WebSocket.OPEN);

    firstControl.send(JSON.stringify(offer('session-2')));
    const [secondAcceptedFrame] = (await once(firstControl, 'message')) as [Uint8Array<ArrayBuffer>];
    expect(JSON.parse(Buffer.from(secondAcceptedFrame).toString())).toMatchObject({
      type: 'accept',
      sessionId: 'session-2',
    });

    const secondRuntimeRoute = '/v1/agents/sessions/session-2/host/runtime';
    await vi.waitFor(() => {
      expect(routes.has(secondRuntimeRoute)).toBe(true);
    });

    firstControl.close(1012, 'relay restarting');
    const secondControl = await reconnectedControl.promise;
    const [secondReadyFrame] = (await once(secondControl, 'message')) as [Uint8Array<ArrayBuffer>];
    expect(JSON.parse(Buffer.from(secondReadyFrame).toString())).toMatchObject({ type: 'ready', deviceId: 'device-1' });
    // Its relay lives on its own socket, so losing control to a restart does not end the session.
    expect(events).not.toContainEqual(
      expect.objectContaining({ type: 'session', sessionId: 'session-2', state: 'disconnected' }),
    );
    expect(routes.get(secondRuntimeRoute)?.readyState).toBe(WebSocket.OPEN);

    const daemonClosing = daemon.close();
    await drainStarted.promise;
    expect(startJobWorker).toHaveBeenCalledWith({
      apiUrl: relayUrl,
      credential: { v: 1, deviceId: 'device-1', credential },
    });
    expect(events).toContainEqual(
      expect.objectContaining({ type: 'jobs', state: 'ready', runnerId: 'device-1-jobs', slots: 2 }),
    );
    await vi.waitFor(() => {
      expect(events).toContainEqual(
        expect.objectContaining({ type: 'jobs', state: 'draining', runnerId: 'device-1-jobs' }),
      );
    });
    allowDrain.resolve();
    await daemonClosing;
    expect(await daemon.closed).toEqual({ cause: 'requested' });
    expect(events).toContainEqual(expect.objectContaining({ type: 'jobs', state: 'stopped' }));
    expect(JSON.stringify(events)).not.toContain(credential);
  }, 15_000);
});

/*
 * One sandboxed runtime child per agent root and per relay session (kernel
 * realm-shared state blueprint, invariant I8; operator ruling Q8). Roots and
 * sessions never share a realm, and a child that exits or hangs costs only
 * its own root or session.
 */
describe('startHostDaemon runtime child per root and session', () => {
  const proofChild = fileURLToPath(new URL('fixtures/runtime-host-proof-child.mjs', import.meta.url));
  const zooProxyUrl = 'wss://zoo.example.test/v1/kernels/zoo';

  /** Settles `'closed'` once the child exits, or `'open'` after `milliseconds`. */
  const exitOf = async (handle: RuntimeChildHandle, milliseconds = 10_000): Promise<'closed' | 'open'> => {
    const exited = async (): Promise<'closed'> => {
      await handle.closed;
      return 'closed';
    };
    const lapsed = async (): Promise<'open'> => {
      await delay(milliseconds);
      return 'open';
    };
    return Promise.race([exited(), lapsed()]);
  };

  /** Wait until the daemon is past its control `ready`, so no start of its own interleaves with the case's. */
  const awaitControlReady = async (relay: StubRelay): Promise<void> => {
    await vi.waitFor(() => {
      expect(relay.controlFrames).toContainEqual(expect.objectContaining({ type: 'ready' }));
    });
  };

  it('starts one child per agent root, once under concurrent first use, each with the Zoo credential, and closes it with its root', async () => {
    temporaryDirectory = await mkdtemp(join(tmpdir(), 'tau-host-daemon-child-per-root-'));
    process.env['TAU_CONFIG_DIR'] = temporaryDirectory;
    process.chdir(fileURLToPath(new URL('../../..', import.meta.url)));
    const relay = await startRelay();
    await writeHostCredential({
      v: 1,
      deviceId: pairedDeviceIdSchema.parse('device-1'),
      credential: 'secret-credential-value-that-never-enters-a-url',
    });
    projectHostSpy.mockClear();
    const daemon = startHostDaemon({
      relayUrl: relay.url,
      runtimeHost: { modulePath: proofChild },
      agent: await agentOptionsIn(temporaryDirectory),
      /* No session token: every child gets the signed-out frame, with no mint to wait for. */
      zooProxy: { url: zooProxyUrl, apiUrl: 'https://zoo.example.test' },
    });
    try {
      await daemon.ready;
      await awaitControlReady(relay);
      const options = projectHostSpy.mock.calls.at(-1)?.[0];
      if (options === undefined) {
        throw new TypeError('Expected the daemon to open a project host.');
      }
      const rootA = join(temporaryDirectory, 'workspace');
      const rootB = join(temporaryDirectory, 'checkout-b');
      await mkdir(rootB);
      const releaseB = options.fileSystem.admit(rootB);
      const before = runtimeChildren.length;

      const [clientA, sameClientA] = await Promise.all([options.runtimeClient(rootA), options.runtimeClient(rootA)]);
      const clientB = requireTerminableRuntimeClient(await options.runtimeClient(rootB));

      expect(sameClientA).toBe(clientA);
      const started = runtimeChildren.slice(before);
      expect(started.map(({ handle }) => handle.url.href)).toEqual([expect.any(String), expect.any(String)]);
      expect(started[0]?.handle.url.href).not.toBe(started[1]?.handle.url.href);
      await vi.waitFor(() => {
        expect(started.map(({ frames }) => frames)).toEqual([
          [{ type: 'zoo-proxy-credential', url: zooProxyUrl }],
          [{ type: 'zoo-proxy-credential', url: zooProxyUrl }],
        ]);
      });

      releaseB();
      expect(await exitOf(started[1]!.handle)).toBe('closed');
      expect(clientB.lifecycleState).toBe('terminated');
      expect(await exitOf(started[0]!.handle, 0)).toBe('open');
    } finally {
      await daemon.close();
    }
    expect(await Promise.all(runtimeChildren.map(async ({ handle }) => exitOf(handle, 0)))).not.toContain('open');
  }, 30_000);

  it("admits a checkout's large-object store only when it is the workspace repository's own (W11.3, I6)", async () => {
    temporaryDirectory = await mkdtemp(join(tmpdir(), 'tau-host-daemon-store-'));
    process.env['TAU_CONFIG_DIR'] = temporaryDirectory;
    process.chdir(fileURLToPath(new URL('../../..', import.meta.url)));
    const relay = await startRelay();
    await writeHostCredential({
      v: 1,
      deviceId: pairedDeviceIdSchema.parse('device-1'),
      credential: 'secret-credential-value-that-never-enters-a-url',
    });
    projectHostSpy.mockClear();
    const agent = await agentOptionsIn(temporaryDirectory);
    await mkdir(join(agent.workspaceRoot, '.git'), { recursive: true });
    const elsewhere = join(temporaryDirectory, 'elsewhere', '.git', 'lfs', 'objects');
    await mkdir(elsewhere, { recursive: true });
    const daemon = startHostDaemon({
      relayUrl: relay.url,
      runtimeHost: { modulePath: proofChild },
      agent,
      zooProxy: { url: zooProxyUrl, apiUrl: 'https://zoo.example.test' },
    });
    try {
      await daemon.ready;
      await awaitControlReady(relay);
      const options = projectHostSpy.mock.calls.at(-1)?.[0];
      if (options === undefined) {
        throw new TypeError('Expected the daemon to open a project host.');
      }
      const checkout = join(temporaryDirectory, 'checkout');
      await mkdir(checkout);

      expect(() => options.fileSystem.admit(checkout, { largeObjectStore: elsewhere })).toThrow(
        expect.objectContaining({ code: 'EINVAL' }),
      );
      expect(() =>
        options.fileSystem.admit(checkout, { largeObjectStore: join(agent.workspaceRoot, 'models') }),
      ).toThrow(expect.objectContaining({ code: 'EINVAL' }));
      const release = options.fileSystem.admit(checkout, {
        largeObjectStore: join(agent.workspaceRoot, '.git', 'lfs', 'objects'),
      });
      release();
    } finally {
      await daemon.close();
    }
  }, 30_000);

  it('offers prepare_kernel with the kernels its children report, and keeps each root child once a kernel is ready (D37)', async () => {
    temporaryDirectory = await mkdtemp(join(tmpdir(), 'tau-host-daemon-native-'));
    process.env['TAU_CONFIG_DIR'] = temporaryDirectory;
    process.chdir(fileURLToPath(new URL('../../..', import.meta.url)));
    const relay = await startRelay();
    await writeHostCredential({
      v: 1,
      deviceId: pairedDeviceIdSchema.parse('device-1'),
      credential: 'secret-credential-value-that-never-enters-a-url',
    });
    const outcomes: Array<Awaited<ReturnType<HostPrepareKernel>>> = [
      { status: 'blocked', kernel: 'picogk', reason: 'offline-miss', message: 'offline' },
      { status: 'ready', kernel: 'picogk' },
    ];
    const prepareKernel = vi.fn(async () => outcomes.shift() ?? { status: 'ready', kernel: 'picogk' });
    projectHostSpy.mockClear();
    registrySpy.mockClear();
    const daemon = startHostDaemon({
      relayUrl: relay.url,
      runtimeHost: {
        modulePath: proofChild,
        native: {
          directory: join(temporaryDirectory, 'children'),
          store: join(temporaryDirectory, 'store'),
          inspect: async () => ({ answer: {}, roots: [] }),
          start: vi.fn(),
          verify: vi.fn(),
        },
      },
      agent: {
        ...(await agentOptionsIn(temporaryDirectory)),
        prepareKernel,
        preparableKernels: () => [{ kernel: 'picogk', extensions: ['cs'] }],
      },
    });
    try {
      await daemon.ready;
      await awaitControlReady(relay);
      const options = projectHostSpy.mock.calls.at(-1)?.[0];
      if (options?.prepareKernel === undefined) {
        throw new TypeError('Expected the daemon to hand its project host prepare_kernel.');
      }
      expect(typeof registrySpy.mock.lastCall?.[0]?.prepareKernel).toBe('function');
      /* Read when the tool list is, so kernels a child reports later are named. */
      const preparable = registrySpy.mock.lastCall?.[0]?.preparableKernels;
      expect(typeof preparable === 'function' ? preparable() : preparable).toEqual([
        { kernel: 'picogk', extensions: ['cs'] },
      ]);
      const root = join(temporaryDirectory, 'workspace');
      const before = runtimeChildren.length;
      await options.runtimeClient(root);
      const [first] = runtimeChildren.slice(before);
      const context = { signal: new AbortController().signal, onProgress: () => undefined };

      await expect(options.prepareKernel({ kernel: 'picogk' }, context)).resolves.toMatchObject({ status: 'blocked' });
      expect(await exitOf(first!.handle, 200)).toBe('open');
      await expect(options.prepareKernel({ kernel: 'picogk' }, context)).resolves.toMatchObject({ status: 'ready' });
      /* The kernel asks for its closure again on its next operation, so the child that refused it is kept. */
      expect(await exitOf(first!.handle, 200)).toBe('open');
      await options.runtimeClient(root);

      expect(runtimeChildren.slice(before)).toHaveLength(1);
      expect(prepareKernel).toHaveBeenCalledWith({ kernel: 'picogk' }, context);
    } finally {
      await daemon.close();
    }
  }, 30_000);

  it('stays quiet about the runtime child a close interrupts while it starts', async () => {
    temporaryDirectory = await mkdtemp(join(tmpdir(), 'tau-host-daemon-child-close-race-'));
    process.env['TAU_CONFIG_DIR'] = temporaryDirectory;
    process.chdir(fileURLToPath(new URL('../../..', import.meta.url)));
    const relay = await startRelay();
    await writeHostCredential({
      v: 1,
      deviceId: pairedDeviceIdSchema.parse('device-1'),
      credential: 'secret-credential-value-that-never-enters-a-url',
    });
    const events: HostDaemonEvent[] = [];
    let closing: Promise<void> | undefined;
    /* With no agent root, the first child is the version probe the run loop starts after `ready`: close the
     * daemon the instant that start begins. */
    runtimeChildStart.hook = () => {
      runtimeChildStart.hook = undefined;
      closing = daemon.close();
    };
    const before = runtimeChildren.length;
    const daemon = startHostDaemon({
      relayUrl: relay.url,
      runtimeHost: { modulePath: proofChild },
      onEvent: (event) => events.push(event),
    });

    await vi.waitFor(() => {
      expect(closing).toBeDefined();
    });
    await closing;

    expect(events).not.toContainEqual(expect.objectContaining({ type: 'warning', code: 'RUNTIME_CHILD_FAILED' }));
    /* `close()` resolves only after the interrupted start has finished and its child has exited. */
    const started = runtimeChildren.slice(before);
    expect(started).toHaveLength(1);
    expect(await exitOf(started[0]!.handle, 0)).toBe('closed');
  }, 30_000);

  it('closes the child of an offer whose route never opens only after reporting why the session ended', async () => {
    temporaryDirectory = await mkdtemp(join(tmpdir(), 'tau-host-daemon-child-unopened-route-'));
    process.env['TAU_CONFIG_DIR'] = temporaryDirectory;
    process.chdir(fileURLToPath(new URL('../../..', import.meta.url)));
    const relay = await startRelay({ refuse: (pathname) => pathname === routePath('session-1', 'fs') });
    await writeHostCredential({
      v: 1,
      deviceId: pairedDeviceIdSchema.parse('device-1'),
      credential: 'secret-credential-value-that-never-enters-a-url',
    });
    const events: HostDaemonEvent[] = [];
    const daemon = startHostDaemon({
      relayUrl: relay.url,
      runtimeHost: { modulePath: proofChild },
      onEvent: (event) => events.push(event),
    });
    try {
      await daemon.ready;
      await awaitControlReady(relay);
      const control = await relay.control;

      control.send(JSON.stringify(agentOffer(relay.url, 'session-1')));
      await vi.waitFor(() => {
        expect(events).toContainEqual(
          expect.objectContaining({ type: 'session', sessionId: 'session-1', state: 'disconnected' }),
        );
      });

      expect(relay.controlFrames).toContainEqual(
        expect.objectContaining({ type: 'reject', sessionId: 'session-1', code: 'CHILD_UNAVAILABLE' }),
      );
      expect(events).not.toContainEqual(
        expect.objectContaining({ type: 'session', sessionId: 'session-1', code: 'CHILD_EXIT' }),
      );
    } finally {
      await daemon.close();
    }
  }, 30_000);

  it('gives each relay session its own child, and a child exit ends only its own session', async () => {
    temporaryDirectory = await mkdtemp(join(tmpdir(), 'tau-host-daemon-child-per-session-'));
    process.env['TAU_CONFIG_DIR'] = temporaryDirectory;
    process.chdir(fileURLToPath(new URL('../../..', import.meta.url)));
    const relay = await startRelay();
    await writeHostCredential({
      v: 1,
      deviceId: pairedDeviceIdSchema.parse('device-1'),
      credential: 'secret-credential-value-that-never-enters-a-url',
    });
    const events: HostDaemonEvent[] = [];
    const daemon = startHostDaemon({
      relayUrl: relay.url,
      runtimeHost: { modulePath: proofChild },
      maxSessions: 2,
      onEvent: (event) => events.push(event),
    });
    const disconnected = (sessionId: string) =>
      events.filter(
        (event) => event.type === 'session' && event.sessionId === sessionId && event.state === 'disconnected',
      );
    const cleanupHeld = Promise.withResolvers<void>();
    try {
      await daemon.ready;
      await awaitControlReady(relay);
      const control = await relay.control;
      const before = runtimeChildren.length;
      /* The crash is attributed on the exit alone: `closed` stays pending past any grace, like a slow cleanup. */
      runtimeChildStart.holdClosed = cleanupHeld.promise;

      control.send(JSON.stringify(agentOffer(relay.url, 'session-1')));
      control.send(JSON.stringify(agentOffer(relay.url, 'session-2')));
      await vi.waitFor(() => {
        expect(relay.controlFrames).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ type: 'accept', sessionId: 'session-1' }),
            expect.objectContaining({ type: 'accept', sessionId: 'session-2' }),
          ]),
        );
      });
      const started = runtimeChildren.slice(before);
      expect(started).toHaveLength(2);

      const firstRuntimeRoute = await relay.route(routePath('session-1', 'runtime'));
      firstRuntimeRoute.send('crash');
      await vi.waitFor(() => {
        expect(disconnected('session-1')).toEqual([expect.objectContaining({ code: 'CHILD_EXIT' })]);
      });
      /* A shared child would end session 2 in the same instant; give it time to show. */
      await delay(1000);
      expect(disconnected('session-2')).toEqual([]);
      const secondRuntimeRoute = await relay.route(routePath('session-2', 'runtime'));
      expect(secondRuntimeRoute.readyState).toBe(WebSocket.OPEN);

      control.send(JSON.stringify({ v: 1, type: 'revoke', sessionId: 'session-2' }));
      await vi.waitFor(() => {
        expect(disconnected('session-2')).toEqual([expect.objectContaining({ code: 'REVOKED' })]);
      });
      expect(await exitOf(started[1]!.handle)).toBe('closed');
    } finally {
      runtimeChildStart.holdClosed = undefined;
      cleanupHeld.resolve();
      await daemon.close();
    }
    expect(await Promise.all(runtimeChildren.map(async ({ handle }) => exitOf(handle, 0)))).not.toContain('open');
  }, 30_000);
});
