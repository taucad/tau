/**
 * A served root confined to one child (`confineRoot`), over the wire protocol: the shape a host uses to serve
 * one folder to a client whose storage model names a project as a directory under a root.
 *
 * Real ports, real `NodeFsAuthorityHost`, real files. The authority's own directory sits inside the admitted
 * parent on purpose: a served folder directly under the home directory puts the host's configuration directory
 * there, and the claim must still be made on the folder, not on the parent.
 */

import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { NodeFsChannel, NodeFsProviderClient } from '#backend/node/client.js';
import { NodeFsAuthorityHost, serveNodeFsProvider } from '#backend/node/host.js';
import type { NodeFsServer } from '#backend/node/host.js';
import type { NodeFsWatchEvent } from '#backend/node/protocol.js';
import { tauPathPolicy } from '#path-registry.js';

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) {
    // oxlint-disable-next-line no-await-in-loop -- Close the servers before deleting the fixture they own.
    await cleanup();
  }
});

type Served = {
  readonly parent: string;
  readonly folder: string;
  /** The confined server a page is handed. */
  readonly pageServer: NodeFsServer;
  /** The page's client: it names the parent as its root. */
  readonly page: NodeFsProviderClient;
  readonly pageChannel: NodeFsChannel;
  /** The agent's client on a second server of the same authority, rooted at the folder itself. */
  readonly agent: NodeFsProviderClient;
};

const text = (value: string): Uint8Array<ArrayBuffer> => new TextEncoder().encode(value);

const serve = (): Served => {
  const parent = realpathSync.native(mkdtempSync(join(tmpdir(), 'tau-node-host-confined-')));
  const folder = join(parent, 'served');
  const authorityRoot = join(parent, 'authority');
  mkdirSync(join(folder, 'src'), { recursive: true });
  mkdirSync(authorityRoot);
  mkdirSync(join(parent, 'sibling'));
  mkdirSync(join(parent, '.tau'));
  writeFileSync(join(folder, 'tau.json'), '{}');
  writeFileSync(join(folder, 'src', 'main.ts'), 'export const part = 1;');
  writeFileSync(join(parent, 'sibling', 'secret.txt'), 'sibling secret');
  writeFileSync(join(parent, '.tau', 'workspace.json'), '{"parent":true}');
  const authority = new NodeFsAuthorityHost({
    authorityDirectory: () => authorityRoot,
    authorityIdentity: () => folder,
  });
  const pagePorts = new MessageChannel();
  const agentPorts = new MessageChannel();
  const agentServer = serveNodeFsProvider(agentPorts.port2, {
    authority,
    policy: tauPathPolicy,
    allowRoot: (root) => root === folder,
  });
  const pageServer = serveNodeFsProvider(pagePorts.port2, {
    authority,
    policy: tauPathPolicy,
    allowRoot: (root) => root === parent,
    confineRoot: (root) => (root === parent ? 'served' : undefined),
  });
  const pageChannel = new NodeFsChannel(pagePorts.port1);
  const agentChannel = new NodeFsChannel(agentPorts.port1);
  cleanups.push(async () => {
    pageChannel.close();
    agentChannel.close();
    await pageServer.close();
    await agentServer.close();
    pagePorts.port2.close();
    agentPorts.port2.close();
    rmSync(parent, { recursive: true, force: true });
  });
  return {
    parent,
    folder,
    pageServer,
    page: new NodeFsProviderClient(pageChannel, parent),
    pageChannel,
    agent: new NodeFsProviderClient(agentChannel, folder),
  };
};

describe('serveNodeFsProvider with a confined root', () => {
  it('should stat, list, read and write inside the folder under an authority that lives in the parent', async () => {
    const { page, folder } = serve();

    await expect(page.readdir('')).resolves.toEqual(['served']);
    await expect(page.stat('served')).resolves.toMatchObject({ type: 'dir' });
    await expect(page.readFile('served/src/main.ts', 'utf8')).resolves.toBe('export const part = 1;');
    await page.writeFile('served/src/added.ts', 'export const added = 2;');
    await page.mkdir('served/made');
    await page.rename('served/src/added.ts', 'served/made/added.ts');
    const receipts = await page.applyBatch([{ op: 'write', path: 'served/batch.txt', data: text('batch') }]);

    expect(receipts.map(({ outcome }) => outcome)).toEqual(['applied']);
    expect(readFileSync(join(folder, 'made', 'added.ts'), 'utf8')).toBe('export const added = 2;');
    expect(readFileSync(join(folder, 'batch.txt'), 'utf8')).toBe('batch');
  });

  it('should apply a checked write inside the folder and report a stale one as a conflict', async () => {
    const { page, folder } = serve();

    await expect(
      page.writeFileChecked({
        path: 'served/tau.json',
        data: text('{"name":"served"}'),
        preconditions: [{ path: 'served/tau.json', expected: text('{}') }],
      }),
    ).resolves.toMatchObject({ status: 'applied' });
    await expect(
      page.writeFileChecked({
        path: 'served/tau.json',
        data: text('{"name":"stale"}'),
        preconditions: [{ path: 'served/tau.json', expected: text('{}') }],
      }),
    ).resolves.toMatchObject({ status: 'conflict' });
    expect(readFileSync(join(folder, 'tau.json'), 'utf8')).toBe('{"name":"served"}');
  });

  it('should refuse another root, a sibling, the parent marker and a climbing path', async () => {
    const { page, pageChannel, parent, folder } = serve();

    await expect(new NodeFsProviderClient(pageChannel, folder).readdir('')).rejects.toMatchObject({ code: 'EACCES' });
    await expect(new NodeFsProviderClient(pageChannel, join(parent, 'sibling')).readdir('')).rejects.toMatchObject({
      code: 'EACCES',
    });
    await expect(new NodeFsProviderClient(pageChannel, '/').readdir('')).rejects.toMatchObject({ code: 'EACCES' });
    await expect(page.readFile('sibling/secret.txt')).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(page.readFile('.tau/workspace.json')).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(page.readdir('authority')).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(page.readFile('served/../sibling/secret.txt')).rejects.toThrow();
    await expect(page.writeFile('sibling/secret.txt', 'changed')).rejects.toMatchObject({ code: 'EACCES' });
    await expect(page.writeFile('.tau/workspace.json', '{}')).rejects.toMatchObject({ code: 'EACCES' });
    await expect(page.mkdir('.tau/chats')).rejects.toMatchObject({ code: 'EACCES' });
    await expect(page.unlink('sibling/secret.txt')).rejects.toMatchObject({ code: 'EACCES' });
    await expect(page.rename('served/tau.json', 'tau.json')).rejects.toMatchObject({ code: 'EACCES' });
    await expect(
      page.writeFileChecked({
        path: 'sibling/secret.txt',
        data: text('changed'),
        preconditions: [{ path: 'sibling/secret.txt', expected: text('sibling secret') }],
      }),
    ).rejects.toMatchObject({ code: 'EACCES', applicationState: 'known-not-applied' });
    await expect(
      page.deleteFileChecked({
        path: 'sibling/secret.txt',
        preconditions: [{ path: 'sibling/secret.txt', expected: text('sibling secret') }],
      }),
    ).rejects.toMatchObject({ code: 'EACCES' });
    const receipts = await page
      .applyBatch([{ op: 'write', path: 'sibling/batch.txt', data: text('batch') }])
      .catch((error: unknown) => error);
    expect(existsSync(join(parent, 'sibling', 'batch.txt'))).toBe(false);
    expect(receipts).toSatisfy(
      (value) =>
        value instanceof Error || (value as Array<{ outcome: string }>).every((row) => row.outcome !== 'applied'),
    );

    expect(readFileSync(join(parent, 'sibling', 'secret.txt'), 'utf8')).toBe('sibling secret');
    expect(readFileSync(join(parent, '.tau', 'workspace.json'), 'utf8')).toBe('{"parent":true}');
    expect(existsSync(join(parent, 'tau.json'))).toBe(false);
  });

  it('should refuse a link out of the folder for reads and writes', async () => {
    const { page, parent, folder } = serve();
    symlinkSync(join(parent, 'sibling'), join(folder, 'escape'));

    await expect(page.readFile('served/escape/secret.txt')).rejects.toThrow();
    await expect(page.writeFile('served/escape/planted.txt', 'planted')).rejects.toThrow();
    await expect(page.readdir('served')).resolves.not.toContain('escape');
    expect(existsSync(join(parent, 'sibling', 'planted.txt'))).toBe(false);
  });

  it('should show a write by the agent on the page watch, and nothing of the parent', async () => {
    const { page, agent, parent } = serve();
    const events: NodeFsWatchEvent[] = [];
    const stop = await page.watch({ paths: [''], recursive: true }, (event) => events.push(event));

    writeFileSync(join(parent, 'sibling', 'changed.txt'), 'sibling change');
    await agent.writeFile('src/agent.ts', 'export const agent = 3;');

    await vi.waitFor(
      () => {
        expect(events).toContainEqual({ type: 'change', path: 'served/src/agent.ts', kind: 'file' });
      },
      { timeout: 10_000 },
    );
    expect(
      events.filter((event) => event.type !== 'reset' && event.path !== 'served' && !event.path.startsWith('served/')),
    ).toEqual([]);
    await expect(page.readFile('served/src/agent.ts', 'utf8')).resolves.toBe('export const agent = 3;');
    stop();
  });

  it('should take no in-process claim on a confined root', async () => {
    const { pageServer, parent } = serve();

    await expect(pageServer.run({ root: parent }, async () => undefined)).rejects.toMatchObject({
      code: 'AUTHORITY_CLAIM_UNSUPPORTED',
    });
  });
});
