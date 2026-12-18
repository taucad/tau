/**
 * A TCP link emulator in front of a test server, for the offline PWA blueprint's slow-link row (OW3): every byte of
 * every connection crosses one shared downlink and one shared uplink, each a serialising queue at a fixed rate followed
 * by a one-way delay of half the round trip. The browser's protocols run through it unchanged, so a service worker's
 * own fetches are throttled exactly as the page's are (DevTools throttling is per target and does not reliably reach a
 * service worker). It can also go down: every connection is cut and new ones are refused, which is "offline" for every
 * realm, the worker's included.
 *
 * Ported unchanged in behaviour from the whole-catalogue spike's emulator (Brain
 * `research/artifacts/offline-first-course-review/runs/2026-12-02-spike/README.md`, "Network"; the spike branch's
 * `apps/ui/scripts/spike/link-emulator.mts` at `0e9e178f04`): the same profiles, the same 16 KiB slices kept in byte
 * order by one queue per direction, and the same back-pressure (a sender pauses above 512 KiB queued and resumes below
 * half of it). One change: a side's end goes through its direction's queue behind its last slice. The spike ended the
 * other side on a timer computed when the end arrived, which could fire before the queue's own timer wrote the last
 * slice and cut a closing response's last 16 KiB (`link-emulator.test.ts`); the spike served HTTP/2, whose responses do
 * not close their connection.
 */
import { connect, createServer } from 'node:net';
import type { Server, Socket } from 'node:net';
import { performance } from 'node:perf_hooks';

/** A link's rates and round trip. */
export type LinkProfile = Readonly<{
  name: string;
  /** Downlink in bits per second; `Infinity` for none. */
  downBps: number;
  /** Uplink in bits per second; `Infinity` for none. */
  upBps: number;
  /** Round-trip time added. Milliseconds. */
  roundTrip: number;
}>;

/** The profile names the spike measured. */
export type LinkProfileName = 'loopback' | 'fast-3g' | 'fast-4g' | 'slow-cellular' | '3g';

/** Profiles as published. Rates already include DevTools' 0.9 factor where DevTools applies one. */
export const linkProfiles: Readonly<Record<LinkProfileName, LinkProfile>> = {
  loopback: { name: 'loopback', downBps: Number.POSITIVE_INFINITY, upBps: Number.POSITIVE_INFINITY, roundTrip: 0 },
  // Chrome DevTools "Fast 3G" (renamed "Slow 4G" in DevTools in 2024; one preset under both names):
  // 1.6 Mbps x 0.9 down, 750 kbps x 0.9 up, 150 ms x 3.75 latency.
  'fast-3g': { name: 'fast-3g', downBps: 1.6e6 * 0.9, upBps: 750e3 * 0.9, roundTrip: 562.5 },
  // Chrome DevTools "Fast 4G": 9 Mbps x 0.9 down, 1.5 Mbps x 0.9 up, 60 ms x 2.75 latency.
  'fast-4g': { name: 'fast-4g', downBps: 9e6 * 0.9, upBps: 1.5e6 * 0.9, roundTrip: 165 },
  // "Slow cellular": 1.6 Mbps down, 750 kbps up, 150 ms RTT (WebPageTest "3G Fast"; Lighthouse's nominal slow 4G).
  'slow-cellular': { name: 'slow-cellular', downBps: 1.6e6, upBps: 750e3, roundTrip: 150 },
  // Chrome DevTools "3G" (formerly "Slow 3G"): 500 kbps x 0.8 both ways, 400 ms x 5 latency. Only for going past the
  // install event's time limit on purpose.
  '3g': { name: '3g', downBps: 500e3 * 0.8, upBps: 500e3 * 0.8, roundTrip: 2000 },
};

const sliceBytes = 16 * 1024;
const pauseAboveBytes = 512 * 1024;

/** One direction of the link: a serialising queue at the profile's rate, then half the round trip. */
class Direction {
  public nextFree = 0;
  public queued = 0;
  public carried = 0;
  public readonly paused = new Set<Socket>();
  /**
   * Slices in send order; each is written at its time, never before an earlier one (TLS needs the byte order kept). An
   * entry without a slice is the sender's end, delivered after its last slice.
   */
  private readonly fifo: Array<{ slice?: Uint8Array<ArrayBuffer>; to: Socket; at: number }> = [];
  private timer: NodeJS.Timeout | undefined;
  /** The direction's rate, bits per second, read at each slice. */
  private readonly readRate: () => number;
  /** Half the round trip, read at each slice. Milliseconds. */
  private readonly readOneWayDelay: () => number;

  /**
   * @param rate - The direction's rate, bits per second.
   * @param oneWayDelay - Half the round trip. Milliseconds.
   */
  public constructor(rate: () => number, oneWayDelay: () => number) {
    this.readRate = rate;
    this.readOneWayDelay = oneWayDelay;
  }

  /** Carry `chunk` from `from` to `to`, in order, at the link's rate and delay. */
  public send(chunk: Uint8Array<ArrayBuffer>, from: Socket, to: Socket): void {
    for (let offset = 0; offset < chunk.length; offset += sliceBytes) {
      const slice = chunk.subarray(offset, offset + sliceBytes);
      const now = performance.now();
      const rate = this.readRate();
      const start = Math.max(now, this.nextFree);
      this.nextFree = start + (Number.isFinite(rate) ? (slice.length * 8 * 1000) / rate : 0);
      this.queued += slice.length;
      this.fifo.push({ slice, to, at: this.nextFree + this.readOneWayDelay() });
    }
    if (this.queued > pauseAboveBytes) {
      from.pause();
      this.paused.add(from);
    }
    this.pump();
  }

  /** End `to` once every slice queued before now has reached it, half a round trip after the link carried the last. */
  public end(to: Socket): void {
    this.fifo.push({ to, at: Math.max(performance.now(), this.nextFree) + this.readOneWayDelay() });
    this.pump();
  }

  private pump(): void {
    if (this.timer !== undefined) {
      return;
    }
    const now = performance.now();
    while (this.fifo.length > 0 && (this.fifo[0]?.at ?? 0) <= now + 0.5) {
      const head = this.fifo.shift();
      if (head === undefined) {
        break;
      }
      if (head.slice === undefined) {
        head.to.end();
        continue;
      }
      this.queued -= head.slice.length;
      this.carried += head.slice.length;
      if (!head.to.destroyed) {
        head.to.write(head.slice);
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
      this.timer = setTimeout(
        () => {
          this.timer = undefined;
          this.pump();
        },
        Math.max(0, head.at - now),
      );
    }
  }
}

/** A running emulator. */
export type LinkEmulator = {
  /** The emulator's port on 127.0.0.1: the browser connects here instead of to the server. */
  readonly port: number;
  setProfile(profile: LinkProfile): void;
  /** Cut every connection and refuse new ones (`true`), or carry them again (`false`). */
  setDown(down: boolean): void;
  /** Bytes delivered each way, and connections accepted, since the last reset. */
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
    () => profile.roundTrip / 2,
  );
  const uplink = new Direction(
    () => profile.upBps,
    () => profile.roundTrip / 2,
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
    client.on('data', (chunk: Uint8Array<ArrayBuffer>) => {
      uplink.send(chunk, client, upstream);
    });
    upstream.on('data', (chunk: Uint8Array<ArrayBuffer>) => {
      downlink.send(chunk, upstream, client);
    });
    client.on('end', () => {
      uplink.end(upstream);
    });
    upstream.on('end', () => {
      downlink.end(client);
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
