import { EventEmitter } from 'node:events';

import { describe, expect, it } from 'vitest';

import { createPortShaderCompiler } from '#wgsl-validation-port.js';

// oxlint-disable-next-line unicorn/prefer-event-target -- Electron's ports are Node emitters.
class FakePort extends EventEmitter {
  public readonly posted: unknown[] = [];
  public started = false;
  public start(): void {
    this.started = true;
  }

  public postMessage(message: unknown): void {
    this.posted.push(message);
  }
}

const bootFrame = (port: FakePort) => ({
  data: { taucadRuntime: true, runtimePortIndex: 0, applicationPortIndices: { wgslValidation: 1 } },
  ports: [new FakePort(), port],
});

describe('createPortShaderCompiler', () => {
  it('refuses with a reason before the boot frame names a port', async () => {
    const { compileShader, receive } = createPortShaderCompiler();
    receive({ data: { type: 'tau:native-kernels' } });

    await expect(compileShader('fn f() {}')).rejects.toThrow('no channel to a window that can validate WGSL');
  });

  it("posts each module on the boot frame's port and resolves with the window's messages", async () => {
    const port = new FakePort();
    const { compileShader, receive } = createPortShaderCompiler();
    receive(bootFrame(port));
    receive(bootFrame(new FakePort()));

    const first = compileShader('a');
    const second = compileShader('b');
    expect(port.started).toBe(true);
    expect(port.posted).toEqual([
      { id: 1, code: 'a' },
      { id: 2, code: 'b' },
    ]);
    const messages = [{ type: 'error', message: 'bad', lineNum: 3, linePos: 4 }];
    port.emit('message', { data: { id: 2, unavailable: 'no WebGPU adapter is available' } });
    port.emit('message', { data: { id: 1, messages } });
    port.emit('message', { data: { id: 7, messages: [] } });

    await expect(first).resolves.toEqual(messages);
    await expect(second).rejects.toThrow('no WebGPU adapter is available');
  });

  it('rejects what is pending, and every later module, once main closes the port', async () => {
    const port = new FakePort();
    const { compileShader, receive } = createPortShaderCompiler();
    receive(bootFrame(port));
    const pending = compileShader('a');
    port.emit('close');

    await expect(pending).rejects.toThrow('closed the validation channel');
    await expect(compileShader('b')).rejects.toThrow('no channel');
  });
});
