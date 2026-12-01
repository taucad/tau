// @vitest-environment node
/**
 * A browser `MessagePort` fires no `close` when its far end closes, so the daemon's pump says the host is gone in
 * band (served-folder TS-2). These tests use a port that, like a browser's, never fires `close` by itself.
 */
import { describe, expect, it, vi } from 'vitest';
import { isNodeHostGone, nodeHostGoneMessage, watchNodeHostGone } from '#filesystem/node-host-port.js';

type Listener = (event: { readonly data: unknown }) => void;

/** A port with a browser's events: messages, and a `close` only when the test fires one. */
const browserPort = () => {
  const listeners = new Map<string, Set<Listener>>();
  const port = {
    posted: [] as unknown[],
    postMessage: (message: unknown) => {
      port.posted.push(message);
    },
    addEventListener: (type: string, listener: Listener) => {
      listeners.set(type, (listeners.get(type) ?? new Set()).add(listener));
    },
    removeEventListener: (type: string, listener: Listener) => {
      listeners.get(type)?.delete(listener);
    },
    start: vi.fn(),
    close: vi.fn(),
    emit: (type: string, data?: unknown) => {
      for (const listener of listeners.get(type) ?? []) {
        listener({ data });
      }
    },
  };
  return port;
};

describe('watchNodeHostGone (served-folder TS-2)', () => {
  it('should report the host-gone message as one close, and never hand it to a message listener', () => {
    const port = browserPort();
    const watched = watchNodeHostGone(port as unknown as MessagePort);
    const onClose = vi.fn();
    const onMessage = vi.fn();
    watched.addEventListener('close', onClose);
    watched.addEventListener('message', onMessage);

    port.emit('message', { ...nodeHostGoneMessage });
    port.emit('message', { ...nodeHostGoneMessage });

    expect(onClose).toHaveBeenCalledOnce();
    expect(onMessage).not.toHaveBeenCalled();
  });

  it('should pass protocol frames through, and send what it is given', () => {
    const port = browserPort();
    const watched = watchNodeHostGone(port as unknown as MessagePort);
    const onMessage = vi.fn();
    watched.addEventListener('message', onMessage);

    port.emit('message', { v: 1, id: 3, type: 'result', value: ['main.scad'] });
    watched.postMessage({ v: 1, id: 4, op: 'stat' });

    expect(onMessage).toHaveBeenCalledWith({ data: { v: 1, id: 3, type: 'result', value: ['main.scad'] } });
    expect(port.posted).toEqual([{ v: 1, id: 4, op: 'stat' }]);
  });

  it('should report the port’s own close the same way, once', () => {
    const port = browserPort();
    const watched = watchNodeHostGone(port as unknown as MessagePort);
    const onClose = vi.fn();
    watched.addEventListener('close', onClose);

    port.emit('close');
    port.emit('message', { ...nodeHostGoneMessage });

    expect(onClose).toHaveBeenCalledOnce();
  });

  it('should stop telling a removed listener', () => {
    const port = browserPort();
    const watched = watchNodeHostGone(port as unknown as MessagePort);
    const onClose = vi.fn();
    const onMessage = vi.fn();
    watched.addEventListener('close', onClose);
    watched.addEventListener('message', onMessage);
    watched.removeEventListener?.('close', onClose);
    watched.removeEventListener?.('message', onMessage);

    port.emit('message', { v: 1, id: 1, type: 'result' });
    port.emit('message', { ...nodeHostGoneMessage });

    expect(onClose).not.toHaveBeenCalled();
    expect(onMessage).not.toHaveBeenCalled();
  });

  it('should tell the host-gone message from a protocol frame', () => {
    expect(isNodeHostGone({ ...nodeHostGoneMessage })).toBe(true);
    expect(isNodeHostGone({ v: 1, id: 1, type: 'watch', events: [] })).toBe(false);
    expect(isNodeHostGone(undefined)).toBe(false);
  });
});
