/**
 * The daemon's `files` route, the workspace endpoint and the marker cookie (served-folder project, TS-1).
 *
 * A real agent server on loopback, a real `serveNodeFsProvider` confined to the served folder on a real
 * `NodeFsAuthorityHost`, real files, and a `ws` client that presents what the daemon's own page presents: this
 * server's origin and the session cookie. The client half is the library's own `NodeFsProviderClient` over the
 * socket adapter, so every row also proves the wire: MessagePack frames in which `undefined` stays apart from
 * `null`.
 *
 * Invariants restated from the topology research: S-FSWIRE (the node filesystem protocol crosses a socket
 * unchanged, version included), S-TRUST (the daemon admits one root for its page and nothing the page names can
 * widen it), S-ORIGIN (an upgrade with no `Origin` is refused here, on loopback too).
 */

import { existsSync, readFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';

import type { AgentLauncher } from '@taucad/agent-host/launcher';
import { NodeFsChannel, NodeFsProviderClient } from '@taucad/filesystem/backend';
import { NodeFsAuthorityHost, serveNodeFsProvider } from '@taucad/filesystem/backend/node';
import type { NodeFsWatchEvent } from '@taucad/filesystem/backend/node';
import { tauPathPolicy } from '@taucad/filesystem/path-registry';

import {
  agentUpgradeProjectParameters,
  hostMarkerCookieName,
  hostSessionCookieName,
  hostWorkspacePath,
  startAgentServer,
} from '#agent-server.js';
import type { AgentServerFiles, AgentServerHandle } from '#agent-server.js';
import { nodeFsPortOfSocket } from '#files-socket.js';
import { exampleId } from '@taucad/ids/testing';
import { projectIdSchema } from '@taucad/project-core/project-id';

const token = 'agent-server-token-with-at-least-32-characters';
const projectId = exampleId(projectIdSchema, 'proj_ccccccccccccccccccccc');
const listedOrigin = 'https://listed.example';

const stubLauncher = (): AgentLauncher =>
  ({
    execute: async () => ({ commandId: 'cmd-1', generation: 0, status: 'applied', effect: 'not-applied', details: {} }),
    read: async () => ({ status: 'batch', chatId: 'chat-1', cursor: 0, nextCursor: 0, endCursor: 0, events: [] }),
    liveEvents: () => ({ [Symbol.asyncIterator]: () => ({ next: async () => ({ done: true, value: undefined }) }) }),
    pendingInterrupts: async () => [],
    host: undefined,
    close: async () => undefined,
  }) as unknown as AgentLauncher;

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) {
    // oxlint-disable-next-line no-await-in-loop -- The server closes before the fixture it serves is removed.
    await cleanup();
  }
});

type Served = {
  readonly origin: URL;
  readonly server: AgentServerHandle;
  /** The served folder's parent: the root the page names. */
  readonly parent: string;
  readonly folder: string;
  /** The agent's own client, on a second server of the same authority rooted at the folder. */
  readonly agent: NodeFsProviderClient;
  /** How many `files` servers were opened, and how many have finished closing. */
  readonly counts: { opened: number; closed: number };
};

const text = (value: string): Uint8Array<ArrayBuffer> => new TextEncoder().encode(value);

/** A daemon serving `<parent>/served`, with a sibling, a file and the parent's own `.tau` beside it. */
const serve = async (options: { readonly files?: boolean } = {}): Promise<Served> => {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'tau-agent-files-')));
  const parent = join(base, 'home');
  const folder = join(parent, 'served');
  const authorityRoot = join(parent, 'authority');
  const ui = join(base, 'ui');
  await mkdir(join(folder, 'src'), { recursive: true });
  await mkdir(join(parent, 'sibling'));
  await mkdir(join(parent, '.tau'));
  await mkdir(authorityRoot);
  await mkdir(ui);
  await writeFile(join(ui, 'index.html'), '<!doctype html><title>Tau</title>');
  await writeFile(join(folder, 'tau.json'), '{}');
  await writeFile(join(folder, 'src', 'main.ts'), 'export const part = 1;');
  await writeFile(join(parent, 'sibling', 'secret.txt'), 'sibling secret');
  await writeFile(join(parent, '.tau', 'workspace.json'), '{"parent":true}');
  const authority = new NodeFsAuthorityHost({
    authorityDirectory: () => authorityRoot,
    authorityIdentity: () => folder,
  });
  const agentPorts = new MessageChannel();
  const agentServer = serveNodeFsProvider(agentPorts.port2, {
    authority,
    policy: tauPathPolicy,
    allowRoot: (root) => root === folder,
  });
  const agentChannel = new NodeFsChannel(agentPorts.port1);
  const counts = { opened: 0, closed: 0 };
  const files: AgentServerFiles = {
    workspace: { root: parent, directory: 'served', projectId },
    serve: (port) => {
      counts.opened += 1;
      const server = serveNodeFsProvider(port, {
        authority,
        policy: tauPathPolicy,
        allowRoot: (root) => root === parent,
        confineRoot: (root) => (root === parent ? 'served' : undefined),
      });
      return {
        close: async () => {
          await server.close();
          counts.closed += 1;
        },
      };
    },
  };
  const server = startAgentServer({
    launcher: stubLauncher(),
    token,
    workspaceRoot: folder,
    uiRoot: ui,
    allowedOrigins: [listedOrigin],
    ...(options.files === false ? {} : { files }),
  });
  await server.ready;
  cleanups.push(async () => {
    await server.close();
    agentChannel.close();
    await agentServer.close();
    agentPorts.port2.close();
    await rm(base, { recursive: true, force: true });
  });
  return {
    origin: server.url(),
    server,
    parent,
    folder,
    agent: new NodeFsProviderClient(agentChannel, folder),
    counts,
  };
};

const pageHeaders = (origin: URL): Record<string, string> => ({
  origin: origin.origin,
  cookie: `${hostSessionCookieName}=${token}`,
});

const dial = (origin: URL, headers: Record<string, string>, path = '/files'): WebSocket =>
  new WebSocket(new URL(path, origin).href.replace('http:', 'ws:'), { headers });

/** Resolve once the upgrade is accepted; reject with the refusal's status otherwise. */
const opened = async (socket: WebSocket): Promise<void> =>
  new Promise<void>((resolve, reject) => {
    socket.once('open', resolve);
    socket.once('error', reject);
  });

/** The page's client: the daemon's own origin, the session cookie, and the parent as its root. */
const openPage = async (
  served: Served,
): Promise<{ readonly page: NodeFsProviderClient; readonly channel: NodeFsChannel; readonly socket: WebSocket }> => {
  const socket = dial(served.origin, pageHeaders(served.origin));
  const channel = new NodeFsChannel(nodeFsPortOfSocket(socket));
  await opened(socket);
  cleanups.push(async () => {
    channel.close();
    socket.terminate();
  });
  return { page: new NodeFsProviderClient(channel, served.parent), channel, socket };
};

describe('the daemon files route', () => {
  it('should stat, list, read and write inside the served folder', async () => {
    const served = await serve();
    const { page } = await openPage(served);

    await expect(page.readdir('')).resolves.toEqual(['served']);
    await expect(page.stat('served/tau.json')).resolves.toMatchObject({ type: 'file', size: 2 });
    await expect(page.readdir('served')).resolves.toEqual(expect.arrayContaining(['src', 'tau.json']));
    await expect(page.readFile('served/src/main.ts', 'utf8')).resolves.toBe('export const part = 1;');
    const binary = new Uint8Array(70_000).map((_, index) => index % 251);
    await page.writeFile('served/src/blob.bin', binary);
    await page.mkdir('served/made');
    await page.rename('served/src/blob.bin', 'served/made/blob.bin');

    expect(new Uint8Array(readFileSync(join(served.folder, 'made', 'blob.bin')))).toEqual(binary);
    await expect(page.readFile('served/made/blob.bin')).resolves.toEqual(binary);
  });

  it('should keep undefined apart from null on the wire, as a checked write needs', async () => {
    const served = await serve();
    const { page } = await openPage(served);

    /* `expected: null` is "this path must not exist"; a void result is `undefined`. Neither survives a codec
     * that folds one into the other. */
    await expect(
      page.writeFileChecked({
        path: 'served/fresh.txt',
        data: text('fresh'),
        preconditions: [{ path: 'served/fresh.txt', expected: null }],
      }),
    ).resolves.toMatchObject({ status: 'applied' });
    await expect(
      page.writeFileChecked({
        path: 'served/fresh.txt',
        data: text('again'),
        preconditions: [{ path: 'served/fresh.txt', expected: null }],
      }),
    ).resolves.toMatchObject({ status: 'conflict', conflicts: [{ path: 'served/fresh.txt', actual: text('fresh') }] });
    await expect(page.unlink('served/fresh.txt')).resolves.toBeUndefined();
  });

  it('should show a write by the agent on the page watch, and nothing of the parent', async () => {
    const served = await serve();
    const { page } = await openPage(served);
    const events: NodeFsWatchEvent[] = [];
    const stop = await page.watch({ paths: [''], recursive: true }, (event) => events.push(event));

    await writeFile(join(served.parent, 'sibling', 'changed.txt'), 'sibling change');
    await served.agent.writeFile('src/agent.ts', 'export const agent = 3;');

    await vi.waitFor(
      () => {
        expect(events).toContainEqual({ type: 'change', path: 'served/src/agent.ts', kind: 'file' });
      },
      { timeout: 10_000 },
    );
    expect(
      events.filter((event) => event.type !== 'reset' && event.path !== 'served' && !event.path.startsWith('served/')),
    ).toEqual([]);
    stop();
  });

  it('should refuse an upgrade without the session cookie', async () => {
    const served = await serve();

    await expect(opened(dial(served.origin, { origin: served.origin.origin }))).rejects.toThrow(/401/u);
    await expect(
      opened(dial(served.origin, { origin: served.origin.origin, cookie: `${hostSessionCookieName}=wrong` })),
    ).rejects.toThrow(/401/u);
    /* The bearer admits the agent route for a Node client; it admits nothing here. */
    await expect(
      opened(dial(served.origin, { origin: served.origin.origin, authorization: `Bearer ${token}` })),
    ).rejects.toThrow(/401/u);
    expect(served.counts.opened).toBe(0);
  });

  it('should refuse a foreign, a listed and a missing Origin, with the cookie', async () => {
    const served = await serve();
    const cookie = `${hostSessionCookieName}=${token}`;

    await expect(opened(dial(served.origin, { origin: 'https://evil.example', cookie }))).rejects.toThrow(/403/u);
    /* Another port of the same host is another origin: cookies are shared across ports, origins are not. */
    await expect(opened(dial(served.origin, { origin: 'http://127.0.0.1:1', cookie }))).rejects.toThrow(/403/u);
    /* A listed cross-origin page may dial the agent route; the files route is the daemon's own page's alone. */
    await expect(opened(dial(served.origin, { origin: listedOrigin, cookie }))).rejects.toThrow(/403/u);
    await expect(opened(dial(served.origin, { cookie }))).rejects.toThrow(/403/u);
    await expect(opened(dial(served.origin, { cookie, authorization: `Bearer ${token}` }))).rejects.toThrow(/403/u);
    expect(served.counts.opened).toBe(0);
  });

  it('should refuse a hand-off session, which admits the agent route only', async () => {
    const served = await serve();
    const mint = await fetch(new URL('/.well-known/tau-host/hand-off', served.origin), {
      method: 'POST',
      headers: { authorization: `Bearer ${token}` },
    });
    const minted = (await mint.json()) as { code: string };
    const redemption = await fetch(new URL('/.well-known/tau-host/session', served.origin), {
      method: 'POST',
      headers: { origin: listedOrigin, 'content-type': 'application/json' },
      body: JSON.stringify({ code: minted.code }),
    });
    const redeemed = (await redemption.json()) as { session: string };
    expect(redeemed.session).toBeTypeOf('string');
    const socket = new WebSocket(new URL('/files', served.origin).href.replace('http:', 'ws:'), [
      'tau-agent',
      `tau-session.${redeemed.session}`,
    ]);

    await expect(opened(socket)).rejects.toThrow(/40[13]/u);
    const own = new WebSocket(
      new URL('/files', served.origin).href.replace('http:', 'ws:'),
      ['tau-agent', `tau-session.${redeemed.session}`],
      { headers: { origin: served.origin.origin } },
    );
    await expect(opened(own)).rejects.toThrow(/401/u);
    expect(served.counts.opened).toBe(0);
  });

  it('should refuse another root, a sibling, a climbing path and the parent marker', async () => {
    const served = await serve();
    const { page, channel } = await openPage(served);

    await expect(new NodeFsProviderClient(channel, served.folder).readdir('')).rejects.toMatchObject({
      code: 'EACCES',
    });
    await expect(new NodeFsProviderClient(channel, join(served.parent, 'sibling')).readdir('')).rejects.toMatchObject({
      code: 'EACCES',
    });
    await expect(new NodeFsProviderClient(channel, '/').readdir('')).rejects.toMatchObject({ code: 'EACCES' });
    await expect(page.readFile('sibling/secret.txt')).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(page.readFile('served/../sibling/secret.txt')).rejects.toThrow();
    await expect(page.readFile('../home/sibling/secret.txt')).rejects.toThrow();
    await expect(page.readFile('.tau/workspace.json')).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(page.writeFile('sibling/secret.txt', 'changed')).rejects.toMatchObject({ code: 'EACCES' });
    await expect(page.writeFile('served/../sibling/secret.txt', 'changed')).rejects.toThrow();
    await expect(page.writeFile('.tau/workspace.json', '{}')).rejects.toMatchObject({ code: 'EACCES' });
    await expect(page.mkdir('.tau/chats')).rejects.toMatchObject({ code: 'EACCES' });
    await expect(page.rename('served/tau.json', 'tau.json')).rejects.toMatchObject({ code: 'EACCES' });

    expect(readFileSync(join(served.parent, 'sibling', 'secret.txt'), 'utf8')).toBe('sibling secret');
    expect(readFileSync(join(served.parent, '.tau', 'workspace.json'), 'utf8')).toBe('{"parent":true}');
    expect(existsSync(join(served.parent, 'tau.json'))).toBe(false);
  });

  it('should refuse a symlink out of the served folder', async () => {
    const served = await serve();
    await symlink(join(served.parent, 'sibling'), join(served.folder, 'escape'));
    await symlink(join(served.parent, 'sibling', 'secret.txt'), join(served.folder, 'escape.txt'));
    const { page } = await openPage(served);

    await expect(page.readFile('served/escape/secret.txt')).rejects.toThrow();
    await expect(page.readFile('served/escape.txt')).rejects.toThrow();
    await expect(page.writeFile('served/escape/planted.txt', 'planted')).rejects.toThrow();
    await expect(page.writeFile('served/escape.txt', 'overwritten')).rejects.toThrow();
    const listed = await page.readdir('served');
    expect(listed).not.toContain('escape');
    expect(listed).not.toContain('escape.txt');
    expect(existsSync(join(served.parent, 'sibling', 'planted.txt'))).toBe(false);
    expect(readFileSync(join(served.parent, 'sibling', 'secret.txt'), 'utf8')).toBe('sibling secret');
  });

  it('should answer a frame of another protocol version as an error and keep serving', async () => {
    const served = await serve();
    const socket = dial(served.origin, pageHeaders(served.origin));
    const port = nodeFsPortOfSocket(socket);
    const frames: unknown[] = [];
    port.addEventListener('message', (event) => frames.push(event.data));
    await opened(socket);
    cleanups.push(async () => {
      socket.terminate();
    });

    port.postMessage({ v: 1, id: 41, op: 'readdir', root: served.parent, path: '' });

    await vi.waitFor(() => {
      expect(frames).toHaveLength(1);
    });
    expect(frames[0]).toMatchObject({ id: 41, type: 'error', code: 'NODE_FS_PROTOCOL_VERSION' });
  });

  it('should report the socket close to the client, so its pending requests reject', async () => {
    const served = await serve();
    const { page, socket } = await openPage(served);
    await expect(page.readdir('')).resolves.toEqual(['served']);

    const closed = new Promise<void>((resolve) => {
      socket.once('close', () => {
        resolve();
      });
    });
    await served.server.close();
    await closed;

    await expect(page.readdir('')).rejects.toThrow();
  });

  it('should close a socket that sends a frame it cannot decode', async () => {
    const served = await serve();
    const socket = dial(served.origin, pageHeaders(served.origin));
    await opened(socket);
    const closed = new Promise<number>((resolve) => {
      socket.once('close', (code) => {
        resolve(code);
      });
    });

    socket.send('not a binary frame');

    await expect(closed).resolves.toBe(1003);
    await vi.waitFor(() => {
      expect(served.counts.closed).toBe(1);
    });
  });

  it('should settle every files server before the agent server reports itself closed', async () => {
    const served = await serve();
    const first = await openPage(served);
    const second = await openPage(served);
    await first.page.watch({ paths: ['served'], recursive: true }, () => undefined);
    await second.page.readdir('served');
    expect(served.counts).toEqual({ opened: 2, closed: 0 });

    await served.server.close();

    /* The caller releases the shared filesystem authority next, so nothing may still hold it. */
    expect(served.counts).toEqual({ opened: 2, closed: 2 });
  });

  it('should answer 404 on the route when the daemon serves no files', async () => {
    const served = await serve({ files: false });

    await expect(opened(dial(served.origin, pageHeaders(served.origin)))).rejects.toThrow(/404/u);
  });
});

/** An `agent` upgrade from the page, naming a project as the served page's dial does (TS-4, N8). */
const agentPath = (named: { readonly root?: string; readonly projectId?: string }): string => {
  const parameters = new URLSearchParams();
  if (named.root !== undefined) {
    parameters.set(agentUpgradeProjectParameters.root, named.root);
  }
  if (named.projectId !== undefined) {
    parameters.set(agentUpgradeProjectParameters.projectId, named.projectId);
  }
  const query = parameters.toString();
  return query === '' ? '/agent' : `/agent?${query}`;
};

describe('the agent route, for a dial that names its project', () => {
  it('should admit the served folder and its project id, spelled with or without a trailing separator', async () => {
    const served = await serve();

    for (const root of [served.folder, `${served.folder}/`]) {
      const socket = dial(served.origin, pageHeaders(served.origin), agentPath({ root, projectId }));
      // oxlint-disable-next-line no-await-in-loop -- one upgrade at a time keeps the answers attributable.
      await expect(opened(socket)).resolves.toBeUndefined();
      socket.terminate();
    }
  });

  it('should admit a dial that names no project, as the relayed and loopback placements dial', async () => {
    const served = await serve();
    const socket = dial(served.origin, pageHeaders(served.origin), agentPath({}));

    await expect(opened(socket)).resolves.toBeUndefined();
    socket.terminate();
  });

  it('should refuse a root it does not serve before any frame: the parent, a sibling and another folder', async () => {
    const served = await serve();

    for (const root of [served.parent, join(served.parent, 'sibling'), tmpdir(), '']) {
      // oxlint-disable-next-line no-await-in-loop -- one upgrade at a time keeps the refusals attributable.
      await expect(
        opened(dial(served.origin, pageHeaders(served.origin), agentPath({ root, projectId }))),
      ).rejects.toThrow(/403/u);
    }
  });

  it('should refuse the served root under another project id, and an id with no root', async () => {
    const served = await serve();
    const other = 'proj_ddddddddddddddddddddd';

    await expect(
      opened(dial(served.origin, pageHeaders(served.origin), agentPath({ root: served.folder, projectId: other }))),
    ).rejects.toThrow(/403/u);
    await expect(opened(dial(served.origin, pageHeaders(served.origin), agentPath({ projectId })))).rejects.toThrow(
      /403/u,
    );
  });

  it('should compare a named root with its workspace root when the daemon serves no files', async () => {
    const served = await serve({ files: false });

    const admitted = dial(served.origin, pageHeaders(served.origin), agentPath({ root: served.folder, projectId }));
    await expect(opened(admitted)).resolves.toBeUndefined();
    admitted.terminate();
    await expect(
      opened(dial(served.origin, pageHeaders(served.origin), agentPath({ root: served.parent }))),
    ).rejects.toThrow(/403/u);
  });
});

describe('the workspace endpoint', () => {
  it('should answer the served folder to the page that holds the session cookie', async () => {
    const served = await serve();
    const response = await fetch(new URL(hostWorkspacePath, served.origin), {
      headers: { cookie: `${hostSessionCookieName}=${token}` },
    });

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/json');
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('access-control-allow-origin')).toBeNull();
    expect(response.headers.get('set-cookie')).toBeNull();
    expect(await response.json()).toStrictEqual({ v: 1, root: served.parent, directory: 'served', projectId });
  });

  it('should refuse a request without the cookie, and a bearer in its place', async () => {
    const served = await serve();

    const bare = await fetch(new URL(hostWorkspacePath, served.origin));
    const bearer = await fetch(new URL(hostWorkspacePath, served.origin), {
      headers: { authorization: `Bearer ${token}` },
    });

    expect(bare.status).toBe(401);
    expect(bearer.status).toBe(401);
  });

  it('should refuse a foreign or listed Origin and grant no cross-origin read', async () => {
    const served = await serve();
    const cookie = `${hostSessionCookieName}=${token}`;

    for (const origin of ['https://evil.example', listedOrigin]) {
      // oxlint-disable-next-line no-await-in-loop -- Each origin is asserted in turn.
      const response = await fetch(new URL(hostWorkspacePath, served.origin), { headers: { origin, cookie } });
      expect(response.status).toBe(403);
      expect(response.headers.get('access-control-allow-origin')).toBeNull();
    }
    const preflight = await fetch(new URL(hostWorkspacePath, served.origin), {
      method: 'OPTIONS',
      headers: { origin: listedOrigin, 'access-control-request-method': 'GET' },
    });
    expect(preflight.status).toBe(405);
    expect(preflight.headers.get('access-control-allow-origin')).toBeNull();
    const own = await fetch(new URL(hostWorkspacePath, served.origin), {
      headers: { origin: served.origin.origin, cookie },
    });
    expect(own.status).toBe(200);
  });

  it('should answer 404, never the SPA shell, when the daemon serves no files', async () => {
    const served = await serve({ files: false });
    const response = await fetch(new URL(hostWorkspacePath, served.origin), {
      headers: { cookie: `${hostSessionCookieName}=${token}` },
    });

    expect(response.status).toBe(404);
    expect(response.headers.get('content-type')).toBeNull();
  });

  it('should leave the descriptor as it was', async () => {
    const served = await serve();
    const response = await fetch(new URL('/.well-known/tau-host', served.origin));
    const descriptor = (await response.json()) as Record<string, unknown>;

    expect(Object.keys(descriptor).toSorted()).toEqual(['agent', 'label', 'v', 'workspaceRoot']);
  });
});

/** One `GET` whose `Host` header is not the address dialled, as a page whose name was rebound to loopback sends. */
const getAs = async (
  origin: URL,
  path: string,
  host: string,
): Promise<{ readonly status: number; readonly cookies: readonly string[]; readonly body: string }> =>
  new Promise((resolve, reject) => {
    httpRequest(
      new URL(path, origin),
      {
        setHost: false,
        headers: {
          connection: 'close',
          cookie: `${hostSessionCookieName}=${token}`,
          host,
        },
      },
      (response) => {
        const chunks: Array<Uint8Array<ArrayBuffer>> = [];
        response.on('data', (chunk: Uint8Array<ArrayBuffer>) => chunks.push(chunk));
        response.on('end', () => {
          resolve({
            status: response.statusCode ?? 0,
            cookies: response.headers['set-cookie'] ?? [],
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
      },
    )
      .on('error', reject)
      .end();
  });

describe('the Host header', () => {
  it.each(['127.0.0.1', 'localhost', '[::1]', 'LOCALHOST'])(
    'should answer a request addressed to %s on its own port',
    async (name) => {
      const served = await serve();
      const host = `${name}:${served.origin.port}`;

      await expect(getAs(served.origin, '/', host)).resolves.toMatchObject({ status: 200 });
      await expect(getAs(served.origin, hostWorkspacePath, host)).resolves.toMatchObject({ status: 200 });
    },
  );

  it.each([
    ['a rebound name', (port: string) => `evil.example:${port}`],
    ['a loopback name on another port', () => 'localhost:1'],
    ['a loopback name with no port', () => '127.0.0.1'],
    ['a name that only starts as loopback', (port: string) => `127.0.0.1.evil.example:${port}`],
  ])('should refuse %s on every route, with no cookie and no body', async (_case, hostOf) => {
    const served = await serve();
    const host = hostOf(served.origin.port);

    for (const path of ['/', '/w/space/project', hostWorkspacePath, '/.well-known/tau-host']) {
      // oxlint-disable-next-line no-await-in-loop -- one request at a time keeps the refusals attributable.
      await expect(getAs(served.origin, path, host)).resolves.toStrictEqual({ status: 421, cookies: [], body: '' });
    }
  });

  it('should refuse an upgrade under a rebound name, on the files and the agent route', async () => {
    const served = await serve();
    const headers = { ...pageHeaders(served.origin), host: `evil.example:${served.origin.port}` };

    await expect(opened(dial(served.origin, headers))).rejects.toThrow(/421/u);
    await expect(opened(dial(served.origin, headers, '/agent'))).rejects.toThrow(/421/u);
    expect(served.counts.opened).toBe(0);
  });

  it('should keep the name check and drop the port check on an interface that is not loopback', async () => {
    const server = startAgentServer({ launcher: stubLauncher(), token, workspaceRoot: '/tmp/tau', host: '0.0.0.0' });
    await server.ready;
    cleanups.push(async () => {
      await server.close();
    });
    const origin = server.url();

    /* A published container port: the client dials a port the daemon never bound. */
    await expect(getAs(origin, '/.well-known/tau-host', '127.0.0.1:1')).resolves.toMatchObject({ status: 200 });
    await expect(getAs(origin, '/.well-known/tau-host', `evil.example:${origin.port}`)).resolves.toMatchObject({
      status: 421,
    });
  });
});

describe('the marker cookie', () => {
  it('should be set by the shell beside the session cookie, readable by script, with no secret', async () => {
    const served = await serve();
    const response = await fetch(served.origin);
    const cookies = response.headers.getSetCookie();

    expect(cookies).toHaveLength(2);
    const session = cookies.find((cookie) => cookie.startsWith(`${hostSessionCookieName}=`));
    const marker = cookies.find((cookie) => cookie.startsWith(`${hostMarkerCookieName}=`));
    expect(session).toContain('HttpOnly');
    expect(marker).toBe(`${hostMarkerCookieName}=${served.origin.host}; Path=/; SameSite=Strict`);
    expect(marker).not.toContain(token);
  });

  it('should name the host the shell was requested on, and not be set for one it cannot echo', async () => {
    const served = await serve();
    const viaName = await fetch(new URL(`http://localhost:${served.origin.port}/w/space/project`));
    const marker = viaName.headers.getSetCookie().find((cookie) => cookie.startsWith(`${hostMarkerCookieName}=`));

    expect(marker).toBe(`${hostMarkerCookieName}=localhost:${served.origin.port}; Path=/; SameSite=Strict`);
  });

  it('should not be set on an asset or on the workspace endpoint', async () => {
    const served = await serve();
    const workspace = await fetch(new URL(hostWorkspacePath, served.origin), {
      headers: { cookie: `${hostSessionCookieName}=${token}` },
    });

    expect(workspace.headers.getSetCookie()).toEqual([]);
  });
});
