import { execFile } from 'node:child_process';
import { copyFile, mkdtemp, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { join, relative, sep, win32 } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

import { runInNativeSandbox } from '@taucad/native-process-core';
import type { NativeSandboxCommand, NativeSandboxCommandResult } from '@taucad/native-process-core';
import { PreparationError, preparationAttemptIdSchema, systemLibraryRefusal } from '@taucad/runtime/preparation/node';
import type {
  ClosureLaunch,
  InstalledFile,
  SealClosureInput,
  SealClosureRefusal,
} from '@taucad/runtime/preparation/node';

import { pythonSupportModules } from '#python-kernel.js';
import type { PythonClosure, PythonKernelWorker } from '#python-kernel.js';

/**
 * Closure-relative POSIX path of the interpreter python-build-standalone's `install_only` archive ships: `bin/python3`
 * on macOS and Linux, `python.exe` at the prefix on Windows. A closure is always the host's own, so the host decides.
 * @param platform - The host platform.
 * @returns The interpreter's closure-relative path.
 * @public
 */
export const pythonInterpreterPath = (platform: NodeJS.Platform = process.platform): string =>
  platform === 'win32' ? 'python/python.exe' : 'python/bin/python3';
const pythonPath = pythonInterpreterPath();
/** Closure-relative directory the worker, its support modules and `tau_kernel` unpack into. */
const workerDirectory = 'tau-worker';
const bytecodePattern = /(?:^|\/)__pycache__\/[^/]+\.cpython-\d+\.pyc$/u;
/** Characters of a failed command's standard error kept in the error message. */
const reportedOutput = 2000;

/**
 * The closure of a Python kernel the preparation host sealed: its root is always the runtime path.
 * @public
 */
export type PythonClosureOptions = PythonClosure & { readonly runtimePath: string };

const workerPaths = (worker: PythonKernelWorker): { readonly entry: string; readonly support: readonly string[] } => ({
  entry: `${workerDirectory}/${worker.workerModules[0]}`,
  support: pythonSupportModules(worker).map((module) => `${workerDirectory}/${module}`),
});

/**
 * A Python kernel's launch set: the interpreter, the worker entry and every support module, which each launch hashes.
 * The preparation host records their rows in the closure's launch index, so a launch never reads the full receipt;
 * the rest of the closure is re-verified when the worker exits before its handshake.
 *
 * @param worker - The kernel's worker.
 * @returns The launch set, as closure-relative paths.
 * @public
 */
export const pythonLaunchSet = (worker: PythonKernelWorker): (() => readonly string[]) => {
  const { entry, support } = workerPaths(worker);
  const paths = [pythonPath, entry, ...support];
  return () => paths;
};

/**
 * Map a sealed closure to a Python kernel's options: the interpreter, the worker and its support modules, each with
 * the digest the receipt recorded, and the closure root as the runtime path the sandbox may read. The session hashes
 * exactly these files at launch (D8), so the per-launch check stays O(1).
 *
 * @param worker - The kernel's worker.
 * @returns A mapping from the closure (its receipt, or the launch view a preparation host's `inspectLaunch` reads from
 *   its launch index) to options; it throws when the closure lacks the interpreter or a worker script.
 * @public
 */
export const pythonOptionsFromClosure = (
  worker: PythonKernelWorker,
): ((closure: ClosureLaunch) => PythonClosureOptions) => {
  const { entry, support } = workerPaths(worker);
  const rowOf = (closure: ClosureLaunch, path: string): InstalledFile => {
    const row = closure.files.find((file) => file.path === path);
    if (row === undefined) {
      throw new Error(
        `The ${closure.package} closure at ${closure.root} has no ${path}; it was not prepared from this package's tau-plugin.json. Run tau prepare ${worker.kernelId} --verify.`,
      );
    }
    return row;
  };
  const absolute = (closure: ClosureLaunch, path: string): string => join(closure.root, ...path.split('/'));
  return (closure) => {
    const python = rowOf(closure, pythonPath);
    const workerRow = rowOf(closure, entry);
    const supportRows = support.map((path) => rowOf(closure, path));
    return {
      pythonExecutable: absolute(closure, python.path),
      pythonSha256: python.sha256,
      workerPath: absolute(closure, workerRow.path),
      workerSha256: workerRow.sha256,
      supportFiles: supportRows.map((row) => ({ path: absolute(closure, row.path), sha256: row.sha256 })),
      runtimePath: closure.root,
    };
  };
};

/**
 * Runs one command inside the fixed Tau sandbox.
 * @public
 */
export type PythonSandboxRunner = (command: NativeSandboxCommand) => Promise<NativeSandboxCommandResult>;

const escapeRegExp = (text: string): string => text.replaceAll(/[$()*+.?[\\\]^{|}]/gu, String.raw`\$&`);

/** Either separator: compileall joins with the host's own, and Windows' is `\\`. */
const separatorPattern = String.raw`[\\/]`;

/**
 * The `-x` pattern that keeps compileall off the sources whose bytecode a dependency file ships, grouped by
 * directory so it stays short: Windows' interpreter ships hundreds (its standard library and pip), and one absolute path each would pass the
 * 32,767-character command-line limit.
 * Whole trees of `.py` files that are data, not modules on `sys.path`, are skipped too.
 * @param root - The closure's real root, as compileall is handed it.
 * @param sources - Closure-relative POSIX paths of the sources to skip.
 * @param dataTrees - Closure-relative POSIX directories whose files compileall must not visit at all.
 * @returns A pattern compileall searches each visited path with.
 */
export const shippedBytecodeExclusion = (
  root: string,
  sources: readonly string[],
  dataTrees: readonly string[] = [],
): string => {
  const byDirectory = new Map<string, string[]>();
  for (const source of sources) {
    const slash = source.lastIndexOf('/');
    const directory = source.slice(0, slash + 1);
    const names = byDirectory.get(directory) ?? [];
    names.push(source.slice(slash + 1, -'.py'.length));
    byDirectory.set(directory, names);
  }
  const directories = [...byDirectory.entries()]
    .toSorted(([left], [right]) => (left < right ? -1 : 1))
    .map(([directory, names]) => {
      const prefix = directory
        .split('/')
        .map((part) => escapeRegExp(part))
        .join(separatorPattern);
      return `${prefix}(?:${names
        .toSorted()
        .map((name) => escapeRegExp(name))
        .join('|')})`;
    });
  const rootPattern = root
    .split(/[\\/]/u)
    .map((part) => escapeRegExp(part))
    .join(separatorPattern);
  const sourceAlternative = directories.length === 0 ? [] : [`(?:${directories.join('|')})\\.py`];
  const treeAlternatives = dataTrees.map(
    (tree) =>
      `${tree
        .split('/')
        .map((part) => escapeRegExp(part))
        .join(separatorPattern)}${separatorPattern}.*`,
  );
  return `^${rootPattern}${separatorPattern}(?:${[...sourceAlternative, ...treeAlternatives].join('|')})$`;
};

/**
 * Trees of `.py` files in python-build-standalone's Windows interpreter that are Tcl/Tk data, never imported: Tix's
 * preference scripts (`tcl/tix8.4.3/pref/*.py`) are not even valid Python 3, so compiling them fails the seal.
 * @param platform - The platform the closure is for.
 * @returns Closure-relative POSIX directories compileall must not visit.
 */
const interpreterDataTrees = (platform: NodeJS.Platform): readonly string[] =>
  platform === 'win32' ? ['python/tcl'] : [];

/**
 * The `.py` sources whose bytecode a dependency file already ships, as closure-relative POSIX paths.
 * @param files - The dependency file rows.
 * @returns The sources compileall must skip.
 */
const shippedBytecodeSources = (files: SealClosureInput['files']): string[] =>
  files.flatMap(({ path }) => {
    const match = /^(?<directory>(?:.*\/)?)__pycache__\/(?<module>[^/.]+)\.cpython-\d+\.pyc$/u.exec(path);
    return match === null ? [] : [`${match.groups!['directory']!}${match.groups!['module']!}.py`];
  });

const tailOf = (text: string): string => text.trim().slice(-reportedOutput);

/**
 * A file the sandboxed compile could not open on Windows: `PermissionError: [Errno 13]` is how CPython reports both an
 * access check that failed and a sharing violation (another process, such as a scanner, holding the freshly unpacked
 * file). Route qualification run 46377868240 failed a first-use Build123d prepare on one such file out of about 24,000.
 */
const windowsTransientDenial = /PermissionError: \[Errno 13\]/u;

/** The waits before each retried compile on Windows, each in a fresh sandbox launch that grants the closure again. */
const windowsCompileRetryDelays = [2000, 5000] as const;

const wait = async (milliseconds: number, signal: AbortSignal): Promise<void> => {
  await sleep(milliseconds, undefined, { signal });
};

/** How many folders above the closure root a denial's descriptors reach: `0` → attempt → `tmp` → store → config → user data. */
const descriptorAncestors = 5;

/**
 * The paths whose descriptors explain a refused Windows compile or import self-test: the file CPython names as denied,
 * the last module a traceback names and, for a module it did not find, that module's folders under the same
 * `site-packages` (CPython reports a folder it may not list as a missing module), each with the folders above it up to
 * the closure root; then the closure root's standard library (`encodings` is the first package the interpreter
 * imports), the closure root, and the folders above it up to Tau's user data.
 *
 * @param root - The closure's real root.
 * @param output - The refused launch's output.
 * @returns Absolute paths, each once, nearest the denial first.
 */
export const windowsDenialPaths = (root: string, output: string): readonly string[] => {
  const paths: string[] = [];
  const within = `${win32.normalize(root).toLowerCase()}\\`;
  const inRoot = (path: string): boolean => win32.isAbsolute(path) && path.toLowerCase().startsWith(within);
  const upToRoot = (named: string | undefined): void => {
    for (let path = named; path !== undefined && inRoot(path); path = win32.dirname(path)) {
      paths.push(path);
    }
  };
  upToRoot(/Permission denied: '((?:[^'\\]|\\.)+)'/u.exec(output)?.[1]?.replaceAll(/\\(.)/gu, '$1'));
  const traced = [...output.matchAll(/File "(?<path>[^"]+)", line \d+/gu)]
    .map((match) => match.groups!['path']!)
    .filter((path) => inRoot(path));
  upToRoot(traced.at(-1));
  const missing = /ModuleNotFoundError: No module named '(?<module>[\w.]+)'/u.exec(output)?.groups?.['module'];
  if (missing !== undefined) {
    const sitePackages =
      traced
        .map((path) => /^(?<site>.*\\site-packages)\\/iu.exec(path)?.groups?.['site'])
        .find((site) => site !== undefined) ?? win32.join(root, 'python', 'Lib', 'site-packages');
    const module = win32.join(sitePackages, ...missing.split('.'));
    upToRoot(win32.join(module, '__init__.py'));
  }
  paths.push(win32.join(root, 'python', 'Lib', 'encodings'), win32.join(root, 'python', 'Lib'));
  let ancestor = root;
  for (let level = 0; level <= descriptorAncestors; level += 1) {
    paths.push(ancestor);
    ancestor = win32.dirname(ancestor);
  }
  return [...new Set(paths)];
};

/* Fixed: the paths arrive as JSON in TAU_DENIAL_PATHS, never on the command line. Per path: whether it exists and its
 * attributes, owner and DACL as SDDL, and the mandatory label from icacls (reading it through Get-Acl would need the
 * audit privilege). Then the sandbox launches whose journals the helper's ledger
 * (`%LOCALAPPDATA%\Tau\windows-sandbox\live`) holds at this moment: each journal's launcher and the paths it grants or
 * denies, with which of them deny the sandbox group. Names and descriptors only. */
const describeScript = [
  "$ErrorActionPreference = 'Stop'",
  String.raw`$icacls = Join-Path $env:SystemRoot "System32\icacls.exe"`,
  // Windows PowerShell 5.1's ConvertFrom-Json writes a JSON array as one object: `@(…)` around it would make every path
  // one entry holding them all. A parenthesised pipeline is enumerated by `foreach` on 5.1 and 7 alike.
  '$described = foreach ($path in ($env:TAU_DENIAL_PATHS | ConvertFrom-Json)) {',
  '  try {',
  '    $item = Get-Item -LiteralPath $path -Force',
  '    $acl = Get-Acl -LiteralPath $path',
  String.raw`    $label = @(& $icacls $path | ForEach-Object { if ($_ -match '(Mandatory Label\\[^:]+:\S+)') { $Matches[1] } })`,
  '    [ordered]@{ path = $path; attributes = [string]$item.Attributes; owner = $acl.Owner; sddl = $acl.Sddl; label = $label }',
  '  } catch {',
  '    [ordered]@{ path = $path; exists = (Test-Path -LiteralPath $path); unavailable = $_.Exception.Message }',
  '  }',
  '}',
  '$live = @()',
  // A live launch deletes its journal and pointer when it ends: a reader that does not share delete fails that launch's
  // teardown ("being used by another process", probe run 46914389228), and Get-Content and Select-String do not.
  "$read = { param($file) $stream = [System.IO.File]::Open($file, 'Open', 'Read', [System.IO.FileShare]'ReadWrite, Delete'); try { [System.IO.StreamReader]::new($stream).ReadToEnd() } finally { $stream.Dispose() } }",
  String.raw`$ledger = if ($env:LOCALAPPDATA) { Join-Path $env:LOCALAPPDATA 'Tau\windows-sandbox\live' }`,
  'if ($ledger -and (Test-Path -LiteralPath $ledger)) {',
  "  $live = foreach ($pointer in @(Get-ChildItem -LiteralPath $ledger -Filter '*.journal' -File)) {",
  '    try {',
  '      $journal = (& $read $pointer.FullName).Trim()',
  '      $lines = @((& $read $journal) -split "`n")',
  '      $header = $lines[0] | ConvertFrom-Json',
  `      $roots = @($lines | Where-Object { $_.StartsWith('{"kind":"root"') } | ForEach-Object { $root = $_ | ConvertFrom-Json; [ordered]@{ path = $root.path; group = [bool]$root.group; account = [bool]$root.account; labeled = [bool]$root.labeled } })`,
  '      [ordered]@{ launch = $pointer.BaseName; launcherPid = $header.launcherPid; journal = $journal; roots = $roots }',
  '    } catch {',
  '      [ordered]@{ launch = $pointer.BaseName; unavailable = $_.Exception.Message }',
  '    }',
  '  }',
  '}',
  // Every object under the closure root whose DACL is protected: no grant reaches one (route qualification run
  // 46861860425 refused a seal on objects left `PAI`). Bounded to 15 s, which says whether it saw them all.
  '$protected = $null',
  'if ($env:TAU_DENIAL_ROOT) {',
  '  $watch = [System.Diagnostics.Stopwatch]::StartNew(); $scanned = 0; $count = 0; $first = @(); $complete = $true',
  '  try {',
  '    foreach ($entry in [System.IO.Directory]::EnumerateFileSystemEntries($env:TAU_DENIAL_ROOT, "*", "AllDirectories")) {',
  '      if ($watch.Elapsed.TotalSeconds -gt 15) { $complete = $false; break }',
  '      $scanned++',
  '      try {',
  '        $security = if ([System.IO.Directory]::Exists($entry)) { New-Object System.Security.AccessControl.DirectorySecurity($entry, "Access") } else { New-Object System.Security.AccessControl.FileSecurity($entry, "Access") }',
  '        if ($security.AreAccessRulesProtected) { $count++; if ($first.Count -lt 5) { $first += $entry } }',
  '      } catch { }',
  '    }',
  '  } catch { $complete = $false }',
  '  $protected = [ordered]@{ root = $env:TAU_DENIAL_ROOT; scanned = $scanned; protected = $count; complete = $complete; first = $first }',
  '}',
  'ConvertTo-Json -Compress -Depth 5 -InputObject ([ordered]@{ paths = @($described); live = @($live); protected = $protected })',
].join('\n');

/**
 * Describe paths on Windows through the system's own PowerShell (`%SystemRoot%`, never `PATH`), unsandboxed as the
 * person, like the seal's other host-side reads: whether each exists, its owner and DACL as SDDL and its mandatory
 * label, the sandbox launches live at that moment with the paths each grants or denies, and, with `root`, how many
 * objects under it carry a protected DACL, as compact JSON.
 *
 * @param paths - Absolute paths.
 * @param root - The closure root whose protected objects are counted.
 * @returns The JSON, or why it could not be read.
 */
export const describeWindowsPaths = async (paths: readonly string[], root?: string): Promise<string> => {
  const systemRoot = process.env['SystemRoot'] ?? String.raw`C:\Windows`;
  const powershell = win32.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  /* eslint-disable @typescript-eslint/naming-convention -- environment names */
  const environment: NodeJS.ProcessEnv = {
    SystemRoot: systemRoot,
    // Without it PowerShell will not run icacls.exe ("Cannot run a document in the middle of a pipeline").
    PATHEXT: '.COM;.EXE',
    ...(process.env['LOCALAPPDATA'] === undefined ? {} : { LOCALAPPDATA: process.env['LOCALAPPDATA'] }),
    TAU_DENIAL_PATHS: JSON.stringify(paths),
    ...(root === undefined ? {} : { TAU_DENIAL_ROOT: root }),
  };
  /* eslint-enable @typescript-eslint/naming-convention -- the rest follows the convention */
  return new Promise((resolve) => {
    execFile(
      powershell,
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', describeScript],
      {
        env: environment,
        // A cold Windows PowerShell with this environment took 26.4 s to read one descriptor on a hosted windows-2025
        // runner (probe run 46878824314); 20 s answered nothing but the timeout.
        timeout: 60_000,
        windowsHide: true,
        maxBuffer: 1024 * 1024,
      },
      (error, stdout) => {
        resolve(error === null ? stdout.trim() : `unavailable: ${error.message}`);
      },
    );
  });
};

/**
 * The files compileall may add are bytecode under `__pycache__`; anything else would make the tree depend on the run.
 * @param input - The closure being sealed, with its real root.
 */
const assertOnlyBytecodeAdded = async (input: SealClosureInput): Promise<void> => {
  const known = new Set(input.files.map(({ path }) => path));
  const entries = await readdir(input.root, { recursive: true, withFileTypes: true });
  const unexpected = entries
    .filter((entry) => !entry.isDirectory())
    .map((entry) => relative(input.root, join(entry.parentPath, entry.name)).split(sep).join('/'))
    .filter((path) => !known.has(path) && !bytecodePattern.test(path));
  if (unexpected.length > 0) {
    throw new PreparationError(
      'EXTRACTION_REFUSED',
      `Compiling the ${input.package} closure left files that are not bytecode: ${unexpected.slice(0, 5).join(', ')}. Nothing was sealed.`,
    );
  }
};

/**
 * Stage the interpreter compileall runs on Windows outside the closure it compiles. The Windows sandbox runs an
 * executable only from a runtime root no writable grant overlaps, and compileall must write the closure that holds
 * `python/python.exe`. So a copy of `python.exe` and the DLLs beside it (the same bytes, so the same verified digest)
 * runs from a scratch folder, and its `python._pth` names the closure's standard library: a `._pth` file fixes
 * `sys.path` and does not import `site`, so nothing else of the closure is read.
 *
 * @param root - The closure root.
 * @param scratch - The seal step's real scratch directory, which holds the folder.
 * @param kernelId - The kernel, for the folder's name.
 * @returns The staged interpreter and its folder, which the caller removes.
 */
const stageWindowsCompiler = async (
  root: string,
  scratch: string,
  kernelId: string,
): Promise<{ readonly executablePath: string; readonly directory: string }> => {
  const prefix = join(root, 'python');
  const directory = await mkdtemp(join(scratch, `tau-${kernelId}-compile-`));
  const entries = await readdir(prefix);
  const staged = entries.filter((name) => name === 'python.exe' || /\.dll$/iu.test(name));
  await Promise.all(staged.map(async (name) => copyFile(join(prefix, name), join(directory, name))));
  await writeFile(join(directory, 'python._pth'), `${join(prefix, 'Lib')}\r\n${join(prefix, 'DLLs')}\r\n`);
  return { executablePath: join(directory, 'python.exe'), directory };
};

/**
 * Create a Python kernel's seal step: it compiles the whole closure's bytecode inside the kernel sandbox (D22), then
 * proves the kernel's libraries import, refusing with `missing-system-library` when the host lacks a library the
 * closure links against.
 *
 * @param options - The kernel's worker, the modules its self-test imports, whether to compile bytecode (default
 *   `true`), the wait before a retried Windows compile and the describer of a refused Windows compile's paths (tests
 *   replace both).
 * @param run - The sandboxed command runner; tests replace it.
 * @param platform - The host platform, which lays out the closure; tests replace it.
 * @returns The seal step a preparation host runs; it throws `PreparationError` `EXTRACTION_REFUSED` when compilation
 *   fails or the closure does not import.
 * @public
 */
export const createPythonSeal =
  (
    options: {
      readonly worker: Pick<PythonKernelWorker, 'kernelId' | 'kernelName'>;
      readonly selfTestImports: readonly [string, ...string[]];
      readonly compileall?: boolean;
      readonly compileRetryPause?: (milliseconds: number, signal: AbortSignal) => Promise<void>;
      readonly describeDenial?: (paths: readonly string[], root?: string) => Promise<string>;
    },
    run: PythonSandboxRunner = runInNativeSandbox,
    platform: NodeJS.Platform = process.platform,
  ) =>
  async (input: SealClosureInput): Promise<SealClosureRefusal | undefined> => {
    const { kernelId, kernelName } = options.worker;
    const root = await realpath(input.root);
    const scratch = await realpath(input.scratch);
    const interpreter = pythonInterpreterPath(platform);
    const python = join(root, ...interpreter.split('/'));
    // The sandbox runs the interpreter only with the digest the host verified (always required on Windows).
    const executableSha256 = input.files.find((file) => file.path === interpreter)?.sha256;
    if (executableSha256 === undefined) {
      throw new PreparationError(
        'EXTRACTION_REFUSED',
        `The ${input.package} closure has no ${interpreter}, so it cannot be sealed. Nothing was sealed.`,
      );
    }
    if (options.compileall !== false) {
      // D22: compile once at seal, with source hashes the interpreter never re-checks, so the worker's `-B` launch
      // imports bytecode instead of compiling thousands of modules. For S26's byte-determinism: `-B` keeps the
      // compiling interpreter from writing timestamped bytecode for the modules it imports itself, `-s` strips the
      // staging root from the recorded file names, and `-x` leaves alone the sources whose bytecode a dependency file ships
      // (python-build-standalone's three `encodings` files), which a seal step may not rewrite.
      const shipped = shippedBytecodeSources(input.files);
      const dataTrees = interpreterDataTrees(platform);
      const compile = async (): Promise<NativeSandboxCommandResult> => {
        const compiler = platform === 'win32' ? await stageWindowsCompiler(root, scratch, kernelId) : undefined;
        return run({
          executablePath: compiler?.executablePath ?? python,
          executableSha256,
          arguments: [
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
            root,
            '-e',
            root,
            ...(shipped.length === 0 && dataTrees.length === 0
              ? []
              : ['-x', shippedBytecodeExclusion(root, shipped, dataTrees)]),
            root,
          ],
          readablePaths: compiler === undefined ? [root] : [compiler.directory],
          writablePath: root,
          workingDirectory: root,
          commandId: `${kernelName} compileall#${input.dependency}`,
          signal: input.signal,
        }).finally(async () => {
          if (compiler !== undefined) {
            await rm(compiler.directory, { recursive: true, force: true });
          }
        });
      };
      let compiled = await compile();
      const deniedAttempts: string[] = [];
      for (const retryDelayMilliseconds of platform === 'win32' ? windowsCompileRetryDelays : []) {
        if (compiled.exitCode === 0 || !windowsTransientDenial.test(compiled.stdout + compiled.stderr)) {
          break;
        }
        const cause = tailOf(compiled.stdout + compiled.stderr);
        deniedAttempts.push(cause);
        process.emitWarning(
          `Compiling the ${input.package} closure's bytecode was denied a file on attempt ${String(deniedAttempts.length)}; compiling again in a fresh sandbox launch in ${String(retryDelayMilliseconds)} ms: ${cause}`,
          { code: 'TAU_PYTHON_SEAL_COMPILE_RETRY' },
        );
        // oxlint-disable-next-line no-await-in-loop -- one bounded retry at a time, after its own wait
        await (options.compileRetryPause ?? wait)(retryDelayMilliseconds, input.signal);
        // oxlint-disable-next-line no-await-in-loop -- ditto
        compiled = await compile();
      }
      if (compiled.exitCode !== 0) {
        const retried =
          deniedAttempts.length === 0
            ? ''
            : ` (after ${String(deniedAttempts.length)} retried file denials; the first: ${deniedAttempts[0]!})`;
        // A refusal on Windows records the descriptors of what was refused while the attempt's staging still exists.
        const descriptors =
          platform === 'win32'
            ? `\nWindows descriptors: ${await (options.describeDenial ?? describeWindowsPaths)(windowsDenialPaths(root, compiled.stdout + compiled.stderr), root)}`
            : '';
        throw new PreparationError(
          'EXTRACTION_REFUSED',
          `Compiling the ${input.package} closure's bytecode exited ${String(compiled.exitCode ?? compiled.signal)}: ${tailOf(compiled.stdout + compiled.stderr)}${retried}${descriptors}`,
        );
      }
      await assertOnlyBytecodeAdded({ ...input, root });
    }

    // The closure must load on this host before it is sealed: a missing system library (OCP links libGL.so.1 and
    // libX11.so.6 on Linux) is a typed refusal that names it, never a crash at the first model (X6, X14).
    const statement = `import ${options.selfTestImports.join(', ')}`;
    const selfTest = await mkdtemp(join(scratch, `tau-${kernelId}-seal-`));
    try {
      const imported = await run({
        executablePath: python,
        executableSha256,
        arguments: ['-I', '-B', '-c', statement],
        readablePaths: [root],
        writablePath: selfTest,
        workingDirectory: selfTest,
        commandId: `${kernelName} self-test#${input.dependency}`,
        signal: input.signal,
      });
      if (imported.exitCode === 0) {
        // Importing native modules takes long enough for an external metadata writer to alter the tree.
        // Check the final tree too, before the host inventories additions into the sealed receipt.
        await assertOnlyBytecodeAdded({ ...input, root });
        return undefined;
      }
      const blocked = systemLibraryRefusal({
        package: input.package,
        output: imported.stderr,
        attemptId: preparationAttemptIdSchema.parse('self-test'),
      });
      if (blocked !== undefined) {
        // The host adds the attempt; the refusal carries the reason, the message and `detail.library`.
        const { status: _status, attemptId: _attemptId, ...refusal } = blocked;
        return refusal;
      }
      // A refusal on Windows records the descriptors of what the import could not reach, as a refused compile does.
      const descriptors =
        platform === 'win32'
          ? `\nWindows descriptors: ${await (options.describeDenial ?? describeWindowsPaths)(windowsDenialPaths(root, imported.stderr), root)}`
          : '';
      throw new PreparationError(
        'EXTRACTION_REFUSED',
        `The ${input.package} closure does not import on this host (${statement} exited ${String(imported.exitCode ?? imported.signal)}): ${tailOf(imported.stderr)}${descriptors}`,
      );
    } finally {
      await rm(selfTest, { recursive: true, force: true });
    }
  };
