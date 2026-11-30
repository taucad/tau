/**
 * The node filesystem protocol over the daemon's `files` socket, as a `MessagePort`.
 *
 * The file-manager worker builds its node filesystem channel on whatever `MessagePort` the page hands it. On
 * desktop the shell brokers that port. On a page a daemon served, this module opens the daemon's same-origin
 * `files` route and pumps the socket to one end of a `MessageChannel`; the other end is the port the worker gets.
 * The worker cannot tell the two apart.
 *
 * Wire, as the daemon serves it: one protocol frame per binary WebSocket message, encoded with
 * `msgpackAbsentUndefinedCodec`. The protocol tells an absent key from `null`, so both ends use that codec and
 * not the channel codec. Admission is the browser's: a same-origin upgrade carries the `Origin` header and the
 * daemon's `HttpOnly` session cookie, and nothing is sent by hand.
 */

import { msgpackAbsentUndefinedCodec } from '@taucad/rpc/codec/msgpack';
import { nodeHostGoneMessage } from '#filesystem/node-host-port.js';

/** `WebSocket.OPEN`. */
const socketOpen = 1;
/** WebSocket close code for a frame the receiver cannot read. */
const unsupportedData = 1003;

/** Bytes the socket may hold unsent before the pump stops handing it frames. */
const defaultHighWaterMark = 8 * 1024 * 1024;
/** How often a held pump looks at the socket's unsent bytes again, in milliseconds. A browser socket has no drain event. */
const defaultDrainPoll = 20;
/** How long the socket may take to open before the connection is called refused, in milliseconds. */
const defaultOpenTimeout = 8000;

/** What the pump needs of a socket: the browser `WebSocket`, or a double in a test. @public */
export type NodeHostSocket = {
  readonly readyState: number;
  readonly bufferedAmount: number;
  binaryType: string;
  send(data: Uint8Array<ArrayBuffer>): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: 'open' | 'close' | 'error', listener: () => void): void;
  addEventListener(type: 'message', listener: (event: { readonly data: unknown }) => void): void;
  removeEventListener(type: 'open' | 'close' | 'error', listener: () => void): void;
};

/** Pump tuning, for tests. @public */
export type NodeHostSocketPumpOptions = {
  /** Unsent socket bytes above which outbound frames wait. */
  readonly highWaterMark?: number | undefined;
  /** Milliseconds between looks at a held socket. */
  readonly drainPoll?: number | undefined;
};

/** Every byte array's buffer in one decoded frame: the codec hands out owned bytes, so each can be transferred. */
const transferablesOf = (value: unknown, found: ArrayBuffer[] = []): ArrayBuffer[] => {
  if (value instanceof Uint8Array) {
    if (value.buffer instanceof ArrayBuffer && value.byteOffset === 0 && value.byteLength === value.buffer.byteLength) {
      found.push(value.buffer);
    }
  } else if (Array.isArray(value)) {
    for (const entry of value) {
      transferablesOf(entry, found);
    }
  } else if (value !== null && typeof value === 'object') {
    for (const entry of Object.values(value)) {
      transferablesOf(entry, found);
    }
  }
  return found;
};

/**
 * Pump one socket to a new `MessagePort`.
 *
 * - Inbound: each binary message is decoded and posted to the port, its byte arrays transferred, so a large read
 *   is held once. A frame that does not decode closes the socket with 1003 and the port with it.
 * - Outbound: each message posted to the port is encoded and sent in order. While the socket holds more than
 *   `highWaterMark` unsent bytes the pump keeps later frames and looks again every `drainPoll`, so a burst of
 *   writes is not all buffered in the socket at once.
 * - Close, both directions: a socket that closes or errors posts `nodeHostGoneMessage` and closes the port. A
 *   browser port fires no `close` at its far end, so the worker reads its port through `watchNodeHostGone`,
 *   which reports that message as the channel's host-death `close`. A far end that closes its port closes the
 *   socket.
 *
 * @param socket - A socket that is open or opening. The pump owns its listeners and its close.
 * @param options - Tuning, for tests.
 * @returns The port to hand to the node filesystem channel; transferable to a worker.
 * @public
 */
export const pumpSocketToMessagePort = (
  socket: NodeHostSocket,
  options: NodeHostSocketPumpOptions = {},
): MessagePort => {
  const highWaterMark = options.highWaterMark ?? defaultHighWaterMark;
  const drainPoll = options.drainPoll ?? defaultDrainPoll;
  const { port1: near, port2: far } = new MessageChannel();
  socket.binaryType = 'arraybuffer';

  let closed = false;
  const outbound: Array<Uint8Array<ArrayBuffer>> = [];
  let drainTimer: ReturnType<typeof setTimeout> | undefined;

  const close = (code?: number, reason?: string): void => {
    if (closed) {
      return;
    }
    closed = true;
    clearTimeout(drainTimer);
    outbound.length = 0;
    socket.removeEventListener('open', flush);
    socket.removeEventListener('close', onSocketGone);
    socket.removeEventListener('error', onSocketGone);
    /* A browser port fires no `close` at its far end, so the worker hears the host's death in band. A far end that
     * closed its own port receives nothing. */
    near.postMessage(nodeHostGoneMessage);
    near.close();
    try {
      socket.close(code, reason);
    } catch {
      // Already closed, or closing with a code this state does not take.
    }
  };

  function flush(): void {
    drainTimer = undefined;
    if (closed || socket.readyState !== socketOpen) {
      return;
    }
    while (outbound.length > 0) {
      if (socket.bufferedAmount > highWaterMark) {
        drainTimer = setTimeout(flush, drainPoll);
        return;
      }
      socket.send(outbound.shift()!);
    }
  }

  function onSocketGone(): void {
    close();
  }

  socket.addEventListener('open', flush);
  socket.addEventListener('close', onSocketGone);
  socket.addEventListener('error', onSocketGone);
  socket.addEventListener('message', (event) => {
    if (closed) {
      return;
    }
    let frame: unknown;
    try {
      const { data } = event;
      if (!(data instanceof ArrayBuffer) && !(data instanceof Uint8Array)) {
        throw new TypeError('The files socket carries binary frames only.');
      }
      frame = msgpackAbsentUndefinedCodec.decode(data as ArrayBuffer | Uint8Array<ArrayBuffer>);
    } catch {
      close(unsupportedData, 'undecodable frame');
      return;
    }
    near.postMessage(frame, transferablesOf(frame));
  });

  near.addEventListener('message', (event: MessageEvent<unknown>) => {
    if (closed) {
      return;
    }
    // The encoder may hand out a view over a pooled buffer; a queued frame must own its bytes.
    outbound.push(new Uint8Array(msgpackAbsentUndefinedCodec.encode(event.data)));
    if (drainTimer === undefined) {
      flush();
    }
  });
  near.addEventListener('close', () => {
    close(1000, 'port closed');
  });
  near.start();

  if (socket.readyState > socketOpen) {
    close();
  }
  return far;
};

/** How {@link connectNodeHostSocket} reaches the daemon, for tests. @public */
export type ConnectNodeHostSocketOptions = NodeHostSocketPumpOptions & {
  /** The page's origin; `location.origin` when omitted. */
  readonly origin?: string | undefined;
  /** Socket factory; the browser `WebSocket` when omitted. */
  readonly createSocket?: ((url: string) => NodeHostSocket) | undefined;
  /** Milliseconds the socket may take to open. */
  readonly openTimeout?: number | undefined;
};

/**
 * The `files` socket URL of the daemon that served a page.
 *
 * @param origin - The page's origin.
 * @returns `ws:` for `http:`, `wss:` for `https:`, on the same host and port.
 * @public
 */
export const nodeHostSocketUrl = (origin: string): string => new URL('/files', origin).href.replace(/^http/u, 'ws');

/**
 * Open the daemon's `files` route and hand back a `MessagePort` pumped to it.
 *
 * Resolves once the socket is open, so a refused upgrade (no cookie, a daemon that does not serve its files, a
 * daemon that has gone) rejects here and never hands out a port to nowhere. Safari reports some refused
 * connections with no event at all, so the wait is bounded.
 *
 * @param options - Origin, socket factory and timing overrides, for tests.
 * @returns The port for the node filesystem channel.
 * @throws When the socket does not open.
 * @public
 */
export const connectNodeHostSocket = async (options: ConnectNodeHostSocketOptions = {}): Promise<MessagePort> => {
  const origin = options.origin ?? globalThis.location.origin;
  const url = nodeHostSocketUrl(origin);
  const socket = options.createSocket?.(url) ?? (new WebSocket(url) as unknown as NodeHostSocket);
  const opened = Promise.withResolvers<void>();
  const refuse = (): void => {
    opened.reject(new Error('The Tau host that served this page refused its files connection.'));
  };
  const deadline = setTimeout(() => {
    opened.reject(new Error('The Tau host that served this page did not open its files connection in time.'));
  }, options.openTimeout ?? defaultOpenTimeout);
  socket.addEventListener('open', opened.resolve);
  socket.addEventListener('close', refuse);
  socket.addEventListener('error', refuse);
  if (socket.readyState === socketOpen) {
    opened.resolve();
  } else if (socket.readyState > socketOpen) {
    refuse();
  }
  /* The pump attaches before the wait, so a frame the daemon sends on open is not lost. */
  const port = pumpSocketToMessagePort(socket, options);
  try {
    await opened.promise;
    return port;
  } catch (error) {
    port.close();
    try {
      socket.close();
    } catch {
      // Never opened.
    }
    throw error;
  } finally {
    clearTimeout(deadline);
    socket.removeEventListener('open', opened.resolve);
    socket.removeEventListener('close', refuse);
    socket.removeEventListener('error', refuse);
  }
};
