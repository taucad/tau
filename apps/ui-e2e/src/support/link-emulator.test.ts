// @vitest-environment node
import { createHash, randomBytes } from 'node:crypto';
import { connect, createServer } from 'node:net';
import type { Server } from 'node:net';
import { performance } from 'node:perf_hooks';
import { afterEach, describe, expect, it } from 'vitest';
// oxlint-disable-next-line no-restricted-imports -- The Node-only unit target intentionally runs without browser aliases.
import { linkProfiles, startLinkEmulator } from './link-emulator.ts';
// oxlint-disable-next-line no-restricted-imports -- The Node-only unit target intentionally runs without browser aliases.
import type { LinkEmulator } from './link-emulator.ts';

/**
 * The slow-link row's emulator (OW3): what the row's numbers rest on is that every byte crosses the shared link no
 * faster than its rate plus half the round trip, in order, and that a link that is down refuses every connection. The
 * bounds here are lower bounds only, so a loaded machine can make them slower, never wrong.
 */

/** A server that sends `payload` to each connection and closes it. */
const startSender = async (payload: Uint8Array<ArrayBuffer>): Promise<Server> => {
  const server = createServer((socket) => {
    socket.end(payload);
  });
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  return server;
};

const portOf = (server: Server): number => {
  const address = server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('no port');
  }
  return address.port;
};

/** Connect through the emulator and read until the sender closes. */
const receive = async (port: number): Promise<{ bytes: Uint8Array<ArrayBuffer>; elapsed: number }> =>
  new Promise((resolve, reject) => {
    const started = performance.now();
    const chunks: Array<Uint8Array<ArrayBuffer>> = [];
    const socket = connect(port, '127.0.0.1');
    socket.on('data', (chunk: Uint8Array<ArrayBuffer>) => chunks.push(chunk));
    socket.on('end', () => {
      resolve({ bytes: Buffer.concat(chunks), elapsed: performance.now() - started });
    });
    socket.on('error', reject);
  });

const digest = (bytes: Uint8Array<ArrayBuffer>): string => createHash('sha256').update(bytes).digest('hex');

describe('the slow-link row’s TCP link emulator', () => {
  const opened: Array<{ close: () => Promise<void> | void }> = [];

  afterEach(async () => {
    for (const resource of opened.splice(0)) {
      // oxlint-disable-next-line no-await-in-loop -- each resource in turn.
      await resource.close();
    }
  });

  const open = async (payload: Uint8Array<ArrayBuffer>): Promise<LinkEmulator> => {
    const sender = await startSender(payload);
    opened.push({
      close: async () =>
        new Promise<void>((resolve) => {
          sender.close(() => {
            resolve();
          });
        }),
    });
    const link = await startLinkEmulator(portOf(sender), linkProfiles.loopback);
    opened.push(link);
    return link;
  };

  it('should carry the bytes in order and no faster than the downlink rate plus half the round trip', async () => {
    const payload = new Uint8Array(randomBytes(96 * 1024));
    const link = await open(payload);
    const profile = { name: 'test', downBps: 2e6, upBps: 2e6, roundTrip: 200 };
    link.setProfile(profile);

    const { bytes, elapsed } = await receive(link.port);

    expect(bytes.length).toBe(payload.length);
    expect(digest(bytes)).toBe(digest(payload));
    const floor = (payload.length * 8 * 1000) / profile.downBps + profile.roundTrip / 2;
    expect(elapsed).toBeGreaterThanOrEqual(floor - 5);
    expect(link.counters()).toStrictEqual({ down: payload.length, up: 0, connections: 1 });
  });

  it('should share one downlink between connections, so two transfers together take twice as long as one', async () => {
    const payload = new Uint8Array(randomBytes(64 * 1024));
    const link = await open(payload);
    const profile = { name: 'test', downBps: 2e6, upBps: 2e6, roundTrip: 0 };
    link.setProfile(profile);

    const started = performance.now();
    const both = await Promise.all([receive(link.port), receive(link.port)]);
    const elapsed = performance.now() - started;

    expect(both.map(({ bytes }) => digest(bytes))).toStrictEqual([digest(payload), digest(payload)]);
    expect(elapsed).toBeGreaterThanOrEqual((2 * payload.length * 8 * 1000) / profile.downBps - 5);
  });

  it('should refuse connections while down and carry them again once up', async () => {
    const payload = new Uint8Array(randomBytes(1024));
    const link = await open(payload);

    link.setDown(true);
    const refused = await receive(link.port).then(
      ({ bytes }) => bytes.length,
      () => -1,
    );
    expect(refused).toBeLessThanOrEqual(0);

    link.setDown(false);
    const { bytes } = await receive(link.port);
    expect(digest(bytes)).toBe(digest(payload));
  });

  it('should publish the spike’s profiles', () => {
    expect(linkProfiles['slow-cellular']).toStrictEqual({
      name: 'slow-cellular',
      downBps: 1.6e6,
      upBps: 750e3,
      roundTrip: 150,
    });
    expect(linkProfiles['fast-3g']).toStrictEqual({
      name: 'fast-3g',
      downBps: 1.6e6 * 0.9,
      upBps: 750e3 * 0.9,
      roundTrip: 562.5,
    });
  });
});
