import type { Outcome } from '#expected.js';
import type { JavaResult } from '#tlc.js';
import { checkFreeDisk, parseTlcOutput, runJava, withMetadir } from '#tlc.js';
import type { FormalContext, LocatedTools } from '#toolchain.js';

export type TlxCase = {
  readonly tlx: Required<LocatedTools>['tlx'];
  /** Directory holding the module and its configuration; tlx runs there, as TLC does. */
  readonly directory: string;
  readonly module: string;
  readonly config: string;
  readonly env: NodeJS.ProcessEnv;
  readonly timeoutSeconds: number;
};

/**
 * The watchdog of one tlx run, whatever the tier. Its longest configuration takes 74 s on two workers, so
 * a run past this limit is one for TLC, and waiting longer would only delay it.
 */
export const tlxWatchdogSeconds = 300;

/**
 * The tlx command line: TLC's own options, bounded as TLC is: two workers, a memory budget, and spill files in a
 * private metadir. `-tlc` turns off the reductions of its default mode, so its verdicts, violated names
 * and state counts are defined as TLC's.
 */
export const tlxCommand = (
  { tlx, module, config }: Pick<TlxCase, 'tlx' | 'module' | 'config'>,
  metadir: string,
): { readonly command: string; readonly args: readonly string[] } => ({
  command: tlx.bin,
  args: ['check', '-tlc', module, '-config', config, '-workers', '2', '-maxmem', '3G', '-metadir', metadir],
});

/** One bounded tlx run, its text read by TLC's parser: a text it cannot read, or a tlx that does not start, is an error, never a pass. */
export const runTlxCase = async (
  context: FormalContext,
  run: TlxCase,
): Promise<{ readonly outcome: Outcome; readonly result: JavaResult }> =>
  withMetadir(context, 'tlx', async (metadir) => {
    checkFreeDisk(context.root);
    const timeoutSeconds = Math.min(run.timeoutSeconds, tlxWatchdogSeconds);
    const result = await runJava({
      ...tlxCommand(run, metadir),
      cwd: run.directory,
      // Its compiled code goes to the scratch directory too, so no run reads what another one left.
      env: { ...run.env, TLX_CACHE: metadir }, // eslint-disable-line @typescript-eslint/naming-convention -- environment variable
      timeoutSeconds,
    }).catch((error: unknown) => ({ output: `Error: tlx did not start: ${String(error)}`, seconds: 0, killed: false }));
    return {
      outcome: result.killed ? { error: `watchdog after ${timeoutSeconds}s` } : parseTlcOutput(result.output),
      result,
    };
  });
