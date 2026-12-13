import { Box, FileText, PanelTop } from 'lucide-react';
import type { WorkbenchNode, WorkbenchTab, WorkbenchView } from '@taucad/workbench';
import { cn } from '@taucad/ui/utils/cn';
import { paneTitle } from '#workbench-records/pane-titles.js';
import { viewName } from '#workbench-records/view-titles.js';

/** What a tile knows about a view: its saved record, or the fields the arrangement itself sent. */
export type ViewLabelSource = Readonly<{ name?: string; entryPath?: string }>;

type TabLabel = Readonly<{ title: string; detail?: string; icon: typeof Box }>;

/** "floor-plan" reads "Floor plan"; a generated id ("v-c474914e") has no words to read, so it reads "View". */
const humanizeId = (id: string): string => {
  if (/^v-[0-9a-f]+$/u.test(id)) {
    return 'View';
  }
  const words = id.replaceAll(/[-_]+/gu, ' ').trim();
  return words === '' ? 'View' : `${words[0]!.toUpperCase()}${words.slice(1)}`;
};

const fileName = (path: string): string => path.split('/').at(-1) ?? path;

/**
 * The words a tile shows for one tab: a view by its name and model file, a pane by its title, a file by its name.
 *
 * @param tab - The tab.
 * @param views - Known views by id: saved records first, then those the arrangement created.
 * @returns The tile's title, detail and glyph.
 */
export const tabLabel = (tab: WorkbenchTab, views: ReadonlyMap<string, ViewLabelSource>): TabLabel => {
  if (tab.kind === 'pane') {
    return { title: paneTitle(tab.pane), icon: PanelTop };
  }
  if (tab.kind === 'file') {
    return { title: fileName(tab.path), icon: FileText };
  }
  const view = views.get(tab.view);
  const entry = view?.entryPath === undefined ? undefined : fileName(view.entryPath);
  return { title: view?.name ?? humanizeId(tab.view), ...(entry ? { detail: entry } : {}), icon: Box };
};

/**
 * The views a tile can name: the project's saved records, overlaid by what the arrangement itself sent.
 *
 * @param records - The project's view records by id, when a project is open.
 * @param sent - The arrangement's own `views` patches, as far as they have arrived.
 * @returns Name and model file per view id.
 */
export const viewLabelSources = (
  records: ReadonlyMap<string, WorkbenchView> | undefined,
  sent: unknown,
): ReadonlyMap<string, ViewLabelSource> => {
  const sources = new Map<string, ViewLabelSource>();
  for (const [id, record] of records ?? []) {
    sources.set(id, { name: viewName(record), ...(record.entryPath === null ? {} : { entryPath: record.entryPath }) });
  }
  /* While the call streams its views arrive piecemeal: a patch counts once its id has. */
  for (const view of Array.isArray(sent) ? (sent as unknown[]) : []) {
    if (typeof view !== 'object' || view === null || typeof Reflect.get(view, 'id') !== 'string') {
      continue;
    }
    const id = Reflect.get(view, 'id') as string;
    const name: unknown = Reflect.get(view, 'name');
    const entryPath: unknown = Reflect.get(view, 'entryPath');
    sources.set(id, {
      ...sources.get(id),
      ...(typeof name === 'string' ? { name } : {}),
      ...(typeof entryPath === 'string' ? { entryPath } : {}),
    });
  }
  return sources;
};

function LayoutTile({
  tabs,
  active,
  views,
}: {
  readonly tabs: readonly WorkbenchTab[];
  readonly active: number | undefined;
  readonly views: ReadonlyMap<string, ViewLabelSource>;
}): React.JSX.Element {
  const shown = tabs[active ?? tabs.length - 1];
  if (shown === undefined) {
    return (
      <div
        data-slot='layout-tile'
        className='flex min-h-0 min-w-0 flex-1 items-center justify-center rounded-sm border border-dashed'
      >
        <span className='text-muted-foreground/70'>Empty</span>
      </div>
    );
  }
  const { title, detail, icon: Icon } = tabLabel(shown, views);
  const others = tabs.length - 1;
  return (
    <div
      data-slot='layout-tile'
      className='flex min-h-0 min-w-0 flex-1 flex-col items-center justify-center gap-0.5 rounded-sm border bg-background px-1.5 py-1 text-center'
    >
      <span className='flex max-w-full min-w-0 items-center gap-1 text-foreground'>
        <Icon aria-hidden='true' className='size-3 shrink-0 text-muted-foreground' />
        <span className='truncate'>{title}</span>
      </span>
      {detail !== undefined || others > 0 ? (
        <span className='max-w-full truncate text-muted-foreground'>
          {[detail, others > 0 ? `+${String(others)} ${others === 1 ? 'tab' : 'tabs'}` : undefined]
            .filter(Boolean)
            .join(' · ')}
        </span>
      ) : undefined}
    </div>
  );
}

/** How many tiles stand one above another: the grid grows a row's height for each, so a single tile stays a strip. */
const rowsIn = (node: WorkbenchNode): number =>
  node.kind === 'group'
    ? 1
    : node.direction === 'column'
      ? node.children.reduce((total, child) => total + rowsIn(child), 0)
      : Math.max(...node.children.map((child) => rowsIn(child)));

const tabKey = (tab: WorkbenchTab): string =>
  tab.kind === 'view' ? `view:${tab.view}` : tab.kind === 'pane' ? `pane:${tab.pane}` : `file:${tab.path}`;

/** A tree has no ids, but a tab sits in one place only: a node is named by the tabs it holds. */
const nodeKey = (node: WorkbenchNode): string =>
  node.kind === 'group'
    ? `[${node.tabs.map((tab) => tabKey(tab)).join(',')}]`
    : `${node.direction}(${node.children.map((child) => nodeKey(child)).join(',')})`;

function LayoutNode({
  node,
  views,
}: {
  readonly node: WorkbenchNode;
  readonly views: ReadonlyMap<string, ViewLabelSource>;
}): React.JSX.Element {
  if (node.kind === 'group') {
    return <LayoutTile tabs={node.tabs} active={node.active} views={views} />;
  }
  // Weights are relative: normalising them fills the split even when they sum to less than one.
  const total = node.children.reduce((sum, child) => sum + (child.size ?? 1), 0);
  return (
    <div
      data-slot='layout-split'
      data-direction={node.direction}
      className={cn('flex min-h-0 min-w-0 flex-1 gap-1', node.direction === 'row' ? 'flex-row' : 'flex-col')}
    >
      {node.children.map((child) => (
        <div
          key={nodeKey(child)}
          className='flex min-h-0 min-w-0'
          style={{ flexGrow: (child.size ?? 1) / total, flexBasis: 0 }}
        >
          <LayoutNode node={child} views={views} />
        </div>
      ))}
    </div>
  );
}

/**
 * A miniature of one lane's arrangement: every tab group as a tile, placed and sized as the lane will show it.
 *
 * @param properties - The lane tree, an optional caption, and the views its tiles can name.
 * @returns The miniature.
 */
export function WorkbenchLayoutGrid({
  node,
  caption,
  views,
}: {
  readonly node: WorkbenchNode;
  readonly caption?: string;
  readonly views: ReadonlyMap<string, ViewLabelSource>;
}): React.JSX.Element {
  return (
    <figure className='m-0 flex flex-col gap-1'>
      {caption ? <figcaption className='text-muted-foreground'>{caption}</figcaption> : undefined}
      <div
        data-slot='layout-grid'
        className='flex w-full rounded-md border bg-muted/40 p-1 text-xs dark:bg-muted/20'
        style={{ height: `calc(${String(rowsIn(node))} * 3rem + 0.5rem)` }}
      >
        <LayoutNode node={node} views={views} />
      </div>
    </figure>
  );
}
