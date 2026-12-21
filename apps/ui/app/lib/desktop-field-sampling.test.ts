import { desktopFieldSampling } from '@taucad/files-ui/filesystem/desktop-bridge';
import { describe, expect, it, vi } from 'vitest';

import { serveDesktopFieldSampling } from '#lib/desktop-field-sampling.js';

vi.mock('@taucad/files-ui/filesystem/desktop-bridge', () => ({ desktopFieldSampling: vi.fn() }));

/** Relayed ports the test hands over one at a time, and what the window did with them. */
const harness = () => {
  const order: string[] = [];
  const waiting: Array<(port: MessagePort) => void> = [];
  const stop = vi.fn();
  vi.mocked(desktopFieldSampling).mockReturnValue({
    serve: () => {
      order.push('serve');
      return stop;
    },
  });
  const worker = Object.assign(new EventTarget(), { postMessage: vi.fn(), terminate: vi.fn() });
  const createWorker = vi.fn((_onCodeLoadFailure: () => void) => worker as unknown as Worker);
  const ready = async (): Promise<void> => {
    await vi.waitFor(() => {
      expect(createWorker).toHaveBeenCalled();
    });
    worker.dispatchEvent(new MessageEvent('message', { data: { kind: 'ready' } }));
  };
  const awaitPort = vi.fn(async () => {
    order.push('listen');
    return new Promise<MessagePort>((resolve) => {
      waiting.push(resolve);
    });
  });
  const relay = async (): Promise<MessagePort> => {
    await vi.waitFor(() => {
      expect(waiting.length).toBeGreaterThan(0);
    });
    const port = { close: vi.fn() } as unknown as MessagePort;
    waiting.shift()!(port);
    return port;
  };
  return { order, stop, worker, createWorker, ready, awaitPort, relay };
};

describe('serveDesktopFieldSampling', () => {
  it('serves nothing off the desktop build', () => {
    vi.mocked(desktopFieldSampling).mockReturnValue(undefined);

    const stop = serveDesktopFieldSampling();

    expect(() => {
      stop();
    }).not.toThrow();
  });

  it('listens before it offers to serve, and hands every channel to one worker started by the first', async () => {
    const { order, worker, createWorker, ready, awaitPort, relay } = harness();
    serveDesktopFieldSampling({ awaitPort, createWorker });

    await vi.waitFor(() => {
      expect(order).toEqual(['listen', 'serve']);
    });
    expect(createWorker).not.toHaveBeenCalled();
    const first = await relay();
    await ready();
    const second = await relay();

    await vi.waitFor(() => {
      expect(worker.postMessage.mock.calls).toEqual([
        [{ kind: 'port' }, [first]],
        [{ kind: 'port' }, [second]],
      ]);
    });
    expect(createWorker).toHaveBeenCalledOnce();
  });

  it.each([
    [
      'whose code never loaded',
      (_worker: EventTarget, onCodeLoadFailure: () => void) => {
        onCodeLoadFailure();
      },
    ],
    [
      'that threw before it was ready',
      (worker: EventTarget) => {
        worker.dispatchEvent(new ErrorEvent('error', { message: 'boom' }));
      },
    ],
  ])('closes the channels held for a worker %s, and starts another for the next', async (_case, failWorker) => {
    const { worker, createWorker, ready, awaitPort, relay } = harness();
    serveDesktopFieldSampling({ awaitPort, createWorker });
    const stranded = await relay();
    await vi.waitFor(() => {
      expect(createWorker).toHaveBeenCalledOnce();
    });
    expect(worker.postMessage).not.toHaveBeenCalled();

    failWorker(worker, createWorker.mock.calls[0]![0]);
    expect(stranded.close).toHaveBeenCalledOnce();
    const next = await relay();
    await vi.waitFor(() => {
      expect(createWorker).toHaveBeenCalledTimes(2);
    });
    await ready();

    expect(worker.postMessage.mock.calls).toEqual([[{ kind: 'port' }, [next]]]);
  });

  it('stops serving, ends the worker and closes a channel that arrives after', async () => {
    const { stop, worker, createWorker, ready, awaitPort, relay } = harness();
    const stopServing = serveDesktopFieldSampling({ awaitPort, createWorker });
    await relay();
    await ready();
    await vi.waitFor(() => {
      expect(worker.postMessage).toHaveBeenCalledOnce();
    });

    stopServing();
    const late = await relay();

    expect(stop).toHaveBeenCalledOnce();
    expect(worker.terminate).toHaveBeenCalledOnce();
    await vi.waitFor(() => {
      expect(late.close).toHaveBeenCalledOnce();
    });
    expect(worker.postMessage).toHaveBeenCalledOnce();
  });
});
