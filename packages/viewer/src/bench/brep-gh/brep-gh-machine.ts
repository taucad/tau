/**
 * Hardware bench kit (W20), the Node side: what the browser cannot do. It reads the machine's free disk and memory
 * before any GPU work and after every saved row, keeps the results file whole on disk (temporary file, `fsync`,
 * rename), lets one bench run at a time write it, and prints the progress line. `brep-gh.vitest.browser.config.ts`
 * registers the functions as browser commands.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statfsSync,
  writeFileSync,
} from 'node:fs';
import { freemem, platform, totalmem } from 'node:os';
import { join } from 'node:path';
// oxlint-disable-next-line eslint/no-restricted-imports -- Loaded by the config, before aliases.
import { olderFilesWarning, stoppedByHand } from './brep-gh-resume.js';

/** What the preflight reads. A value the system does not give is undefined, and is warned about. */
export type MachineReading = Readonly<{
  freeDiskBytes: number | undefined;
  /** Memory a new process could get, as a share of the machine's: not `os.freemem()`, which leaves out caches. */
  availableMemoryShare: number | undefined;
  availableMemoryBytes: number | undefined;
  swapUsedShare: number | undefined;
}>;

/** What the preflight says: a refusal stops the bench before it touches the GPU; a warning is printed and recorded. */
export type MachineVerdict = Readonly<{ refusals: string[]; warnings: string[] }>;

const gigabyte = 1024 ** 3;

/**
 * The preflight's lines, from the whole command measured on SwiftShader on 2026-12-22, processes and GPU memory together
 * (the run sheet has the numbers).
 *
 * Memory: the command took at most 1.5 GB, both in the whole dry run and with caps at 2560 x 1440; the larger of the two
 * peaks for each of its processes makes 1.9 GB. So it starts only where 2 GB more in use still leaves the 1 GB and 10%
 * under which a run stops.
 *
 * Disk: it writes under 10 MB. What fills a disk is swap, at worst all of those 2 GB; and a run that started with 6 GB
 * free and swap 97% full took the machine down (2026-12-22). 8 GB keeps the free space above that whatever is swapped.
 */
export const machineLines = {
  benchMemoryBytes: 2 * gigabyte,
  refuseDiskBytes: 8 * gigabyte,
  warnDiskBytes: 15 * gigabyte,
  refuseMemoryBytes: gigabyte,
  refuseMemoryShare: 0.1,
  warnMemoryShare: 0.25,
  warnSwapShare: 0.8,
} as const;

const inGigabytes = (bytes: number): string => `${(bytes / gigabyte).toFixed(1)} GB`;

const inPercent = (share: number): string => `${Math.round(share * 100)}%`;

/**
 * Reads a machine against the lines.
 *
 * @param reading - Free disk, memory and swap.
 * @param toTakeBytes - Memory the bench has still to take: all of it before a run, none during one.
 * @returns Refusals and warnings.
 */
// oxlint-disable-next-line complexity -- One line a reading.
export const judgeMachine = (reading: MachineReading, toTakeBytes = 0): MachineVerdict => {
  const refusals: string[] = [];
  const warnings: string[] = [];
  const { freeDiskBytes, availableMemoryBytes, availableMemoryShare, swapUsedShare } = reading;
  if (freeDiskBytes === undefined) {
    warnings.push('free disk space could not be read');
  } else if (freeDiskBytes < machineLines.refuseDiskBytes) {
    refusals.push(
      `${inGigabytes(freeDiskBytes)} of disk is free; the bench needs ${inGigabytes(machineLines.refuseDiskBytes)}`,
    );
  } else if (freeDiskBytes < machineLines.warnDiskBytes) {
    warnings.push(`only ${inGigabytes(freeDiskBytes)} of disk is free`);
  }
  if (availableMemoryBytes === undefined || availableMemoryShare === undefined) {
    warnings.push('available memory could not be read');
  } else if (
    availableMemoryBytes - toTakeBytes < machineLines.refuseMemoryBytes ||
    availableMemoryShare * (1 - toTakeBytes / availableMemoryBytes) < machineLines.refuseMemoryShare
  ) {
    refusals.push(
      `${inGigabytes(availableMemoryBytes)} of memory (${inPercent(availableMemoryShare)}) is available${toTakeBytes > 0 ? ` and the bench takes up to ${inGigabytes(toTakeBytes)}` : ''}; close other programs first`,
    );
  } else if (availableMemoryShare < machineLines.warnMemoryShare) {
    warnings.push(
      `only ${inGigabytes(availableMemoryBytes)} of memory (${inPercent(availableMemoryShare)}) is available`,
    );
  }
  if (swapUsedShare !== undefined && swapUsedShare > machineLines.warnSwapShare) {
    warnings.push(`swap is ${inPercent(swapUsedShare)} full: a restart before the bench is safer`);
  }
  return { refusals, warnings };
};

/**
 * The share of swap in use, from macOS's `vm.swapusage` or Linux's `/proc/meminfo`.
 *
 * @param text - The command's or file's text.
 * @returns The share, or undefined when the system has no swap or the text is another's.
 */
export const swapShareOf = (text: string): number | undefined => {
  const mac = /total = ([\d.]+)M\s+used = ([\d.]+)M/u.exec(text);
  if (mac) {
    return Number(mac[1]) > 0 ? Number(mac[2]) / Number(mac[1]) : undefined;
  }
  const total = Number(/^SwapTotal:\s+(\d+)/mu.exec(text)?.[1] ?? 0);
  const free = Number(/^SwapFree:\s+(\d+)/mu.exec(text)?.[1] ?? 0);
  return total > 0 ? (total - free) / total : undefined;
};

const attempt = <T>(read: () => T): T | undefined => {
  try {
    return read();
  } catch {
    return undefined;
  }
};

const sysctl = (name: string): string =>
  execFileSync('/usr/sbin/sysctl', ['-n', name], { encoding: 'utf8', timeout: 5000 });

/**
 * Reads this machine.
 *
 * @param directory - A directory on the disk the results go to.
 * @returns The readings.
 */
export const readMachine = (directory: string): MachineReading => {
  const freeDiskBytes = attempt(() => {
    const stats = statfsSync(directory);
    return stats.bavail * stats.bsize;
  });
  if (platform() === 'darwin') {
    // The percentage `memory_pressure` prints: free and reclaimable pages over all pages.
    const level = attempt(() => Number(sysctl('kern.memorystatus_level')));
    const share = level !== undefined && Number.isFinite(level) && level >= 0 ? level / 100 : undefined;
    return {
      freeDiskBytes,
      availableMemoryShare: share,
      availableMemoryBytes: share === undefined ? undefined : share * totalmem(),
      swapUsedShare: attempt(() => swapShareOf(sysctl('vm.swapusage'))),
    };
  }
  const meminfo = attempt(() => readFileSync('/proc/meminfo', 'utf8')) ?? '';
  const available = /^MemAvailable:\s+(\d+)/mu.exec(meminfo)?.[1];
  const availableMemoryBytes = available === undefined ? freemem() : Number(available) * 1024;
  return {
    freeDiskBytes,
    availableMemoryBytes,
    availableMemoryShare: availableMemoryBytes / totalmem(),
    swapUsedShare: swapShareOf(meminfo),
  };
};

/**
 * What names the measured code: the commit, and a digest of any uncommitted change to what the bench draws with, so a
 * changed tree never resumes another's rows.
 *
 * @param root - The repository's root.
 * @returns The commit, with `-dirty-<digest>` for a changed tree.
 */
export const sourceCommit = (root: string): string => {
  const git = (...parameters: string[]): string =>
    execFileSync('git', parameters, { cwd: root, encoding: 'utf8', maxBuffer: 2 ** 28 });
  const paths = ['packages/viewer/src', 'packages/core/brep-table/src', ':!*.md'];
  const commit = git('rev-parse', 'HEAD').trim();
  const digest = createHash('sha256');
  const changes = git('diff', 'HEAD', '--', ...paths);
  const added = git('ls-files', '--others', '--exclude-standard', '--', ...paths);
  if (changes === '' && added === '') {
    return commit;
  }
  digest.update(changes);
  for (const file of added.split('\n').filter(Boolean)) {
    digest.update(file).update(readFileSync(join(root, file)));
  }
  return `${commit}-dirty-${digest.digest('hex').slice(0, 8)}`;
};

/**
 * Replaces a file whole: a reader, or a run after a power cut, sees the old text or the new, never a part.
 *
 * @param path - The file.
 * @param text - Its new text.
 */
export const writeAtomically = (path: string, text: string): void => {
  const temporary = `${path}.${process.pid}.tmp`;
  const file = openSync(temporary, 'w');
  try {
    writeFileSync(file, text);
    fsyncSync(file);
  } finally {
    closeSync(file);
  }
  renameSync(temporary, path);
};

const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // Another user's process answers EPERM: it is alive.
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
};

/** A process's parent and command line, or undefined for one that is gone or cannot be read. */
const describeProcess = (pid: number): string | undefined =>
  attempt(() =>
    execFileSync('ps', ['-ww', '-o', 'ppid=,command=', '-p', String(pid)], { encoding: 'utf8', timeout: 5000 }),
  );

/** What the command is made of: `pnpm` and `nx` naming the bench, and the shell in which `nx` starts Vitest. */
const benchCommand = /^(?:\S*\/)?(?:(?:node|pnpm|nx)\s.*brep-gh|sh -c vitest run .*brep-gh)/su;

/**
 * The processes of the bench's command above this one. Not what started that command: a shell or a script may end while
 * the run it left in the background goes on. When one of them is killed outright, nothing passes the end on to the rest, and the run would keep the GPU busy to the
 * end of its budget with no terminal to stop it from. So the run looks for them at every save.
 *
 * @param describe - A process's parent and command line.
 * @param pid - Where to start.
 * @returns Their ids, nearest first.
 */
export const commandProcesses = (describe = describeProcess, pid = process.ppid): number[] => {
  const [, parent, command] = /^\s*(\d+)\s+(.*)$/su.exec(describe(pid) ?? '') ?? [];
  return command !== undefined && benchCommand.test(command)
    ? [pid, ...commandProcesses(describe, Number(parent))]
    : [];
};

/** What opening the bench's folder gives the browser. */
export type BenchOpening = Readonly<{ refusals: string[]; warnings: string[] }>;

/** The bench's files on this machine. */
export type BenchFiles = Readonly<{
  open: () => BenchOpening;
  load: (name: string) => string | undefined;
  /** Saves a file; the answer names what now asks the run to stop (a disk or memory line, a killed command). */
  save: (name: string, text: string) => string[];
  /** The operator stops the run (Ctrl-C): the last save's open row is not one that ended the run without a word. */
  stop: () => void;
  close: () => void;
}>;

/**
 * The bench's results folder, held by one process at a time.
 *
 * @param directory - The folder.
 * @param options - The machine's reader, whether refusals are only warnings (`BREP_GH_FORCE=1`), and the processes the run
 *   does not outlive.
 * @returns Its operations.
 */
export const benchFiles = (
  directory: string,
  options: Readonly<{
    read?: (directory: string) => MachineReading;
    force?: boolean;
    command?: readonly number[];
  }> = {},
): BenchFiles => {
  const read = options.read ?? readMachine;
  const lock = join(directory, '.running');
  const pathOf = (name: string): string => {
    if (!/^[\w.-]+\.json$/u.test(name) || name.startsWith('.')) {
      throw new Error(`Not a results file name: ${name}`);
    }
    return join(directory, name);
  };
  const judge = (toTakeBytes?: number): MachineVerdict => {
    const verdict = judgeMachine(read(directory), toTakeBytes);
    return options.force
      ? { refusals: [], warnings: [...verdict.warnings, ...verdict.refusals.map((line) => `${line} (forced)`)] }
      : verdict;
  };
  /** Each file as this run last saved it: the results, and the adapter's memory. */
  const last = new Map<string, string>();
  let isStopped = false;
  return {
    open: () => {
      mkdirSync(directory, { recursive: true });
      const owner = attempt(() => Number(readFileSync(lock, 'utf8')));
      if (owner !== undefined && owner !== process.pid && isAlive(owner)) {
        return { refusals: [`another bench run (process ${owner}) is writing results`], warnings: [] };
      }
      const verdict = judge(machineLines.benchMemoryBytes);
      if (verdict.refusals.length === 0) {
        writeFileSync(lock, String(process.pid));
      }
      const names = readdirSync(directory).filter((name) => name.startsWith('brep-gh-') && name.endsWith('.json'));
      const older = olderFilesWarning(names.map((name) => [name, readFileSync(join(directory, name), 'utf8')]));
      return { ...verdict, warnings: [...verdict.warnings, ...older] };
    },
    load: (name) => (existsSync(pathOf(name)) ? readFileSync(pathOf(name), 'utf8') : undefined),
    save: (name, given) => {
      const text = isStopped ? stoppedByHand(given) : given;
      writeAtomically(pathOf(name), text);
      last.set(name, text);
      const isLeftBehind = options.command?.some((pid) => !isAlive(pid)) ?? false;
      return [
        ...judge().refusals,
        ...(isLeftBehind ? ['the command that started the run was killed'] : []),
        ...(isStopped ? ['stopped by hand'] : []),
      ];
    },
    stop: () => {
      isStopped = true;
      for (const [name, text] of last) {
        writeAtomically(pathOf(name), stoppedByHand(text));
      }
    },
    close: () => {
      if (attempt(() => Number(readFileSync(lock, 'utf8'))) === process.pid) {
        rmSync(lock, { force: true });
      }
    },
  };
};
