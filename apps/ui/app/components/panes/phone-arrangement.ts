import type { WorkbenchNode } from '@taucad/workbench';

/**
 * What a dock holds, without how a desktop arranged it: the tree's shape and each tab, without sizes, the tab each
 * group shows or a file tab's Files sidecar. Two nodes with one key show the same things.
 */
function contentKey<Tab>(node: WorkbenchNode<Tab>): unknown {
  if (node.kind === 'group') {
    return { tabs: node.tabs.map((tab) => tabKey(tab)) };
  }
  return { direction: node.direction, children: node.children.map((child) => contentKey(child)) };
}

/** A tab's identity: everything it names but the Files sidecar a phone never shows. */
function tabKey(tab: unknown): string {
  if (typeof tab !== 'object' || tab === null) {
    return JSON.stringify(tab);
  }
  const { filesOpen: _filesOpen, ...identity } = tab as Readonly<Record<string, unknown>>;
  return JSON.stringify(Object.fromEntries(Object.entries(identity).toSorted(([a], [b]) => a.localeCompare(b))));
}

const isSameContent = <Tab>(a: WorkbenchNode<Tab>, b: WorkbenchNode<Tab>): boolean =>
  JSON.stringify(contentKey(a)) === JSON.stringify(contentKey(b));

/**
 * The node a phone reports, with the desktop arrangement kept where the shape is unchanged: each group's and split's
 * size, the tab a group shows, and each file tab's Files sidecar.
 */
function graft<Tab>(node: WorkbenchNode<Tab>, desktop: WorkbenchNode<Tab>): WorkbenchNode<Tab> {
  if (isSameContent(node, desktop)) {
    return desktop;
  }
  if (node.kind === 'group' && desktop.kind === 'group') {
    const desktopTabs = new Map(desktop.tabs.map((tab) => [tabKey(tab), tab]));
    return {
      ...node,
      size: desktop.size,
      tabs: node.tabs.map((tab) => {
        const kept = desktopTabs.get(tabKey(tab));
        if (kept === undefined || typeof tab !== 'object' || tab === null) {
          return tab;
        }
        const { filesOpen: _filesOpen, ...rest } = tab as Readonly<Record<string, unknown>>;
        const keptFilesOpen = (kept as Readonly<Record<string, unknown>>)['filesOpen'];
        return (keptFilesOpen === undefined ? rest : { ...rest, filesOpen: keptFilesOpen }) as Tab;
      }),
    };
  }
  if (
    node.kind === 'split' &&
    desktop.kind === 'split' &&
    node.direction === desktop.direction &&
    node.children.length === desktop.children.length
  ) {
    return {
      ...node,
      size: desktop.size,
      children: node.children.map((child, index) => graft(child, desktop.children[index]!)),
    };
  }
  return node;
}

/** One dock's saved arrangement, as a phone keeps it (`keepPhoneArrangement`). */
export type PhoneArrangement<Node> = Readonly<{
  /** The dock was shown a record's node: the arrangement a phone keeps. */
  shown: (node: Node) => void;
  /** What the dock shows now, as the record should hold it. */
  report: (node: Node) => Node;
  /** Whether the dock is projected for a phone now: set as the window crosses `md`. */
  setPhone: (isPhone: boolean) => void;
}>;

/**
 * What a phone may write of a dock's arrangement: `views` writes the views a person opened or closed (the stage's own
 * content, listed in All) with the desktop arrangement kept around them; `none` writes nothing once a record was shown
 * (the Editor, which shows one file of the desktop's workbench and opens the main file before a held record lands).
 */
export type PhoneWrites = 'views' | 'none';

/**
 * A phone never writes the saved arrangement (Mobile UI Policy, Rule 14): a dock under `md` shows one group of the
 * desktop layout at a phone's width, so what it would serialize carries sizes the phone's grid gave it, the tab it
 * shows and the Files sidecar state its file pane wrote. Each report a phone's dock makes to the layout passes through
 * here. A report that shows what the record holds is the record's own node, byte for byte, so nothing is written. With
 * `views`, one that changes what the dock holds keeps the desktop sizes, shown tabs and sidecars wherever the shape is
 * unchanged; with `none`, every report is the record's node. On a wider screen, and before a record was shown, every
 * report passes unchanged.
 *
 * @param writes - What a phone may write of this dock.
 * @param isPhone - Whether the dock is projected for a phone when it is made.
 * @returns The dock's arrangement keeper.
 */
export function keepPhoneArrangement<Tab>(writes: PhoneWrites, isPhone = false): PhoneArrangement<WorkbenchNode<Tab>> {
  let desktop: WorkbenchNode<Tab> | undefined;
  let isProjected = isPhone;
  return {
    setPhone: (next) => {
      isProjected = next;
    },
    shown: (node) => {
      desktop = node;
    },
    report: (node) => {
      if (!isProjected || desktop === undefined) {
        return node;
      }
      if (writes === 'none') {
        return desktop;
      }
      const kept = graft(node, desktop);
      desktop = kept;
      return kept;
    },
  };
}
