import { EventEmitter } from 'node:events';

import { createFieldProgram } from '@taucad/field-core';
import { FieldGpuError } from '@taucad/field-core/gpu';
import { describe, expect, it } from 'vitest';

import { createPortFieldSampler } from '#field-sampler-port.js';

// oxlint-disable-next-line unicorn/prefer-event-target -- Electron's ports are Node emitters.
class FakePort extends EventEmitter {
  public readonly posted: Array<Record<string, unknown>> = [];
  public started = false;
  public start(): void {
    this.started = true;
  }

  public postMessage(message: Record<string, unknown>): void {
    this.posted.push(message);
  }

  /** Answer as the other end would. */
  public answer(data: unknown, ports: FakePort[] = []): void {
    this.emit('message', { data, ports });
  }
}

const program = createFieldProgram({
  code: 'fn m_field(p: vec3f) -> f32 { return length(p) - 10.0; }',
  entries: { field: 'm_field' },
  uniforms: [],
  bounds: { min: [-12, -12, -12], max: [12, 12, 12], quality: 'proven' },
  part: { id: 'part', name: 'Part' },
});
const grid = { origin: [-12, -12, -12], cell: 6, nodes: [5, 5, 5] } as const;

/** A sampler whose boot frame carried `control` at the `fieldSampling` index. */
const samplerWith = (control: FakePort) => {
  const sampler = createPortFieldSampler();
  sampler.receive({
    data: { applicationPortIndices: { wgslValidation: 0, fieldSampling: 1 } },
    ports: [new FakePort(), control],
  });
  return sampler;
};

/** Main's side: answer the latest `connect` with a fresh channel, and return the utility's end of it. */
const connectWindow = (control: FakePort): FakePort => {
  const request = control.posted.at(-1)!;
  expect(request).toMatchObject({ kind: 'connect' });
  const channel = new FakePort();
  control.answer({ kind: 'connected', id: request['id'] }, [channel]);
  return channel;
};

/** Let the opener's awaits run. */
const settle = async (): Promise<void> => {
  await new Promise((resolve) => {
    setImmediate(resolve);
  });
};

describe('createPortFieldSampler', () => {
  it('refuses with GPU_UNAVAILABLE before the boot frame names a control port', async () => {
    const { openFieldSampler, receive } = createPortFieldSampler();
    receive({ data: { type: 'tau:native-kernels' } });

    const result = openFieldSampler(program, { grid });

    await expect(result).rejects.toBeInstanceOf(FieldGpuError);
    await expect(result).rejects.toMatchObject({ code: 'GPU_UNAVAILABLE' });
  });

  it("refuses with main's reason when no window serves, and asks again on the next job", async () => {
    const control = new FakePort();
    const { openFieldSampler } = samplerWith(control);

    const first = openFieldSampler(program, { grid });
    control.answer({ kind: 'unavailable', id: 1, reason: 'no Tau window is open to sample this field.' });

    await expect(first).rejects.toMatchObject({
      code: 'GPU_UNAVAILABLE',
      message: 'no Tau window is open to sample this field.',
    });
    const second = openFieldSampler(program, { grid });
    expect(control.posted).toEqual([
      { kind: 'connect', id: 1 },
      { kind: 'connect', id: 2 },
    ]);
    control.answer({ kind: 'unavailable', id: 2, reason: 'still none.' });
    await expect(second).rejects.toMatchObject({ code: 'GPU_UNAVAILABLE', message: 'still none.' });
  });

  it('opens a job on the window, runs its point passes and destroys it, on one channel for every job', async () => {
    const control = new FakePort();
    const { openFieldSampler } = samplerWith(control);
    const values = new Float32Array(125);

    const opening = openFieldSampler(program, { grid, time: 2 });
    const channel = connectWindow(control);
    await settle();
    expect(channel.started).toBe(true);
    expect(channel.posted).toEqual([{ kind: 'open', id: 1, program, grid, time: 2 }]);
    channel.answer({ kind: 'opened', id: 1, api: 'webgpu', adapter: 'window GPU', time: 2, values });
    const { api, sampler } = await opening;

    expect(api).toBe('webgpu');
    expect(sampler).toMatchObject({ grid, values, time: 2, adapter: 'window GPU' });
    const points = new Float32Array([1, 2, 3]);
    const gradients = sampler.gradients(points);
    expect(channel.posted.at(-1)).toEqual({ kind: 'gradients', id: 1, call: 1, points });
    const result = new Float32Array([0, 0, 1]);
    channel.answer({ kind: 'points', id: 1, call: 1, result });
    await expect(gradients).resolves.toBe(result);
    sampler.destroy();
    expect(channel.posted.at(-1)).toEqual({ kind: 'destroy', id: 1 });

    const second = openFieldSampler(program, { grid });
    await settle();
    expect(control.posted).toHaveLength(1);
    expect(channel.posted.at(-1)).toMatchObject({ kind: 'open', id: 2 });
    channel.answer({ kind: 'refused', id: 2, code: 'GPU_UNAVAILABLE', message: 'no adapter.' });
    await expect(second).rejects.toMatchObject({ code: 'GPU_UNAVAILABLE', message: 'no adapter.' });
  });

  it("refuses with the window's own code", async () => {
    const control = new FakePort();
    const { openFieldSampler } = samplerWith(control);

    const opening = openFieldSampler(program, { grid });
    const channel = connectWindow(control);
    await settle();
    channel.answer({ kind: 'refused', id: 1, code: 'GPU_FAILED', message: 'the device was lost.' });

    await expect(opening).rejects.toMatchObject({ code: 'GPU_FAILED', message: 'the device was lost.' });
  });

  it.each([
    ['empty, as Electron delivers one that transferred a buffer', undefined],
    ['malformed', { kind: 'opened', id: 1, api: 'webgpu', adapter: 'x', time: 0, values: [1, 2] }],
  ])('refuses the open job rather than waiting forever when an answer is %s', async (_case, answer) => {
    const control = new FakePort();
    const { openFieldSampler } = samplerWith(control);

    const opening = openFieldSampler(program, { grid });
    const channel = connectWindow(control);
    await settle();
    channel.answer(answer);

    await expect(opening).rejects.toMatchObject({
      code: 'GPU_FAILED',
      message: 'the Tau window sent an answer this kernel cannot read.',
    });
    expect(channel.posted.at(-1)).toEqual({ kind: 'cancel', id: 1 });
  });

  it('refuses every open job with GPU_UNAVAILABLE when the window closes, and reconnects for the next job', async () => {
    const control = new FakePort();
    const { openFieldSampler } = samplerWith(control);

    const opening = openFieldSampler(program, { grid });
    const channel = connectWindow(control);
    await settle();
    channel.emit('close');

    await expect(opening).rejects.toMatchObject({
      code: 'GPU_UNAVAILABLE',
      message: 'the Tau window sampling this field closed; open a window and try again.',
    });
    const next = openFieldSampler(program, { grid });
    expect(control.posted.at(-1)).toEqual({ kind: 'connect', id: 2 });
    control.answer({ kind: 'unavailable', id: 2, reason: 'no Tau window is open to sample this field.' });
    await expect(next).rejects.toMatchObject({ code: 'GPU_UNAVAILABLE' });
  });

  it("rejects with the signal's reason on abort, tells the window to cancel and ignores its late answer", async () => {
    const control = new FakePort();
    const { openFieldSampler } = samplerWith(control);
    const controller = new AbortController();
    const reason = new DOMException('superseded', 'AbortError');

    const opening = openFieldSampler(program, { grid, signal: controller.signal });
    const channel = connectWindow(control);
    await settle();
    controller.abort(reason);

    await expect(opening).rejects.toBe(reason);
    expect(channel.posted.at(-1)).toEqual({ kind: 'cancel', id: 1 });
    channel.answer({ kind: 'opened', id: 1, api: 'webgpu', adapter: 'x', time: 0, values: new Float32Array(125) });
    expect(channel.posted).toHaveLength(2);
  });
});
