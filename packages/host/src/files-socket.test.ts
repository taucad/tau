/**
 * The socket adapter as a `NodeFsPort`: what `serveNodeFsProvider` and `NodeFsChannel` rely on from any port,
 * proved over a real loopback WebSocket with the adapter on both ends.
 */

import type { AddressInfo } from 'node:net';

import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebSocket, WebSocketServer } from 'ws';

import type { NodeFsPort } from '@taucad/filesystem/backend/node';

import { nodeFsPortOfSocket } from '#files-socket.js';

const servers: WebSocketServer[] = [];
const sockets: WebSocket[] = [];

afterEach(async () => {
  for (const socket of sockets.splice(0)) {
    socket.terminate();
  }
  await Promise.all(
    servers.splice(0).map(
      async (server) =>
        new Promise<void>((resolve) => {
          server.close(() => {
            resolve();
          });
        }),
    ),
  );
});

/** Two ends of one loopback socket, each wrapped as a port. The client is wrapped before it connects. */
const connect = async (): Promise<{
  readonly client: NodeFsPort;
  readonly host: NodeFsPort;
  readonly clientSocket: WebSocket;
  readonly hostSocket: WebSocket;
}> => {
  const server = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  servers.push(server);
  await new Promise<void>((resolve) => {
    server.once('listening', resolve);
  });
  const accepted = new Promise<WebSocket>((resolve) => {
    server.once('connection', resolve);
  });
  const clientSocket = new WebSocket(`ws://127.0.0.1:${String((server.address() as AddressInfo).port)}`);
  const client = nodeFsPortOfSocket(clientSocket);
  const hostSocket = await accepted;
  sockets.push(clientSocket, hostSocket);
  return { client, host: nodeFsPortOfSocket(hostSocket), clientSocket, hostSocket };
};

const collect = (port: NodeFsPort): unknown[] => {
  const frames: unknown[] = [];
  port.addEventListener('message', (event) => frames.push(event.data));
  return frames;
};

describe('nodeFsPortOfSocket', () => {
  it('should deliver a frame posted before the socket opened, in order, as { data }', async () => {
    const { client, host } = await connect();
    client.postMessage({ v: 13, id: 1, op: 'describe' });
    client.postMessage({ v: 13, id: 2, op: 'unwatch' });

    const frames = collect(host);

    await vi.waitFor(() => {
      expect(frames).toEqual([
        { v: 13, id: 1, op: 'describe' },
        { v: 13, id: 2, op: 'unwatch' },
      ]);
    });
  });

  it('should hold frames that arrive before the first message listener', async () => {
    const { client, host, hostSocket } = await connect();
    const received = new Promise<void>((resolve) => {
      hostSocket.once('message', () => {
        resolve();
      });
    });
    client.postMessage({ v: 13, id: 1, op: 'describe' });
    await received;

    const frames = collect(host);

    expect(frames).toEqual([{ v: 13, id: 1, op: 'describe' }]);
  });

  it('should carry bytes as owned Uint8Arrays, null as null, and undefined as an absent key', async () => {
    const { client, host } = await connect();
    const frames = collect(host);
    const data = new Uint8Array(100_000).map((_, index) => index % 256);

    client.postMessage({
      v: 13,
      id: 3,
      root: '/root',
      op: 'writeFileChecked',
      path: 'a.bin',
      data,
      preconditions: [{ path: 'a.bin', expected: null }],
      recursive: undefined,
    });

    await vi.waitFor(() => {
      expect(frames).toHaveLength(1);
    });
    const frame = frames[0] as { data: Uint8Array<ArrayBuffer>; preconditions: Array<{ expected: unknown }> };
    expect(frame.data).toBeInstanceOf(Uint8Array);
    expect(frame.data).toEqual(data);
    expect(frame.data.byteOffset).toBe(0);
    expect(frame.data.buffer.byteLength).toBe(data.byteLength);
    expect(frame.preconditions[0]!.expected).toBeNull();
    expect('recursive' in frame).toBe(false);
  });

  it('should answer both ways on one socket', async () => {
    const { client, host } = await connect();
    const replies = collect(client);
    host.addEventListener('message', (event) => {
      host.postMessage({ v: 13, id: (event.data as { id: number }).id, type: 'result', value: undefined });
    });

    client.postMessage({ v: 13, id: 9, op: 'unwatch' });

    await vi.waitFor(() => {
      expect(replies).toEqual([{ v: 13, id: 9, type: 'result' }]);
    });
  });

  it('should report close once when the peer goes away, and stop delivering to a removed listener', async () => {
    const { client, host, hostSocket } = await connect();
    const closes = vi.fn();
    const removed = vi.fn();
    client.addEventListener('close', closes);
    client.addEventListener('message', removed);
    client.removeEventListener?.('message', removed);
    const kept = collect(client);

    host.postMessage({ v: 13, id: 1, type: 'result' });
    await vi.waitFor(() => {
      expect(kept).toHaveLength(1);
    });
    hostSocket.terminate();

    await vi.waitFor(() => {
      expect(closes).toHaveBeenCalledTimes(1);
    });
    expect(removed).not.toHaveBeenCalled();
    /* A post after the wire is gone is dropped, never thrown: a reply can race the teardown. */
    expect(() => {
      client.postMessage({ v: 13, id: 2, op: 'describe' });
    }).not.toThrow();
  });

  it('should close the socket with 1003 on a text frame and report it as close', async () => {
    const { host, clientSocket } = await connect();
    const closes = vi.fn();
    host.addEventListener('close', closes);
    collect(host);
    await new Promise<void>((resolve) => {
      clientSocket.once('open', resolve);
    });
    const closed = new Promise<number>((resolve) => {
      clientSocket.once('close', (code) => {
        resolve(code);
      });
    });

    clientSocket.send('{"v":13}');

    await expect(closed).resolves.toBe(1003);
    expect(closes).toHaveBeenCalledTimes(1);
  });

  it('should close the socket when the port is closed, without reporting its own close', async () => {
    const { client, host, clientSocket } = await connect();
    const ownClose = vi.fn();
    const peerClose = vi.fn();
    client.addEventListener('close', ownClose);
    host.addEventListener('close', peerClose);
    await vi.waitFor(() => {
      expect(clientSocket.readyState).toBe(WebSocket.OPEN);
    });

    client.close?.();

    await vi.waitFor(() => {
      expect(peerClose).toHaveBeenCalledTimes(1);
    });
    expect(ownClose).not.toHaveBeenCalled();
  });
});
