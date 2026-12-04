/**
 * The node filesystem protocol over a WebSocket: the wire of the daemon's `files` route.
 *
 * The protocol is port-shaped: frames posted one way, `message` and `close` events the other. On desktop the
 * port is a `MessagePort` and a frame is structured-cloned. Here the port is a socket, and each frame is one
 * binary WebSocket message holding the same object as MessagePack.
 *
 * The codec is `msgpackAbsentUndefinedCodec`, not the channel codec: the protocol answers a void result as
 * `undefined`, validates optional fields as absent or present, and uses `null` for "this path must not exist".
 * The channel codec writes `undefined` as nil, which arrives as `null` and fails those schemas. Both ends of the
 * socket use this codec.
 */

import { wrapWebSocket } from '@taucad/rpc';
import type { WebSocketLike } from '@taucad/rpc';
import { msgpackAbsentUndefinedCodec } from '@taucad/rpc/codec/msgpack';
import type { NodeFsPort } from '@taucad/filesystem/backend/node';

type PortListener = Parameters<NodeFsPort['addEventListener']>[1];

/**
 * Wrap one socket as the port `serveNodeFsProvider` (or a `NodeFsChannel`) runs on.
 *
 * Inbound frames are buffered until the first `message` listener registers, and outbound ones until the socket
 * opens, as `wrapWebSocket` does. A frame that does not decode closes the socket with 1003 and is reported as
 * `close`: there is no separate `messageerror`. `close` is also reported when the peer goes away, which is what
 * rejects a client's pending requests. Closing the port closes the socket.
 *
 * @param socket - The accepted or dialled socket. The port owns its listeners and its close.
 * @returns The port.
 * @public
 */
export const nodeFsPortOfSocket = (socket: WebSocketLike): NodeFsPort => {
  const port = wrapWebSocket<unknown>(socket, msgpackAbsentUndefinedCodec);
  const subscriptions = {
    message: new Map<PortListener, () => void>(),
    close: new Map<PortListener, () => void>(),
  };
  return {
    postMessage: (message) => {
      port.postMessage(message);
    },
    addEventListener: (type, listener) => {
      if (type === 'messageerror' || subscriptions[type].has(listener)) {
        return;
      }
      subscriptions[type].set(
        listener,
        type === 'message'
          ? port.onMessage((data) => {
              listener({ data });
            })
          : port.onClose!(() => {
              listener({ data: undefined });
            }),
      );
    },
    removeEventListener: (type, listener) => {
      if (type === 'messageerror') {
        return;
      }
      subscriptions[type].get(listener)?.();
      subscriptions[type].delete(listener);
    },
    close: () => {
      port.close();
    },
  };
};
