/**
 * Field sampling for the kernel utilities (WGSL meshes on desktop, go-live FLD-5). A kernel utility is a Node process
 * with no WebGPU, so its WGSL kernel samples each mesher job on a window's GPU. Each utility gets one control port in
 * its boot frame; when it asks, main makes a fresh `MessageChannelMain`, gives one end to the most recent window that
 * serves sampling and the other to the utility. Grid values (up to 80 MB) and point results then travel directly
 * between the two: main relays no sampling bytes and keeps neither end.
 */
import { desktopFieldSamplingChannels } from '@taucad/types/desktop-field-sampling';
import type { DesktopFieldSamplingConnection } from '@taucad/types/desktop-field-sampling';

import type { SenderFrame } from '#main/navigation-policy.js';

/** The part of `MessagePortMain` the broker uses. */
type BrokerPort = {
  on(event: 'message', listener: (event: { readonly data: unknown }) => void): unknown;
  on(event: 'close', listener: () => void): unknown;
  postMessage(message: unknown, transfer?: BrokerPort[]): void;
  start(): void;
  close(): void;
};

/** The part of `WebContents` the broker uses. */
type ServingWindow<Port extends BrokerPort> = {
  postMessage(channel: string, message: unknown, transfer?: Port[]): void;
  isDestroyed(): boolean;
  once(event: 'destroyed', listener: () => void): unknown;
  off(event: 'destroyed', listener: () => void): unknown;
};

type IpcEvent<Port extends BrokerPort> = {
  readonly sender: ServingWindow<Port>;
  // oxlint-disable-next-line typescript/no-restricted-types -- Electron reports a missing sender frame as `null`.
  readonly senderFrame?: SenderFrame | null;
};

/** The part of `ipcMain` the broker uses. */
type IpcMainLike<Port extends BrokerPort> = {
  on(channel: string, listener: (event: IpcEvent<Port>) => void): unknown;
  off(channel: string, listener: (event: IpcEvent<Port>) => void): unknown;
};

/** Electron seams, injectable for tests. */
export type FieldSamplingBrokerOptions<Port extends BrokerPort> = {
  readonly ipcMain: IpcMainLike<Port>;
  /** Whether a frame is the app's own top-level document (`isTrustedSender`). */
  readonly isTrusted: (frame: SenderFrame | undefined) => boolean;
  /** A fresh `MessageChannelMain`. */
  readonly createChannel: () => { readonly port1: Port; readonly port2: Port };
};

/** The broker: one control port per kernel utility. */
export type FieldSamplingBroker<Port extends BrokerPort> = {
  /**
   * Open a control channel for one kernel utility.
   *
   * @returns The utility's end, for its boot frame; main keeps the other end until the utility closes it.
   */
  connect(): Port;
  dispose(): void;
};

const readConnect = (value: unknown): number | undefined => {
  if (typeof value !== 'object' || value === null) {
    return undefined;
  }
  const { kind, id } = value as { readonly kind?: unknown; readonly id?: unknown };
  return kind === 'connect' && typeof id === 'number' && Number.isSafeInteger(id) ? id : undefined;
};

/**
 * Create main's field sampling broker and listen for windows that serve sampling.
 *
 * @param options - Electron seams.
 * @returns The broker.
 */
export const createFieldSamplingBroker = <Port extends BrokerPort>(
  options: FieldSamplingBrokerOptions<Port>,
): FieldSamplingBroker<Port> => {
  /** Windows that serve sampling, the most recent last. */
  const servers: Array<ServingWindow<Port>> = [];
  const onDestroyed = new Map<ServingWindow<Port>, () => void>();
  const controls = new Set<Port>();

  const stopServing = (server: ServingWindow<Port>): void => {
    const index = servers.indexOf(server);
    if (index === -1) {
      return;
    }
    servers.splice(index, 1);
    const listener = onDestroyed.get(server);
    onDestroyed.delete(server);
    if (listener !== undefined) {
      server.off('destroyed', listener);
    }
  };

  const onServe = (event: IpcEvent<Port>): void => {
    if (!options.isTrusted(event.senderFrame ?? undefined) || servers.includes(event.sender)) {
      return;
    }
    const server = event.sender;
    servers.push(server);
    const listener = (): void => {
      stopServing(server);
    };
    onDestroyed.set(server, listener);
    server.once('destroyed', listener);
  };

  const onStop = (event: IpcEvent<Port>): void => {
    stopServing(event.sender);
  };

  /** One channel between a utility and the latest serving window, or why there is none. */
  const connectTo = (control: Port, id: number): void => {
    const server = servers.findLast((candidate) => !candidate.isDestroyed());
    if (server === undefined) {
      const refusal: DesktopFieldSamplingConnection = {
        kind: 'unavailable',
        id,
        reason: 'no Tau window is open to sample this field.',
      };
      control.postMessage(refusal);
      return;
    }
    const { port1: windowEnd, port2: utilityEnd } = options.createChannel();
    server.postMessage(desktopFieldSamplingChannels.port, {}, [windowEnd]);
    const connected: DesktopFieldSamplingConnection = { kind: 'connected', id };
    control.postMessage(connected, [utilityEnd]);
  };

  options.ipcMain.on(desktopFieldSamplingChannels.serve, onServe);
  options.ipcMain.on(desktopFieldSamplingChannels.stop, onStop);

  return {
    connect: () => {
      const { port1: control, port2: utilityControl } = options.createChannel();
      controls.add(control);
      control.on('message', ({ data }) => {
        const id = readConnect(data);
        if (id !== undefined && controls.has(control)) {
          connectTo(control, id);
        }
      });
      control.on('close', () => {
        controls.delete(control);
      });
      control.start();
      return utilityControl;
    },
    dispose: () => {
      options.ipcMain.off(desktopFieldSamplingChannels.serve, onServe);
      options.ipcMain.off(desktopFieldSamplingChannels.stop, onStop);
      while (servers.length > 0) {
        stopServing(servers[0]!);
      }
      for (const control of controls) {
        control.close();
      }
      controls.clear();
    },
  };
};
