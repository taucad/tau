/**
 * The kernel utility's half of field sampling (go-live FLD-5). This process has no WebGPU, so the WGSL kernel's mesher
 * opens each job on a window's GPU (`createWgslKernel({ openFieldSampler })`). The boot frame carries a control port
 * (`applicationPortIndices.fieldSampling`); on the first job, and again after a window closes, the utility asks main
 * for a channel, and main hands it one end of a channel whose other end it gave the latest serving window. Jobs then
 * talk to that window directly.
 *
 * @module
 */
import { FieldGpuError } from '@taucad/field-core/gpu';
import { desktopFieldSamplingPortName } from '@taucad/types/desktop-field-sampling';
import type { DesktopFieldSamplerAnswer, DesktopFieldSamplerRequest } from '@taucad/types/desktop-field-sampling';
import type { WgslFieldSamplerOpener, WgslMeshSampler } from '@taucad/wgsl';

/** The part of a utility `MessagePortMain` the sampler uses. */
export type FieldSamplerPort = {
  on(
    event: 'message',
    listener: (event: { readonly data: unknown; readonly ports?: readonly unknown[] }) => void,
  ): unknown;
  on(event: 'close', listener: () => void): unknown;
  postMessage(message: unknown): void;
  start(): void;
};

/** An opener over this utility's control port, and the hook that hands it the port. */
export type PortFieldSampler = Readonly<{
  openFieldSampler: WgslFieldSamplerOpener;
  /**
   * Hand this process the control port the boot frame names. The first one wins.
   *
   * @param message - Any message from main, with the ports it carried; other frames are ignored.
   */
  receive: (message: Readonly<{ data: unknown; ports?: readonly unknown[] }>) => void;
}>;

/** What settles one request: a window's answer, `closed` when the channel closed under it, or `unreadable`. */
type Settle = (answer: DesktopFieldSamplerAnswer | 'closed' | 'unreadable') => void;

const closedMessage = 'the Tau window sampling this field closed; open a window and try again.';

const portIndexOf = (data: unknown): number | undefined => {
  const indices: unknown =
    typeof data === 'object' && data !== null ? Reflect.get(data, 'applicationPortIndices') : undefined;
  const index: unknown =
    typeof indices === 'object' && indices !== null ? Reflect.get(indices, desktopFieldSamplingPortName) : undefined;
  return typeof index === 'number' && Number.isSafeInteger(index) ? index : undefined;
};

const recordOf = (value: unknown): Readonly<Record<string, unknown>> | undefined =>
  typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : undefined;

/** The request a window's answer settles: `<job>:0` for opening, `<job>:<call>` for a point pass. */
const keyOf = (id: number, call = 0): string => `${String(id)}:${String(call)}`;

/** A window's answer, or `undefined` when it is malformed. */
const readAnswer = (value: unknown): DesktopFieldSamplerAnswer | undefined => {
  const answer = recordOf(value);
  const id = answer?.['id'];
  if (answer === undefined || typeof id !== 'number') {
    return undefined;
  }
  switch (answer['kind']) {
    case 'opened': {
      const { api, adapter, time, values } = answer;
      return (api === 'webgpu' || api === 'webgl2') &&
        typeof adapter === 'string' &&
        typeof time === 'number' &&
        values instanceof Float32Array
        ? { kind: 'opened', id, api, adapter, time, values }
        : undefined;
    }
    case 'points': {
      const { call, result } = answer;
      return typeof call === 'number' && result instanceof Float32Array
        ? { kind: 'points', id, call, result }
        : undefined;
    }
    case 'refused': {
      const { call, code, message } = answer;
      return (code === 'GPU_UNAVAILABLE' || code === 'GPU_FAILED') && typeof message === 'string'
        ? { kind: 'refused', id, code, message, ...(typeof call === 'number' ? { call } : {}) }
        : undefined;
    }
    default: {
      return undefined;
    }
  }
};

/**
 * Create the field sampler this utility's WGSL kernel meshes with.
 *
 * @returns The opener and its port hook.
 */
export const createPortFieldSampler = (): PortFieldSampler => {
  let control: FieldSamplerPort | undefined;
  let controlClosed = false;
  let nextConnect = 0;
  const connecting = new Map<number, (connection: FieldSamplerPort | Error) => void>();
  /** The live channel to a window, or the request for one. */
  let channel: Promise<FieldSamplerPort> | undefined;
  /** The port `channel` resolved with, until it closes. */
  let livePort: FieldSamplerPort | undefined;
  /** Open requests on each channel, by `keyOf`; a channel that closed has none and takes no more. */
  const requestsOf = new WeakMap<FieldSamplerPort, Map<string, Settle>>();
  let nextJob = 0;

  const receive: PortFieldSampler['receive'] = ({ data, ports }) => {
    const index = portIndexOf(data);
    const received = index === undefined ? undefined : (ports?.[index] as FieldSamplerPort | undefined);
    if (control !== undefined || received === undefined) {
      return;
    }
    control = received;
    control.on('message', ({ data: message, ports: carried }) => {
      const connection = recordOf(message);
      const id = connection?.['id'];
      const settle = typeof id === 'number' ? connecting.get(id) : undefined;
      if (connection === undefined || settle === undefined) {
        return;
      }
      connecting.delete(id as number);
      const port = carried?.[0] as FieldSamplerPort | undefined;
      const { kind, reason } = connection as Partial<Record<'kind' | 'reason', unknown>>;
      if (kind === 'connected' && port !== undefined) {
        settle(port);
      } else {
        settle(
          new Error(kind === 'unavailable' && typeof reason === 'string' ? reason : 'Tau answered with no channel.'),
        );
      }
    });
    control.on('close', () => {
      controlClosed = true;
      for (const settle of connecting.values()) {
        settle(new Error('Tau closed the field sampling channel.'));
      }
      connecting.clear();
    });
    control.start();
  };

  /** Listen on a channel main handed over; when it closes, every request on it is refused and the next job reconnects. */
  const adopt = (port: FieldSamplerPort): void => {
    livePort = port;
    const requests = new Map<string, Settle>();
    requestsOf.set(port, requests);
    port.on('message', ({ data }) => {
      const answer = readAnswer(data);
      if (answer === undefined) {
        // It cannot be matched to its request, whose job would otherwise wait forever: refuse every open one.
        const unreadable = [...requests.values()];
        requests.clear();
        for (const settle of unreadable) {
          settle('unreadable');
        }
        return;
      }
      const key = keyOf(answer.id, answer.kind === 'opened' ? 0 : answer.call);
      const settle = requests.get(key);
      requests.delete(key);
      settle?.(answer);
    });
    port.on('close', () => {
      if (livePort === port) {
        livePort = undefined;
        channel = undefined;
      }
      requestsOf.delete(port);
      for (const settle of requests.values()) {
        settle('closed');
      }
      requests.clear();
    });
    port.start();
  };

  const connect = async (): Promise<FieldSamplerPort> => {
    if (control === undefined || controlClosed) {
      throw new FieldGpuError('GPU_UNAVAILABLE', 'this Tau has no channel to a window that can sample fields.');
    }
    nextConnect += 1;
    const id = nextConnect;
    const answered = new Promise<FieldSamplerPort | Error>((resolve) => {
      connecting.set(id, resolve);
    });
    control.postMessage({ kind: 'connect', id });
    const connection = await answered;
    if (connection instanceof Error) {
      throw new FieldGpuError('GPU_UNAVAILABLE', connection.message);
    }
    return connection;
  };

  /** Connect and listen; a failed connect is not kept, so the next job asks again. */
  const connectAndAdopt = async (): Promise<FieldSamplerPort> => {
    try {
      const port = await connect();
      adopt(port);
      return port;
    } catch (error) {
      channel = undefined;
      throw error;
    }
  };

  /** The live channel, connecting when there is none. */
  const channelPort = async (): Promise<FieldSamplerPort> => {
    channel ??= connectAndAdopt();
    return channel;
  };

  /**
   * Post one request and wait for its answer. An abort tells the window to stop the job and rejects with the reason.
   *
   * @param exchange - The channel, the request, the key its answer carries and the job's signal.
   * @returns The answer.
   */
  const ask = async ({
    port,
    request,
    key,
    signal,
  }: Readonly<{
    port: FieldSamplerPort;
    request: DesktopFieldSamplerRequest;
    key: string;
    signal: AbortSignal | undefined;
  }>): Promise<DesktopFieldSamplerAnswer> => {
    const requests = requestsOf.get(port);
    if (requests === undefined) {
      throw new FieldGpuError('GPU_UNAVAILABLE', closedMessage);
    }
    return new Promise((resolve, reject) => {
      const onAbort = (): void => {
        requests.delete(key);
        port.postMessage({ kind: 'cancel', id: request.id });
        // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- the contract rejects with the signal's own reason.
        reject(signal?.reason);
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      requests.set(key, (answer) => {
        signal?.removeEventListener('abort', onAbort);
        if (answer === 'closed') {
          // The window closed or its renderer crashed: nothing serves this job any more.
          reject(new FieldGpuError('GPU_UNAVAILABLE', closedMessage));
        } else if (answer === 'unreadable') {
          port.postMessage({ kind: 'cancel', id: request.id });
          reject(new FieldGpuError('GPU_FAILED', 'the Tau window sent an answer this kernel cannot read.'));
        } else if (answer.kind === 'refused') {
          reject(new FieldGpuError(answer.code, answer.message));
        } else {
          resolve(answer);
        }
      });
      port.postMessage(request);
    });
  };

  const openFieldSampler: WgslFieldSamplerOpener = async (program, { grid, values, time, signal }) => {
    signal?.throwIfAborted();
    const port = await channelPort();
    signal?.throwIfAborted();
    nextJob += 1;
    const id = nextJob;
    const opened = await ask({
      port,
      request: {
        kind: 'open',
        id,
        program,
        grid,
        ...(values === undefined ? {} : { values }),
        ...(time === undefined ? {} : { time }),
      },
      key: keyOf(id),
      signal,
    });
    if (opened.kind !== 'opened') {
      port.postMessage({ kind: 'destroy', id });
      throw new FieldGpuError('GPU_FAILED', 'the Tau window answered out of order.');
    }
    let call = 0;
    const points =
      (kind: 'gradients' | 'materials') =>
      async (input: Float32Array): Promise<Float32Array> => {
        call += 1;
        const answer = await ask({ port, request: { kind, id, call, points: input }, key: keyOf(id, call), signal });
        if (answer.kind !== 'points') {
          throw new FieldGpuError('GPU_FAILED', 'the Tau window answered out of order.');
        }
        return answer.result;
      };
    const sampler = {
      grid,
      values: opened.values,
      time: opened.time,
      adapter: opened.adapter,
      gradients: points('gradients'),
      materials: points('materials'),
      destroy: () => {
        // A closed channel took the window's jobs with it.
        if (requestsOf.has(port)) {
          port.postMessage({ kind: 'destroy', id });
        }
      },
    };
    const result: WgslMeshSampler = opened.api === 'webgpu' ? { api: 'webgpu', sampler } : { api: 'webgl2', sampler };
    return result;
  };

  return { openFieldSampler, receive };
};

/** This utility's field sampler: the desktop runtime's WGSL kernel meshes with it, and the kernel host feeds it. */
export const desktopFieldSampler: PortFieldSampler = createPortFieldSampler();
