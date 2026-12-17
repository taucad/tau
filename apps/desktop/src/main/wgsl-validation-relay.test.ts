import { EventEmitter } from 'node:events';

import { desktopWgslValidationChannels } from '@taucad/types/desktop-wgsl-validation';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createWgslValidationRelay, readWgslValidationAnswer } from '#main/wgsl-validation-relay.js';

// oxlint-disable-next-line unicorn/prefer-event-target -- Electron's ports are Node emitters.
class FakePort extends EventEmitter {
  public readonly posted: unknown[] = [];
  public closed = false;
  public start(): void {
    /* Started. */
  }

  public postMessage(message: unknown): void {
    this.posted.push(message);
  }

  public close(): void {
    this.closed = true;
  }
}

// oxlint-disable-next-line unicorn/prefer-event-target -- Electron's WebContents is a Node emitter.
class FakeWindow extends EventEmitter {
  public readonly sent: Array<{ channel: string; payload: unknown }> = [];
  public destroyed = false;
  public send(channel: string, payload: unknown): void {
    this.sent.push({ channel, payload });
  }

  public isDestroyed(): boolean {
    return this.destroyed;
  }

  public destroy(): void {
    this.destroyed = true;
    this.emit('destroyed');
  }
}

afterEach(() => {
  vi.useRealTimers();
});

describe('readWgslValidationAnswer', () => {
  it('keeps only the fields the kernel reads, and refuses a malformed answer', () => {
    expect(
      readWgslValidationAnswer({
        messages: [{ type: 'error', message: 'bad', lineNum: 2, linePos: 3, offset: 7 }],
      }),
    ).toEqual({ messages: [{ type: 'error', message: 'bad', lineNum: 2, linePos: 3 }] });
    expect(readWgslValidationAnswer({ unavailable: 'no adapter' })).toEqual({ unavailable: 'no adapter' });
    expect(readWgslValidationAnswer({ messages: [{ type: 'fatal', message: 'x', lineNum: 1, linePos: 1 }] })).toBe(
      undefined,
    );
    expect(readWgslValidationAnswer('nope')).toBeUndefined();
  });
});

describe('createWgslValidationRelay', () => {
  const channelOf = () => {
    // oxlint-disable-next-line unicorn/prefer-event-target -- Electron's ipcMain is a Node emitter.
    const ipcMain = new EventEmitter();
    const mainEnds: FakePort[] = [];
    const relay = createWgslValidationRelay({
      ipcMain,
      isTrusted: (frame) => frame?.url === 'tau://app/',
      createChannel: () => {
        const port1 = new FakePort();
        mainEnds.push(port1);
        return { port1, port2: new FakePort() };
      },
      answerDeadlineMilliseconds: 1000,
    });
    const serve = (window: FakeWindow, url = 'tau://app/'): void => {
      ipcMain.emit(desktopWgslValidationChannels.serve, { sender: window, senderFrame: { url } });
    };
    const stop = (window: FakeWindow): void => {
      ipcMain.emit(desktopWgslValidationChannels.stop, { sender: window });
    };
    const reply = (window: FakeWindow, payload: unknown): void => {
      ipcMain.emit(desktopWgslValidationChannels.answer, { sender: window }, payload);
    };
    const request = (code: string, id = 1): FakePort => {
      relay.connect();
      const mainEnd = mainEnds.at(-1)!;
      mainEnd.emit('message', { data: { id, code } });
      return mainEnd;
    };
    return { relay, serve, stop, reply, request };
  };

  it('answers that no window can validate when none serves', async () => {
    const { request } = channelOf();
    const port = request('fn f() {}', 4);

    await vi.waitFor(() => {
      expect(port.posted).toEqual([{ id: 4, unavailable: 'no Tau window is open to validate it with WebGPU.' }]);
    });
  });

  it("relays a module to the latest serving window and its compiler's messages back", async () => {
    const { serve, reply, request } = channelOf();
    const older = new FakeWindow();
    const latest = new FakeWindow();
    serve(older);
    serve(latest);
    const port = request('fn f() -> f32 { return true; }', 9);

    expect(older.sent).toEqual([]);
    expect(latest.sent).toEqual([
      {
        channel: desktopWgslValidationChannels.request,
        payload: { requestId: 1, code: 'fn f() -> f32 { return true; }' },
      },
    ]);
    const messages = [{ type: 'error', message: 'return type', lineNum: 1, linePos: 17 }];
    reply(older, { requestId: 1, answer: { messages: [] } });
    reply(latest, { requestId: 1, answer: { messages } });

    await vi.waitFor(() => {
      expect(port.posted).toEqual([{ id: 9, messages }]);
    });
  });

  it('ignores an untrusted window that offers to serve', async () => {
    const { serve, request } = channelOf();
    const foreign = new FakeWindow();
    serve(foreign, 'https://example.com/');
    const port = request('x');

    await vi.waitFor(() => {
      expect(port.posted).toHaveLength(1);
    });
    expect(foreign.sent).toEqual([]);
  });

  it('answers unavailable when the window closes or does not answer in time', async () => {
    vi.useFakeTimers();
    const { serve, request } = channelOf();
    const closing = new FakeWindow();
    serve(closing);
    const closed = request('a', 1);
    closing.destroy();
    await vi.waitFor(() => {
      expect(closed.posted).toEqual([{ id: 1, unavailable: 'the Tau window validating it closed.' }]);
    });

    const silent = new FakeWindow();
    serve(silent);
    const late = request('b', 2);
    await vi.advanceTimersByTimeAsync(1000);
    expect(late.posted).toEqual([{ id: 2, unavailable: 'the Tau window did not answer in time.' }]);
  });

  it('refuses a malformed request that names an id, drops one that does not, and closes every port on dispose', () => {
    const { relay, request } = channelOf();
    const port = request(42 as unknown as string, 3);
    port.emit('message', { data: { code: 'no id' } });

    expect(port.posted).toEqual([{ id: 3, unavailable: 'the module is not text or is too large to validate.' }]);
    relay.dispose();
    expect(port.closed).toBe(true);
  });

  it('stops asking a window that stops serving, and asks it again once it serves again', async () => {
    const { serve, stop, request } = channelOf();
    const older = new FakeWindow();
    const latest = new FakeWindow();
    serve(older);
    serve(latest);
    const pending = request('a', 1);
    stop(latest);

    await vi.waitFor(() => {
      expect(pending.posted).toEqual([
        { id: 1, unavailable: 'the Tau window validating it stopped serving validation.' },
      ]);
    });
    request('b', 2);
    expect(older.sent).toHaveLength(1);
    expect(latest.listenerCount('destroyed')).toBe(0);
    latest.destroy();
    request('c', 3);
    expect(older.sent).toHaveLength(2);

    const again = new FakeWindow();
    serve(again);
    request('d', 4);
    expect(again.sent).toHaveLength(1);
  });
});
