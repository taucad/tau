// @vitest-environment node
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { wrapWebSocket } from '@taucad/rpc';
import { msgpackAbsentUndefinedCodec } from '@taucad/rpc/codec/msgpack';
import { NodeFsChannel, NodeFsProviderClient } from '@taucad/filesystem/backend';
import { serveNodeFsProvider } from '@taucad/filesystem/backend/node';
import type { NodeFsPort, NodeFsWatchEvent } from '@taucad/filesystem/backend/node';
import { tauPathPolicy } from '@taucad/filesystem/path-registry';
import { connectNodeHostSocket, nodeHostSocketUrl, pumpSocketToMessagePort } from '#filesystem/node-host-socket.js';
import type { NodeHostSocket } from '#filesystem/node-host-socket.js';
import { nodeHostGoneMessage } from '#filesystem/node-host-port.js';

type Listener = (event: { readonly data: unknown }) => void;

/** A WebSocket double: what it was sent, and levers for what a browser socket does by itself. */
type FakeSocket = NodeHostSocket & {
  readyState: number;
  bufferedAmount: number;
  readonly sent: Array<Uint8Array<ArrayBuffer>>;
  readonly closes: Array<{ readonly code: number | undefined; readonly reason: string | undefined }>;
  peer?: FakeSocket;
  open(): void;
  receive(data: unknown): void;
  drop(type?: 'close' | 'error'): void;
};

const fakeSocket = (readyState = 0): FakeSocket => {
  const listeners = new Map<string, Set<Listener>>();
  const emit = (type: string, data?: unknown): void => {
    for (const listener of listeners.get(type) ?? []) {
      listener({ data });
    }
  };
  const socket: FakeSocket = {
    readyState,
    bufferedAmount: 0,
    binaryType: 'blob',
    sent: [],
    closes: [],
    send: (data) => {
      socket.sent.push(data);
      // Deliver as a browser does: its own buffer, on a later turn.
      const copy = new Uint8Array(data).buffer;
      queueMicrotask(() => socket.peer?.receive(copy));
    },
    close: (code, reason) => {
      if (socket.readyState === 3) {
        return;
      }
      socket.closes.push({ code, reason });
      socket.readyState = 3;
      emit('close');
      socket.peer?.drop();
    },
    addEventListener: (type: string, listener: Listener | (() => void)) => {
      listeners.set(type, (listeners.get(type) ?? new Set()).add(listener as Listener));
    },
    removeEventListener: (type: string, listener: () => void) => {
      listeners.get(type)?.delete(listener as Listener);
    },
    open: () => {
      socket.readyState = 1;
      emit('open');
    },
    receive: (data) => {
      if (socket.readyState === 1) {
        emit('message', data);
      }
    },
    drop: (type = 'close') => {
      if (socket.readyState === 3) {
        return;
      }
      socket.readyState = 3;
      emit(type);
    },
  };
  return socket;
};

const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) {
    // oxlint-disable-next-line no-await-in-loop -- Cleanup order is deliberately last-in, first-out.
    await cleanup();
  }
});

/** One message from a port, or its close. */
const next = async (port: MessagePort): Promise<unknown> =>
  new Promise((resolve) => {
    port.addEventListener(
      'message',
      (event) => {
        resolve((event as MessageEvent<unknown>).data);
      },
      { once: true },
    );
    port.start();
  });

const closed = async (port: MessagePort): Promise<void> =>
  new Promise((resolve) => {
    port.addEventListener(
      'close',
      () => {
        resolve();
      },
      { once: true },
    );
    port.start();
  });

const settle = async (milliseconds = 0): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, milliseconds);
  });

const frame = (value: unknown): ArrayBuffer => new Uint8Array(msgpackAbsentUndefinedCodec.encode(value)).buffer;

describe('pumpSocketToMessagePort', () => {
  const pumped = (options?: Parameters<typeof pumpSocketToMessagePort>[1]) => {
    const socket = fakeSocket(1);
    const port = pumpSocketToMessagePort(socket, options);
    cleanups.push(() => {
      port.close();
    });
    return { socket, port };
  };

  it('should force binary frames to arrive as array buffers', () => {
    expect(pumped().socket.binaryType).toBe('arraybuffer');
  });

  it('should deliver an inbound frame with its bytes, an absent key absent and a null kept', async () => {
    const { socket, port } = pumped();
    const received = next(port);

    socket.receive(frame({ id: 1, result: { content: new Uint8Array([1, 2, 3]), missing: undefined, gone: null } }));

    await expect(received).resolves.toStrictEqual({
      id: 1,
      result: { content: new Uint8Array([1, 2, 3]), gone: null },
    });
  });

  it('should send an outbound message as one frame the daemon end decodes to the same value', async () => {
    const { socket, port } = pumped();

    port.postMessage({ v: 13, id: 7, root: '/srv', op: 'writeFile', content: new Uint8Array([9, 8]), mode: undefined });

    /* A port message crosses a task boundary of its own, so the frame is awaited rather than one timer turn. */
    await vi.waitFor(() => {
      expect(socket.sent).toHaveLength(1);
    });
    expect(msgpackAbsentUndefinedCodec.decode(socket.sent[0]!)).toStrictEqual({
      v: 13,
      id: 7,
      root: '/srv',
      op: 'writeFile',
      content: new Uint8Array([9, 8]),
    });
  });

  it('should carry a large read whole, in one message', async () => {
    const { socket, port } = pumped();
    const content = new Uint8Array(24 * 1024 * 1024);
    content[0] = 7;
    content[content.length - 1] = 9;
    const received = next(port) as Promise<{ result: Uint8Array<ArrayBuffer> }>;

    socket.receive(frame({ id: 2, result: content }));

    const { result } = await received;
    expect(result.byteLength).toBe(content.byteLength);
    expect([result[0], result.at(-1)]).toEqual([7, 9]);
  });

  it('should hold later frames while the socket is over its high-water mark, then send them in order', async () => {
    const { socket, port } = pumped({ highWaterMark: 10, drainPoll: 5 });
    socket.bufferedAmount = 11;

    port.postMessage({ id: 1 });
    port.postMessage({ id: 2 });
    port.postMessage({ id: 3 });
    await settle(20);
    expect(socket.sent).toHaveLength(0);

    socket.bufferedAmount = 0;
    await vi.waitFor(() => {
      expect(socket.sent).toHaveLength(3);
    });
    expect(socket.sent.map((bytes) => msgpackAbsentUndefinedCodec.decode(bytes))).toEqual([
      { id: 1 },
      { id: 2 },
      { id: 3 },
    ]);
  });

  it('should queue frames posted before the socket opens and send them when it does', async () => {
    const socket = fakeSocket(0);
    const port = pumpSocketToMessagePort(socket);
    cleanups.push(() => {
      port.close();
    });

    /* The pump reads the socket's state once it holds a frame: count those reads to know the frame is queued. */
    let stateReads = 0;
    let state = socket.readyState;
    Object.defineProperty(socket, 'readyState', {
      get: () => {
        stateReads += 1;
        return state;
      },
      set: (next: number) => {
        state = next;
      },
    });
    port.postMessage({ id: 1 });
    await vi.waitFor(() => {
      expect(stateReads).toBeGreaterThan(0);
    });
    expect(socket.sent).toHaveLength(0);

    socket.open();
    expect(socket.sent).toHaveLength(1);
  });

  it.each(['close', 'error'] as const)('should close the port when the socket reports %s', async (type) => {
    const { socket, port } = pumped();
    const portClosed = closed(port);

    socket.drop(type);

    await expect(portClosed).resolves.toBeUndefined();
  });

  it('should close the socket when the far end closes its port', async () => {
    const { socket, port } = pumped();

    port.close();

    await vi.waitFor(() => {
      expect(socket.closes).toEqual([{ code: 1000, reason: 'port closed' }]);
    });
  });

  it.each([
    ['a text frame', 'not binary'],
    ['bytes that are not MessagePack', new Uint8Array([0xc1]).buffer],
  ])('should close the socket with 1003 and the port on %s', async (_, data) => {
    const { socket, port } = pumped();
    const portClosed = closed(port);

    socket.receive(data);

    await expect(portClosed).resolves.toBeUndefined();
    expect(socket.closes).toEqual([{ code: 1003, reason: 'undecodable frame' }]);
  });

  it.each(['close', 'error'] as const)(
    'should tell the far end in band that the host is gone when the socket fires %s, since a browser port fires no close',
    async (type) => {
      const { socket, port } = pumped();
      const messages: unknown[] = [];
      port.addEventListener('message', (event) => {
        messages.push(event.data);
      });
      port.start();

      socket.drop(type);

      await vi.waitFor(() => {
        expect(messages).toEqual([nodeHostGoneMessage]);
      });
    },
  );

  it('should send nothing after the socket has closed', async () => {
    const { socket, port } = pumped();
    socket.drop();

    port.postMessage({ id: 1 });
    await settle();

    expect(socket.sent).toHaveLength(0);
  });
});

describe('connectNodeHostSocket', () => {
  it('should dial the files route of the page’s own origin', () => {
    expect(nodeHostSocketUrl('http://127.0.0.1:4455')).toBe('ws://127.0.0.1:4455/files');
    expect(nodeHostSocketUrl('https://studio.example')).toBe('wss://studio.example/files');
  });

  it('should hand out the port once the socket is open', async () => {
    const socket = fakeSocket(0);
    const urls: string[] = [];
    const connecting = connectNodeHostSocket({
      origin: 'http://127.0.0.1:4455',
      createSocket: (url) => {
        urls.push(url);
        return socket;
      },
    });
    socket.open();

    const port = await connecting;
    cleanups.push(() => {
      port.close();
    });
    expect(urls).toEqual(['ws://127.0.0.1:4455/files']);
  });

  it('should reject, and hand out no port, when the upgrade is refused', async () => {
    const socket = fakeSocket(0);
    const connecting = connectNodeHostSocket({ origin: 'http://127.0.0.1:4455', createSocket: () => socket });
    socket.drop('error');

    await expect(connecting).rejects.toThrow(/refused its files connection/u);
  });

  it('should reject a socket that never answers, and close it', async () => {
    const socket = fakeSocket(0);

    await expect(
      connectNodeHostSocket({ origin: 'http://127.0.0.1:4455', createSocket: () => socket, openTimeout: 10 }),
    ).rejects.toThrow(/in time/u);
    expect(socket.readyState).toBe(3);
  });
});

/**
 * The daemon end, as the `files` route builds it: the accepted socket wrapped with the same codec and served by
 * `serveNodeFsProvider`. A double of the route only in that the two sockets are joined in memory.
 */
const serveDaemonEnd = (socket: FakeSocket, root: string, confined: string): (() => Promise<void>) => {
  const wire = wrapWebSocket<unknown>(socket, msgpackAbsentUndefinedCodec);
  const port: NodeFsPort = {
    postMessage: (message) => {
      wire.postMessage(message);
    },
    addEventListener: (type, listener) => {
      if (type === 'message') {
        wire.onMessage((data) => {
          listener({ data });
        });
      } else if (type === 'close') {
        wire.onClose?.(() => {
          listener({ data: undefined });
        });
      }
    },
    close: () => {
      wire.close();
    },
  };
  return serveNodeFsProvider(port, {
    policy: tauPathPolicy,
    allowRoot: (candidate) => candidate === root,
    confineRoot: () => confined,
  }).close;
};

describe('the node filesystem protocol through the pump', () => {
  const served = async () => {
    const sandbox = realpathSync(mkdtempSync(join(tmpdir(), 'tau-node-host-socket-')));
    const folder = join(sandbox, 'lamp');
    mkdirSync(folder);
    mkdirSync(join(sandbox, 'sibling'));
    writeFileSync(join(folder, 'main.scad'), 'cube(10);\n');
    const pageSocket = fakeSocket(0);
    const daemonSocket = fakeSocket(1);
    pageSocket.peer = daemonSocket;
    daemonSocket.peer = pageSocket;
    const stop = serveDaemonEnd(daemonSocket, sandbox, 'lamp');
    const connecting = connectNodeHostSocket({ origin: 'http://127.0.0.1:4455', createSocket: () => pageSocket });
    pageSocket.open();
    const channel = new NodeFsChannel(await connecting);
    cleanups.push(async () => {
      channel.close();
      await stop();
      rmSync(sandbox, { recursive: true, force: true });
    });
    return { sandbox, folder, channel, pageSocket, daemonSocket, provider: new NodeFsProviderClient(channel, sandbox) };
  };

  it('should list and read the served folder, and only it', async () => {
    const { provider } = await served();

    await expect(provider.readdir('')).resolves.toEqual(['lamp']);
    await expect(provider.readdir('lamp')).resolves.toEqual(['main.scad']);
    await expect(provider.readFile('lamp/main.scad', 'utf8')).resolves.toBe('cube(10);\n');
    await expect(provider.readdir('sibling')).rejects.toThrow();
  });

  it('should write bytes the daemon end stores unchanged', async () => {
    const { provider } = await served();
    const bytes = new Uint8Array(300_000).map((_, index) => index % 251);

    await provider.writeFile('lamp/part.bin', bytes);

    await expect(provider.readFile('lamp/part.bin')).resolves.toEqual(bytes);
  });

  it('should report a file changed on disk to a watch', async () => {
    const { provider, folder } = await served();
    const events: NodeFsWatchEvent[] = [];
    const stopWatching = await provider.watch({ paths: ['lamp'], recursive: true }, (event) => {
      events.push(event);
    });
    cleanups.push(stopWatching);

    const seen = (): boolean => events.some((event) => event.type !== 'reset' && event.path.endsWith('added.scad'));
    for (let write = 0; write < 100 && !seen(); write += 1) {
      writeFileSync(join(folder, 'added.scad'), `sphere(${String(write)});\n`);
      // oxlint-disable-next-line no-await-in-loop -- One write per 100 ms until the native watcher reports one.
      await settle(100);
    }

    expect(seen()).toBe(true);
  }, 20_000);

  it('should fail the pending request and close the channel when the daemon goes away', async () => {
    const { provider, channel, daemonSocket, pageSocket } = await served();
    await provider.readdir('lamp');

    daemonSocket.drop();
    pageSocket.drop();
    await settle(10);

    expect(channel.closed).toBe(true);
    await expect(provider.readdir('lamp')).rejects.toThrow();
  });
});
