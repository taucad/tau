/** Observe the native worker process tree independently of application-written diagnostic records. */
import { execFileSync } from 'node:child_process';
import { z } from 'zod';
import { createWindowsPowerShellEnvironment } from '#main/windows-signature.js';
// oxlint-disable-next-line no-restricted-imports -- Native driver contract is script-owned.
import type { QualificationProcesses } from './qualification-platform-types.mjs';

/** One process as the qualification reads it; `created` (Windows FILETIME) is absent where `ps` does not give it. */
export type QualificationProcessRecord = { pid: number; parent: number; command: string; created?: number };

/**
 * Whether a process descends from `mainPid`, following parent ids.
 *
 * Windows keeps a process's parent id after that parent exits and then reuses the id, so a stale parent id can name a
 * newer, unrelated process: in run 47391349259 the session's csrss.exe and winlogon.exe named the exited smss.exe's id,
 * which a sandboxed Python worker had taken, and read as Tau's descendants. A parent never starts after its child, so
 * the walk stops at a "parent" created after the child.
 *
 * @param records - Every process, from one snapshot.
 * @param mainPid - The application's main process.
 * @returns The descendant test.
 */
export const qualificationDescendants = (
  records: readonly QualificationProcessRecord[],
  mainPid: number,
): ((pid: number) => boolean) => {
  const byPid = new Map(records.map((record) => [record.pid, record]));
  return (pid) => {
    const seen = new Set<number>();
    let current = byPid.get(pid);
    while (current && !seen.has(current.pid)) {
      if (current.parent === mainPid) {
        const main = byPid.get(mainPid);
        return !(main?.created !== undefined && current.created !== undefined && main.created > current.created);
      }
      seen.add(current.pid);
      const parent = byPid.get(current.parent);
      if (parent?.created !== undefined && current.created !== undefined && parent.created > current.created) {
        return false;
      }
      current = parent;
    }
    return false;
  };
};

export const discoverQualificationProcesses = (
  mainPid: number,
  rendererPid: number,
): QualificationProcesses & { nativeAncestry: Array<{ pid: number; parent: number; command: string }> } => {
  if (!Number.isSafeInteger(mainPid) || mainPid < 1 || !Number.isSafeInteger(rendererPid) || rendererPid < 1) {
    throw new Error('Qualification requires live process identifiers');
  }
  const records =
    process.platform === 'win32'
      ? z
          .array(z.object({ pid: z.number(), parent: z.number(), command: z.string(), created: z.number().optional() }))
          .parse(
            JSON.parse(
              execFileSync(
                'powershell.exe',
                [
                  '-NoProfile',
                  '-NonInteractive',
                  '-Command',
                  '@(Get-CimInstance Win32_Process | ForEach-Object { $p = @{pid=[int]$_.ProcessId;parent=[int]$_.ParentProcessId;command=[string]$_.CommandLine}; if ($_.CreationDate) { $p.created = [long]$_.CreationDate.ToFileTimeUtc() }; $p }) | ConvertTo-Json -Compress',
                ],
                { env: createWindowsPowerShellEnvironment(process.env), encoding: 'utf8', timeout: 30_000 },
              ),
            ),
          )
      : execFileSync('ps', ['-axo', 'pid=,ppid=,command='], { encoding: 'utf8', timeout: 30_000 })
          .trim()
          .split('\n')
          .flatMap((line) => {
            const match = /^\s*(\d+)\s+(\d+)\s+(.+)$/u.exec(line);
            return match ? [{ pid: Number(match[1]), parent: Number(match[2]), command: match[3] ?? '' }] : [];
          });
  const descendant = qualificationDescendants(records, mainPid);
  if (!records.some((record) => record.pid === mainPid) || !descendant(rendererPid)) {
    throw new Error('Renderer is not a live descendant of the installed application');
  }
  const nativeChildPids = records
    .filter(
      (record) =>
        descendant(record.pid) && /(?:[/\\]|\b)python(?:3(?:\.\d+)?)?(?:\.exe)?(?:\s|"|$)/iu.test(record.command),
    )
    .map((record) => record.pid);
  if (nativeChildPids.length === 0) {
    throw new Error('No live native Python worker descendant was observed');
  }
  return {
    mainPid,
    rendererPids: [rendererPid],
    nativeChildPids,
    nativeAncestry: records
      .filter((record) => descendant(record.pid))
      .map(({ pid, parent, command }) => ({ pid, parent, command })),
  };
};
