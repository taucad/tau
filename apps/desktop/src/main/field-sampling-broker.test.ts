import { EventEmitter } from 'node:events';

import { desktopFieldSamplingChannels } from '@taucad/types/desktop-field-sampling';
import { describe, expect, it } from 'vitest';

import { createFieldSamplingBroker } from '#main/field-sampling-broker.js';

// oxlint-disable-next-line unicorn/prefer-event-target -- Electron's ports are Node emitters.
class FakePort extends EventEmitter {
  public readonly posted: Array<{ message: unknown; transfer: FakePort[] }> = [];
  public closed = false;
  public started = false;
  public start(): void {
    this.started = true;
  }

  public postMessage(message: unknown, transfer: FakePort[] = []): void {
    this.posted.push({ message, transfer });
  }

  public close(): void {
    this.closed = true;
  }
}

// oxlint-disable-next-line unicorn/prefer-event-target -- Electron's WebContents is a Node emitter.
class FakeWindow extends EventEmitter {
  public readonly posted: Array<{ channel: string; message: unknown; transfer: FakePort[] }> = [];
  public destroyed = false;
  public postMessage(channel: string, message: unknown, transfer: FakePort[] = []): void {
    this.posted.push({ channel, message, transfer });
  }

  public isDestroyed(): boolean {
    return this.destroyed;
  }

  public destroy(): void {
    this.destroyed = true;
    this.emit('destroyed');
  }
}

const brokerOf = () => {
  // oxlint-disable-next-line unicorn/prefer-event-target -- Electron's ipcMain is a Node emitter.
  const ipcMain = new EventEmitter();
  const channels: Array<{ port1: FakePort; port2: FakePort }> = [];
  const broker = createFieldSamplingBroker({
    ipcMain,
    isTrusted: (frame) => frame?.url === 'tau://app/',
    createChannel: () => {
      const channel = { port1: new FakePort(), port2: new FakePort() };
      channels.push(channel);
      return channel;
    },
  });
  const serve = (window: FakeWindow, url = 'tau://app/'): void => {
    ipcMain.emit(desktopFieldSamplingChannels.serve, { sender: window, senderFrame: { url } });
  };
  const stop = (window: FakeWindow): void => {
    ipcMain.emit(desktopFieldSamplingChannels.stop, { sender: window });
  };
  /** A utility's control port, main's end of it, and a way to ask for a channel on it. */
  const utility = () => {
    const utilityEnd = broker.connect();
    const control = channels.at(-1)!.port1;
    expect(channels.at(-1)!.port2).toBe(utilityEnd);
    return {
      control,
      ask: (id: number): void => {
        control.emit('message', { data: { kind: 'connect', id } });
      },
    };
  };
  return { broker, channels, serve, stop, utility, ipcMain };
};

describe('createFieldSamplingBroker', () => {
  it('answers that no window can sample when none serves', () => {
    const { utility } = brokerOf();
    const { control, ask } = utility();

    ask(1);

    expect(control.started).toBe(true);
    expect(control.posted).toEqual([
      { message: { kind: 'unavailable', id: 1, reason: 'no Tau window is open to sample this field.' }, transfer: [] },
    ]);
  });

  it('hands one end of a direct channel to the latest serving window and the other to the utility', () => {
    const { serve, utility, channels } = brokerOf();
    const older = new FakeWindow();
    const latest = new FakeWindow();
    serve(older);
    serve(latest);
    const { control, ask } = utility();

    ask(7);

    const direct = channels.at(-1)!;
    expect(older.posted).toEqual([]);
    expect(latest.posted).toEqual([
      { channel: desktopFieldSamplingChannels.port, message: {}, transfer: [direct.port1] },
    ]);
    expect(control.posted).toEqual([{ message: { kind: 'connected', id: 7 }, transfer: [direct.port2] }]);
    // Main keeps neither end: nothing it relays could carry sampling bytes.
    expect(direct.port1.listenerCount('message')).toBe(0);
    expect(direct.port2.listenerCount('message')).toBe(0);
  });

  it('ignores an untrusted window and a malformed request', () => {
    const { serve, utility } = brokerOf();
    const foreign = new FakeWindow();
    serve(foreign, 'https://example.com/');
    const { control, ask } = utility();

    control.emit('message', { data: { kind: 'connect', id: 'x' } });
    control.emit('message', { data: 'nope' });
    ask(2);

    expect(foreign.posted).toEqual([]);
    expect(control.posted.map(({ message }) => message)).toEqual([
      { kind: 'unavailable', id: 2, reason: 'no Tau window is open to sample this field.' },
    ]);
  });

  it('gives the next request to another window once the serving one closes or stops', () => {
    const { serve, stop, utility, channels } = brokerOf();
    const first = new FakeWindow();
    const second = new FakeWindow();
    serve(second);
    serve(first);
    const { ask } = utility();

    first.destroy();
    ask(1);
    expect(second.posted.map(({ transfer }) => transfer[0])).toEqual([channels.at(-1)!.port1]);

    stop(second);
    serve(first);
    ask(2);
    expect(second.posted).toHaveLength(1);
    expect(first.posted).toHaveLength(0);
  });

  it('stops listening and closes every control port on dispose', () => {
    const { broker, serve, utility, ipcMain } = brokerOf();
    const window = new FakeWindow();
    serve(window);
    const { control, ask } = utility();

    broker.dispose();
    ask(1);

    expect(control.closed).toBe(true);
    expect(control.posted).toEqual([]);
    expect(ipcMain.listenerCount(desktopFieldSamplingChannels.serve)).toBe(0);
    expect(window.listenerCount('destroyed')).toBe(0);
  });
});
