/**
 * WGSL validation for the kernel utilities (WGSL kernel on desktop, go-live FLD-3). A kernel utility is a Node process
 * with no WebGPU, so its WGSL kernel validates through a window: each utility gets one port in its boot frame, and main
 * hands each module on it to the most recent window that serves validation, whose Chromium compiles it with Tint.
 * Main runs no shader compiler and keeps no module text.
 */
import { desktopWgslValidationChannels } from '@taucad/types/desktop-wgsl-validation';
import type {
  DesktopWgslCompilationMessage,
  DesktopWgslValidationAnswer,
  DesktopWgslValidationRequest,
  DesktopWgslValidationResponse,
} from '@taucad/types/desktop-wgsl-validation';

import type { SenderFrame } from '#main/navigation-policy.js';

/** How long a window has to compile one module before the kernel refuses it as not validated. */
const answerDeadlineMilliseconds = 20_000;
/** The largest module main relays; a field module is capped far below this by the field contract. */
const maxCodeLength = 8 * 1024 * 1024;

/** The part of `WebContents` the relay uses. */
type ServingWindow = {
  send(channel: string, payload: unknown): void;
  isDestroyed(): boolean;
  once(event: 'destroyed', listener: () => void): unknown;
  off(event: 'destroyed', listener: () => void): unknown;
};

// oxlint-disable-next-line typescript/no-restricted-types -- Electron reports a missing sender frame as `null`.
type IpcEvent = { readonly sender: ServingWindow; readonly senderFrame?: SenderFrame | null };

/** The part of `ipcMain` the relay uses. */
type IpcMainLike = {
  on(channel: string, listener: (event: IpcEvent, payload?: unknown) => void): unknown;
  off(channel: string, listener: (event: IpcEvent, payload?: unknown) => void): unknown;
};

/** The part of `MessagePortMain` the relay uses. */
type RelayPort = {
  on(event: 'message', listener: (event: { readonly data: unknown }) => void): unknown;
  on(event: 'close', listener: () => void): unknown;
  postMessage(message: unknown): void;
  start(): void;
  close(): void;
};

/** Electron seams, injectable for tests. */
export type WgslValidationRelayOptions<Port extends RelayPort> = {
  readonly ipcMain: IpcMainLike;
  /** Whether a frame is the app's own top-level document (`isTrustedSender`). */
  readonly isTrusted: (frame: SenderFrame | undefined) => boolean;
  /** A fresh `MessageChannelMain`. */
  readonly createChannel: () => { readonly port1: Port; readonly port2: Port };
  readonly answerDeadlineMilliseconds?: number;
};

/** The relay: one port per kernel utility. */
export type WgslValidationRelay<Port extends RelayPort> = {
  /**
   * Open a validation channel for one kernel utility.
   *
   * @returns The utility's end, for its boot frame; main keeps the other end until the utility closes it.
   */
  connect(): Port;
  dispose(): void;
};

const messageTypes = new Set(['error', 'warning', 'info']);

/** The value as a record of unknown fields, or `undefined` when it is not an object. */
const recordOf = (value: unknown): Readonly<Record<string, unknown>> | undefined =>
  typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : undefined;

const isCompilationMessage = (value: unknown): value is DesktopWgslCompilationMessage => {
  const message = recordOf(value);
  return (
    message !== undefined &&
    messageTypes.has(message['type'] as string) &&
    typeof message['message'] === 'string' &&
    Number.isSafeInteger(message['lineNum']) &&
    Number.isSafeInteger(message['linePos'])
  );
};

/**
 * Read a window's answer, keeping only the fields the kernel reads.
 *
 * @param value - What the renderer sent.
 * @returns The answer, or `undefined` for a malformed one.
 */
export const readWgslValidationAnswer = (value: unknown): DesktopWgslValidationAnswer | undefined => {
  const answer = recordOf(value);
  const unavailable = answer?.['unavailable'];
  if (typeof unavailable === 'string') {
    return { unavailable };
  }
  const messages = answer?.['messages'];
  if (!Array.isArray(messages) || !messages.every((message) => isCompilationMessage(message))) {
    return undefined;
  }
  return {
    messages: messages.map(({ type, message, lineNum, linePos }) => ({ type, message, lineNum, linePos })),
  };
};

const readRequest = (value: unknown): DesktopWgslValidationRequest | undefined => {
  const request = recordOf(value);
  const id = request?.['id'];
  const code = request?.['code'];
  return typeof id === 'number' && Number.isSafeInteger(id) && typeof code === 'string' && code.length <= maxCodeLength
    ? { id, code }
    : undefined;
};

/**
 * Create main's WGSL validation relay and listen for windows that serve validation.
 *
 * @param options - Electron seams.
 * @returns The relay.
 */
export const createWgslValidationRelay = <Port extends RelayPort>(
  options: WgslValidationRelayOptions<Port>,
): WgslValidationRelay<Port> => {
  const deadline = options.answerDeadlineMilliseconds ?? answerDeadlineMilliseconds;
  /** Windows that serve validation, the most recent last. */
  const servers: ServingWindow[] = [];
  const pending = new Map<
    number,
    { readonly server: ServingWindow; readonly settle: (answer: DesktopWgslValidationAnswer) => void }
  >();
  const ports = new Set<Port>();
  let nextRequestId = 0;

  const settleFor = (server: ServingWindow, answer: DesktopWgslValidationAnswer): void => {
    for (const request of pending.values()) {
      if (request.server === server) {
        request.settle(answer);
      }
    }
  };

  /** Each serving window's `destroyed` listener, so a window that stops serving leaves nothing behind. */
  const onDestroyed = new Map<ServingWindow, () => void>();

  const stopServing = (server: ServingWindow, reason: string): void => {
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
    settleFor(server, { unavailable: reason });
  };

  const onServe = (event: IpcEvent): void => {
    if (!options.isTrusted(event.senderFrame ?? undefined) || servers.includes(event.sender)) {
      return;
    }
    const server = event.sender;
    servers.push(server);
    const listener = (): void => {
      stopServing(server, 'the Tau window validating it closed.');
    };
    onDestroyed.set(server, listener);
    server.once('destroyed', listener);
  };

  const onStop = (event: IpcEvent): void => {
    stopServing(event.sender, 'the Tau window validating it stopped serving validation.');
  };

  const onAnswer = (event: IpcEvent, payload?: unknown): void => {
    const { requestId, answer } = (payload ?? {}) as { requestId?: unknown; answer?: unknown };
    const request = typeof requestId === 'number' ? pending.get(requestId) : undefined;
    if (request?.server !== event.sender) {
      return;
    }
    request.settle(readWgslValidationAnswer(answer) ?? { unavailable: 'the Tau window answered with no result.' });
  };

  const ask = async (code: string): Promise<DesktopWgslValidationAnswer> => {
    const server = servers.findLast((candidate) => !candidate.isDestroyed());
    if (server === undefined) {
      return { unavailable: 'no Tau window is open to validate it with WebGPU.' };
    }
    nextRequestId += 1;
    const requestId = nextRequestId;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        pending.get(requestId)?.settle({ unavailable: 'the Tau window did not answer in time.' });
      }, deadline);
      pending.set(requestId, {
        server,
        settle: (answer) => {
          clearTimeout(timer);
          pending.delete(requestId);
          resolve(answer);
        },
      });
      server.send(desktopWgslValidationChannels.request, { requestId, code });
    });
  };

  options.ipcMain.on(desktopWgslValidationChannels.serve, onServe);
  options.ipcMain.on(desktopWgslValidationChannels.answer, onAnswer);
  options.ipcMain.on(desktopWgslValidationChannels.stop, onStop);

  return {
    connect: () => {
      const { port1, port2 } = options.createChannel();
      ports.add(port1);
      port1.on('message', ({ data }) => {
        const request = readRequest(data);
        if (request === undefined) {
          /* A request with an id still gets an answer, so the kernel refuses the module instead of waiting on it. */
          const id = recordOf(data)?.['id'];
          if (typeof id === 'number' && Number.isSafeInteger(id)) {
            port1.postMessage({ id, unavailable: 'the module is not text or is too large to validate.' });
          }
          return;
        }
        // async-iife: bootstrap -- an Electron port listener cannot return the answer's settlement.
        void (async (): Promise<void> => {
          const response: DesktopWgslValidationResponse = { id: request.id, ...(await ask(request.code)) };
          if (ports.has(port1)) {
            port1.postMessage(response);
          }
        })();
      });
      port1.on('close', () => {
        ports.delete(port1);
      });
      port1.start();
      return port2;
    },
    dispose: () => {
      options.ipcMain.off(desktopWgslValidationChannels.serve, onServe);
      options.ipcMain.off(desktopWgslValidationChannels.answer, onAnswer);
      options.ipcMain.off(desktopWgslValidationChannels.stop, onStop);
      for (const request of pending.values()) {
        request.settle({ unavailable: 'Tau is closing.' });
      }
      for (const port of ports) {
        port.close();
      }
      ports.clear();
    },
  };
};
