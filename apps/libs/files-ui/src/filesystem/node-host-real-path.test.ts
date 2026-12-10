// @vitest-environment node
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { serveNodeFsProvider } from '@taucad/filesystem/backend/node';
import { tauPathPolicy } from '@taucad/filesystem/path-registry';
import { resolveHostRealPaths } from '#filesystem/node-host-real-path.js';

/*
 * Project identity OQ10, review M2 (b): desktop admission compares folders by the host's real path, so a folder picked
 * through a link, or `/tmp` against `/private/tmp`, is the same workspace again and an overlap through a link is seen.
 */
describe('resolveHostRealPaths', () => {
  /** A node host over a sandbox, as the services utility serves one to the page on a fresh port. */
  const host = (): Readonly<{ sandbox: string; connect: () => Promise<MessagePort>; connections: () => number }> => {
    const sandbox = realpathSync(mkdtempSync(join(tmpdir(), 'tau-host-real-path-')));
    let connections = 0;
    const closers: Array<() => Promise<void>> = [];
    onTestFinished(async () => {
      await Promise.all(closers.map(async (close) => close()));
      rmSync(sandbox, { recursive: true, force: true });
    });
    return {
      sandbox,
      connections: () => connections,
      connect: async () => {
        connections += 1;
        const { port1, port2 } = new MessageChannel();
        const server = serveNodeFsProvider(port2, {
          policy: tauPathPolicy,
          allowRoot: (candidate) => candidate.startsWith(sandbox),
        });
        closers.push(async () => {
          await server.close();
          port2.close();
        });
        return port1;
      },
    };
  };

  it('should answer each folder’s real path over one connection, links followed', async () => {
    const { sandbox, connect, connections } = host();
    const real = join(sandbox, 'Workshop');
    mkdirSync(join(real, 'Parts'), { recursive: true });
    symlinkSync(real, join(sandbox, 'Workshop link'), 'dir');

    const answered = await resolveHostRealPaths(connect, [
      join(sandbox, 'Workshop link'),
      join(sandbox, 'Workshop link', 'Parts'),
      real,
    ]);

    expect(answered).toEqual(
      new Map([
        [join(sandbox, 'Workshop link'), real],
        [join(sandbox, 'Workshop link', 'Parts'), join(real, 'Parts')],
        [real, real],
      ]),
    );
    expect(connections()).toBe(1);
  });

  it('should leave out a folder the host cannot answer for, and answer the rest', async () => {
    const { sandbox, connect } = host();
    mkdirSync(join(sandbox, 'Workshop'));

    const answered = await resolveHostRealPaths(connect, [
      join(sandbox, 'Workshop'),
      join(sandbox, 'Gone'),
      '/outside/the/sandbox',
    ]);

    expect(answered).toEqual(new Map([[join(sandbox, 'Workshop'), join(sandbox, 'Workshop')]]));
  });

  it('should answer nothing, by its deadline, from a host that never answers or cannot be reached', async () => {
    const silent = async (): Promise<MessagePort> => new MessageChannel().port1;
    const unreachable = async (): Promise<MessagePort> => {
      throw new Error('The services utility is not running.');
    };

    await expect(resolveHostRealPaths(silent, ['/Users/tester/Workshop'], 20)).resolves.toEqual(new Map());
    await expect(resolveHostRealPaths(unreachable, ['/Users/tester/Workshop'], 20)).resolves.toEqual(new Map());
    await expect(resolveHostRealPaths(silent, [], 20)).resolves.toEqual(new Map());
  });

  /* Review round 2, m-a: a port that arrives after the deadline is closed at once, never left open waiting. */
  it('should close a connection that opens only after the deadline passed', async () => {
    const { port1, port2 } = new MessageChannel();
    onTestFinished(() => {
      port2.close();
    });
    const closed = vi.spyOn(port1, 'close');
    let opened: (() => void) | undefined;
    const late = async (): Promise<MessagePort> =>
      new Promise((resolve) => {
        opened = () => {
          resolve(port1);
        };
      });

    await expect(resolveHostRealPaths(late, ['/Users/tester/Workshop'], 5)).resolves.toEqual(new Map());
    expect(closed).not.toHaveBeenCalled();
    opened?.();

    await vi.waitFor(() => {
      expect(closed).toHaveBeenCalled();
    });
  });
});
