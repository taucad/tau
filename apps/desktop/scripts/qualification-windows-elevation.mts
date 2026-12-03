/**
 * Purpose: Record every process started elevated on a disposable Windows host while Tau runs, for workflows that
 * launch a packaged app outside the route qualifier (Windows sandbox charter W7a, rows U01 and UX01).
 *
 * Usage:
 *   qualification-windows-elevation.mts start <observer.json> <tau directory>...
 *   qualification-windows-elevation.mts collect <observer.json> <evidence.json>
 *
 * `start` enables process-creation auditing and writes the observation. `collect` reads the Security log since then,
 * writes the evidence (command lines only for Tau's own processes) and fails when Tau started any elevated process.
 * Requires `TAU_QUALIFICATION_DISPOSABLE_HOST=1` on a Windows x64 host.
 */
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { z } from 'zod';
/* oxlint-disable no-restricted-imports -- The workflow observer shares the route qualifier's Windows observation. */
import {
  assertWindowsUpdateDrill,
  collectWindowsElevations,
  startWindowsElevationObserver,
  windowsElevationEvidence,
  windowsElevationObserverSchema,
} from './qualification-windows.mjs';
/* oxlint-enable no-restricted-imports */

const [command, observerPath, ...rest] = process.argv.slice(2);
if (observerPath === undefined) {
  throw new Error('Usage: qualification-windows-elevation.mts start|collect <observer.json> ...');
}
if (command === 'start') {
  if (rest.length === 0) {
    throw new Error('start needs at least one Tau directory');
  }
  const observer = startWindowsElevationObserver({ tauDirectories: rest.map((directory) => resolve(directory)) });
  await writeFile(observerPath, JSON.stringify(observer, undefined, 2), { flag: 'wx' });
  console.log(`Elevation observer started at Security record ${observer.recordId}`);
} else if (command === 'collect') {
  const evidencePath = z.string().min(1).parse(rest[0]);
  const observer = windowsElevationObserverSchema.parse(JSON.parse(await readFile(observerPath, 'utf8')) as unknown);
  const window = collectWindowsElevations(observer);
  await writeFile(evidencePath, JSON.stringify(windowsElevationEvidence(window), undefined, 2), { flag: 'wx' });
  const attributed = window.elevated.filter((start) => start.attributed);
  console.log(
    `${window.starts} process starts observed; ${window.elevated.length} elevated, ${attributed.length} by Tau (control seen at record ${window.control.recordId})`,
  );
  assertWindowsUpdateDrill({ mode: 'steady', elevated: window.elevated, component: '' });
} else {
  throw new Error(`Unknown command ${command ?? '(none)'}`);
}
