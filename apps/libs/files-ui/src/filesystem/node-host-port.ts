/**
 * How the file-manager worker learns that its node host is gone, on any port a page hands it.
 *
 * The node filesystem channel treats its port's `close` event as the host's death: every pending request fails, the
 * provider registry evicts the channel, and the next operation asks for a replacement port. Electron's ports and
 * `node:worker_threads` ports fire `close` when the far end closes; a browser `MessagePort` does not. So the pump
 * that carries the daemon's `files` socket (`node-host-socket.ts`) posts {@link nodeHostGoneMessage} before it
 * closes its port, and the worker reads every port it is handed through {@link watchNodeHostGone}, which reports
 * that message as `close`. A port that never carries it (desktop's) behaves as before.
 */

import { Topic } from '@taucad/events';
import type { NodeFsPort } from '@taucad/filesystem/backend/node';

type NodeFsPortEvent = Parameters<NodeFsPort['addEventListener']>[0];

/** The in-band message that says the node host behind this port is gone. Never a protocol frame. @public */
export const nodeHostGoneMessage = { type: 'tau:node-host-gone' } as const;

/**
 * Whether a message is {@link nodeHostGoneMessage}.
 *
 * @param data - A message a node filesystem port delivered.
 * @returns `true` for the host-gone message.
 * @public
 */
export const isNodeHostGone = (data: unknown): boolean =>
  typeof data === 'object' && data !== null && (data as { readonly type?: unknown }).type === nodeHostGoneMessage.type;

type PortListener = (event: { data: unknown }) => void;

/**
 * Read a port so that {@link nodeHostGoneMessage}, or the port's own `close`, is one `close` to its listeners.
 *
 * @param port - The port the file manager handed the worker.
 * @returns The same port, as the node filesystem channel reads it.
 * @public
 */
export const watchNodeHostGone = (port: MessagePort): NodeFsPort => {
  const closed = new Topic<{ data: unknown }>({ name: 'NodeHostPort.closed' });
  const closeSubscriptions = new Map<PortListener, () => void>();
  const messageListeners = new Map<PortListener, PortListener>();
  let gone = false;
  const reportGone = (): void => {
    if (gone) {
      return;
    }
    gone = true;
    closed.emit({ data: undefined });
  };
  port.addEventListener('message', (event) => {
    if (isNodeHostGone(event.data)) {
      reportGone();
    }
  });
  port.addEventListener('close', reportGone);
  return {
    postMessage: (message) => {
      port.postMessage(message);
    },
    addEventListener: (type: NodeFsPortEvent, listener: PortListener) => {
      if (type === 'close') {
        if (!closeSubscriptions.has(listener)) {
          closeSubscriptions.set(listener, closed.subscribe(listener));
        }
        return;
      }
      if (type === 'message') {
        const filtered: PortListener = (event) => {
          if (!isNodeHostGone(event.data)) {
            listener(event);
          }
        };
        messageListeners.set(listener, filtered);
        port.addEventListener('message', filtered);
        return;
      }
      port.addEventListener(type, listener);
    },
    removeEventListener: (type: NodeFsPortEvent, listener: PortListener) => {
      if (type === 'close') {
        closeSubscriptions.get(listener)?.();
        closeSubscriptions.delete(listener);
        return;
      }
      if (type === 'message') {
        const filtered = messageListeners.get(listener);
        if (filtered !== undefined) {
          messageListeners.delete(listener);
          port.removeEventListener('message', filtered);
        }
        return;
      }
      port.removeEventListener(type, listener);
    },
    start: () => {
      port.start();
    },
    close: () => {
      port.close();
    },
  };
};
