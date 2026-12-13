import type { ComponentProps, ReactNode } from 'react';
import { act, render, screen } from '@testing-library/react';
import type {
  DockviewApi,
  DockviewGroupPanel,
  DockviewGroupPanelApi,
  DockviewPanelApi,
  IDockviewHeaderActionsProps,
  IDockviewPanel,
} from 'dockview-react';
import { mock } from 'vitest-mock-extended';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Mock } from 'vitest';
import { TooltipProvider } from '@taucad/ui/components/tooltip';

const mobileState = vi.hoisted(() => ({ current: false }));
const comboBoxSpy = vi.hoisted(() => vi.fn());

vi.mock('@taucad/ui/components/combobox-responsive', async () => {
  const { createElement } = await import('react');
  return {
    ComboBoxResponsive: (properties: { readonly children: ReactNode; readonly isNested?: boolean }) => {
      comboBoxSpy(properties);
      return createElement(
        'div',
        {
          'data-is-nested': String(properties.isNested ?? false),
          'data-testid': mobileState.current ? 'drawer-root' : 'popover-root',
        },
        properties.children,
      );
    },
  };
});

const { DockviewOpenFilesComboBox, DockviewTabOverflowPicker } =
  await import('#components/panes/dockview-tab-overflow-picker.js');

type CapturedComboBoxProperties = {
  readonly groupedItems: Array<{ readonly name: string; readonly items: IDockviewPanel[] }>;
  readonly value: IDockviewPanel | undefined;
  readonly getValue: (panel: IDockviewPanel) => string;
  readonly renderLabel: (panel: IDockviewPanel, activePanel: IDockviewPanel | undefined) => ReactNode;
  readonly onSelect: (value: string) => void;
  readonly title: string;
  readonly description: string;
  readonly searchPlaceHolder: string;
  readonly emptyListMessage: string;
  readonly popoverProperties: { readonly align: string };
};

type ObserverRecord = {
  readonly callback: ResizeObserverCallback;
  readonly disconnect: Mock<() => void>;
  readonly observe: Mock<(target: Element) => void>;
};

const observers: ObserverRecord[] = [];
const roots: HTMLElement[] = [];

const createPanel = ({
  id,
  title,
  params,
}: {
  readonly id: string;
  readonly title?: string;
  readonly params?: Record<string, unknown>;
}): IDockviewPanel => {
  const api = mock<DockviewPanelApi>({ id, setActive: vi.fn() });
  Object.defineProperty(api, 'title', { value: title });
  const panel = mock<IDockviewPanel>({ id });
  Object.defineProperties(panel, {
    api: { value: api },
    params: { value: params },
  });
  return panel;
};

const createProperties = ({
  panels,
  activePanel = panels[0],
  clientWidth,
  scrollWidth,
}: {
  readonly panels: IDockviewPanel[];
  readonly activePanel?: IDockviewPanel;
  readonly clientWidth: number;
  readonly scrollWidth: number;
}): { readonly properties: IDockviewHeaderActionsProps; readonly tabs: HTMLElement } => {
  const groupElement = document.createElement('div');
  const tabs = document.createElement('div');
  tabs.className = 'dv-tabs-container';
  Object.defineProperties(tabs, {
    clientWidth: { configurable: true, value: clientWidth },
    scrollWidth: { configurable: true, value: scrollWidth },
  });
  groupElement.append(tabs);
  document.body.append(groupElement);
  roots.push(groupElement);

  const group = mock<DockviewGroupPanel>();
  Object.defineProperty(group, 'element', { value: groupElement });

  return {
    tabs,
    properties: {
      activePanel,
      panels,
      group,
      api: mock<DockviewGroupPanelApi>(),
      containerApi: mock<DockviewApi>(),
      isGroupActive: true,
      headerPosition: 'top',
    },
  };
};

const renderPicker = (properties: ComponentProps<typeof DockviewTabOverflowPicker>) =>
  render(
    <TooltipProvider>
      <DockviewTabOverflowPicker {...properties} />
    </TooltipProvider>,
  );

const flushMeasurement = (): void => {
  act(() => {
    vi.advanceTimersByTime(16);
  });
};

const getComboBoxProperties = (): CapturedComboBoxProperties =>
  comboBoxSpy.mock.lastCall?.[0] as CapturedComboBoxProperties;

beforeEach(() => {
  vi.useFakeTimers();
  mobileState.current = false;
  comboBoxSpy.mockClear();
  observers.length = 0;

  globalThis.ResizeObserver = class ResizeObserver {
    public readonly record: ObserverRecord;

    public constructor(callback: ResizeObserverCallback) {
      this.record = { callback, disconnect: vi.fn(), observe: vi.fn() };
      observers.push(this.record);
    }

    public observe(target: Element): void {
      this.record.observe(target);
    }

    public unobserve(): void {
      // No-op: the production hook only needs observe/disconnect.
    }

    public disconnect(): void {
      this.record.disconnect();
    }
  };
});

afterEach(() => {
  vi.useRealTimers();
  for (const root of roots.splice(0)) {
    root.remove();
  }
});

describe('DockviewTabOverflowPicker', () => {
  it('should reserve a stable slot while all tabs fit', () => {
    const panel = createPanel({ id: 'one', title: 'One' });
    const { properties } = createProperties({ panels: [panel], clientWidth: 300, scrollWidth: 300 });

    renderPicker(properties);
    flushMeasurement();

    expect(screen.queryByRole('button', { name: 'Open tabs' })).not.toBeInTheDocument();
    expect(comboBoxSpy).not.toHaveBeenCalled();
    expect(document.querySelector('[data-slot=tab-overflow]')).toHaveClass('size-7', 'shrink-0');
  });

  it('renders a named 28px action visible at rest and exposes every group panel with searchable identity', () => {
    const source = createPanel({ id: 'file-1', title: 'main.ts', params: { filePath: 'src/main.ts' } });
    const viewer = createPanel({ id: 'view-2', title: 'assembly.step', params: { entryPath: 'models/assembly.step' } });
    const fallback = createPanel({ id: 'panel-without-title' });
    const { properties } = createProperties({
      panels: [source, viewer, fallback],
      activePanel: viewer,
      clientWidth: 200,
      scrollWidth: 480,
    });

    renderPicker(properties);

    const trigger = screen.getByRole('button', { name: 'Open tabs' });
    expect(trigger).toHaveClass('size-7');
    // Overflowed tabs need a route visible at rest, not the pane actions' hover reveal.
    expect(trigger).not.toHaveClass('dv-pane-action');
    const comboBox = getComboBoxProperties();
    expect(comboBox.groupedItems).toEqual([{ name: 'Open tabs', items: [source, viewer, fallback] }]);
    expect(comboBox.value).toBe(viewer);
    expect(comboBox.getValue(source)).toBe('main.ts src/main.ts file-1');
    expect(comboBox.getValue(viewer)).toBe('assembly.step models/assembly.step view-2');
    expect(comboBox.getValue(fallback)).toBe('panel-without-title panel-without-title');
    expect(comboBox).toMatchObject({
      title: 'Open tabs',
      description: 'Search and activate an open tab in this pane.',
      searchPlaceHolder: 'Search open tabs…',
      emptyListMessage: 'No open tabs found.',
      popoverProperties: { align: 'end' },
    });
    // OP91: the list takes the shared 'auto' threshold (search above 8 tabs), never a count of its own.
    expect(comboBox).not.toHaveProperty('isSearchEnabled');

    render(<>{comboBox.renderLabel(viewer, viewer)}</>);
    // Rows show the title only; the path stays searchable through the value above.
    expect(screen.getByText('assembly.step')).toBeInTheDocument();
    expect(screen.queryByText('models/assembly.step')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Active tab')).toBeInTheDocument();
  });

  it('uses the same custom and fallback icons as the owning tab renderer', () => {
    const utility = createPanel({ id: 'parameters', title: 'Parameters' });
    const viewer = createPanel({ id: 'viewer', title: 'Model' });
    const { properties } = createProperties({
      panels: [utility, viewer],
      activePanel: viewer,
      clientWidth: 100,
      scrollWidth: 300,
    });

    renderPicker({
      ...properties,
      leadingIcon: 'viewer',
      getIcon: (panel) => (panel.api.id === utility.api.id ? <span data-testid='parameters-tab-icon' /> : undefined),
    });
    flushMeasurement();

    const comboBox = getComboBoxProperties();
    const utilityLabel = render(<>{comboBox.renderLabel(utility, viewer)}</>);
    expect(screen.getByTestId('parameters-tab-icon')).toBeInTheDocument();
    utilityLabel.unmount();

    const viewerLabel = render(<>{comboBox.renderLabel(viewer, viewer)}</>);
    expect(viewerLabel.container.querySelector('svg[aria-hidden=true]')).toHaveClass('size-3', 'shrink-0');
  });

  it('activates only the selected panel', () => {
    const first = createPanel({ id: 'first', title: 'First' });
    const second = createPanel({ id: 'second', title: 'Second' });
    const { properties } = createProperties({ panels: [first, second], clientWidth: 100, scrollWidth: 300 });

    renderPicker(properties);
    flushMeasurement();
    const comboBox = getComboBoxProperties();
    comboBox.onSelect(comboBox.getValue(second));

    expect(first.api.setActive).not.toHaveBeenCalled();
    expect(second.api.setActive).toHaveBeenCalledOnce();
  });

  it('lists a tab Dockview splices into the same panels array (#2291)', () => {
    const first = createPanel({ id: 'first', title: 'First' });
    const opened = createPanel({ id: 'opened', title: 'package.json' });
    const panels = [first];
    const { properties } = createProperties({ panels, clientWidth: 100, scrollWidth: 300 });
    const view = renderPicker(properties);
    flushMeasurement();

    // Dockview's group model opens a tab by splicing the array it already handed the header actions.
    panels.push(opened);
    view.rerender(
      <TooltipProvider>
        <DockviewTabOverflowPicker {...properties} panels={panels} />
      </TooltipProvider>,
    );

    expect(getComboBoxProperties().groupedItems).toEqual([{ name: 'Open tabs', items: [first, opened] }]);
  });

  it('remeasures when the group panel count changes', () => {
    const first = createPanel({ id: 'first', title: 'First' });
    const second = createPanel({ id: 'second', title: 'Second' });
    const { properties, tabs } = createProperties({ panels: [first], clientWidth: 300, scrollWidth: 300 });
    const view = renderPicker(properties);
    flushMeasurement();
    expect(screen.queryByRole('button', { name: 'Open tabs' })).not.toBeInTheDocument();

    Object.defineProperty(tabs, 'scrollWidth', { configurable: true, value: 500 });
    view.rerender(
      <TooltipProvider>
        <DockviewTabOverflowPicker {...properties} panels={[first, second]} />
      </TooltipProvider>,
    );
    flushMeasurement();

    expect(screen.getByRole('button', { name: 'Open tabs' })).toBeInTheDocument();
    expect(observers).toHaveLength(2);
    expect(observers[0]?.disconnect).toHaveBeenCalledOnce();
  });

  it('clears stale overflow when the last panel closes', () => {
    const panel = createPanel({ id: 'one', title: 'One' });
    const { properties } = createProperties({ panels: [panel], clientWidth: 100, scrollWidth: 300 });
    const view = renderPicker(properties);
    flushMeasurement();
    expect(screen.getByRole('button', { name: 'Open tabs' })).toBeInTheDocument();

    view.rerender(
      <TooltipProvider>
        <DockviewTabOverflowPicker {...properties} activePanel={undefined} panels={[]} />
      </TooltipProvider>,
    );
    flushMeasurement();

    expect(screen.queryByRole('button', { name: 'Open tabs' })).not.toBeInTheDocument();
  });

  it('responds to tab-strip resize and disposes its observer', () => {
    const panel = createPanel({ id: 'one', title: 'One' });
    const { properties, tabs } = createProperties({ panels: [panel], clientWidth: 100, scrollWidth: 300 });
    const view = renderPicker(properties);
    flushMeasurement();
    expect(screen.getByRole('button', { name: 'Open tabs' })).toBeInTheDocument();

    Object.defineProperty(tabs, 'scrollWidth', { configurable: true, value: 100 });
    act(() => {
      observers[0]?.callback([], {} as ResizeObserver);
    });
    flushMeasurement();
    expect(screen.queryByRole('button', { name: 'Open tabs' })).not.toBeInTheDocument();

    view.unmount();
    expect(observers[0]?.disconnect).toHaveBeenCalledOnce();
  });

  it('should measure before paint without scheduling a later frame', () => {
    const requestFrame = vi.spyOn(globalThis, 'requestAnimationFrame');
    const panel = createPanel({ id: 'one', title: 'One' });
    const { properties } = createProperties({ panels: [panel], clientWidth: 100, scrollWidth: 300 });

    const view = renderPicker(properties);
    view.unmount();

    expect(requestFrame).not.toHaveBeenCalled();
    expect(observers[0]?.disconnect).toHaveBeenCalledOnce();
  });

  it('uses the responsive combobox as a desktop popover and standalone mobile drawer', () => {
    const panel = createPanel({ id: 'one', title: 'One' });
    const desktop = createProperties({ panels: [panel], clientWidth: 100, scrollWidth: 300 });
    const view = renderPicker(desktop.properties);
    flushMeasurement();
    expect(screen.getByTestId('popover-root')).toHaveAttribute('data-is-nested', 'false');

    view.unmount();
    mobileState.current = true;
    const mobile = createProperties({ panels: [panel], clientWidth: 100, scrollWidth: 300 });
    renderPicker(mobile.properties);
    flushMeasurement();
    expect(screen.getByTestId('drawer-root')).toHaveAttribute('data-is-nested', 'false');
  });
});

type CapturedRowsProperties = {
  readonly groups: ReadonlyArray<{
    readonly key: string;
    readonly rows: ReadonlyArray<{
      readonly value: string;
      readonly title: string;
      readonly description?: string;
      readonly leading?: { readonly icon?: React.ReactNode };
    }>;
  }>;
  readonly value: string | undefined;
  readonly title: string;
  readonly onSelect: (value: string) => void;
  readonly shouldCloseOnSelect: (value: string) => boolean;
};

describe('DockviewOpenFilesComboBox', () => {
  const files = [
    createPanel({ id: 'file-a', title: 'main.ts', params: { filePath: 'main.ts' } }),
    createPanel({ id: 'file-b', title: 'gear.ts', params: { filePath: 'parts/gears/gear.ts' } }),
  ];
  const actions = [{ key: 'file-actions', rows: [{ value: 'action:open-file', title: 'Open file' }] }];
  const renderOpenFiles = (
    onAction = vi.fn(),
    getReadOnlyLabel?: (panel: (typeof files)[number]) => string | undefined,
  ) => {
    render(
      <DockviewOpenFilesComboBox
        panels={files}
        shownPanel={files[1]}
        actions={actions}
        isActionKeptOpen={(value) => value === 'action:open-file'}
        onAction={onAction}
        getReadOnlyLabel={getReadOnlyLabel}
      >
        <button type='button'>gear.ts</button>
      </DockviewOpenFilesComboBox>,
    );
    return comboBoxSpy.mock.lastCall?.[0] as CapturedRowsProperties;
  };

  it('lists the open files in one card, each with its folder, checks the shown one, then the action cards', () => {
    const properties = renderOpenFiles();

    expect(properties.title).toBe('Open files');
    expect(properties.groups.map((group) => group.key)).toEqual(['open-files', 'file-actions']);
    expect(properties.groups[0]?.rows.map(({ title, description }) => [title, description])).toEqual([
      ['main.ts', 'Project root'],
      ['gear.ts', 'parts/gears'],
    ]);
    expect(properties.value).toBe('panel:file-b');
  });

  it('activates a picked file and hands an action row to the caller', () => {
    const onAction = vi.fn();
    const properties = renderOpenFiles(onAction);

    properties.onSelect('panel:file-a');
    properties.onSelect('action:open-file');

    expect(files[0]?.api.setActive).toHaveBeenCalledOnce();
    expect(onAction).toHaveBeenCalledExactlyOnceWith('action:open-file');
  });

  it('stays open for an action that pushes its own page, and closes on a file', () => {
    const properties = renderOpenFiles();

    expect(properties.shouldCloseOnSelect('action:open-file')).toBe(false);
    expect(properties.shouldCloseOnSelect('panel:file-a')).toBe(true);
  });

  it('leads a read-only file with the lock and says why in place of its folder', () => {
    const properties = renderOpenFiles(vi.fn(), (panel) =>
      panel.id === 'file-b' ? 'Dependencies · read-only' : undefined,
    );
    const [main, gear] = properties.groups[0]?.rows ?? [];

    expect(gear?.description).toBe('Dependencies · read-only');
    expect(main?.description).toBe('Project root');
    render(<div>{gear?.leading?.icon}</div>);
    expect(document.querySelector('[data-provenance-glyph=lock]')).not.toBeNull();
  });
});
