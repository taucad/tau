/**
 * Hardware bench kit (W20), the static page: the same run as the vitest entry, in any WebGPU browser (Safari, Firefox,
 * a phone), served by `pnpm nx run viewer:bench:brep-gh:page`. It downloads the results file instead of writing it.
 */
import { deviceClasses, runBrepGhBench } from '#bench/brep-gh/brep-gh-run.browser.test.js';
import type { BenchProfileName, DeviceClass } from '#bench/brep-gh/brep-gh-run.browser.test.js';
import { committedFixtures, measureDisplayInterval } from '#bench/brep-gh/brep-gh-fixtures.browser.test.js';

const form = document.querySelector<HTMLFormElement>('#bench-form');
const status = document.querySelector<HTMLOutputElement>('#bench-status');
const log = document.querySelector<HTMLPreElement>('#bench-log');
const download = document.querySelector<HTMLAnchorElement>('#bench-download');

const isDeviceClass = (value: string): value is DeviceClass => (deviceClasses as readonly string[]).includes(value);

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

/**
 * Run the bench with the form's choices and offer the results file.
 *
 * @param formElement - The bench form.
 */
const runFromForm = async (formElement: HTMLFormElement): Promise<void> => {
  const data = new FormData(formElement);
  const chosen = data.get('deviceClass');
  const chosenClass = typeof chosen === 'string' ? chosen : '';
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
    const results = await runBrepGhBench({
      profile,
      deviceClass: isDeviceClass(chosenClass) ? chosenClass : 'unspecified',
      size,
      displayIntervalMilliseconds: await measureDisplayInterval(),
      // `?only=H1,H7&fixtures=hollow-box` narrows a run, as BREP_GH_ONLY and BREP_GH_FIXTURES do.
      only: listParameter('only'),
      fixtures: listParameter('fixtures'),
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
      download.download = `brep-gh-${results.profile}-${results.deviceClass}-${results.createdAt.replaceAll(':', '-')}.json`;
      download.hidden = false;
      download.click();
    }
    setStatus('done', `Done: ${results.verdict.outcome}`);
  } catch (error) {
    setStatus('failed', `Failed: ${String(error)}`);
  }
};

form?.addEventListener('submit', (event) => {
  event.preventDefault();
  // The run reports its own failure on the page (status and log); nothing awaits the submit event.
  void runFromForm(form);
});
