/**
 * OP96: on a phone, every Settings control leads somewhere. The crawl opens each section the build shows from the
 * Settings list, then clicks every visible, enabled control in it, one at a time from a fresh load, and asserts that
 * what is seen changes (a page pushed, a dialog, menu or toast opened, a value or a state flipped, the URL moved), or
 * that the control is marked as leaving Tau (a link to another origin or a new tab, a clipboard copy, an OS picker).
 * A switch or checkbox is clicked a second time to put the stored preference back, so later controls see the build's
 * own state. Text and number fields are not crawled: they are destinations themselves (OP86 is unit-tested).
 */
import { expect, test } from 'vitest';
import * as target from '#support/external-target.js';
import { openTouchPhone } from '#support/phone-page.js';

const viewport = { width: 390, height: 844 } as const;

/** Every section the catalogue can show; a build that hides one skips it. */
const sectionIds = [
  'general',
  'account',
  'security',
  'repositories',
  'billing',
  'data-controls',
  'viewer',
  'compute',
  'machines',
  'models',
  'agents',
  'filesystem',
  'browser',
  'experimental',
] as const;

const dialog = '[role="dialog"]';
const listRow = (id: string): string => `${dialog} [data-return-focus="section:${id}"]`;
const region = `${dialog} [role="region"][aria-label$=" settings"]`;
const crawlable =
  'button, a[href], [role="switch"], [role="checkbox"], [role="radio"], [role="combobox"], [role="tab"], [role="link"]';

/*
 * Controls that hand off outside the page, so nothing in it has to change: the clipboard and the OS's file and folder
 * pickers, which a headless browser never shows.
 */
const handedOff = /copy|add workspace|choose folder|change folder|select folder|upload|download/iu;

type Control = {
  readonly index: number;
  readonly name: string;
  readonly role: string;
  /** Leaves Tau: another origin or a new tab. */
  readonly isExternal: boolean;
  /** A radio already chosen: choosing it again changes nothing by design. */
  readonly isChosen: boolean;
};

/* What the person sees, minus focus and tooltips: the URL, the open layers, every control state and the page text. */
const installViewSnapshot = async (): Promise<void> => {
  await target.addInitScript(() => {
    const scope = globalThis as typeof globalThis & { settingsCrawlView?: () => string };
    scope.settingsCrawlView = () => {
      const tooltips = [...document.querySelectorAll<HTMLElement>('[role="tooltip"], [data-slot="tooltip-content"]')];
      let text = document.body.textContent;
      for (const tooltip of tooltips) {
        text = text.replace(tooltip.textContent, '');
      }
      const states = [
        ...document.querySelectorAll<HTMLElement>(
          '[aria-checked], [aria-expanded], [aria-pressed], [aria-selected], [data-state]',
        ),
      ]
        .filter((element) => !element.closest('[role="tooltip"], [data-slot="tooltip-content"]'))
        .map((element) =>
          [
            element.getAttribute('aria-checked'),
            element.getAttribute('aria-expanded'),
            element.getAttribute('aria-pressed'),
            element.getAttribute('aria-selected'),
            // A tooltip trigger's state follows focus, not the control.
            element.dataset['state']?.replace(/^(?:delayed|instant)-open$/u, 'closed'),
          ].join('|'),
        )
        .join(',');
      const layers = document.querySelectorAll(
        '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [data-sonner-toast], [data-slot="push-page"]',
      ).length;
      return [location.href, String(layers), states, text].join('\n');
    };
  });
};

const view = async (): Promise<string> =>
  target.evaluate(() => (globalThis as typeof globalThis & { settingsCrawlView: () => string }).settingsCrawlView());

/** Whether what is seen differs from `before` within `timeout`. */
const changesFrom = async (before: string, timeout = 3000): Promise<boolean> => {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    // oxlint-disable-next-line no-await-in-loop -- polls the page until it changes or the time is up.
    if ((await view()) !== before) {
      return true;
    }
    // oxlint-disable-next-line no-await-in-loop -- as above.
    await target.delay(150);
  }
  return false;
};

/** Open Settings on its list and push one section; false when this build does not list it. */
const openSection = async (id: string): Promise<boolean> => {
  await target.navigate('/?settings=general');
  await target.expectVisible(`${dialog} [data-return-focus^="section:"]`, 60_000);
  if (!(await target.isVisible(listRow(id)))) {
    return false;
  }
  await target.click(listRow(id), { touch: true });
  await target.expectVisible(region, 30_000);
  await target.expectUrl(new RegExp(`[?&]settings=${id}(?:&|$)`, 'u'));
  return true;
};

/** Tag the section's visible, enabled controls in document order and describe them. */
const tagControls = async (): Promise<Control[]> =>
  target.evaluate(
    ({ regionSelector, selector }) => {
      const root = document.querySelector(regionSelector);
      if (!root) {
        return [];
      }
      const controls = [...root.querySelectorAll<HTMLElement>(selector)].filter(
        (element) =>
          element.checkVisibility() &&
          !element.matches(':disabled, [aria-disabled="true"]') &&
          // A control nested in another (a button inside a link row) is reached through its outer control.
          !element.parentElement?.closest(
            'button, a[href], [role="switch"], [role="checkbox"], [role="radio"], [role="combobox"]',
          ),
      );
      return controls.map((element, index) => {
        element.dataset['settingsCrawl'] = String(index);
        const anchor = element.closest('a[href]');
        const href = anchor?.getAttribute('href') ?? undefined;
        const isExternal =
          anchor !== null &&
          (anchor.getAttribute('target') === '_blank' ||
            (href !== undefined && new URL(href, location.href).origin !== location.origin));
        const role = element.getAttribute('role') ?? element.tagName.toLowerCase();
        return {
          index,
          name: (element.getAttribute('aria-label') ?? element.textContent).trim().replaceAll(/\s+/gu, ' '),
          role,
          isExternal,
          isChosen: role === 'radio' && element.getAttribute('aria-checked') === 'true',
        };
      });
    },
    { regionSelector: region, selector: crawlable },
  );

const controlAt = (index: number): string => `${region} [data-settings-crawl="${String(index)}"]`;

test('reaches every Settings section from the list, and Back and Close lead out of it', async () => {
  await openTouchPhone(viewport);
  await target.navigate('/?settings=general');
  await target.expectVisible(`${dialog} [data-return-focus^="section:"]`, 60_000);
  const listed = await target.evaluate(
    (selector) => [...document.querySelectorAll<HTMLElement>(selector)].map((row) => row.dataset['returnFocus'] ?? ''),
    `${dialog} [data-return-focus^="section:"]`,
  );
  expect(listed.length).toBeGreaterThan(3);

  await target.click(listRow('general'), { touch: true });
  await target.expectVisible(region, 30_000);
  await target.click(`${dialog} button[aria-label="Back to Settings"]`, { touch: true });
  await target.expectVisible(listRow('general'));
  await target.expectHidden(region);
  await target.click(`${dialog} button[aria-label="Close settings"]`, { touch: true });
  await target.expectHidden(dialog);
  expect(new URL(await target.currentUrl()).searchParams.has('settings')).toBe(false);
});

for (const id of sectionIds) {
  test(`every control in ${id} reaches a destination on a phone`, async (context) => {
    await openTouchPhone(viewport);
    await installViewSnapshot();
    if (!(await openSection(id))) {
      context.skip();
      return;
    }
    const controls = await tagControls();
    const dead: string[] = [];

    for (const { index } of controls) {
      // A fresh section for each control, so one destination never hides the next control.
      // oxlint-disable-next-line no-await-in-loop -- one control at a time, from a fresh load.
      await openSection(id);
      // oxlint-disable-next-line no-await-in-loop -- as above.
      const tagged = await tagControls();
      const current = tagged[index];
      if (current === undefined || current.isChosen) {
        continue;
      }
      if (current.isExternal || handedOff.test(current.name)) {
        continue;
      }
      // oxlint-disable-next-line no-await-in-loop -- as above.
      const before = await view();
      // oxlint-disable-next-line no-await-in-loop -- as above.
      await target.click(controlAt(index), { touch: true });
      // oxlint-disable-next-line no-await-in-loop -- as above.
      if (!(await changesFrom(before))) {
        dead.push(`${current.role} "${current.name}"`);
        continue;
      }
      if (current.role === 'switch' || current.role === 'checkbox') {
        // Put the stored preference back for the controls after it.
        // oxlint-disable-next-line no-await-in-loop -- as above.
        await target.click(controlAt(index), { touch: true });
      }
    }

    expect(dead, `Settings › ${id}: controls that changed nothing`).toEqual([]);
  }, 600_000);
}
