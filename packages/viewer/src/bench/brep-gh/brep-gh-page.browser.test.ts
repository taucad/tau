/**
 * Hardware bench kit (W20), the static page: the same run as the vitest entry, in any WebGPU browser (Safari, Firefox,
 * a phone), served by `pnpm nx run viewer:bench:brep-gh:page`. It keeps the results in this
 * browser's storage after every row, so a reload goes on from there, and downloads the file at the end.
 */
import {
  errorLines,
  gateLines,
  h7Notes,
  h7Problems,
  parseDeviceClass,
  resultsFileName,
  runBrepGhBench,
  runProblems,
} from '#bench/brep-gh/brep-gh-run.browser.test.js';
import type { BenchProfileName, BenchStore } from '#bench/brep-gh/brep-gh-run.browser.test.js';
import { stoppedByHand } from '#bench/brep-gh/brep-gh-stop.js';
import { committedFixtures, measureDisplayInterval } from '#bench/brep-gh/brep-gh-fixtures.browser.test.js';

const form = document.querySelector<HTMLFormElement>('#bench-form');
const status = document.querySelector<HTMLOutputElement>('#bench-status');
const log = document.querySelector<HTMLPreElement>('#bench-log');
const download = document.querySelector<HTMLAnchorElement>('#bench-download');

const setStatus = (state: string, text: string): void => {
  if (status) {
    status.dataset['status'] = state;
    status.textContent = text;
  }
};

const listParameter = (name: string): string[] | undefined => {
  const value = new URLSearchParams(globalThis.location.search).get(name);
  return value ? value.split(',') : undefined;
};

// The page's server puts the commit in its environment (`bench:brep-gh:page`).
const commit = (import.meta.env['VITE_BREP_GH_COMMIT'] as string | undefined) ?? 'unknown';

/** The file as last saved, for a page that is left in the middle of a row. */
let last: { name: string; text: string } | undefined;

// A reload or a closed tab is the operator's, not a crash: a page that crashed fires nothing.
globalThis.addEventListener('pagehide', () => {
  if (last) {
    localStorage.setItem(last.name, stoppedByHand(last.text));
  }
});

const store: BenchStore = {
  load: async (name) => localStorage.getItem(name) ?? undefined,
  save: async (name, text) => {
    localStorage.setItem(name, text);
    last = { name, text };
    return [];
  },
};

/**
 * Run the bench with the form's choices and offer the results file.
 *
 * @param formElement - The bench form.
 */
const runFromForm = async (formElement: HTMLFormElement): Promise<void> => {
  const data = new FormData(formElement);
  const chosen = data.get('deviceClass');
  const profile: BenchProfileName = data.get('profile') === 'dry-run' ? 'dry-run' : 'hardware';
  const native = data.get('size') === 'native';
  const size = native
    ? {
        width: Math.round(window.screen.width * window.devicePixelRatio),
        height: Math.round(window.screen.height * window.devicePixelRatio),
      }
    : undefined;
  setStatus('running', 'Running. Do not switch tabs.');
  for (const element of formElement.elements) {
    (element as HTMLInputElement).disabled = true;
  }
  try {
    // Refuses to start without a known class, before any GPU work.
    const deviceClass = parseDeviceClass(typeof chosen === 'string' ? chosen : undefined, profile);
    const results = await runBrepGhBench({
      profile,
      deviceClass,
      size,
      displayIntervalMilliseconds: await measureDisplayInterval(),
      // `?only=GH2,H7&fixtures=hollow-box` narrows a run, as BREP_GH_ONLY and BREP_GH_FIXTURES do.
      only: listParameter('only'),
      fixtures: listParameter('fixtures'),
      newton: new URLSearchParams(globalThis.location.search).get('newton') === '1',
      hierarchy: new URLSearchParams(globalThis.location.search).get('hierarchy') === '1',
      retry: new URLSearchParams(globalThis.location.search).get('retry') === '1',
      budgetMinutes: Number(new URLSearchParams(globalThis.location.search).get('budget') ?? 20),
      commit,
      store,
      source: committedFixtures,
      userAgent: navigator.userAgent,
      onProgress: (line) => {
        if (log) {
          log.textContent += `${line}\n`;
        }
      },
    });
    const blob = new Blob([`${JSON.stringify(results, undefined, 2)}\n`], {
      type: 'application/json',
    });
    if (download) {
      download.href = URL.createObjectURL(blob);
      download.download = resultsFileName(results);
      download.hidden = false;
      download.click();
    }
    if (log) {
      log.textContent += `${[...gateLines(results), ...results.restEffect].join('\n')}\n`;
    }
    // The page has no Vitest around it: it shows the checks the command asserts.
    const problems = [
      ...runProblems(results),
      ...errorLines(results),
      ...(results.h7.rows.length > 0 ? h7Problems(results) : []),
    ];
    if (log && problems.length > 0) {
      log.textContent += `Checks that do not pass:\n${problems.join('\n')}\n`;
    }
    const notes = h7Notes(results);
    if (log && notes.length > 0) {
      log.textContent += `Known defects and the mesh's own deviations (not failures):\n${notes.join('\n')}\n`;
    }
    const left = results.pending.length === 0 ? '' : ` ${results.pending.length} steps of a whole session left.`;
    setStatus('done', `Done: ${results.verdict.outcome}.${left}`);
  } catch (error) {
    setStatus('failed', `Failed: ${String(error)}`);
  } finally {
    // A finished or failed run leaves the form usable for the next one.
    for (const element of formElement.elements) {
      (element as HTMLInputElement).disabled = false;
    }
  }
};

form?.addEventListener('submit', (event) => {
  event.preventDefault();
  // The run reports its own failure on the page (status and log); nothing awaits the submit event.
  void runFromForm(form);
});
