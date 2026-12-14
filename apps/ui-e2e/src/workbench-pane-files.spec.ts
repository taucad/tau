import { expect, test } from 'vitest';
import { page as selectors } from 'vitest/browser';
import type { Locator } from 'vitest/browser';
import * as target from '#support/external-target.js';

const seedRoute = '/__e2e/project-file-tree';
const seedProjectName = 'sgenoud/models file-tree e2e';

const treeItem = (owner: Locator, path: string): Locator =>
  owner.getByCss(`[data-testid="file-tree-item"][data-file-tree-path="${path}"]`);

const filesPane = (): Locator => selectors.getByRole('region', { name: /^Files for /u }).first();

const readCommandInputVisualState = async (input: Locator) =>
  target.evaluateLocator(input, (element) => {
    const wrapper = element.closest<HTMLElement>('[data-slot="command-input-wrapper"]');
    if (!wrapper) {
      throw new Error('Command input wrapper was missing.');
    }

    const inputBounds = element.getBoundingClientRect();
    const wrapperBounds = wrapper.getBoundingClientRect();
    const inputStyle = getComputedStyle(element);
    return {
      borderLeftWidth: Number.parseFloat(inputStyle.borderLeftWidth),
      borderRadius: Number.parseFloat(inputStyle.borderRadius),
      height: Number.parseFloat(inputStyle.height),
      leftInset: inputBounds.left - wrapperBounds.left,
      rightInset: wrapperBounds.right - inputBounds.right,
      wrapperBottomBorderWidth: Number.parseFloat(getComputedStyle(wrapper).borderBottomWidth),
    };
  });

/** A drawer is a touch surface: its filter field takes the 40px touch row height (`--spacing-touch-row`). */
const touchRowHeight = 40;
/** A sheet header's search field is the chrome search at the one phone field height, 36px (`--field-search-size`). */
const chromeSearchHeight = 36;
/**
 * A popover's filter field sits 4px in; a drawer moves it to the drawer's 16px edge (`drawer-command-rows`, #1223); a
 * sheet header's field fills its slot (OP91).
 */
const fieldInset = { menu: 4, drawer: 16, header: 0 } as const;

const expectModernCommandInput = async (
  input: Locator,
  surface: 'menu' | 'drawer' | 'header' = 'menu',
): Promise<void> => {
  await target.expectVisible(input);
  const state = await readCommandInputVisualState(input);
  if (surface === 'drawer') {
    expect(state.height).toBe(touchRowHeight);
  } else if (surface === 'header') {
    expect(state.height).toBe(chromeSearchHeight);
  } else {
    expect(state.height).toBeGreaterThanOrEqual(28);
    expect(state.height).toBeLessThan(32);
  }
  expect(state.borderRadius).toBeGreaterThan(0);
  expect(state.borderLeftWidth).toBe(1);
  expect(state.leftInset).toBe(fieldInset[surface]);
  expect(state.leftInset).toBeCloseTo(state.rightInset, 1);
  expect(state.wrapperBottomBorderWidth).toBe(0);
};

// The command palette's field is its dialog header: 36px and borderless inside the shared padded wrapper.
const expectCommandPaletteHeaderInput = async (input: Locator): Promise<void> => {
  await target.expectVisible(input);
  const state = await readCommandInputVisualState(input);
  expect(state.height).toBe(36);
  expect(state.borderLeftWidth).toBe(0);
  expect(state.leftInset).toBe(4);
  expect(state.leftInset).toBeCloseTo(state.rightInset, 1);
  expect(
    await target.evaluateLocator(input, (element) => {
      const icon = element.closest('[data-slot="command-input-wrapper"]')?.querySelector('svg');
      return icon ? getComputedStyle(icon).display : 'none';
    }),
  ).toBe('none');
};

const readHeaderInlinePadding = async (actions: Locator) =>
  target.evaluateLocator(actions, (element) => {
    const pane = element.closest('[data-file-pane-id]');
    const breadcrumbs = pane?.querySelector('nav[aria-label="File breadcrumbs"]');
    const header = breadcrumbs ? breadcrumbs.parentElement : element.parentElement;
    if (!header?.contains(element)) {
      throw new Error('File actions were not inside their pane header.');
    }
    const style = getComputedStyle(header);
    return {
      left: Number.parseFloat(style.paddingLeft),
      right: Number.parseFloat(style.paddingRight),
    };
  });

const openSeededProject = async (): Promise<void> => {
  await target.navigate(seedRoute);
  try {
    await target.expectUrl(/\/w\/[^/]+\/[^/]+/u, 10_000);
  } catch {
    const project = selectors.getByRole('link', { name: seedProjectName }).first();
    await target.expectVisible(project, 60_000);
    const href = await target.getAttribute(project, 'href');
    if (!href) {
      throw new Error('Seeded project link did not include an href.');
    }
    await target.navigate(href);
    await target.expectUrl(/\/w\/[^/]+\/[^/]+/u, 60_000);
  }

  await target.expectVisible(selectors.getByTestId('cad-viewer-canvas-region').getByCss('canvas').first(), 60_000);
  if (!(await target.isVisible(filesPane()))) {
    await target.click(selectors.getByRole('button', { name: /Search/u }));
    const search = selectors.getByPlaceholder('Search projects, chats, and actions…');
    await target.fill(search, 'Open files');
    await target.click(selectors.getByText('Open files', { exact: true }));
  }
  await target.expectVisible(filesPane(), 15_000);
};

test('should own Files and Markdown views independently in each Workbench pane', async () => {
  await target.setViewport({ width: 1440, height: 900 });
  await openSeededProject();

  await target.expectCount(selectors.getByRole('button', { name: 'Toggle Files pane' }), 0);
  const initialRegion = selectors.getByRole('region', { name: 'Files for Open file' });
  await target.click(treeItem(initialRegion, 'package.json'));

  const packageTab = selectors.getByCss('.dv-tab[aria-label="package.json"]');
  const packageRegion = selectors.getByRole('region', { name: 'Files for package.json' });
  await target.expectVisible(packageTab, 15_000);
  await target.expectVisible(packageRegion, 15_000);
  const packageActions = selectors.getByRole('group', { name: 'File actions for package.json' });
  const packageFilesToggle = packageActions.getByRole('button', { name: 'Hide files for package.json' });
  const createFile = packageActions.getByRole('button', { name: 'Create new file' });
  await target.expectVisible(createFile);
  await target.expectVisible(packageActions.getByRole('button', { name: 'Create new folder' }));
  await target.expectVisible(packageActions.getByRole('button', { name: 'Collapse all folders' }));
  const toggleBounds = await target.boundingBox(packageFilesToggle);
  const createFileBounds = await target.boundingBox(createFile);
  if (!toggleBounds || !createFileBounds) {
    throw new Error('Files header controls did not have layout bounds.');
  }
  expect(createFileBounds.x).toBeLessThan(toggleBounds.x);
  expect(await readHeaderInlinePadding(packageActions)).toEqual({ left: 4, right: 4 });

  await target.click(selectors.getByRole('button', { name: 'package.json', exact: true }).first());
  const fileFilter = selectors.getByCss('input[data-slot="command-input"][placeholder="Filter files…"]');
  await expectModernCommandInput(fileFilter);
  const fileSelectorChrome = await target.evaluateLocator(fileFilter, (element) => {
    const popover = element.closest<HTMLElement>('[data-slot="popover-content"]');
    const filesRoot = [...document.querySelectorAll<HTMLButtonElement>('button')].find(
      (button) => button.textContent.trim() === 'Files' && popover?.contains(button),
    );
    const breadcrumb = filesRoot?.closest<HTMLElement>('[data-slot="omni-scroller"]')?.parentElement;
    if (!popover || !breadcrumb) {
      throw new Error('File selector chrome was incomplete.');
    }
    return {
      breadcrumbBottomBorderWidth: Number.parseFloat(getComputedStyle(breadcrumb).borderBottomWidth),
      popoverBorderWidth: Number.parseFloat(getComputedStyle(popover).borderTopWidth),
    };
  });
  expect(fileSelectorChrome).toEqual({ breadcrumbBottomBorderWidth: 0, popoverBorderWidth: 1 });
  await target.fill(fileFilter, 'readme.md');
  await target.expectVisible(
    selectors
      .getByCss('[data-slot="popover-content"]:has(input[data-slot="command-input"][placeholder="Filter files…"])')
      .getByText('readme.md', { exact: true }),
  );
  await target.emulateColorScheme('light');
  await target.screenshot(selectors.getByCss('body'), 'workbench-file-selector-light.png');
  await target.emulateColorScheme('dark');
  await target.screenshot(selectors.getByCss('body'), 'workbench-file-selector-dark.png');
  await target.emulateColorScheme('light');
  await target.press(fileFilter, 'Escape');
  await target.expectCount(fileFilter, 0);

  await target.click(
    selectors.getByCss('.dv-groupview:has(.dv-tab[aria-label="package.json"]) button[aria-label="Split right"]'),
  );
  await target.click(selectors.getByRole('button', { name: /^Files/u }));

  const openFileRegion = selectors.getByRole('region', { name: 'Files for Open file' });
  const openFileActions = selectors.getByRole('group', { name: 'File actions for Open file' });
  await target.expectVisible(packageRegion, 15_000);
  await target.expectVisible(openFileRegion, 15_000);
  expect(await readHeaderInlinePadding(openFileActions)).toEqual({ left: 4, right: 4 });
  await target.screenshot(selectors.getByCss('body'), 'workbench-pane-files-wide.png');

  const packageSeparator = packageRegion.getByRole('separator', { name: 'Resize Files pane' });
  await target.expectAttribute(packageSeparator, 'aria-valuenow', '176');
  await target.press(packageSeparator, 'ArrowLeft');
  await target.expectAttribute(packageSeparator, 'aria-valuenow', '184');

  await target.delay(1200);
  await target.reload();
  await target.expectVisible(packageRegion, 60_000);
  // The layout record keeps file tabs with their Files state; a placeholder pane returns as its launcher (B3).
  // Launchers are window-local, so the window's own launcher stays as a trailing tab in the first group (#1386).
  await target.expectCount(
    selectors.getByCss('.dv-groupview:has(.dv-tab[aria-label="package.json"]) .dv-tab[aria-label="New tab"]'),
    1,
    60_000,
  );
  const restoredLauncher = selectors.getByCss(
    '.dv-groupview:has(.dv-tab[aria-label="New tab"]):not(:has(.dv-tab[aria-label="package.json"]))',
  );
  await target.expectCount(restoredLauncher, 1, 60_000);
  await target.expectCount(openFileRegion, 0);
  await target.click(restoredLauncher.getByRole('button', { name: /^Files/u }));
  await target.expectVisible(openFileRegion, 15_000);
  await target.expectAttribute(
    packageRegion.getByRole('separator', { name: 'Resize Files pane' }),
    'aria-valuenow',
    '184',
  );

  await target.click(packageFilesToggle);
  await target.expectCount(packageRegion, 0);
  await target.expectCount(packageActions.getByRole('button', { name: 'Create new file' }), 0);
  await target.expectVisible(openFileRegion);

  const sourceDirectory = treeItem(openFileRegion, 'src');
  if ((await target.getAttribute(sourceDirectory, 'aria-expanded')) !== 'true') {
    await target.click(sourceDirectory, { position: { x: 8, y: 14 } });
  }
  await target.expectAttribute(sourceDirectory, 'aria-expanded', 'true');
  await target.click(treeItem(openFileRegion, 'src/readme.md'));

  const markdownRegion = selectors.getByRole('region', { name: 'Files for readme.md' });
  await target.expectVisible(markdownRegion, 15_000);
  await target.click(selectors.getByRole('button', { name: 'View source' }));
  await target.expectVisible(selectors.getByRole('button', { name: 'View preview' }));

  await target.click(packageTab, { button: 'right' });
  await target.click(selectors.getByRole('menuitem', { name: 'Reveal in File Tree' }));
  await target.expectVisible(packageRegion, 15_000);
  await target.expectAttribute(treeItem(packageRegion, 'package.json'), 'aria-selected', 'true');
  expect(await target.getAttribute(treeItem(markdownRegion, 'package.json'), 'aria-selected')).not.toBe('true');

  await target.setViewport({ width: 960, height: 800 });
  await target.expectVisible(selectors.getByRole('button', { name: 'View preview' }));
  await target.expectVisible(selectors.getByRole('button', { name: 'Hide files for package.json' }));
  await target.screenshot(selectors.getByCss('body'), 'workbench-pane-files-narrow.png');
});

test('should share modern command search chrome across command, model, and mobile drawers, beside the + kernel view', async () => {
  await target.emulateColorScheme('light');
  await target.setViewport({ width: 1440, height: 900 });
  await openSeededProject();

  await target.click(selectors.getByRole('button', { name: /Search/u }));
  const commandFilter = selectors.getByPlaceholder('Search projects, chats, and actions…');
  await expectCommandPaletteHeaderInput(commandFilter);
  await target.press(commandFilter, 'Escape');

  const chatComposer = selectors.getByCss('[class*="group/chat-textarea"]');
  if (!(await target.isVisible(chatComposer))) {
    await target.click(selectors.getByRole('button', { name: 'Toggle Chat lane' }));
  }
  await target.expectVisible(chatComposer);
  // The model list sits behind the agent sheet's overview: Escape steps back, then closes.
  const modelChange = selectors.getByRole('button', { name: /^Model: .*\. Change$/u });
  await target.click(chatComposer.getByRole('button', { name: /^Agent and model: /u }));
  await target.click(modelChange);
  const modelFilter = selectors.getByPlaceholder('Search models…');
  await expectModernCommandInput(modelFilter);
  await target.press(modelFilter, 'Escape');
  await target.expectCount(modelFilter, 0);
  await target.expectVisible(modelChange);
  await target.keyboardPress('Escape');
  await target.expectCount(modelChange, 0);

  // The kernel is a view of the composer's + menu (#2902). Its level and More kernels hold more than 8 kernels, so it
  // searches under 'auto' (OP91, OP102): an inline field in a popover, a header magnifier and no field in a drawer.
  // The sheet header's magnifier; the page's own Search button (the command palette) shares its name.
  const magnifier = selectors.getByCss('[data-slot="combobox-search-trigger"]');
  const kernelView = async (add: Locator, back: Locator, surface: 'popover' | 'drawer'): Promise<void> => {
    await target.click(add);
    await target.click(selectors.getByRole('option', { name: /^Kernel/u }));
    await target.expectVisible(back);
    await target.expectVisible(selectors.getByRole('option', { name: /^Replicad/u }).first());
    const field = selectors.getByPlaceholder('Search', { exact: true });
    if (surface === 'popover') {
      await target.expectVisible(field);
      await target.expectCount(magnifier, 0);
    } else {
      await target.expectCount(field, 0);
      await target.expectVisible(magnifier);
    }
  };
  await kernelView(
    chatComposer.getByRole('button', { name: 'Add context', exact: true }),
    selectors.getByRole('option', { name: /^Back/u }).first(),
    'popover',
  );
  await target.screenshot(selectors.getByCss('body'), 'workbench-command-search-light.png');
  // Escape steps back out of the view, then closes the menu.
  await target.keyboardPress('Escape');
  await target.expectVisible(selectors.getByRole('option', { name: /^Kernel/u }));
  await target.keyboardPress('Escape');
  await target.expectCount(selectors.getByRole('option', { name: /^Kernel/u }), 0);

  await target.setViewport({ width: 390, height: 844 });
  // The phone opens on the model stage (Option B): the composer lives on the Chat destination.
  const phoneChat = selectors
    .getByRole('navigation', { name: 'Workbench' })
    .getByRole('button', { name: 'Chat', exact: true });
  const agentTrigger = selectors.getByRole('button', { name: /^Agent and model: /u }).first();
  const phoneEditor = selectors.getByCss('[aria-label="Ask Tau to build anything..."]').first();
  if (!(await target.isVisible(phoneEditor))) {
    await target.click(phoneChat);
  }
  // The resting phone composer shows + / microphone / Send; focus unfolds the model selector (D18).
  await target.click(phoneEditor);
  await target.expectVisible(agentTrigger);
  // The phone composer is the same bar: its agent sheet opens as a drawer.
  await target.click(agentTrigger);
  await target.click(modelChange);
  // In a sheet the models view searches from its header (OP91): the magnifier opens the field, and Escape closes the
  // search before it steps back, then closes the sheet.
  const mobileModelFilter = selectors.getByPlaceholder('Search models…');
  await target.expectCount(mobileModelFilter, 0);
  await target.click(magnifier);
  await expectModernCommandInput(mobileModelFilter, 'header');
  await target.press(mobileModelFilter, 'Escape');
  await target.expectCount(mobileModelFilter, 0);
  await target.expectVisible(magnifier);
  await target.keyboardPress('Escape');
  await target.expectVisible(modelChange);
  await target.keyboardPress('Escape');
  await target.expectCount(modelChange, 0);

  // Closing the sheet returns focus to the editor; the phone's + opens the same menu, as a drawer. The phone's chat
  // is itself a drawer, so the menu stacks on it and its view's Back sits in the drawer's header (#2902).
  await kernelView(
    selectors.getByRole('button', { name: 'Add context', exact: true }).first(),
    selectors.getByRole('button', { name: 'Back to Add context', exact: true }),
    'drawer',
  );
  await target.emulateColorScheme('dark');
  await target.screenshot(selectors.getByCss('body'), 'workbench-command-search-mobile-dark.png');
});

test('should render native image controls in the file header instead of over the image', async () => {
  await target.setViewport({ width: 1440, height: 900 });
  await openSeededProject();

  // A software adapter defers automatic previews; the manual command still renders `thumbnail.webp` on any adapter.
  if (!(await target.isVisible(treeItem(filesPane(), 'thumbnail.webp')))) {
    await target.click(selectors.getByRole('button', { name: /Search/u }));
    await target.fill(selectors.getByPlaceholder('Search projects, chats, and actions…'), 'Update thumbnail');
    await target.click(selectors.getByText('Update thumbnail', { exact: true }));
    await target.expectVisible(selectors.getByText('Thumbnail updated', { exact: true }), 120_000);
  }
  await target.click(treeItem(filesPane(), 'thumbnail.webp'));

  const actions = selectors.getByRole('group', { name: 'File actions for thumbnail.webp' });
  const imageRegion = selectors.getByRole('region', { name: 'Image viewer: thumbnail.webp' });
  const fit = actions.getByRole('button', { name: 'Fit image' });
  const zoomOut = actions.getByRole('button', { name: 'Zoom out' });
  const actualSize = actions.getByRole('button', { name: 'Actual size' });
  const zoomIn = actions.getByRole('button', { name: 'Zoom in' });
  const download = actions.getByRole('link', { name: 'Download image' });

  await target.expectVisible(imageRegion, 15_000);
  await target.expectVisible(fit);
  await target.expectVisible(zoomOut);
  await target.expectVisible(actualSize);
  await target.expectVisible(zoomIn);
  await target.expectVisible(download);
  await target.expectCount(imageRegion.getByRole('button'), 0);
  await target.expectCount(imageRegion.getByRole('link'), 0);
  await target.expectCount(selectors.getByRole('region', { name: 'Files for thumbnail.webp' }), 0);
  await target.expectCount(selectors.getByRole('button', { name: 'Toggle Files pane' }), 0);

  await target.click(actualSize);
  expect(await target.textContent(actualSize)).toBe('100%');
  await target.click(zoomIn);
  expect(await target.textContent(actualSize)).toBe('125%');
  await target.click(fit);
  expect(await target.textContent(actualSize)).toBe('Fit');
  await target.screenshot(selectors.getByCss('body'), 'workbench-image-controls-wide.png');

  await target.setViewport({ width: 1100, height: 800 });
  await target.expectVisible(actions);
  await target.expectVisible(download);
  const downloadBounds = await target.boundingBox(download);
  if (!downloadBounds) {
    throw new Error('Download image control did not have layout bounds.');
  }
  expect(downloadBounds.x + downloadBounds.width).toBeLessThanOrEqual(1100);
  await target.screenshot(selectors.getByCss('body'), 'workbench-image-controls-narrow.png');
});
