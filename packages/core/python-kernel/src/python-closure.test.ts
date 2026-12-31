import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join, win32 } from 'node:path';

import type { NativeSandboxCommand, NativeSandboxCommandResult } from '@taucad/native-process-core';
import type { ClosureReceipt, InstalledFile, SealClosureInput } from '@taucad/runtime/preparation/node';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  createPythonSeal,
  describeWindowsPaths,
  pythonInterpreterPath,
  pythonLaunchSet,
  pythonOptionsFromClosure,
  shippedBytecodeExclusion,
  windowsDenialPaths,
} from '#python-closure.js';
import { pythonKernelOptionsSchema } from '#python-kernel.js';
import type { PythonKernelWorker } from '#python-kernel.js';

const worker: PythonKernelWorker = {
  kernelId: 'example',
  kernelName: 'Example',
  workerModules: ['example_worker.py', 'helpers.py'],
};

const hex = (digit: string): string => digit.repeat(64);
const row = (path: string, digit: string, mode = 0o644): InstalledFile => ({
  path,
  byteLength: 1,
  sha256: hex(digit),
  mode,
  dependencyFile: 'wheel',
});

const target = { runtime: 'native', os: 'linux', arch: 'x64', libc: 'glibc' } as const;

const receiptOf = (files: readonly InstalledFile[]): ClosureReceipt => ({
  package: '@taucad/example',
  dependency: 'engine',
  target,
  selection: {
    host: { os: 'linux', arch: 'x64', libc: 'glibc', translated: false, wasm: { threads: true } },
    candidates: [target],
    emulated: false,
  },
  root: '/store/closures/sha256/abc',
  closureIntegrity: 'sha256-AAAA',
  treeIntegrity: 'sha256-BBBB',
  files,
  dependencyFiles: [],
  preparedAt: '2026-10-15T00:00:00.000Z',
  tauVersion: '0.0.0',
});

/* The interpreter where this host's closures carry it: the mapping reads the host's own path. */
const interpreter = pythonInterpreterPath();

const closureFiles = [
  row(interpreter, 'a', 0o755),
  row('tau-worker/example_worker.py', 'b'),
  row('tau-worker/helpers.py', 'c'),
  row('tau-worker/tau_kernel/analyzer.py', 'd'),
  row('tau-worker/tau_kernel/authoring.py', 'd'),
  row('tau-worker/tau_kernel/glb.py', 'e'),
  row('tau-worker/tau_kernel/model.py', 'f'),
  row('tau-worker/tau_kernel/protocol.py', '1'),
  row('tau-worker/taucad/params.py', '1'),
];

const root = '/store/closures/sha256/abc';

describe('pythonOptionsFromClosure', () => {
  it('should map a sealed closure to options the kernel schema accepts', () => {
    const options = pythonOptionsFromClosure(worker)(receiptOf(closureFiles));

    expect(pythonKernelOptionsSchema({ supportModules: ['helpers.py'] }).parse({ closure: options })).toEqual({
      closure: {
        pythonExecutable: join(root, ...interpreter.split('/')),
        pythonSha256: hex('a'),
        workerPath: join(root, 'tau-worker', 'example_worker.py'),
        workerSha256: hex('b'),
        supportFiles: [
          { path: join(root, 'tau-worker', 'helpers.py'), sha256: hex('c') },
          { path: join(root, 'tau-worker', 'tau_kernel', 'analyzer.py'), sha256: hex('d') },
          { path: join(root, 'tau-worker', 'tau_kernel', 'authoring.py'), sha256: hex('d') },
          { path: join(root, 'tau-worker', 'tau_kernel', 'glb.py'), sha256: hex('e') },
          { path: join(root, 'tau-worker', 'tau_kernel', 'model.py'), sha256: hex('f') },
          { path: join(root, 'tau-worker', 'tau_kernel', 'protocol.py'), sha256: hex('1') },
          { path: join(root, 'tau-worker', 'taucad', 'params.py'), sha256: hex('1') },
        ],
        runtimePath: root,
      },
      requestTimeout: 0,
      maxArtifactBytes: Number.MAX_SAFE_INTEGER,
    });
  });

  it('should name the interpreter and every worker module as its launch set, and map its launch index alike', () => {
    const full = receiptOf([...closureFiles, row('python/lib/python3.13/os.py', 'e')]);
    const launchSet = pythonLaunchSet(worker)();
    const index = { ...full, files: full.files.filter(({ path }) => launchSet.includes(path)) };

    expect(launchSet.toSorted()).toEqual(closureFiles.map(({ path }) => path).toSorted());
    expect(pythonOptionsFromClosure(worker)(index)).toEqual(pythonOptionsFromClosure(worker)(full));
  });

  it('should refuse a closure without a worker module, naming the prepare command', () => {
    expect(() => pythonOptionsFromClosure(worker)(receiptOf(closureFiles.slice(0, 3)))).toThrow(
      /has no tau-worker\/tau_kernel\/analyzer\.py.*tau prepare example --verify/u,
    );
  });
});

describe('createPythonSeal', () => {
  const roots: string[] = [];

  afterEach(() => {
    for (const directory of roots.splice(0)) {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  const shippedBytecode = 'python/lib/python3.13/encodings/__pycache__/aliases.cpython-313.pyc';

  const closure = (paths: readonly string[]): SealClosureInput => {
    /* The long path, as the seal's own `realpath` reads it (a runner's temporary folder has an 8.3 name). */
    const directory = realpathSync.native(mkdtempSync(join(tmpdir(), 'tau-python-seal-test-')));
    roots.push(directory);
    for (const path of paths) {
      const file = join(directory, ...path.split('/'));
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, 'x');
    }
    const scratch = realpathSync.native(mkdtempSync(join(tmpdir(), 'tau-python-seal-scratch-')));
    roots.push(scratch);
    return {
      package: '@taucad/example',
      dependency: 'engine',
      target,
      root: directory,
      scratch,
      files: paths.map((path) => row(path, 'e')),
      signal: new AbortController().signal,
    };
  };

  const exited = (exitCode: number | undefined, stderr = '', signal?: NodeJS.Signals): NativeSandboxCommandResult => ({
    exitCode,
    signal,
    stdout: '',
    stderr,
  });

  type Step = (command: NativeSandboxCommand) => NativeSandboxCommandResult;

  const runner = (steps: readonly Step[]) => {
    const commands: NativeSandboxCommand[] = [];
    const run = async (command: NativeSandboxCommand): Promise<NativeSandboxCommandResult> => {
      commands.push(command);
      const step = steps[commands.length - 1];
      if (step === undefined) {
        throw new Error(`Unexpected command ${commands.length}`);
      }
      return step(command);
    };
    return { commands, run };
  };

  const compileInto =
    (directory: string, added: string): Step =>
    () => {
      const file = join(directory, ...added.split('/'));
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, 'bytecode');
      return exited(0);
    };

  const seal = (run: ReturnType<typeof runner>['run'], compileall?: boolean, platform: NodeJS.Platform = 'linux') =>
    createPythonSeal(
      { worker, selfTestImports: ['example', 'numpy'], ...(compileall === undefined ? {} : { compileall }) },
      run,
      platform,
    );

  it('should compile once in the sandbox, skip shipped bytecode and prove the closure imports', async () => {
    const input = closure(['python/bin/python3', 'python/lib/python3.13/encodings/aliases.py', shippedBytecode]);
    const { commands, run } = runner([
      compileInto(input.root, 'python/lib/python3.13/__pycache__/os.cpython-313.pyc'),
      () => exited(0),
    ]);

    await expect(seal(run)(input)).resolves.toBeUndefined();

    const [compile, selfTest] = commands;
    const python = join(input.root, 'python', 'bin', 'python3');
    expect(compile).toMatchObject({
      executablePath: python,
      executableSha256: hex('e'),
      readablePaths: [input.root],
      writablePath: input.root,
      workingDirectory: input.root,
      commandId: 'Example compileall#engine',
      signal: input.signal,
    });
    expect(compile!.arguments).toEqual([
      '-I',
      '-B',
      '-m',
      'compileall',
      '-q',
      '-f',
      '-j',
      '1',
      '-o',
      '0',
      '--invalidation-mode',
      'unchecked-hash',
      '-s',
      input.root,
      '-e',
      input.root,
      '-x',
      shippedBytecodeExclusion(input.root, ['python/lib/python3.13/encodings/aliases.py']),
      input.root,
    ]);
    expect(selfTest).toMatchObject({
      executablePath: python,
      executableSha256: hex('e'),
      arguments: ['-I', '-B', '-c', 'import example, numpy'],
      readablePaths: [input.root],
      commandId: 'Example self-test#engine',
    });
    expect(selfTest!.writablePath).not.toBe(input.root);
    expect(selfTest!.writablePath).toContain('tau-example-seal-');
    expect(dirname(selfTest!.writablePath)).toBe(input.scratch);
    expect(selfTest!.workingDirectory).toBe(selfTest!.writablePath);
    expect(existsSync(selfTest!.writablePath)).toBe(false);
  });

  it('should compile on Windows with a staged copy of the interpreter outside the closure it writes', async () => {
    const input = closure([
      'python/python.exe',
      'python/python313.dll',
      'python/vcruntime140.dll',
      'python/Lib/os.py',
      'python/DLLs/_socket.pyd',
    ]);
    let staged: { readonly names: readonly string[]; readonly pth: string } | undefined;
    const { commands, run } = runner([
      (command) => {
        const directory = dirname(command.executablePath);
        staged = {
          names: readdirSync(directory).toSorted(),
          pth: readFileSync(join(directory, 'python._pth'), 'utf8'),
        };
        return compileInto(input.root, 'python/Lib/__pycache__/os.cpython-313.pyc')(command);
      },
      () => exited(0),
    ]);

    await expect(seal(run, undefined, 'win32')(input)).resolves.toBeUndefined();

    const [compile, selfTest] = commands;
    const compiler = dirname(compile!.executablePath);
    expect(compiler).toContain('tau-example-compile-');
    expect(dirname(compiler)).toBe(input.scratch);
    expect(compile).toMatchObject({
      executableSha256: hex('e'),
      readablePaths: [compiler],
      writablePath: input.root,
    });
    expect(compile!.arguments.at(-2)).toBe(shippedBytecodeExclusion(input.root, [], ['python/tcl']));
    expect(staged).toEqual({
      names: ['python._pth', 'python.exe', 'python313.dll', 'vcruntime140.dll'],
      pth: `${join(input.root, 'python', 'Lib')}\r\n${join(input.root, 'python', 'DLLs')}\r\n`,
    });
    expect(existsSync(compiler)).toBe(false);
    expect(selfTest).toMatchObject({
      executablePath: join(input.root, 'python', 'python.exe'),
      executableSha256: hex('e'),
      readablePaths: [input.root],
    });
  });

  describe('the descriptors a refused Windows compile records', () => {
    const root = String.raw`C:\Users\person\AppData\Roaming\Tau Staging\config\dependencies\tmp\a1\0`;

    it('should name the denied file and each folder up to the closure root, the standard library, and the root up to user data', () => {
      const output = String.raw`PermissionError: [Errno 13] Permission denied: 'C:\\Users\\person\\AppData\\Roaming\\Tau Staging\\config\\dependencies\\tmp\\a1\\0\\python\\Lib\\types.py'`;

      expect(windowsDenialPaths(root, output)).toEqual([
        `${root}\\python\\Lib\\types.py`,
        `${root}\\python\\Lib`,
        `${root}\\python`,
        `${root}\\python\\Lib\\encodings`,
        root,
        String.raw`C:\Users\person\AppData\Roaming\Tau Staging\config\dependencies\tmp\a1`,
        String.raw`C:\Users\person\AppData\Roaming\Tau Staging\config\dependencies\tmp`,
        String.raw`C:\Users\person\AppData\Roaming\Tau Staging\config\dependencies`,
        String.raw`C:\Users\person\AppData\Roaming\Tau Staging\config`,
        String.raw`C:\Users\person\AppData\Roaming\Tau Staging`,
      ]);
    });

    it('should name only the standard library and the root up to user data when no file is named', () => {
      expect(windowsDenialPaths(root, 'LookupError: no codec search functions registered')).toEqual([
        `${root}\\python\\Lib\\encodings`,
        `${root}\\python\\Lib`,
        root,
        String.raw`C:\Users\person\AppData\Roaming\Tau Staging\config\dependencies\tmp\a1`,
        String.raw`C:\Users\person\AppData\Roaming\Tau Staging\config\dependencies\tmp`,
        String.raw`C:\Users\person\AppData\Roaming\Tau Staging\config\dependencies`,
        String.raw`C:\Users\person\AppData\Roaming\Tau Staging\config`,
        String.raw`C:\Users\person\AppData\Roaming\Tau Staging`,
      ]);
    });

    it('should name the last traced module and a missing module folder up to the closure root for a refused import', () => {
      const site = `${root}\\python\\Lib\\site-packages`;
      // Route qualification run 46861860425: the import self-test could not list fontTools and named the package missing.
      const output = [
        String.raw`Failed to find real location of ${root}\python\python.exe`,
        'Traceback (most recent call last):',
        '  File "<string>", line 1, in <module>',
        `  File "${site}\\build123d\\__init__.py", line 3, in <module>`,
        `  File "${site}\\build123d\\text.py", line 20, in <module>`,
        "ModuleNotFoundError: No module named 'fontTools.ttLib'",
      ].join('\r\n');

      expect(windowsDenialPaths(root, output)).toEqual([
        `${site}\\build123d\\text.py`,
        `${site}\\build123d`,
        site,
        `${root}\\python\\Lib`,
        `${root}\\python`,
        `${site}\\fontTools\\ttLib\\__init__.py`,
        `${site}\\fontTools\\ttLib`,
        `${site}\\fontTools`,
        `${root}\\python\\Lib\\encodings`,
        root,
        String.raw`C:\Users\person\AppData\Roaming\Tau Staging\config\dependencies\tmp\a1`,
        String.raw`C:\Users\person\AppData\Roaming\Tau Staging\config\dependencies\tmp`,
        String.raw`C:\Users\person\AppData\Roaming\Tau Staging\config\dependencies`,
        String.raw`C:\Users\person\AppData\Roaming\Tau Staging\config`,
        String.raw`C:\Users\person\AppData\Roaming\Tau Staging`,
      ]);
    });

    it('should append what the describer reports to a refused Windows import self-test', async () => {
      const paths: Array<readonly string[]> = [];
      const describeDenial = async (named: readonly string[]): Promise<string> => {
        paths.push(named);
        return '[{"path":"y","sddl":"D:(A;;FA;;;SY)"}]';
      };
      const input = closure(['python/python.exe']);
      const { run } = runner([() => exited(0), () => exited(1, "ModuleNotFoundError: No module named 'example'")]);

      await expect(
        createPythonSeal({ worker, selfTestImports: ['example'], describeDenial }, run, 'win32')(input),
      ).rejects.toMatchObject({
        code: 'EXTRACTION_REFUSED',
        message: expect.stringMatching(
          /does not import on this host[\s\S]*\nWindows descriptors: \[\{"path":"y","sddl":"D:\(A;;FA;;;SY\)"\}\]$/u,
        ) as string,
      });
      expect(paths).toHaveLength(1);
      expect(paths[0]).toContain(
        win32.join(realpathSync(input.root), 'python', 'Lib', 'site-packages', 'example', '__init__.py'),
      );
    });

    it('should append what the describer reports to a Windows refusal, before the staging is removed', async () => {
      const paths: Array<readonly string[]> = [];
      const describeDenial = async (named: readonly string[]): Promise<string> => {
        paths.push(named);
        return '[{"path":"x","sddl":"D:(A;;FA;;;SY)"}]';
      };
      const { run } = runner([() => exited(1, 'LookupError: no codec search functions registered')]);
      const input = closure(['python/python.exe']);

      await expect(
        createPythonSeal({ worker, selfTestImports: ['example'], describeDenial }, run, 'win32')(input),
      ).rejects.toMatchObject({
        code: 'EXTRACTION_REFUSED',
        message: expect.stringMatching(
          /\nWindows descriptors: \[\{"path":"x","sddl":"D:\(A;;FA;;;SY\)"\}\]$/u,
        ) as string,
      });
      expect(paths).toHaveLength(1);
      expect(paths[0]).toContain(realpathSync(input.root));
    });

    it('should not describe anything off Windows', async () => {
      const describeDenial = vi.fn(async (): Promise<string> => '[]');
      const { run } = runner([() => exited(1, 'boom')]);

      await expect(
        createPythonSeal(
          { worker, selfTestImports: ['example'], describeDenial },
          run,
          'linux',
        )(closure(['python/bin/python3'])),
      ).rejects.toThrow(/exited 1: boom$/u);
      expect(describeDenial).not.toHaveBeenCalled();
    });
  });

  describe.runIf(process.platform === 'win32')('the Windows describer, on Windows', () => {
    const local = process.env['LOCALAPPDATA'];

    afterEach(() => {
      process.env['LOCALAPPDATA'] = local;
    });

    // The system's PowerShell starts cold for each description.
    it(
      'should report whether each path exists with its descriptor, and every live launch in the ledger with its roots',
      { timeout: 150_000 },
      async () => {
        const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'tau-describe-')));
        try {
          process.env['LOCALAPPDATA'] = join(base, 'local');
          const ledger = join(base, 'local', 'Tau', 'windows-sandbox', 'live');
          mkdirSync(ledger, { recursive: true });
          const journal = join(base, 'shell.acl.json');
          const userData = join(base, 'user-data');
          const lines = [
            { kind: 'header', version: 7, launcherPid: 4242, packageName: 'tau.sandbox.a' },
            { kind: 'root', path: join(base, 'home'), sddl: 'D:', account: true, labeled: true },
            { kind: 'child', path: join(base, 'home', 'file'), sddl: 'D:' },
            { kind: 'root', path: userData, sddl: 'D:', group: true },
            { kind: 'end', roots: 2, children: 1 },
          ];
          writeFileSync(journal, `${lines.map((line) => JSON.stringify(line)).join('\n')}\n`);
          writeFileSync(join(ledger, 'tau.sandbox.a.journal'), journal);
          const present = join(base, 'present.py');
          writeFileSync(present, 'x = 1\n');

          /* A closure with one folder left protected, as a failed seal on a hosted runner leaves them. */
          const closureRoot = join(base, 'closure');
          mkdirSync(join(closureRoot, 'python', 'Lib', 'OCP'), { recursive: true });
          writeFileSync(join(closureRoot, 'python', 'Lib', 'OCP', '__init__.py'), '');
          const protect = spawnSync('icacls', [join(closureRoot, 'python', 'Lib', 'OCP'), '/inheritance:d'], {
            encoding: 'utf8',
          });

          expect(protect.status).toBe(0);
          const raw = await describeWindowsPaths([present, join(base, 'missing')], closureRoot);

          expect(raw).toMatch(/^\{/u);
          const described = JSON.parse(raw) as {
            paths: Array<Record<string, unknown>>;
            live: Array<Record<string, unknown>>;
            protected: Record<string, unknown>;
          };

          expect(described.paths).toEqual([
            expect.objectContaining({ path: present, sddl: expect.stringMatching(/^O:/u) as string }),
            expect.objectContaining({ path: join(base, 'missing'), exists: false }),
          ]);
          expect(described.live).toEqual([
            {
              launch: 'tau.sandbox.a',
              launcherPid: 4242,
              journal,
              roots: [
                { path: join(base, 'home'), group: false, account: true, labeled: true },
                { path: userData, group: true, account: false, labeled: false },
              ],
            },
          ]);
          expect(described.protected).toEqual({
            root: closureRoot,
            scanned: 4,
            protected: 1,
            complete: true,
            first: [join(closureRoot, 'python', 'Lib', 'OCP')],
          });
        } finally {
          rmSync(base, { recursive: true, force: true });
        }
      },
    );
  });

  describe('a file the Windows compile is denied', () => {
    const windowsClosure = (): SealClosureInput =>
      closure(['python/python.exe', 'python/python313.dll', 'python/Lib/site-packages/ezdxf/math/triangulation.py']);
    // CPython reports a failed access check and a sharing violation alike (route qualification run 46377868240).
    const denied = exited(
      1,
      "*** Error compiling '...triangulation.py'...\nPermissionError: [Errno 13] Permission denied: '...triangulation.py'",
    );
    const pauses = () => {
      const waits: number[] = [];
      const pause = async (milliseconds: number, signal: AbortSignal): Promise<void> => {
        signal.throwIfAborted();
        waits.push(milliseconds);
      };
      return { waits, pause };
    };
    const described: Array<readonly string[]> = [];
    const describeDenial = async (paths: readonly string[]): Promise<string> => {
      described.push(paths);
      return '[]';
    };
    const windowsSeal = (run: ReturnType<typeof runner>['run'], pause: ReturnType<typeof pauses>['pause']) =>
      createPythonSeal(
        { worker, selfTestImports: ['example', 'numpy'], compileRetryPause: pause, describeDenial },
        run,
        'win32',
      );

    afterEach(() => {
      vi.restoreAllMocks();
    });

    it('should compile again in a fresh sandbox launch after a bounded wait, and warn with the cause', async () => {
      const warn = vi.spyOn(process, 'emitWarning').mockImplementation(() => undefined);
      const input = windowsClosure();
      const { waits, pause } = pauses();
      const { commands, run } = runner([
        () => denied,
        compileInto(input.root, 'python/Lib/site-packages/ezdxf/math/__pycache__/triangulation.cpython-313.pyc'),
        () => exited(0),
      ]);

      await expect(windowsSeal(run, pause)(input)).resolves.toBeUndefined();

      expect(commands.map(({ commandId }) => commandId)).toEqual([
        'Example compileall#engine',
        'Example compileall#engine',
        'Example self-test#engine',
      ]);
      // Each attempt stages its own interpreter, so each is its own launch.
      expect(commands[0]!.executablePath).not.toBe(commands[1]!.executablePath);
      expect(waits).toEqual([2000]);
      expect(warn).toHaveBeenCalledOnce();
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('denied a file on attempt 1'), {
        code: 'TAU_PYTHON_SEAL_COMPILE_RETRY',
      });
      expect(warn.mock.calls[0]![0]).toContain('PermissionError: [Errno 13]');
    });

    it('should refuse after two retries and name the first denial', async () => {
      vi.spyOn(process, 'emitWarning').mockImplementation(() => undefined);
      const { waits, pause } = pauses();
      const { commands, run } = runner([() => denied, () => denied, () => denied]);

      await expect(windowsSeal(run, pause)(windowsClosure())).rejects.toMatchObject({
        code: 'EXTRACTION_REFUSED',
        message: expect.stringContaining('after 2 retried file denials; the first: ') as string,
      });
      expect(waits).toEqual([2000, 5000]);
      expect(commands).toHaveLength(3);
    });

    it('should stop when preparation is cancelled during the wait', async () => {
      vi.spyOn(process, 'emitWarning').mockImplementation(() => undefined);
      const controller = new AbortController();
      controller.abort(new Error('cancelled'));
      const { pause } = pauses();
      const { commands, run } = runner([() => denied]);

      await expect(windowsSeal(run, pause)({ ...windowsClosure(), signal: controller.signal })).rejects.toThrow(
        'cancelled',
      );
      expect(commands).toHaveLength(1);
    });

    it('should not retry a denial off Windows, nor another Windows failure', async () => {
      const once = runner([() => denied]);
      await expect(seal(once.run)(closure(['python/bin/python3']))).rejects.toMatchObject({
        code: 'EXTRACTION_REFUSED',
      });
      expect(once.commands).toHaveLength(1);

      const { waits, pause } = pauses();
      const syntax = runner([() => exited(1, 'SyntaxError: bad')]);
      await expect(windowsSeal(syntax.run, pause)(windowsClosure())).rejects.toThrow(
        /exited 1: SyntaxError: bad\nWindows descriptors: \[\]$/u,
      );
      expect(syntax.commands).toHaveLength(1);
      expect(waits).toEqual([]);
    });
  });

  it('should refuse a closure without its interpreter before running anything', async () => {
    const input = closure(['python/lib/python3.13/os.py']);
    const { commands, run } = runner([]);

    await expect(seal(run)(input)).rejects.toThrow(
      'The @taucad/example closure has no python/bin/python3, so it cannot be sealed. Nothing was sealed.',
    );
    expect(commands).toEqual([]);
  });

  it('should pass no exclusion when no dependency file ships bytecode', async () => {
    const input = closure(['python/bin/python3']);
    const { commands, run } = runner([() => exited(0), () => exited(0)]);

    await seal(run)(input);

    expect(commands[0]!.arguments).not.toContain('-x');
  });

  it('should only run the self-test when compilation is off', async () => {
    const input = closure(['python/bin/python3']);
    const { commands, run } = runner([() => exited(0)]);

    await expect(seal(run, false)(input)).resolves.toBeUndefined();

    expect(commands.map(({ commandId }) => commandId)).toEqual(['Example self-test#engine']);
  });

  it.each([
    ['an exit code', exited(1, 'SyntaxError: bad'), /exited 1: SyntaxError: bad/u],
    ['a signal', exited(undefined, '', 'SIGKILL'), /exited SIGKILL/u],
  ])('should refuse a closure whose compilation ends with %s', async (_name, result, message) => {
    const input = closure(['python/bin/python3']);
    const { run } = runner([() => result]);

    await expect(seal(run)(input)).rejects.toMatchObject({
      code: 'EXTRACTION_REFUSED',
      message: expect.stringMatching(message) as string,
    });
  });

  it('should refuse when compilation leaves a file that is not bytecode', async () => {
    const input = closure(['python/bin/python3']);
    const { run } = runner([compileInto(input.root, 'python/lib/stray.txt')]);

    await expect(seal(run)(input)).rejects.toMatchObject({
      code: 'EXTRACTION_REFUSED',
      message: expect.stringContaining('python/lib/stray.txt') as string,
    });
  });

  it('should refuse unexpected files added during the import self-test', async () => {
    const input = closure(['python/bin/python3']);
    const { commands, run } = runner([
      () => exited(0),
      compileInto(input.root, 'python/lib/python3.13/site-packages/.DS_Store'),
    ]);

    await expect(seal(run)(input)).rejects.toMatchObject({
      code: 'EXTRACTION_REFUSED',
      message: expect.stringContaining('python/lib/python3.13/site-packages/.DS_Store') as string,
    });
    expect(existsSync(commands[1]!.writablePath)).toBe(false);
  });

  it('should refuse with missing-system-library when the host lacks a library the closure links', async () => {
    const input = closure(['python/bin/python3']);
    const stderr = 'ImportError: libGL.so.1: cannot open shared object file: No such file or directory';
    const { run } = runner([() => exited(0), () => exited(1, stderr)]);

    await expect(seal(run)(input)).resolves.toEqual({
      reason: 'missing-system-library',
      message: expect.stringContaining('libGL.so.1') as string,
      detail: { library: 'libGL.so.1' },
    });
  });

  it.each([
    ['an exit code', exited(1, 'ModuleNotFoundError: example'), /exited 1\): ModuleNotFoundError: example/u],
    ['a signal', exited(undefined, '', 'SIGSEGV'), /exited SIGSEGV\)/u],
  ])('should refuse a closure that does not import, ending with %s', async (_name, result, message) => {
    const input = closure(['python/bin/python3']);
    const { run } = runner([() => exited(0), () => result]);

    await expect(seal(run)(input)).rejects.toMatchObject({
      code: 'EXTRACTION_REFUSED',
      message: expect.stringMatching(message) as string,
    });
  });
});

describe('pythonInterpreterPath', () => {
  it('should name python-build-standalone bin/python3 on macOS and Linux and python.exe at the prefix on Windows', () => {
    expect(pythonInterpreterPath('darwin')).toBe('python/bin/python3');
    expect(pythonInterpreterPath('linux')).toBe('python/bin/python3');
    expect(pythonInterpreterPath('win32')).toBe('python/python.exe');
  });
});

describe('shippedBytecodeExclusion', () => {
  // The compileall module searches each path it visits with `re.search`; these patterns use only syntax JavaScript reads alike.
  const matches = (pattern: string, path: string): boolean => new RegExp(pattern, 'u').test(path);

  it('should match exactly the shipped sources under the root, by either separator', () => {
    const pattern = shippedBytecodeExclusion(String.raw`C:\Users\RUNNER~1\store\c+1`, [
      'python/Lib/os.py',
      'python/Lib/encodings/aliases.py',
      'python/Lib/encodings/utf_8.py',
    ]);

    expect(matches(pattern, String.raw`C:\Users\RUNNER~1\store\c+1\python\Lib\os.py`)).toBe(true);
    expect(matches(pattern, String.raw`C:\Users\RUNNER~1\store\c+1\python\Lib\encodings\utf_8.py`)).toBe(true);
    expect(matches(pattern, 'C:/Users/RUNNER~1/store/c+1/python/Lib/encodings/aliases.py')).toBe(true);
    // Not shipped, a prefix of a shipped name, another directory, another root, or not the source itself.
    expect(matches(pattern, String.raw`C:\Users\RUNNER~1\store\c+1\python\Lib\encodings\idna.py`)).toBe(false);
    expect(matches(pattern, String.raw`C:\Users\RUNNER~1\store\c+1\python\Lib\o.py`)).toBe(false);
    expect(matches(pattern, String.raw`C:\Users\RUNNER~1\store\c+1\python\Lib\encodings\os.py`)).toBe(false);
    expect(matches(pattern, String.raw`C:\Users\RUNNER~1\store\c11\python\Lib\os.py`)).toBe(false);
    expect(matches(pattern, String.raw`D:\x\C:\Users\RUNNER~1\store\c+1\python\Lib\os.py`)).toBe(false);
    expect(matches(pattern, String.raw`C:\Users\RUNNER~1\store\c+1\python\Lib\os.pyc`)).toBe(false);
  });

  it('should skip every file under a data tree, and only under it', () => {
    const root = String.raw`C:\Users\RUNNER~1\store\c+1`;
    const pattern = shippedBytecodeExclusion(root, ['python/Lib/os.py'], ['python/tcl']);

    expect(matches(pattern, String.raw`C:\Users\RUNNER~1\store\c+1\python\tcl\tix8.4.3\pref\WmDefault.py`)).toBe(true);
    expect(matches(pattern, 'C:/Users/RUNNER~1/store/c+1/python/tcl/tix8.4.3/pref/WmDefault.py')).toBe(true);
    expect(matches(pattern, String.raw`C:\Users\RUNNER~1\store\c+1\python\Lib\os.py`)).toBe(true);
    // A sibling whose name starts with the tree's, the tree's name deeper down, or the module beside the data.
    expect(matches(pattern, String.raw`C:\Users\RUNNER~1\store\c+1\python\tclx\a.py`)).toBe(false);
    expect(matches(pattern, String.raw`C:\Users\RUNNER~1\store\c+1\python\Lib\tkinter\tcl\a.py`)).toBe(false);
    expect(matches(pattern, String.raw`C:\Users\RUNNER~1\store\c+1\python\Lib\tkinter\tix.py`)).toBe(false);
    expect(
      matches(
        shippedBytecodeExclusion(root, [], ['python/tcl']),
        String.raw`C:\Users\RUNNER~1\store\c+1\python\Lib\os.py`,
      ),
    ).toBe(false);
  });

  it("should stay far under Windows' 32,767-character command line for the interpreter's 566 shipped sources", () => {
    const sources = Array.from(
      { length: 566 },
      (_, index) => `python/Lib/site-packages/pip/_vendor/package_${String(index % 40)}/module_${String(index)}.py`,
    );
    const pattern = shippedBytecodeExclusion(String.raw`C:\Users\someone\AppData\Roaming\Tau\store\closure`, sources);

    expect(pattern.length).toBeLessThan(16_000);
    expect(
      matches(
        pattern,
        `${String.raw`C:\Users\someone\AppData\Roaming\Tau\store\closure`}\\${sources[7]!.replaceAll('/', '\\')}`,
      ),
    ).toBe(true);
  });
});
