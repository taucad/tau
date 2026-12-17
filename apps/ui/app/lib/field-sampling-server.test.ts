// @vitest-environment node
import { MessageChannel } from 'node:worker_threads';
import type { MessagePort as NodeMessagePort } from 'node:worker_threads';

import { createFieldProgram } from '@taucad/field-core';
import type { FieldGpu, FieldGpuSampler } from '@taucad/field-core/gpu';
import type { DesktopFieldSamplerAnswer } from '@taucad/types/desktop-field-sampling';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { FieldSamplingPort, OpenFieldGpuSampler } from '#lib/field-sampling-server.js';
import { serveFieldSampling } from '#lib/field-sampling-server.js';

// The window's worker, over a real `MessageChannel` with a fake sampler in place of the GPU (this host has none). One
// row runs the real `createFieldGpuSampler` against a GPU entry with no adapter.

const program = createFieldProgram({
  code: 'fn m_field(p: vec3f) -> f32 { return length(p) - 10.0; }',
  entries: { field: 'm_field' },
  uniforms: [],
  bounds: { min: [-12, -12, -12], max: [12, 12, 12], quality: 'proven' },
  part: { id: 'part', name: 'Part' },
});
const grid = { origin: [-12, -12, -12], cell: 6, nodes: [5, 5, 5] } as const;

const ports: NodeMessagePort[] = [];

afterEach(() => {
  for (const port of ports.splice(0)) {
    port.close();
  }
});

/** A fake GPU sampler: it counts destroys and can hold its grid pass until released. */
const fakeOpen = () => {
  const destroyed = vi.fn();
  const gradients = vi.fn(async (points: Float32Array) => new Float32Array(points.length).fill(1));
  let release: (() => void) | undefined;
  let hold = false;
  const open = vi.fn<OpenFieldGpuSampler>(async (_program, { grid: jobGrid }) => {
    if (hold) {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
    }
    const sampler: FieldGpuSampler = {
      grid: jobGrid,
      values: new Float32Array(125).fill(2),
      time: 0,
      adapter: 'fake GPU',
      gradients,
      materials: async (points) => new Float32Array((points.length / 3) * 5),
      destroy: destroyed,
    };
    return sampler;
  });
  return {
    open,
    destroyed,
    gradients,
    holdNext: () => {
      hold = true;
    },
    release: () => release?.(),
  };
};

/** The utility's end of a channel the worker serves, and the answers it has read. */
const serve = (options: Parameters<typeof serveFieldSampling>[1]) => {
  const { port1: utility, port2: window } = new MessageChannel();
  ports.push(utility, window);
  const answers: DesktopFieldSamplerAnswer[] = [];
  utility.on('message', (message: DesktopFieldSamplerAnswer) => {
    answers.push(message);
  });
  const transfers: unknown[][] = [];
  const port: FieldSamplingPort = {
    postMessage: (message, transfer) => {
      transfers.push(transfer);
      window.postMessage(message, transfer as unknown as Parameters<NodeMessagePort['postMessage']>[1]);
    },
    addEventListener: (type: 'message' | 'close', listener: (event: MessageEvent) => void) => {
      window.addEventListener(type, listener as unknown as Parameters<NodeMessagePort['addEventListener']>[1]);
    },
    start: () => {
      window.start();
    },
  };
  serveFieldSampling(port, options);
  const answered = async (count: number) => {
    await vi.waitFor(() => {
      expect(answers).toHaveLength(count);
    });
    return answers;
  };
  return { utility, window, answers, transfers, answered };
};

describe('serveFieldSampling', () => {
  it('opens a job, transfers its values, answers its point passes and destroys it', async () => {
    const fake = fakeOpen();
    const gpu: FieldGpu = { requestAdapter: async () => undefined };
    const { utility, transfers, answered } = serve({ gpu, open: fake.open });

    utility.postMessage({ kind: 'open', id: 1, program, grid, time: 0 });
    const [opened] = await answered(1);

    expect(opened).toMatchObject({ kind: 'opened', id: 1, api: 'webgpu', adapter: 'fake GPU', time: 0 });
    expect((opened as { values: Float32Array }).values).toEqual(new Float32Array(125).fill(2));
    expect(transfers[0]).toHaveLength(1);
    expect(fake.open).toHaveBeenCalledWith(program, expect.objectContaining({ grid, time: 0, gpu }));

    utility.postMessage({ kind: 'gradients', id: 1, call: 1, points: new Float32Array([1, 2, 3]) });
    const answers = await answered(2);
    expect(answers[1]).toEqual({ kind: 'points', id: 1, call: 1, result: new Float32Array([1, 1, 1]) });
    expect(transfers[1]).toHaveLength(1);

    utility.postMessage({ kind: 'destroy', id: 1 });
    await vi.waitFor(() => {
      expect(fake.destroyed).toHaveBeenCalledOnce();
    });
    utility.postMessage({ kind: 'destroy', id: 1 });
    utility.postMessage({ kind: 'gradients', id: 1, call: 2, points: new Float32Array(3) });
    const late = await answered(3);
    expect(late[2]).toMatchObject({ kind: 'refused', id: 1, call: 2, code: 'GPU_FAILED' });
    expect(fake.destroyed).toHaveBeenCalledOnce();
  });

  it('refuses with GPU_UNAVAILABLE where this window has no adapter, through the real sampler', async () => {
    const { utility, answered } = serve({ gpu: { requestAdapter: async () => undefined } });

    utility.postMessage({ kind: 'open', id: 4, program, grid });

    const [refused] = await answered(1);
    expect(refused).toMatchObject({ kind: 'refused', id: 4, code: 'GPU_UNAVAILABLE' });
  });

  it('refuses a job whose program the field contract refuses, without opening it', async () => {
    const fake = fakeOpen();
    const { utility, answered } = serve({ gpu: undefined, open: fake.open });

    utility.postMessage({ kind: 'open', id: 2, program: { version: 9 }, grid });
    utility.postMessage({ kind: 'open', id: 3, program, grid: { origin: [0, 0], cell: 1, nodes: [1, 1, 1] } });

    const answers = await answered(2);
    expect(answers.map(({ id, kind }) => [id, kind])).toEqual([
      [2, 'refused'],
      [3, 'refused'],
    ]);
    expect(fake.open).not.toHaveBeenCalled();
  });

  it('stops a cancelled job, destroys it when it finishes opening and answers nothing for it', async () => {
    const fake = fakeOpen();
    const { utility, answers } = serve({ gpu: undefined, open: fake.open });
    fake.holdNext();

    utility.postMessage({ kind: 'open', id: 5, program, grid });
    await vi.waitFor(() => {
      expect(fake.open).toHaveBeenCalledOnce();
    });
    const { signal } = fake.open.mock.calls[0]![1];
    utility.postMessage({ kind: 'cancel', id: 5 });
    await vi.waitFor(() => {
      expect(signal?.aborted).toBe(true);
    });
    fake.release();

    await vi.waitFor(() => {
      expect(fake.destroyed).toHaveBeenCalledOnce();
    });
    expect(answers).toEqual([]);
  });

  it("frees every open job when the utility's end closes", async () => {
    const fake = fakeOpen();
    const { utility, answered } = serve({ gpu: undefined, open: fake.open });

    utility.postMessage({ kind: 'open', id: 6, program, grid });
    await answered(1);
    utility.close();

    await vi.waitFor(() => {
      expect(fake.destroyed).toHaveBeenCalledOnce();
    });
  });
});
