/**
 * Admission and serve-mode behaviour of the `/agent` channel host.
 *
 * The channel's *vocabulary* is proved end-to-end where a real daemon runs
 * (`apps/cli-e2e/src/serve-agent.integration.test.ts`); what only this level can
 * prove is the upgrade guard — path, origin, secret — and that the served UI
 * carries the isolation headers and the session cookie that later admits the
 * same-origin upgrade with no token in the page.
 */

import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { connect } from 'node:net';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';

import type { AgentLauncher } from '@taucad/agent-host/launcher';
import type { HostSessionHandle } from '@taucad/runtime/host';
import type { NodeMachineHost } from '@taucad/runtime/host/node';
import type { ComputeGeneration, ComputeStoreControl } from '@taucad/runtime/types';

import { handOffMintPath, handOffSessionPath, hostSessionCookieName, startAgentServer } from '#agent-server.js';
import { externalAgentDescriptorSchema } from '@taucad/agent-host/wire';
import type { ExternalAgentDescriptor } from '@taucad/agent-host/wire';
import type { AgentServerHandle } from '#agent-server.js';
import {
  hostActorIdSchema,
  hostAuthorityIdSchema,
  hostInstanceIdSchema,
  machineIdSchema,
} from '@taucad/runtime/machine';
import { hostWorkspaceIdSchema } from '@taucad/runtime/host';

const token = 'agent-server-token-with-at-least-32-characters';

const stubLauncher = (): AgentLauncher =>
  ({
    execute: async () => ({ commandId: 'cmd-1', generation: 0, status: 'applied', effect: 'not-applied', details: {} }),
    read: async () => ({ status: 'batch', chatId: 'chat-1', cursor: 0, nextCursor: 0, endCursor: 0, events: [] }),
    liveEvents: () => ({ [Symbol.asyncIterator]: () => ({ next: async () => ({ done: true, value: undefined }) }) }),
    pendingInterrupts: async () => [],
    host: undefined,
    close: async () => undefined,
  }) as unknown as AgentLauncher;

let server: AgentServerHandle | undefined;
const roots: string[] = [];

afterEach(async () => {
  await server?.close();
  server = undefined;
  await Promise.all(roots.splice(0).map(async (root) => rm(root, { recursive: true, force: true })));
});

const workspaceRoot = '/tmp/tau-agent-server-workspace';

const start = async (uiRoot?: string, label?: string): Promise<URL> => {
  server = startAgentServer({
    launcher: stubLauncher(),
    token,
    workspaceRoot,
    ...(label ? { label } : {}),
    ...(uiRoot ? { uiRoot } : {}),
  });
  await server.ready;
  return server.url();
};

const upgrade = async (origin: URL, options: { readonly headers?: Record<string, string> } = {}): Promise<void> => {
  const socket = new WebSocket(new URL('/agent', origin).href.replace('http:', 'ws:'), {
    headers: options.headers ?? {},
  });
  try {
    await new Promise<void>((resolve, reject) => {
      socket.once('open', resolve);
      socket.once('error', reject);
    });
  } finally {
    socket.close();
  }
};

describe('startAgentServer', () => {
  it('refuses a token shorter than the loopback secret floor', () => {
    expect(() => startAgentServer({ launcher: stubLauncher(), token: 'too-short', workspaceRoot })).toThrow(
      /32 characters/u,
    );
  });

  /*
   * Rung-1 discovery. The page fetches this once, same-origin, to learn that the
   * origin it was served from is itself an agent host — and which directory that
   * host owns. It carries no secret: admission still rides the `HttpOnly` cookie.
   */
  describe('host descriptor', () => {
    it('answers the same-origin descriptor with the isolation headers', async () => {
      const origin = await start();
      const response = await fetch(new URL('/.well-known/tau-host', origin));

      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toBe('application/json');
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(response.headers.get('cross-origin-opener-policy')).toBe('same-origin');
      expect(response.headers.get('cross-origin-embedder-policy')).toBe('require-corp');
      expect(response.headers.get('cross-origin-resource-policy')).toBe('same-origin');
      expect(response.headers.get('x-content-type-options')).toBe('nosniff');
      expect(await response.json()).toEqual({ v: 1, agent: true, label: hostname(), workspaceRoot });
      expect(response.headers.get('set-cookie')).toBeNull();
    });

    it('publishes no revision modes, because a turn no longer names one', async () => {
      /* The descriptor carried a `revisions` array while a turn could choose a
         mode. Placement is the host's own decision now (D7/I18), so the field
         is gone from the wire rather than published empty. */
      server = startAgentServer({ launcher: stubLauncher(), token, workspaceRoot });
      await server.ready;
      const response = await fetch(new URL('/.well-known/tau-host', server.url()));
      await expect(response.json()).resolves.not.toHaveProperty('revisions');
    });

    it('publishes the canonical agent descriptor, refusals included (VSC1)', async () => {
      /* One shape, every tier: the same-origin page parses this body with the
         same schema a paired client applies to the `ready` frame, so a model
         list — or the reason an agent cannot run — reaches the selector by the
         same route from either placement. */
      const advertised: readonly ExternalAgentDescriptor[] = [
        {
          id: 'codex',
          displayName: 'Codex',
          models: [{ id: 'gpt-5.6-sol', name: 'GPT-5.6-Sol' }],
          defaultModel: 'gpt-5.6-sol',
        },
        { id: 'claude', displayName: 'Claude Code', models: [], refusal: 'CLI_TOO_OLD' },
      ];
      server = startAgentServer({ launcher: stubLauncher(), token, workspaceRoot, externalAgents: advertised });
      await server.ready;
      const response = await fetch(new URL('/.well-known/tau-host', server.url()));
      const body = (await response.json()) as { readonly externalAgents: unknown[] };

      expect(body.externalAgents).toEqual(advertised);
      expect(body.externalAgents.map((agent) => externalAgentDescriptorSchema.parse(agent))).toEqual(advertised);
    });

    it('prefers a configured label over the machine hostname', async () => {
      const origin = await start(undefined, 'workshop-mac');
      const response = await fetch(new URL('/.well-known/tau-host', origin));
      await expect(response.json()).resolves.toMatchObject({ label: 'workshop-mac' });
    });

    it('refuses a method other than GET or HEAD', async () => {
      const origin = await start();
      const response = await fetch(new URL('/.well-known/tau-host', origin), { method: 'POST' });
      expect(response.status).toBe(405);
      expect(response.headers.get('allow')).toBe('GET, HEAD');
    });
  });

  /*
   * Rung 5 (S32, X32): a page on a listed origin reads the descriptor across origins and its `/agent` upgrade passes
   * the origin check; an unlisted origin gets neither. `fetch` from Node sends whatever `origin` header it is given,
   * so these assert exactly what a browser would be granted.
   */
  describe('allowed origins', () => {
    const website = 'https://tau.new';

    const startListed = async (): Promise<URL> => {
      server = startAgentServer({ launcher: stubLauncher(), token, workspaceRoot, allowedOrigins: [website] });
      await server.ready;
      return server.url();
    };

    it('grants a listed origin the descriptor and varies on Origin', async () => {
      const origin = await startListed();
      const response = await fetch(new URL('/.well-known/tau-host', origin), { headers: { origin: website } });

      expect(response.status).toBe(200);
      expect(response.headers.get('access-control-allow-origin')).toBe(website);
      expect(response.headers.get('access-control-allow-credentials')).toBeNull();
      expect(response.headers.get('vary')).toBe('Origin');
      await expect(response.json()).resolves.toMatchObject({ v: 1, agent: true, workspaceRoot });
    });

    it('grants an unlisted origin nothing', async () => {
      const origin = await startListed();
      const response = await fetch(new URL('/.well-known/tau-host', origin), {
        headers: { origin: 'https://evil.example' },
      });

      expect(response.headers.get('access-control-allow-origin')).toBeNull();
      expect(response.headers.get('vary')).toBe('Origin');
    });

    it('answers a listed origin preflight, with the private-network grant it asks for', async () => {
      const origin = await startListed();
      const preflight = await fetch(new URL('/.well-known/tau-host', origin), {
        method: 'OPTIONS',
        headers: {
          origin: website,
          'access-control-request-method': 'GET',
          'access-control-request-private-network': 'true',
        },
      });

      expect(preflight.status).toBe(204);
      expect(preflight.headers.get('access-control-allow-origin')).toBe(website);
      expect(preflight.headers.get('access-control-allow-methods')).toBe('GET, HEAD');
      expect(preflight.headers.get('access-control-allow-private-network')).toBe('true');

      const foreign = await fetch(new URL('/.well-known/tau-host', origin), {
        method: 'OPTIONS',
        headers: { origin: 'https://evil.example', 'access-control-request-method': 'GET' },
      });
      expect(foreign.status).toBe(405);
      expect(foreign.headers.get('access-control-allow-origin')).toBeNull();
    });

    it('sends no CORS headers when no origin is listed', async () => {
      const origin = await start();
      const response = await fetch(new URL('/.well-known/tau-host', origin), { headers: { origin: website } });

      expect(response.headers.get('access-control-allow-origin')).toBeNull();
      expect(response.headers.get('vary')).toBeNull();
    });

    it('admits the upgrade of a listed origin with the token, and refuses an unlisted one', async () => {
      const origin = await startListed();

      await expect(
        upgrade(origin, { headers: { authorization: `Bearer ${token}`, origin: website } }),
      ).resolves.toBeUndefined();
      await expect(upgrade(origin, { headers: { origin: website } })).rejects.toThrow(/401/u);
      await expect(
        upgrade(origin, { headers: { authorization: `Bearer ${token}`, origin: 'https://evil.example' } }),
      ).rejects.toThrow(/403/u);
    });
  });

  /**
   * The hand-off (X54): the token holder mints a code, a listed origin redeems it once for a session, and that session
   * admits that origin's upgrade as a subprotocol, where a browser can put it.
   */
  describe('hand-off', () => {
    const desktop = 'app://tau';

    const startListed = async (): Promise<URL> => {
      server = startAgentServer({ launcher: stubLauncher(), token, workspaceRoot, allowedOrigins: [desktop] });
      await server.ready;
      return server.url();
    };

    const mint = async (origin: URL, headers?: Record<string, string>): Promise<Response> =>
      fetch(new URL(handOffMintPath, origin), {
        method: 'POST',
        headers: headers ?? { authorization: `Bearer ${token}` },
      });

    /** A minted code, as the token holder reads it. */
    const mintedCode = async (origin: URL): Promise<string> => {
      const minted = await mint(origin);
      const body = (await minted.json()) as { readonly code: string };
      return body.code;
    };

    const redeem = async (origin: URL, code: string, from = desktop): Promise<Response> =>
      fetch(new URL(handOffSessionPath, origin), {
        method: 'POST',
        headers: { origin: from, 'content-type': 'application/json' },
        body: JSON.stringify({ code }),
      });

    it('should mint a code only for the token holder', async () => {
      const origin = await startListed();

      const minted = await mint(origin);
      expect(minted.status).toBe(200);
      expect(minted.headers.get('cache-control')).toBe('no-store');
      const body = (await minted.json()) as { readonly v: number; readonly code: string; readonly expiresAt: number };
      expect(body.v).toBe(1);
      expect(body.code).toMatch(/^[\w-]{43}$/u);
      expect(body.expiresAt).toBeGreaterThan(Date.now());
      const fromPage = await mint(origin, { origin: desktop });
      expect(fromPage.status).toBe(401);
    });

    it('should redeem a code once from a listed origin, with its CORS grant', async () => {
      const origin = await startListed();
      const code = await mintedCode(origin);

      const redeemed = await redeem(origin, code);
      expect(redeemed.status).toBe(200);
      expect(redeemed.headers.get('access-control-allow-origin')).toBe(desktop);
      const body = (await redeemed.json()) as { readonly v: number; readonly session: string };
      expect(body.v).toBe(1);
      expect(body.session).toMatch(/^[\w-]{43}$/u);

      const again = await redeem(origin, code);
      expect(again.status).toBe(401);
    });

    it('should refuse a redemption from an unlisted origin without spending the code', async () => {
      const origin = await startListed();
      const code = await mintedCode(origin);

      const foreign = await redeem(origin, code, 'https://evil.example');
      expect(foreign.status).toBe(403);
      expect(foreign.headers.get('access-control-allow-origin')).toBeNull();
      const listed = await redeem(origin, code);
      expect(listed.status).toBe(200);
    });

    it('should answer a listed origin redemption preflight', async () => {
      const origin = await startListed();
      const preflight = await fetch(new URL(handOffSessionPath, origin), {
        method: 'OPTIONS',
        headers: {
          origin: desktop,
          'access-control-request-method': 'POST',
          'access-control-request-headers': 'content-type',
          'access-control-request-private-network': 'true',
        },
      });

      expect(preflight.status).toBe(204);
      expect(preflight.headers.get('access-control-allow-origin')).toBe(desktop);
      expect(preflight.headers.get('access-control-allow-methods')).toBe('POST');
      expect(preflight.headers.get('access-control-allow-headers')).toBe('content-type');
      expect(preflight.headers.get('access-control-allow-private-network')).toBe('true');
    });

    it('should admit the redeeming origin upgrade by its session subprotocol, and no other', async () => {
      const origin = await startListed();
      const redeemed = await redeem(origin, await mintedCode(origin));
      const { session } = (await redeemed.json()) as { readonly session: string };
      const agentUrl = new URL('/agent', origin).href.replace('http:', 'ws:');

      const socket = new WebSocket(agentUrl, ['tau-agent', `tau-session.${session}`], { origin: desktop });
      try {
        await new Promise<void>((resolve, reject) => {
          socket.once('open', resolve);
          socket.once('error', reject);
        });
        expect(socket.protocol).toBe('tau-agent');
      } finally {
        socket.close();
      }
      await expect(upgrade(origin, { headers: { origin: desktop } })).rejects.toThrow(/401/u);
      const forged = new WebSocket(agentUrl, ['tau-agent', 'tau-session.forged'], { origin: desktop });
      await expect(
        new Promise<void>((resolve, reject) => {
          forged.once('open', resolve);
          forged.once('error', reject);
        }),
      ).rejects.toThrow(/401/u);
    });
  });

  it('admits a bearer, refuses a missing one, and refuses a foreign origin', async () => {
    const origin = await start();

    await expect(upgrade(origin, { headers: { authorization: `Bearer ${token}` } })).resolves.toBeUndefined();
    await expect(upgrade(origin)).rejects.toThrow(/401/u);
    await expect(
      upgrade(origin, { headers: { authorization: `Bearer ${token}`, origin: 'https://evil.example' } }),
    ).rejects.toThrow(/403/u);
    // Its own origin is always admitted — that is rung 1, with no configuration.
    await expect(
      upgrade(origin, { headers: { authorization: `Bearer ${token}`, origin: origin.href.replace(/\/$/u, '') } }),
    ).resolves.toBeUndefined();
  });

  it('probes and upgrades an exact admitted machines route', async () => {
    const closed = Promise.withResolvers<void>();
    const closeHandlers = new Set<() => void>();
    const dispose = vi.fn(() => {
      for (const handler of closeHandlers) {
        handler();
      }
      closed.resolve();
    });
    const session = Object.freeze({}) as HostSessionHandle;
    const host: NodeMachineHost = {
      quiesce: async () => () => undefined,
      streamingMachines: async () => [],
      issueSession: () => session,
      admitRoute: () => ({
        hostId: hostInstanceIdSchema.parse('host'),
        actor: { kind: 'user', id: hostActorIdSchema.parse('user') },
        authorityId: hostAuthorityIdSchema.parse('authority'),
        workspaceId: hostWorkspaceIdSchema.parse('workspace'),
        route: 'machines',
        signal: new AbortController().signal,
        assertCurrent() {
          /* Admission remains current for this route fixture. */
        },
      }),
      serve: vi.fn(() => ({
        closed: closed.promise,
        dispose,
        onClose(handler: () => void) {
          closeHandlers.add(handler);
          return () => closeHandlers.delete(handler);
        },
      })),
      async completeBinding() {
        return { status: 'bound', machineId: machineIdSchema.parse('fixture') };
      },
      describeBinding: () => undefined,
      async removeBinding({ machineId }) {
        return { status: 'removed', machineId };
      },
      close: vi.fn(async () => undefined),
    };
    server = startAgentServer({
      launcher: stubLauncher(),
      token,
      workspaceRoot,
      machines: { host, session },
    });
    await server.ready;
    const origin = server.url();

    const missingCredential = await fetch(new URL('/machines', origin));
    expect(missingCredential.status).toBe(401);
    const foreignOrigin = await fetch(new URL('/machines', origin), {
      headers: { authorization: `Bearer ${token}`, origin: 'https://evil.example' },
    });
    expect(foreignOrigin.status).toBe(403);
    const admitted = await fetch(new URL('/machines', origin), {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(admitted.status).toBe(204);

    const socket = new WebSocket(new URL('/machines', origin).href.replace('http:', 'ws:'), {
      headers: { authorization: `Bearer ${token}` },
    });
    await new Promise<void>((resolve, reject) => {
      socket.once('open', resolve);
      socket.once('error', reject);
    });
    expect(host.serve).toHaveBeenCalledOnce();
    socket.close();
    await closed.promise;
    expect(dispose).toHaveBeenCalledOnce();
  });

  it('keeps bounded compute controls behind the existing admission secret', async () => {
    const generation = 1 as ComputeGeneration;
    const inspect = vi.fn<ComputeStoreControl['inspect']>(async () => ({
      entries: 0,
      logicalBytes: 0,
      pinnedBytes: 0,
      pendingBytes: 0,
      generation,
      physicalBytes: { status: 'unsupported' },
    }));
    const clear = vi.fn<ComputeStoreControl['clear']>(async () => ({ status: 'cleared', generation, retained: 0 }));
    const collect = vi.fn<ComputeStoreControl['collect']>(async () => ({ status: 'complete', reclaimed: 0 }));
    const computeControl: ComputeStoreControl = { inspect, clear, collect };
    server = startAgentServer({
      launcher: stubLauncher(),
      token,
      workspaceRoot,
      computeControl,
    });
    await server.ready;

    const refused = await fetch(new URL('/compute/inspect', server.url()), { method: 'POST' });
    expect(refused.status).toBe(401);
    const response = await fetch(new URL('/compute/collect', server.url()), {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ budget: 25, cursor: 'next' }),
    });
    expect(response.status).toBe(200);
    expect(collect).toHaveBeenCalledExactlyOnceWith({ budget: 25, cursor: 'next' });
    const body: unknown = await response.json();
    expect(body).toMatchObject({ v: 1, operation: 'collect' });
  });

  it('refuses an upgrade on any path but the agent route', async () => {
    const origin = await start();
    const socket = new WebSocket(new URL('/runtime', origin).href.replace('http:', 'ws:'), {
      headers: { authorization: `Bearer ${token}` },
    });
    await expect(
      new Promise((_resolve, reject) => {
        socket.once('open', () => {
          reject(new Error('a foreign route was upgraded'));
        });
        socket.once('error', reject);
      }),
    ).rejects.toThrow(/404/u);
  });

  it('answers the agent channel only, with no UI configured', async () => {
    const origin = await start();
    const response = await fetch(origin);
    expect(response.status).toBe(404);
    expect(await response.text()).toContain('--ui');
  });

  describe('serve mode', () => {
    const makeUi = async (): Promise<string> => {
      const root = await mkdtemp(join(tmpdir(), 'tau-agent-ui-'));
      roots.push(root);
      await writeFile(join(root, 'index.html'), '<!doctype html><title>Tau</title>', 'utf8');
      await writeFile(join(root, 'app.js'), 'export const tau = 1;\n', 'utf8');
      return root;
    };

    it('serves the shell cross-origin isolated and hands out the session cookie', async () => {
      const origin = await start(await makeUi());
      const response = await fetch(origin);

      expect(response.status).toBe(200);
      expect(response.headers.get('cross-origin-opener-policy')).toBe('same-origin');
      expect(response.headers.get('cross-origin-embedder-policy')).toBe('require-corp');
      expect(response.headers.get('cross-origin-resource-policy')).toBe('same-origin');
      expect(response.headers.get('content-type')).toBe('text/html; charset=utf-8');
      const cookie = response.headers.get('set-cookie');
      expect(cookie).toContain(`${hostSessionCookieName}=`);
      expect(cookie).toContain('HttpOnly');
      expect(cookie).toContain('SameSite=Strict');
      // No secret is written into the page, so the UI build stays untouched.
      expect(await response.text()).not.toContain(token);
    });

    it('admits the upgrade with the cookie the shell handed out', async () => {
      const origin = await start(await makeUi());
      await expect(
        upgrade(origin, { headers: { cookie: `${hostSessionCookieName}=${token}` } }),
      ).resolves.toBeUndefined();
      await expect(upgrade(origin, { headers: { cookie: `${hostSessionCookieName}=wrong` } })).rejects.toThrow(/401/u);
    });

    it('answers the descriptor ahead of the SPA fallback', async () => {
      const origin = await start(await makeUi());

      /* A UI build has no `.well-known/tau-host` file, so the extension-less SPA
       * fallback would otherwise hand the discovery fetch an HTML shell. */
      const descriptor = await fetch(new URL('/.well-known/tau-host', origin));
      expect(descriptor.headers.get('content-type')).toBe('application/json');
      expect(await descriptor.json()).toMatchObject({ v: 1, agent: true, workspaceRoot });

      const clientRoute = await fetch(new URL('/w/space/project', origin));
      expect(clientRoute.headers.get('content-type')).toBe('text/html; charset=utf-8');
    });

    it('routes a client path to the shell but 404s a missing asset', async () => {
      const origin = await start(await makeUi());

      const clientRoute = await fetch(new URL('/w/space/project', origin));
      expect(clientRoute.status).toBe(200);
      expect(clientRoute.headers.get('content-type')).toBe('text/html; charset=utf-8');

      const asset = await fetch(new URL('/app.js', origin));
      expect(asset.status).toBe(200);
      expect(asset.headers.get('content-type')).toBe('text/javascript; charset=utf-8');
      expect(asset.headers.get('set-cookie')).toBeNull();

      const missing = await fetch(new URL('/missing.js', origin));
      expect(missing.status).toBe(404);
    });

    it('never serves a file outside the build root', async () => {
      const origin = await start(await makeUi());
      /* `..` written plainly is normalised away by URL parsing; the vector that
       * survives it is the percent-encoded separator, which only becomes a
       * separator once the handler decodes the path. Both are put on the raw
       * wire so no client-side normalisation can flatter the result. */
      const request = async (path: string): Promise<string> =>
        new Promise((resolve, reject) => {
          const socket = connect(Number(origin.port), '127.0.0.1', () => {
            socket.write(`GET ${path} HTTP/1.1\r\nHost: ${origin.host}\r\nConnection: close\r\n\r\n`);
          });
          const chunks: Array<Uint8Array<ArrayBuffer>> = [];
          socket.on('data', (chunk: Uint8Array<ArrayBuffer>) => {
            chunks.push(chunk);
          });
          socket.once('error', reject);
          socket.once('close', () => {
            resolve(Buffer.concat(chunks).toString('utf8'));
          });
        });

      // A real file two directories up is never reachable — it 404s as missing.
      expect(await request('/%2e%2e%2f%2e%2e%2fpackage.json')).toMatch(/^HTTP\/1\.1 404 /u);
      expect(await request('/../../package.json')).toMatch(/^HTTP\/1\.1 404 /u);
      // An extension-less escape attempt lands on the shell, never on the host's files.
      const shell = await request('/%2e%2e%2f%2e%2e%2f%2e%2e%2fetc%2fpasswd');
      expect(shell).toContain('<!doctype html>');
      expect(shell).not.toContain('root:');
    });

    it('refuses a method other than GET or HEAD', async () => {
      const origin = await start(await makeUi());
      const response = await fetch(origin, { method: 'POST' });
      expect(response.status).toBe(405);
      expect(response.headers.get('allow')).toBe('GET, HEAD');
    });
  });
});
