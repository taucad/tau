// @vitest-environment node
/*
 * The drawer menu gate (Mobile UI Policy, Rule 5; Rule 6a).
 *
 * Every phone drawer menu list renders the same: its rows are drawer rows (`drawerRowAttributes`), grouped in cards on
 * the drawer's ground (`DrawerGroup`, or `drawerGroupCardClass` around a `DrawerList`'s rows), parted by spacing alone,
 * and a row lights only while pressed or keyboard-focused, never for the focus a drawer moves to it as it opens. The
 * project sheet, the composer's model selector and the phone Settings list each drew their own flat rows, separator
 * lines or focus-lit rows before this gate.
 *
 * This file reads source, the way the other `*.policy.node.test.ts` gates do, and fails on:
 *
 * - a file in `apps/ui/app` that marks drawer rows but draws no card for them;
 * - a hand-drawn separator line between a drawer's groups (an inset `before:` hairline above every group or list item
 *   after the first);
 * - a reviewed drawer menu that lights its rows on any focus (`highlight='focus'` with no drawer branch);
 * - a hand-built navigation row: a `MenuItemButton` with a chevron that is not a drawer row of a card, which a phone
 *   drawer draws as a bare line outside its cards (the export pane's "More formats" did). A row that opens more items
 *   in a picker is its sub-view (`subViews`) or a chevron row, which the shared list draws as a card row of its own;
 * - a hand-built picker footer: a row, band or button a picker draws below its list (`ComboBoxResponsive`'s old
 *   `footer`), which a phone drawer drew as bare lines under the card ("Add models", "Connect a folder…"). A picker's
 *   closing row is one of its `actions`, which the shared list draws as a drawer card of standard rows;
 * - a composer that renders its own model selector: every composer renders `ChatTextarea`, whose one selector is
 *   `ChatAgentSheet` (`chat-textarea-desktop.tsx`), so the home, project chat and hand-off composers open the same
 *   drawer.
 *
 * Adding a file to a reviewed list is a reviewed change to the policy rule, not a way to quiet the gate.
 */

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const appRoot = import.meta.dirname;

/** Every non-test source file under `apps/ui/app`. */
function sourceFiles(directory: string): string[] {
  return readdirSync(directory).flatMap((name) => {
    const path = join(directory, name);
    if (statSync(path).isDirectory()) {
      return sourceFiles(path);
    }
    return /\.tsx?$/u.test(name) && !/\.(test|spec|stories)\.tsx?$/u.test(name) && !name.endsWith('.d.ts')
      ? [path]
      : [];
  });
}

const read = (path: string): string => readFileSync(join(appRoot, path), 'utf8');

/** The source roots whose rows reach a phone drawer: the app and the shared panes it renders. */
const rowSourceRoots: readonly string[] = [
  appRoot,
  join(appRoot, '../../../packages/workbench-panes/src'),
  join(appRoot, '../../../packages/viewer/src'),
];

/** The drawer menus this gate reviewed, relative to `apps/ui/app`. */
const drawerMenus: readonly string[] = [
  'routes/w.$workspace.$project/mobile-project-top-bar.tsx',
  'components/chat/chat-agent-sheet.tsx',
  'components/settings/settings-dialog.tsx',
];

/** The composers, relative to `apps/ui/app`; each renders `ChatTextarea` and nothing that picks a model itself. */
const composers: readonly string[] = [
  'components/chat/new-project-chat-composer.tsx',
  'routes/w.$workspace.$project/chat-history.tsx',
];

/** What marks a model picker of a composer's own. */
const ownModelPickers: readonly RegExp[] = [
  /\bChatAgentSheet\b/u,
  /\bChatModelSelector\b/u,
  /data-slot=['"]agent-trigger/u,
];

describe('drawer menus (Rule 5)', () => {
  const files = sourceFiles(appRoot).map((path) => relative(appRoot, path));

  it('should draw every drawer row in a card on the drawer ground', () => {
    const rowFiles = files.filter((path) => read(path).includes('drawerRowAttributes'));
    expect(rowFiles.length).toBeGreaterThan(0);
    for (const path of rowFiles) {
      expect(read(path), `${path} groups its drawer rows in cards`).toMatch(
        /\bDrawerGroup\b|\bdrawerGroupCardClass\b/u,
      );
    }
  });

  it.each(drawerMenus)('should keep %s a menu drawer of cards with no separator lines', (path) => {
    const source = read(path);
    expect(source, 'its rows are drawer rows').toContain('drawerRowAttributes');
    expect(source, 'its groups are cards').toMatch(/\bDrawerGroup\b|\bdrawerGroupCardClass\b/u);
    // An inset hairline drawn above a group or between list items is the separator Rule 5 removed.
    expect(source).not.toMatch(/not-first-of-type:before:|\[&>li:not\(:first-child\)\]:before:/u);
    // A drawer row lights for keyboard focus only (`focusVisible`); `focus` lights it as the drawer opens.
    expect(source).not.toMatch(/highlight=['"]focus['"]/u);
  });
});

describe('navigation rows (Rule 5)', () => {
  it('should open more items from a shared list row, never a chevron drawn on an action row', () => {
    const offenders = rowSourceRoots.flatMap((root) =>
      sourceFiles(root).flatMap((path) => {
        const source = readFileSync(path, 'utf8');
        const rows = source.match(/<MenuItemButton\b[\s\S]*?<\/MenuItemButton>/gu) ?? [];
        // A chevron row is a drawer row of a card (its `drawerRowAttributes`, spread or direct), or not hand-built.
        const isDrawerRow = (row: string): boolean =>
          /\bdrawerRow(Attributes|Class)\b/u.test(row) ||
          (/\{\.\.\.\w+\}/u.test(row) && /\bdrawerRowAttributes\b/u.test(source));
        return rows.some((row) => /\bChevron(Right|Left)\b/u.test(row) && !isDrawerRow(row))
          ? [relative(join(appRoot, '../../..'), path)]
          : [];
      }),
    );
    expect(offenders).toEqual([]);
  });
});

describe('picker footers (Rule 5)', () => {
  it('should draw a picker’s closing rows as its actions, never a footer or menu row of its own', () => {
    const offenders = rowSourceRoots.flatMap((root) =>
      sourceFiles(root).flatMap((path) => {
        const pickers = readFileSync(path, 'utf8').match(/<ComboBoxResponsive\b[\s\S]*?<\/ComboBoxResponsive>/gu) ?? [];
        // A picker's rows are the list's: a `footer` or a `MenuItemButton` handed to it is a row it draws itself.
        return pickers.some((picker) => /\bfooter=|<MenuItemButton\b/u.test(picker))
          ? [relative(join(appRoot, '../../..'), path)]
          : [];
      }),
    );
    expect(offenders).toEqual([]);
  });

  it('should give the shared list no slot for content below its rows', () => {
    const list = readFileSync(join(appRoot, '../../../packages/ui/src/components/combobox-responsive.tsx'), 'utf8');
    const properties = /export type ComboBoxResponsiveProperties<T>[\s\S]*?\n\};/u.exec(list)?.[0] ?? '';
    expect(properties).toContain('readonly actions?:');
    expect(properties).not.toMatch(/\breadonly footer\??:/u);
  });
});

describe('the composers’ model selector', () => {
  it('should render one model selector, the agent sheet, from the shared composer', () => {
    const owners = sourceFiles(appRoot)
      .map((path) => relative(appRoot, path))
      .filter((path) => /import \{[^}]*\bChatAgentSheet\b[^}]*\} from/u.test(read(path)));
    /* The composer's pill, and the error cards' Switch model, which opens the same sheet from the card. */
    expect(owners).toEqual([
      'components/chat/chat-agent-sheet-button.tsx',
      'components/chat/chat-textarea-desktop.tsx',
    ]);
    expect(read('components/chat/chat-textarea.tsx')).toMatch(/<ChatTextareaDesktop\b/u);
  });

  it('should open Home’s composer as the new-project composer, its static bar only a face until it loads', () => {
    const home = read('routes/_index/home-chat-composer.tsx');
    expect(home).toMatch(/\buseNewProjectComposer\b/u);
    for (const picker of ownModelPickers) {
      expect(home).not.toMatch(picker);
    }
  });

  it.each(composers)('should open the shared selector from %s, never one of its own', (path) => {
    const source = read(path);
    expect(source, `${path} renders the shared composer`).toMatch(/<ChatTextarea\b/u);
    for (const picker of ownModelPickers) {
      expect(source).not.toMatch(picker);
    }
  });
});
