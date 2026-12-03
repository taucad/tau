/**
 * SPIKE (offline-first course review R3). Not for merge.
 *
 * A TCP link emulator in front of a server: every byte of every connection crosses one shared downlink and one shared
 * uplink, each a serialising queue at a fixed rate followed by a one-way delay of half the round trip. The browser's
 * TLS and HTTP/2 run through it unchanged, so the service worker's own fetches are throttled exactly as the page's are
 * (DevTools throttling is per target and does not reliably reach a service worker). It can also go down: every
 * connection is cut and new ones are refused, which is "offline" for every realm, the worker's included.
 */
import { createServer, connect } from 'node:net';
import type { Server, Socket } from 'node:net';

export type LinkProfile = Readonly<{
  name: string;
  /** Downlink in bits per second; `Infinity` for none. */
  downBps: number;
  /** Uplink in bits per second; `Infinity` for none. */
  upBps: number;
  /** Round-trip time added, milliseconds. */
  rttMs: number;
}>;

/** Profiles as published. Rates already include DevTools' 0.9 factor where DevTools applies one. */
export const profiles: Readonly<Record<string, LinkProfile>> = {
  loopback: { name: 'loopback', downBps: Infinity, upBps: Infinity, rttMs: 0 },
  // Chrome DevTools "Fast 3G" (renamed "Slow 4G" in DevTools in 2024; one preset under both names):
  // 1.6 Mbps x 0.9 down, 750 kbps x 0.9 up, 150 ms x 3.75 latency.
  'fast-3g': { name: 'fast-3g', downBps: 1.6e6 * 0.9, upBps: 750e3 * 0.9, rttMs: 562.5 },
  // Chrome DevTools "Fast 4G": 9 Mbps x 0.9 down, 1.5 Mbps x 0.9 up, 60 ms x 2.75 latency.
  'fast-4g': { name: 'fast-4g', downBps: 9e6 * 0.9, upBps: 1.5e6 * 0.9, rttMs: 165 },
  // "Slow cellular": 1.6 Mbps down, 750 kbps up, 150 ms RTT (WebPageTest "3G Fast"; Lighthouse's nominal slow 4G).
  'slow-cellular': { name: 'slow-cellular', downBps: 1.6e6, upBps: 750e3, rttMs: 150 },
  // Chrome DevTools "3G" (formerly "Slow 3G"): 500 kbps x 0.8 both ways, 400 ms x 5 latency. Used only to go past the
  // install event's time limit on purpose.
  '3g': { name: '3g', downBps: 500e3 * 0.8, upBps: 500e3 * 0.8, rttMs: 2000 },
};

const sliceBytes = 16 * 1024;
const pauseAboveBytes = 512 * 1024;

class Direction {
  nextFree = 0;
  queued = 0;
  carried = 0;
  readonly paused = new Set<Socket>();
  private readonly rate: () => number;
  private readonly delay: () => number;
  /** Slices in send order; each is written at its time, never before an earlier one (TLS needs the byte order kept). */
  private readonly fifo: Array<{ slice: Buffer; to: Socket; at: number }> = [];
  private timer: NodeJS.Timeout | undefined;
  constructor(rate: () => number, delay: () => number) {
    this.rate = rate;
    this.delay = delay;
  }

  /** Carry `chunk` from `from` to `to`, in order, at the link's rate and delay. */
  send(chunk: Buffer, from: Socket, to: Socket): void {
    for (let offset = 0; offset < chunk.length; offset += sliceBytes) {
      const slice = chunk.subarray(offset, offset + sliceBytes);
      const now = performance.now();
      const rate = this.rate();
      const start = Math.max(now, this.nextFree);
      this.nextFree = start + (Number.isFinite(rate) ? (slice.length * 8 * 1000) / rate : 0);
      this.queued += slice.length;
      this.fifo.push({ slice, to, at: this.nextFree + this.delay() });
    }
    if (this.queued > pauseAboveBytes) {
      from.pause();
      this.paused.add(from);
    }
    this.pump();
  }

  private pump(): void {
    if (this.timer !== undefined) {
      return;
    }
    const now = performance.now();
    while (this.fifo.length > 0 && (this.fifo[0]?.at ?? 0) <= now + 0.5) {
      const { slice, to } = this.fifo.shift() as { slice: Buffer; to: Socket; at: number };
      this.queued -= slice.length;
      this.carried += slice.length;
      if (!to.destroyed) {
        to.write(slice);
      }
    }
    if (this.queued < pauseAboveBytes / 2) {
      for (const socket of this.paused) {
        this.paused.delete(socket);
        if (!socket.destroyed) {
          socket.resume();
        }
      }
    }
    const head = this.fifo[0];
    if (head !== undefined) {
      this.timer = setTimeout(() => {
        this.timer = undefined;
        this.pump();
      }, Math.max(0, head.at - now));
    }
  }
}

export type LinkEmulator = {
  readonly port: number;
  setProfile(profile: LinkProfile): void;
  /** Cut every connection and refuse new ones (`true`), or carry them again (`false`). */
  setDown(down: boolean): void;
  /** Bytes delivered each way since the last reset. */
  counters(): { down: number; up: number; connections: number };
  resetCounters(): void;
  close(): Promise<void>;
};

/**
 * Start a link emulator on a free loopback port, forwarding to `upstreamPort`.
 *
 * @param upstreamPort - The server's port on 127.0.0.1.
 * @param initial - The profile to start with.
 * @returns The emulator.
 */
export const startLinkEmulator = async (upstreamPort: number, initial: LinkProfile): Promise<LinkEmulator> => {
  let profile = initial;
  let down = false;
  let connections = 0;
  const sockets = new Set<Socket>();
  const downlink = new Direction(
    () => profile.downBps,
    () => profile.rttMs / 2,
  );
  const uplink = new Direction(
    () => profile.upBps,
    () => profile.rttMs / 2,
  );
  const server: Server = createServer((client) => {
    if (down) {
      client.destroy();
      return;
    }
    connections += 1;
    const upstream = connect(upstreamPort, '127.0.0.1');
    for (const socket of [client, upstream]) {
      sockets.add(socket);
      socket.on('close', () => sockets.delete(socket));
      socket.on('error', () => {
        client.destroy();
        upstream.destroy();
      });
    }
    client.on('data', (chunk: Buffer) => {
      uplink.send(chunk, client, upstream);
    });
    upstream.on('data', (chunk: Buffer) => {
      downlink.send(chunk, upstream, client);
    });
    client.on('end', () => {
      setTimeout(() => upstream.end(), profile.rttMs / 2);
    });
    upstream.on('end', () => {
      setTimeout(() => client.end(), Math.max(0, downlink.nextFree - performance.now()) + profile.rttMs / 2);
    });
  });
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('The link emulator has no port');
  }
  return {
    port: address.port,
    setProfile(next) {
      profile = next;
    },
    setDown(next) {
      down = next;
      if (down) {
        for (const socket of sockets) {
          socket.destroy();
        }
      }
    },
    counters: () => ({ down: downlink.carried, up: uplink.carried, connections }),
    resetCounters() {
      downlink.carried = 0;
      uplink.carried = 0;
      connections = 0;
    },
    async close() {
      for (const socket of sockets) {
        socket.destroy();
      }
      await new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
      });
    },
  };
};
