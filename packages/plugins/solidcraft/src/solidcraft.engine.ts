/**
 * The SolidCraft engine: upstream's Rust modelling engine as one WebAssembly module, from
 * `@taucad/solidcraft-wasm`. One module instance runs in a worker, holding one design at a time.
 */

import { compileWasmStreaming } from '@taucad/runtime/kernel';
import type { KernelServices } from '@taucad/runtime/kernel';
import type * as glueModule from '@taucad/solidcraft-wasm/engine';

/** One engine command, as `solidcraft-cli run` replays it. */
export type EngineCommand = Readonly<{ command: string; params: Readonly<Record<string, unknown>> }>;

/** A design as the commands that build it. Plain data, so a snapshot stores it and any engine rebuilds it. */
export type Design = Readonly<{ commands: readonly EngineCommand[] }>;

type EngineModule = typeof glueModule;

const wasmUrl = new URL(import.meta.resolve('@taucad/solidcraft-wasm/engine.wasm')).href;

/** The engine a worker's documents share. */
export class SolidcraftEngine {
  /**
   * Load the engine, fetching its glue and WebAssembly on first use.
   * @param services - The kernel's services, for a module the host compiled ahead.
   * @returns The loaded engine.
   */
  public static async load(services: Pick<KernelServices, 'getCompiledWasmModule'>): Promise<SolidcraftEngine> {
    const [glue, compiled] = await Promise.all([
      import('@taucad/solidcraft-wasm/engine'),
      services.getCompiledWasmModule(wasmUrl) ?? compileWasmStreaming(wasmUrl),
    ]);
    return new SolidcraftEngine(glue, compiled);
  }

  readonly #glue: EngineModule;
  readonly #compiled: WebAssembly.Module;
  #memory: WebAssembly.Memory;
  #session: glueModule.Engine | undefined;
  /** The design the live session holds; `undefined` while it holds none or a partly built one. */
  #held: Design | undefined;

  private constructor(glue: EngineModule, compiled: WebAssembly.Module) {
    this.#glue = glue;
    this.#compiled = compiled;
    this.#memory = glue.initSync({ module: compiled }).memory;
  }

  /**
   * Bytes of WebAssembly memory the engine holds.
   * @returns The memory size.
   */
  public get heapBytes(): number {
    return this.#memory.buffer.byteLength;
  }

  /**
   * Build a new design, replacing the one the engine holds.
   * @param author - Runs the design's commands.
   * @returns The design.
   */
  public async build(author: (run: EngineCommandRunner) => Promise<void>): Promise<Design> {
    this.#open();
    const commands: EngineCommand[] = [];
    await author((command, params) => {
      // The recorded copy drops `undefined` fields, exactly as the engine's JSON does.
      // oxlint-disable-next-line unicorn/prefer-structured-clone -- a structured clone keeps the `undefined` fields.
      const recorded = { command, params: JSON.parse(JSON.stringify(params)) as Record<string, unknown> };
      const reply = this.#execute(recorded);
      commands.push(recorded);
      return reply;
    });
    const design: Design = { commands };
    this.#held = design;
    return design;
  }

  /**
   * Run an export command on a design and take the file it writes, rebuilding the design when the engine holds another.
   * @param design - The design to export.
   * @param command - The export command; its `path` names the file.
   * @returns The file's bytes.
   */
  public export(
    design: Design,
    command: EngineCommand & { readonly params: { readonly path: string } },
  ): Uint8Array<ArrayBuffer> {
    if (this.#held !== design) {
      this.#open();
      for (const step of design.commands) {
        this.#execute(step);
      }
      this.#held = design;
    }
    this.#execute(command);
    return this.#guard((session) => new Uint8Array(session.takeFile(command.params.path)));
  }

  #open(): void {
    this.#held = undefined;
    this.#session?.free();
    this.#session = undefined;
    this.#session = new this.#glue.Engine();
  }

  #execute({ command, params }: EngineCommand): unknown {
    return this.#guard((session) => JSON.parse(session.execute(command, JSON.stringify(params))) as unknown);
  }

  /**
   * Call the live session. A Rust panic aborts the instance, whose memory is then unusable: a new instance takes its
   * place, so one failed model does not break the next.
   * @param call - The call to make.
   * @returns What it returns.
   */
  #guard<T>(call: (session: glueModule.Engine) => T): T {
    if (!this.#session) {
      throw new Error('The SolidCraft engine holds no design.');
    }
    try {
      return call(this.#session);
    } catch (error) {
      if (!(error instanceof WebAssembly.RuntimeError)) {
        throw error;
      }
      this.#held = undefined;
      this.#session = undefined;
      // oxlint-disable-next-line no-underscore-dangle -- the name wasm-bindgen generates.
      this.#glue.__wbg_reset_state();
      this.#memory = this.#glue.initSync({ module: this.#compiled }).memory;
      throw new Error('The SolidCraft engine stopped on this model.', { cause: error });
    }
  }
}

/** Runs one engine command and returns its reply. */
export type EngineCommandRunner = (command: string, params: Record<string, unknown>) => unknown;
