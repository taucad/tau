// @vitest-environment jsdom
import { useState } from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@taucad/ui/components/tooltip';
import { ResponsiveSurfaceProvider } from '@taucad/ui/hooks/use-mobile';
import { KernelSettings, kernelSettingsGroups } from '#cad/kernel-settings.jsx';
import { ViewerSettings } from '#cad/viewer-settings.jsx';
import { ViewerViewFieldsProvider } from '#cad/viewer-view-fields.jsx';
import type { ViewerViewFieldPath, ViewerViewFieldSource, ViewerViewFields } from '#cad/viewer-view-fields.jsx';

type GraphicsState = {
  readonly context: {
    readonly enableSurfaces: boolean;
    readonly enableLines: boolean;
    readonly enableGizmo: boolean;
    readonly enableGrid: boolean;
    readonly enableAxes: boolean;
    readonly enableMatcap: boolean;
    readonly graphicsBackendPreference: 'webgl' | 'webgpu';
    readonly webGpuAvailable: boolean;
    readonly upDirection: 'x' | 'y' | 'z';
    readonly gridSizes: { readonly smallSize: number };
    readonly isGridSizeLocked: boolean;
    readonly displayUnits: { readonly length: { readonly metersPerUnit: number; readonly symbol: string } };
    /** The presented artifact; an SVG drawing is 2D. */
    readonly artifact: { readonly mimeType: string };
  };
};

type CameraState = {
  readonly context: {
    readonly view: { readonly requestedVerticalFieldOfView: number };
  };
};

const mocks = vi.hoisted(() => ({
  graphicsSend: vi.fn(),
  setOperationTimeout: vi.fn(),
  // A camera that shows each angle it is sent, as the real one does at once.
  cameraSend: vi.fn((event: { type: string; verticalFieldOfView?: number }) => {
    if (event.type === 'setVerticalFieldOfView' && event.verticalFieldOfView !== undefined) {
      mocks.fieldOfView = event.verticalFieldOfView;
    }
  }),
  geometryFormat: 'gltf' as 'gltf' | 'svg',
  fieldOfView: 42,
  smallSize: 0.001,
  isGridSizeLocked: false,
  operationTimeout: 60_000,
}));

vi.mock('#hooks/use-graphics.jsx', () => ({
  useGraphics: () => ({ send: mocks.graphicsSend }),
  useGraphicsSelector: <T,>(selector: (state: GraphicsState) => T): T =>
    selector({
      context: {
        enableSurfaces: true,
        enableLines: true,
        enableGizmo: true,
        enableGrid: true,
        enableAxes: true,
        enableMatcap: false,
        graphicsBackendPreference: 'webgpu',
        webGpuAvailable: true,
        upDirection: 'z',
        gridSizes: { smallSize: mocks.smallSize },
        isGridSizeLocked: mocks.isGridSizeLocked,
        displayUnits: { length: { metersPerUnit: 0.001, symbol: 'mm' } },
        artifact: {
          mimeType: mocks.geometryFormat === 'svg' ? 'image/svg+xml' : 'model/gltf-binary',
        },
      },
    }),
  useCameraRig: () => ({
    actorRef: {
      send: mocks.cameraSend,
      getSnapshot: () => ({ context: { view: { requestedVerticalFieldOfView: mocks.fieldOfView } } }),
    },
  }),
  useCameraSelector: <T,>(selector: (state: CameraState) => T): T =>
    selector({
      context: { view: { requestedVerticalFieldOfView: mocks.fieldOfView } },
    }),
}));

const fieldOfViewName = 'Field of view, 0° is orthographic';

/** Waits one task: a menu starts listening for presses outside, and returns focus, a task after it opens or closes. */
const nextTask = async (): Promise<void> => {
  await act(async () => {
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
  });
};

const renderViewerSettings = (viewFields?: ViewerViewFields): void => {
  render(
    <TooltipProvider>
      <ViewerViewFieldsProvider value={viewFields}>
        <ViewerSettings
          operationTimeout={{
            value: mocks.operationTimeout,
            defaultValue: 180_000,
            onChange: mocks.setOperationTimeout,
          }}
        />
      </ViewerViewFieldsProvider>
    </TooltipProvider>,
  );
};

const openViewerSettings = async (
  user: ReturnType<typeof userEvent.setup>,
  viewFields?: ViewerViewFields,
): Promise<void> => {
  renderViewerSettings(viewFields);
  await user.click(screen.getByRole('button', { name: 'Viewer settings' }));
};

/** Drags a slider from x 0 through each x in `moves`, then releases it, or cancels the drag. */
const dragSlider = (
  slider: HTMLElement,
  moves: readonly number[],
  { cancel = false }: { cancel?: boolean } = {},
): void => {
  const fire = (type: 'pointerdown' | 'pointermove' | 'pointerup' | 'pointercancel', clientX: number): void => {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX });
    Object.defineProperty(event, 'pointerId', { value: 1 });
    fireEvent(slider, event);
  };
  fire('pointerdown', 0);
  for (const x of moves) {
    fire('pointermove', x);
  }
  fire(cancel ? 'pointercancel' : 'pointerup', moves.at(-1) ?? 0);
};

const setFieldOfView = (verticalFieldOfView: number): { type: string; verticalFieldOfView: number } => ({
  type: 'setVerticalFieldOfView',
  verticalFieldOfView,
});

describe('ViewerSettings', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.geometryFormat = 'gltf';
    mocks.fieldOfView = 42;
    mocks.smallSize = 0.001;
    mocks.isGridSizeLocked = false;
    mocks.operationTimeout = 60_000;
  });

  it('should omit the always-on post-processing switch and removed viewer controls', async () => {
    const user = userEvent.setup();
    await openViewerSettings(user);

    expect(screen.queryByText('Post-processing')).not.toBeInTheDocument();
    expect(await screen.findByText('Timeout')).toBeVisible();
    expect(screen.queryByText('Environment')).not.toBeInTheDocument();
    expect(screen.queryByText('Studio')).not.toBeInTheDocument();
    expect(screen.queryByText('Performance')).not.toBeInTheDocument();
    expect(screen.queryByText('Backend')).not.toBeInTheDocument();
    expect(screen.queryByText('Graphics backend')).not.toBeInTheDocument();
    expect(screen.queryByText('WebGPU')).not.toBeInTheDocument();
  });

  it('should label the edge visibility switch Edges and toggle edge rendering', async () => {
    const user = userEvent.setup();
    await openViewerSettings(user);

    expect(screen.queryByText('Lines')).not.toBeInTheDocument();
    await user.click(screen.getByRole('switch', { name: 'Edges' }));

    expect(mocks.graphicsSend).toHaveBeenCalledWith({ type: 'setLinesVisibility', payload: false });
  });

  describe('with the host view commands (T3.5)', () => {
    it('should set each toggle, the up direction and the field of view in the view, showing only the angle live', async () => {
      const user = userEvent.setup();
      const set = vi.fn();
      await openViewerSettings(user, { set, reset: vi.fn() });

      await user.click(screen.getByRole('switch', { name: 'Edges' }));
      await user.click(screen.getByRole('switch', { name: 'Surfaces' }));
      await user.click(screen.getByRole('switch', { name: /Matcap/u }));
      await user.click(screen.getByRole('switch', { name: 'Gizmo' }));
      await user.click(screen.getByRole('switch', { name: 'Grid' }));
      await user.click(screen.getByRole('switch', { name: 'Axes' }));
      await user.click(screen.getByRole('radio', { name: 'Y-up' }));
      act(() => {
        screen.getByRole('menuitem', { name: `${fieldOfViewName}, 42°` }).focus();
      });
      await user.keyboard('{ArrowRight}');

      // A press on the switch itself also selects its row, so a toggle may be issued twice with one value.
      const issued = [...new Set(set.mock.calls.map((call) => JSON.stringify(call)))].map(
        (call) => JSON.parse(call) as unknown,
      );
      expect(issued).toEqual([
        ['display.lines', false],
        ['display.surfaces', false],
        ['display.matcap', true],
        ['display.gizmo', false],
        ['display.grid', false],
        ['display.axes', false],
        ['upDirection', 'y'],
        ['fieldOfView', 43],
      ]);
      expect(mocks.graphicsSend).not.toHaveBeenCalled();
      // The camera shows the angle at once instead of waiting for the record's write to come back.
      expect(mocks.cameraSend).toHaveBeenCalledExactlyOnceWith(setFieldOfView(43));
    });
    it('should show each step at once, write each, and go back to the saved angle when the latest write is refused', async () => {
      const user = userEvent.setup();
      const writes: Array<PromiseWithResolvers<boolean>> = [];
      const set = vi.fn(async (_leaf: string, _value: unknown) => {
        const write = Promise.withResolvers<boolean>();
        writes.push(write);
        return write.promise;
      });
      await openViewerSettings(user, { set, reset: vi.fn() });
      act(() => {
        screen.getByRole('menuitem', { name: `${fieldOfViewName}, 42°` }).focus();
      });

      // Both steps show while their writes are still in flight, and the second counts from the first.
      await user.keyboard('{ArrowRight}{ArrowRight}');
      expect(set.mock.calls).toEqual([
        ['fieldOfView', 43],
        ['fieldOfView', 44],
      ]);
      expect(mocks.cameraSend.mock.calls).toEqual([[setFieldOfView(43)], [setFieldOfView(44)]]);

      // An older write settling late changes nothing; the refused latest one puts the saved angle back.
      await act(async () => {
        writes[0]!.resolve(true);
        writes.at(-1)!.resolve(false);
        await Promise.all(writes.map(async (write) => write.promise));
      });
      expect(mocks.cameraSend).toHaveBeenLastCalledWith(setFieldOfView(42));

      await user.keyboard('{ArrowRight}');
      expect(set).toHaveBeenLastCalledWith('fieldOfView', 43);
    });

    it('should preview a drag on the camera and write only the angle it is released at', async () => {
      const user = userEvent.setup();
      const set = vi.fn(async (_leaf: string, _value: unknown) => true);
      await openViewerSettings(user, { set, reset: vi.fn() });
      const slider = screen
        .getByRole('spinbutton', { name: fieldOfViewName })
        .closest<HTMLElement>('[data-slot="dropdown-menu-slider-item"]')!;
      Object.defineProperty(slider, 'offsetWidth', { configurable: true, value: 90 });

      dragSlider(slider, [10, 20, 30, 40]);

      // Every step of the drag moves the camera; the record is written once, at the release.
      expect(mocks.cameraSend.mock.calls).toEqual([
        [setFieldOfView(52)],
        [setFieldOfView(62)],
        [setFieldOfView(72)],
        [setFieldOfView(82)],
      ]);
      expect(set.mock.calls).toEqual([['fieldOfView', 82]]);
    });

    it('should put the camera back when a drag is abandoned, writing nothing', async () => {
      const user = userEvent.setup();
      const set = vi.fn(async (_leaf: string, _value: unknown) => true);
      await openViewerSettings(user, { set, reset: vi.fn() });
      const slider = screen
        .getByRole('spinbutton', { name: fieldOfViewName })
        .closest<HTMLElement>('[data-slot="dropdown-menu-slider-item"]')!;
      Object.defineProperty(slider, 'offsetWidth', { configurable: true, value: 90 });

      dragSlider(slider, [10, 30], { cancel: true });

      expect(mocks.cameraSend).toHaveBeenLastCalledWith(setFieldOfView(42));
      expect(set).not.toHaveBeenCalled();
    });
  });

  describe('closing', () => {
    it('should return focus to the trigger when Escape closes the menu', async () => {
      const user = userEvent.setup();
      renderViewerSettings();
      const trigger = screen.getByRole('button', { name: 'Viewer settings' });
      act(() => {
        trigger.focus();
      });

      await user.keyboard('{Enter}');
      expect(screen.getByRole('menu')).toBeInTheDocument();
      await user.keyboard('{Escape}');

      expect(screen.queryByRole('menu')).not.toBeInTheDocument();
      expect(trigger).toHaveFocus();
    });

    it('should leave focus with the pointer when a press outside closes the menu', async () => {
      const user = userEvent.setup();
      await openViewerSettings(user);
      await nextTask();

      fireEvent.pointerDown(document.body);
      await nextTask();

      expect(screen.queryByRole('menu')).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Viewer settings' })).not.toHaveFocus();
    });
  });

  describe('prerendered (R8)', () => {
    /** Counts each new instance of the probe, a row of the menu's root view. */
    const probe = { mounts: 0 };
    function MountProbe(): React.JSX.Element {
      useState(() => {
        probe.mounts += 1;
        return probe.mounts;
      });
      return <span>Probe</span>;
    }

    const renderWithProbe = (): void => {
      render(
        <TooltipProvider>
          <ViewerSettings
            kernelSettings={<MountProbe />}
            operationTimeout={{ value: mocks.operationTimeout, defaultValue: 180_000, onChange: vi.fn() }}
          />
        </TooltipProvider>,
      );
    };

    beforeEach(() => {
      probe.mounts = 0;
    });

    it('should mount nothing before first open', async () => {
      renderWithProbe();
      await nextTask();
      await nextTask();

      expect(probe.mounts).toBe(0);
      expect(screen.queryByText('Probe')).not.toBeInTheDocument();
      expect(document.querySelector('[data-slot=dropdown-menu-content]')).toBeNull();
    });

    it('should mount nothing when the menu opens again', async () => {
      const user = userEvent.setup();
      renderWithProbe();
      const trigger = screen.getByRole('button', { name: 'Viewer settings' });
      await user.click(trigger);
      expect(screen.getByRole('menu')).toBeInTheDocument();
      await user.keyboard('{Escape}');
      await waitFor(() => {
        expect(screen.queryByRole('menu')).not.toBeInTheDocument();
      });
      // The next copy renders hidden while the page is idle.
      await nextTask();
      await nextTask();
      const prerendered = probe.mounts;

      await user.click(trigger);
      expect(screen.getByRole('menu')).toBeInTheDocument();
      expect(screen.getByText('Probe')).toBeVisible();
      expect(probe.mounts).toBe(prerendered);
    });

    it('should reopen fresh: at the root view, keyboard on the first row', async () => {
      const user = userEvent.setup();
      renderWithProbe();
      const trigger = screen.getByRole('button', { name: 'Viewer settings' });
      act(() => {
        trigger.focus();
      });
      await user.keyboard('{Enter}');
      await waitFor(() => {
        expect(screen.getByRole('menuitem', { name: /^Surfaces/u })).toHaveFocus();
      });
      await user.click(screen.getByRole('menuitem', { name: 'Timeout, 1 min' }));
      expect(screen.getByRole('group', { name: 'Timeout' })).toBeVisible();

      fireEvent.pointerDown(document.body);
      await nextTask();
      expect(screen.queryByRole('menu')).not.toBeInTheDocument();
      await nextTask();

      act(() => {
        trigger.focus();
      });
      await user.keyboard('{Enter}');
      const menu = screen.getByRole('menu');
      expect(within(menu).queryByRole('group', { name: 'Timeout' })).not.toBeInTheDocument();
      expect(within(menu).getByRole('menuitem', { name: 'Timeout, 1 min' })).toBeVisible();
      await waitFor(() => {
        expect(within(menu).getByRole('menuitem', { name: /^Surfaces/u })).toHaveFocus();
      });
      await user.keyboard('{ArrowDown}');
      expect(within(menu).getByRole('menuitem', { name: /^Edges/u })).toHaveFocus();
    });
  });

  describe('field of view', () => {
    it('should show the field of view after Up Direction and before Grid & units for 3D geometry', async () => {
      const user = userEvent.setup();
      await openViewerSettings(user);

      const input = screen.getByRole('spinbutton', { name: fieldOfViewName });
      expect(input).toHaveValue('42');
      expect(screen.getByText('Field of view')).toBeVisible();
      expect(screen.getByText('Up Direction').compareDocumentPosition(input)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
      const grid = screen.getByRole('menuitem', { name: 'Grid & units, 1 mm' });
      expect(input.compareDocumentPosition(grid)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
      expect(grid.compareDocumentPosition(screen.getByText('Rendering'))).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    });

    it('should omit the field of view for 2D geometry', async () => {
      mocks.geometryFormat = 'svg';
      const user = userEvent.setup();
      await openViewerSettings(user);

      expect(screen.getByText('Viewport')).toBeVisible();
      expect(screen.queryByRole('spinbutton', { name: fieldOfViewName })).not.toBeInTheDocument();
    });

    it('should read Orthographic at 0°', async () => {
      mocks.fieldOfView = 0;
      const user = userEvent.setup();
      await openViewerSettings(user);

      expect(screen.getByRole('spinbutton', { name: fieldOfViewName })).toHaveValue('0');
      expect(screen.getByText('Orthographic')).toBeVisible();
      expect(screen.queryByText('Field of view')).not.toBeInTheDocument();
    });

    it('should step 1° with the arrow keys and 5° while Shift is held', async () => {
      const user = userEvent.setup();
      await openViewerSettings(user);
      await user.click(screen.getByRole('spinbutton', { name: fieldOfViewName }));

      await user.keyboard('{ArrowUp}');
      expect(mocks.cameraSend).toHaveBeenLastCalledWith(setFieldOfView(43));

      await user.keyboard('{Shift>}{ArrowUp}{/Shift}');
      expect(mocks.cameraSend).toHaveBeenLastCalledWith(setFieldOfView(48));

      await user.keyboard('{Shift>}{ArrowDown}{/Shift}');
      expect(mocks.cameraSend).toHaveBeenLastCalledWith(setFieldOfView(43));
    });

    it('should round and clamp stepped and typed angles to 0–90°', async () => {
      mocks.fieldOfView = 88;
      const user = userEvent.setup();
      await openViewerSettings(user);
      const input = screen.getByRole('spinbutton', { name: fieldOfViewName });
      await user.click(input);

      await user.keyboard('{Shift>}{ArrowUp}{/Shift}');
      expect(mocks.cameraSend).toHaveBeenLastCalledWith(setFieldOfView(90));

      await user.clear(input);
      await user.type(input, '30.6');
      await user.keyboard('{Enter}');
      expect(mocks.cameraSend).toHaveBeenLastCalledWith(setFieldOfView(31));

      await user.clear(input);
      await user.type(input, '120');
      await user.keyboard('{Enter}');
      expect(mocks.cameraSend).toHaveBeenLastCalledWith(setFieldOfView(90));
    });

    it('should explain the row in a tooltip when the pointer moves over it', async () => {
      const user = userEvent.setup();
      await openViewerSettings(user);

      await user.hover(screen.getByRole('spinbutton', { name: fieldOfViewName }));

      const tooltip = await screen.findByRole('tooltip', {
        name: /Drag for field of view/,
      });
      expect(tooltip).toHaveTextContent('Drag for field of view · 0° is orthographic');
      expect(tooltip).toHaveTextContent('Click or Enter to type · ←→ step 1° · Shift 5° · P toggles orthographic');
    });

    it('should reach the row from the keyboard, explain it, and step it with ArrowRight', async () => {
      const user = userEvent.setup();
      await openViewerSettings(user);
      act(() => {
        screen.getByRole('menuitem', { name: 'Axes' }).focus();
      });

      await user.keyboard('{ArrowDown}');
      expect(screen.getByRole('menuitem', { name: `${fieldOfViewName}, 42°` })).toHaveFocus();
      expect(await screen.findByRole('tooltip', { name: /Drag for field of view/ })).toBeInTheDocument();

      await user.keyboard('{ArrowRight}');
      expect(mocks.cameraSend).toHaveBeenLastCalledWith(setFieldOfView(43));
      await user.keyboard('{Shift>}{ArrowRight}{/Shift}');
      expect(mocks.cameraSend).toHaveBeenLastCalledWith(setFieldOfView(48));
    });
  });

  describe('Grid & units', () => {
    const openGridUnits = async (user: ReturnType<typeof userEvent.setup>, viewFields?: ViewerViewFields) => {
      await openViewerSettings(user, viewFields);
      await user.click(screen.getByRole('menuitem', { name: /^Grid & units/u }));
      return screen.getByRole('group', { name: 'Grid & units' });
    };

    it('should read the grid size beside its chevron, and the lock when the size is locked', async () => {
      mocks.smallSize = 0.05;
      mocks.isGridSizeLocked = true;
      const user = userEvent.setup();
      await openViewerSettings(user);

      const row = screen.getByRole('menuitem', { name: 'Grid & units, 50 mm, locked' });
      expect(row).toMatchTextContent(/Grid & units50 mm$/u);
      expect(row.querySelector('.lucide-lock')).not.toBeNull();
    });

    it('should open the units under a Back row and a heading, and stay open on a unit and the lock', async () => {
      const user = userEvent.setup();
      const view = await openGridUnits(user);

      expect(within(view).getByRole('menuitem', { name: 'Back to Viewer settings' })).toMatchTextContent(/^Back$/u);
      expect(within(view).getByText('Unit')).toBeVisible();
      const units = within(view).getByRole('group', { name: 'Unit' });
      expect(
        within(units)
          .getAllByRole('menuitemradio')
          .map((row) => row.textContent),
      ).toEqual(['Millimetermm', 'Centimetercm', 'Meterm', 'Inchin', 'Footft', 'Yardyd']);
      expect(within(units).getByRole('menuitemradio', { name: /Millimeter/u })).toHaveAttribute('aria-checked', 'true');

      await user.click(within(units).getByRole('menuitemradio', { name: /Inch/u }));
      expect(mocks.graphicsSend).toHaveBeenCalledWith({ type: 'setGridUnit', payload: { unit: 'in' } });
      expect(screen.getByRole('group', { name: 'Grid & units' })).toBeVisible();

      await user.click(within(view).getByRole('switch', { name: 'Lock grid size (1 mm)' }));
      expect(mocks.graphicsSend).toHaveBeenCalledWith({ type: 'setGridSizeLocked', payload: true });
      expect(screen.getByRole('group', { name: 'Grid & units' })).toBeVisible();
      expect(within(view).getByText('Adjust grid size by changing zoom level')).toBeVisible();
    });

    it('should set the unit in the view with the host view commands', async () => {
      const user = userEvent.setup();
      const set = vi.fn();
      const view = await openGridUnits(user, { set, reset: vi.fn() });

      await user.click(within(view).getByRole('menuitemradio', { name: /Centimeter/u }));
      expect(set).toHaveBeenCalledWith('grid.unit', 'cm');
      expect(mocks.graphicsSend).not.toHaveBeenCalled();
    });

    it('should return to the row on Back', async () => {
      const user = userEvent.setup();
      const view = await openGridUnits(user);

      await user.click(within(view).getByRole('menuitem', { name: 'Back to Viewer settings' }));
      expect(screen.queryByRole('group', { name: 'Grid & units' })).not.toBeInTheDocument();
      await waitFor(() => {
        expect(screen.getByRole('menuitem', { name: 'Grid & units, 1 mm' })).toHaveFocus();
      });
    });

    it('should offer no row until the grid has a size', async () => {
      mocks.smallSize = 0;
      const user = userEvent.setup();
      await openViewerSettings(user);
      expect(screen.queryByRole('menuitem', { name: /^Grid & units/u })).not.toBeInTheDocument();
    });
  });

  describe('Timeout', () => {
    it('should read the timeout beside its chevron and open its options under Back and a heading', async () => {
      const user = userEvent.setup();
      await openViewerSettings(user);
      const row = screen.getByRole('menuitem', { name: 'Timeout, 1 min' });
      expect(row).toMatchTextContent(/1 min$/u);

      await user.click(row);
      const view = screen.getByRole('group', { name: 'Timeout' });
      expect(within(view).getByRole('menuitem', { name: 'Back to Viewer settings' })).toMatchTextContent(/^Back$/u);
      expect(within(view).getByText('Timeout')).toBeVisible();
      expect(within(view).getByRole('menuitemradio', { name: '1 min' })).toHaveAttribute('aria-checked', 'true');
    });

    it('should step back to the menu on a choice', async () => {
      const user = userEvent.setup();
      await openViewerSettings(user);
      await user.click(screen.getByRole('menuitem', { name: 'Timeout, 1 min' }));

      await user.click(screen.getByRole('menuitemradio', { name: '5 min' }));
      expect(mocks.setOperationTimeout).toHaveBeenCalledWith(300_000);
      expect(screen.queryByRole('group', { name: 'Timeout' })).not.toBeInTheDocument();
      expect(screen.getByRole('menu')).toBeInTheDocument();
    });
  });

  describe('placement', () => {
    afterEach(() => {
      vi.restoreAllMocks();
    });

    const box = (x: number, y: number, size: Readonly<{ width: number; height: number }>): DOMRect =>
      DOMRect.fromRect({ x, y, ...size });

    it('should open beside the bar when the pane has room, measured as it opens', async () => {
      const user = userEvent.setup();
      render(
        <TooltipProvider>
          <div data-viewer-frame>
            <div data-slot='viewer-controls'>
              <ViewerSettings side='top' align='end' />
            </div>
          </div>
        </TooltipProvider>,
      );
      const trigger = screen.getByRole('button', { name: 'Viewer settings' });
      const bar = trigger.closest<HTMLElement>('[data-slot=viewer-controls]')!;
      const frame = bar.closest<HTMLElement>('[data-viewer-frame]')!;
      vi.spyOn(frame, 'getBoundingClientRect').mockReturnValue(box(0, 0, { width: 1000, height: 800 }));
      // 600 + 8 + 288 + 8 = 904 fits the 1000 px pane.
      vi.spyOn(bar, 'getBoundingClientRect').mockReturnValue(box(200, 740, { width: 400, height: 38 }));
      vi.spyOn(trigger, 'getBoundingClientRect').mockReturnValue(box(567, 745, { width: 28, height: 28 }));
      // The test document lays out nothing: the viewport Radix keeps the menu inside is given a size too.
      vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(1000);
      vi.spyOn(document.documentElement, 'clientHeight', 'get').mockReturnValue(800);

      await user.click(trigger);
      const menu = screen.getByRole('menu');
      expect(menu).toHaveAttribute('data-side', 'right');
      expect(menu).toHaveAttribute('data-align', 'end');
    });

    it('should open above the gear outside a viewer bar', async () => {
      const user = userEvent.setup();
      render(
        <TooltipProvider>
          <ViewerSettings side='top' align='end' />
        </TooltipProvider>,
      );
      await user.click(screen.getByRole('button', { name: 'Viewer settings' }));
      expect(screen.getByRole('menu')).toHaveAttribute('data-side', 'top');
    });
  });

  describe('where each leaf comes from (T5.3, V5)', () => {
    const marked = (
      sources: Partial<Record<ViewerViewFieldPath, ViewerViewFieldSource>>,
      person: readonly ViewerViewFieldPath[] = [],
    ) => {
      const reset = vi.fn();
      const viewFields: ViewerViewFields = {
        set: vi.fn(),
        reset,
        sourceOf: (leaf) => sources[leaf] ?? 'tau',
        inheritsFrom: (leaf) => (person.includes(leaf) ? 'person' : 'tau'),
      };
      return { viewFields, reset };
    };

    it('shows no labels and no dots without the host’s sources (flag off)', async () => {
      const user = userEvent.setup();
      await openViewerSettings(user, { set: vi.fn(), reset: vi.fn() });
      expect(screen.queryByText('From my defaults')).not.toBeInTheDocument();
      expect(screen.queryByText('Set in this view')).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /^Reset to/u })).not.toBeInTheDocument();
    });

    it('shows no marks for a leaf no level sets', async () => {
      const user = userEvent.setup();
      await openViewerSettings(user, marked({}).viewFields);
      expect(screen.queryByText('From my defaults')).not.toBeInTheDocument();
      expect(screen.queryByText('Set in this view')).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /^Reset to/u })).not.toBeInTheDocument();
    });

    it('labels a leaf the person sets and the view does not “From my defaults”', async () => {
      const user = userEvent.setup();
      await openViewerSettings(user, marked({ 'display.grid': 'person', fieldOfView: 'person' }).viewFields);
      expect(screen.getByRole('switch', { name: 'Grid' })).toHaveAccessibleDescription('From my defaults');
      expect(screen.getByRole('switch', { name: 'Axes' })).not.toHaveAccessibleDescription();
      expect(screen.getAllByText('From my defaults')).toHaveLength(2);
    });

    it('gives a leaf the view sets no line and no per-setting reset: the header reset turning on says so (OP17)', async () => {
      const user = userEvent.setup();
      const { viewFields } = marked(
        { 'display.grid': 'view', 'display.axes': 'view', upDirection: 'view', 'grid.unit': 'view' },
        ['display.grid'],
      );
      await openViewerSettings(user, viewFields);
      expect(screen.getByRole('switch', { name: 'Grid' })).not.toHaveAccessibleDescription();
      expect(screen.queryByText('Set in this view')).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /^Reset to/u })).not.toBeInTheDocument();
      const row = screen.getByRole('menuitem', { name: 'Grid & units, 1 mm' });
      expect(within(row).queryByRole('button')).not.toBeInTheDocument();
    });
  });

  describe('Reset viewer settings (OP17, D12)', () => {
    /** Every setting at its default: Tau's view defaults, the grid size unlocked, the timeout at its default. */
    const atDefaults = (): void => {
      mocks.fieldOfView = 60;
      mocks.isGridSizeLocked = false;
      mocks.operationTimeout = 180_000;
    };

    const resetItem = (): HTMLElement => screen.getByRole('menuitem', { name: 'Reset viewer settings' });

    it('should render one reset, last in the menu and disabled, while every setting has its default', async () => {
      atDefaults();
      const user = userEvent.setup();
      await openViewerSettings(user);

      expect(screen.getAllByRole('menuitem', { name: /reset/iu })).toHaveLength(1);
      expect(resetItem()).toHaveAttribute('aria-disabled', 'true');
      const items = screen.getAllByRole('menuitem');
      expect(items.at(-1)).toBe(resetItem());
    });

    it('should enable the same reset, in the same place, once a setting differs, and restore every default', async () => {
      atDefaults();
      mocks.isGridSizeLocked = true;
      mocks.operationTimeout = 60_000;
      mocks.fieldOfView = 42;
      const user = userEvent.setup();
      await openViewerSettings(user);

      expect(resetItem()).not.toHaveAttribute('aria-disabled');
      expect(screen.getAllByRole('menuitem').at(-1)).toBe(resetItem());
      await user.click(resetItem());

      expect(mocks.cameraSend).toHaveBeenCalledWith(setFieldOfView(60));
      expect(mocks.graphicsSend).toHaveBeenCalledWith({ type: 'setGridSizeLocked', payload: false });
      expect(mocks.setOperationTimeout).toHaveBeenCalledWith(180_000);
      // A setting already at its default is left alone.
      expect(mocks.graphicsSend).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'setSurfaceVisibility' }));
      // The menu stays open, so the reset is seen.
      expect(screen.getByRole('menu')).toBeInTheDocument();
    });

    it('should make every leaf the view sets inherit again through the host view commands', async () => {
      atDefaults();
      const reset = vi.fn();
      const viewFields: ViewerViewFields = {
        set: vi.fn(),
        reset,
        sourceOf: (leaf) => (leaf === 'display.grid' || leaf === 'fieldOfView' ? 'view' : 'person'),
      };
      const user = userEvent.setup();
      await openViewerSettings(user, viewFields);

      await user.click(resetItem());

      expect(reset.mock.calls).toEqual([['fieldOfView'], ['display.grid']]);
      expect(mocks.graphicsSend).not.toHaveBeenCalled();
      expect(mocks.cameraSend).not.toHaveBeenCalled();
    });

    it('should stay disabled when the person sets leaves and this view sets none', async () => {
      atDefaults();
      const user = userEvent.setup();
      await openViewerSettings(user, { set: vi.fn(), reset: vi.fn(), sourceOf: () => 'person' });

      expect(resetItem()).toHaveAttribute('aria-disabled', 'true');
    });

    it('should enable for changed kernel settings and reset them, with no reset of their own', async () => {
      atDefaults();
      const kernelReset = vi.fn();
      const schema = { type: 'object', properties: { smooth: { type: 'boolean', default: false } } };
      const user = userEvent.setup();
      render(
        <TooltipProvider>
          <ViewerSettings
            operationTimeout={{ value: 180_000, defaultValue: 180_000, onChange: mocks.setOperationTimeout }}
            kernelSettings={
              <KernelSettings
                groups={kernelSettingsGroups(schema, { smooth: false })}
                values={{ smooth: true }}
                defaults={{ smooth: false }}
                onChange={vi.fn()}
                onReset={kernelReset}
              />
            }
          />
        </TooltipProvider>,
      );
      await user.click(screen.getByRole('button', { name: 'Viewer settings' }));

      expect(resetItem()).not.toHaveAttribute('aria-disabled');
      await user.click(resetItem());
      expect(kernelReset).toHaveBeenCalledOnce();

      await user.click(screen.getByRole('menuitem', { name: 'Kernel settings, 1 changed' }));
      expect(screen.queryByRole('menuitem', { name: 'Reset to defaults' })).not.toBeInTheDocument();
    });
  });
});

describe('ViewerSettings on a phone', () => {
  /** A kernel option set with a switch, a slider and a preset list, as a kernel's schema declares them. */
  const kernelSchema = {
    type: 'object',
    properties: {
      quality: { type: 'string', enum: ['draft', 'fine'], default: 'draft' },
      tolerance: { type: 'number', minimum: 0, maximum: 1, default: 0.1, 'x-tau-unit': 'mm' },
      smooth: { type: 'boolean', default: false },
    },
  };
  const kernelDefaults = { quality: 'draft', tolerance: 0.1, smooth: false };
  const kernelChange = vi.fn<(values: Record<string, unknown>) => void>();

  /** Renders the settings at the phone breakpoint, as the shared responsive menu tests do. */
  const renderOnPhone = (isMobile = true): void => {
    render(
      <ResponsiveSurfaceProvider isMobile={isMobile} container={undefined}>
        <TooltipProvider>
          <ViewerSettings
            operationTimeout={{ value: 60_000, defaultValue: 180_000, onChange: mocks.setOperationTimeout }}
            kernelSettings={
              <KernelSettings
                groups={kernelSettingsGroups(kernelSchema, kernelDefaults)}
                values={{}}
                defaults={kernelDefaults}
                onChange={kernelChange}
                onReset={vi.fn()}
              />
            }
          />
        </TooltipProvider>
      </ResponsiveSurfaceProvider>,
    );
  };

  /** Opens the drawer from the gear and returns it. */
  const openDrawer = async (): Promise<HTMLElement> => {
    renderOnPhone();
    fireEvent.click(screen.getByRole('button', { name: 'Viewer settings' }));
    return screen.findByRole('dialog', { name: 'Viewer settings' });
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.geometryFormat = 'gltf';
    mocks.fieldOfView = 42;
    mocks.smallSize = 0.001;
    mocks.isGridSizeLocked = false;
    // Vaul reads the media query when a drawer opens; jsdom has none.
    vi.stubGlobal(
      'matchMedia',
      (query: string): MediaQueryList =>
        ({
          matches: false,
          media: query,
          addEventListener: () => undefined,
          removeEventListener: () => undefined,
        }) as unknown as MediaQueryList,
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('should open the gear as a bottom drawer titled Viewer settings, not a menu', async () => {
    const drawer = await openDrawer();

    expect(within(drawer).getByRole('heading', { name: 'Viewer settings' })).toBeVisible();
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(within(drawer).getByRole('button', { name: 'Close' })).toBeInTheDocument();
    // Every row kind is in the drawer's one list of touch rows.
    const list = drawer.querySelector('[data-slot=dropdown-menu-drawer-items]');
    for (const row of [
      within(drawer).getByRole('switch', { name: 'Surfaces' }),
      within(drawer).getByRole('radio', { name: 'Y-up' }).closest('[data-drawer-row]'),
      within(drawer).getByRole('button', { name: 'Grid & units, 1 mm' }),
      within(drawer).getByRole('button', { name: 'Timeout, 1 min' }),
      within(drawer).getByRole('button', { name: 'Kernel settings, Defaults' }),
    ]) {
      expect(row).toHaveAttribute('data-drawer-row');
      expect(list).toContainElement(row as HTMLElement);
    }
    // OP86: the field of view takes the Parameters pane's number field in a sheet row, not a menu slider row.
    const fieldOfView = within(drawer).getByRole('group', { name: 'Field of view, 0° is orthographic' });
    expect(fieldOfView).toHaveAttribute('data-slot', 'settings-number-row');
    expect(list).toContainElement(fieldOfView);
    // OP59: it is one of the card's rows, so its text and the dividers around it line up with theirs; it holds a
    // field, so pressing that field neither lights the row nor hides its dividers.
    expect(fieldOfView).toHaveAttribute('data-drawer-row');
    expect(fieldOfView).toHaveAttribute('data-drawer-row-static');
    // OP17: one reset, in the drawer header's end slot, not a row; on here, since the timeout is not its default.
    const reset = within(drawer).getByRole('button', { name: 'Reset viewer settings' });
    expect(within(drawer).getAllByRole('button', { name: /^Reset /u })).toHaveLength(1);
    expect(list).not.toContainElement(reset);
    expect(reset).not.toHaveAttribute('data-drawer-row');
    expect(reset).toBeEnabled();
    // OP2, OP65: the root view's sections are the menu drawer's own cards, side by side on its ground, each under its
    // label; no card holds another.
    const sections = [...drawer.querySelectorAll<HTMLElement>('[data-slot=dropdown-menu-drawer-section]')];
    expect(sections.map((section) => section.querySelector('[data-slot=dropdown-menu-label]')?.textContent)).toEqual([
      'Model',
      'Viewport',
      'Rendering',
    ]);
    const cards = sections.map((section) =>
      section.querySelector<HTMLElement>('[data-slot=dropdown-menu-drawer-card]'),
    );
    expect(
      drawer.querySelector('[data-slot=dropdown-menu-drawer-card] [data-slot=dropdown-menu-drawer-card]'),
    ).toBeNull();
    expect(cards[0]).toContainElement(within(drawer).getByRole('switch', { name: 'Surfaces' }));
    expect(cards[2]).toContainElement(within(drawer).getByRole('button', { name: 'Kernel settings, Defaults' }));
  });

  it('should type a field of view and commit it with Enter (OP86)', async () => {
    const user = userEvent.setup();
    const drawer = await openDrawer();
    const field = within(drawer).getByRole('spinbutton', { name: 'Field of view, 0° is orthographic' });

    await user.clear(field);
    await user.type(field, '75');
    await user.keyboard('{Enter}');

    expect(mocks.cameraSend).toHaveBeenCalledWith(setFieldOfView(75));
  });

  it('should toggle switches and choose the up direction in the drawer, keeping it open', async () => {
    const drawer = await openDrawer();

    fireEvent.click(within(drawer).getByRole('switch', { name: 'Edges' }));
    fireEvent.click(within(drawer).getByRole('radio', { name: 'Y-up' }));

    expect(mocks.graphicsSend).toHaveBeenCalledWith({ type: 'setLinesVisibility', payload: false });
    expect(mocks.graphicsSend).toHaveBeenCalledWith({ type: 'setUpDirection', payload: 'y' });
    expect(screen.getByRole('dialog', { name: 'Viewer settings' })).toBeInTheDocument();
  });

  it('should open Grid & units in the drawer, choose a unit and lock the grid, and step Back', async () => {
    const drawer = await openDrawer();

    fireEvent.click(within(drawer).getByRole('button', { name: 'Grid & units, 1 mm' }));
    const view = within(drawer).getByRole('group', { name: 'Grid & units' });
    expect(within(drawer).queryByRole('switch', { name: 'Surfaces' })).not.toBeInTheDocument();
    expect(within(view).getByRole('radio', { name: /Millimeter/u })).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(within(view).getByRole('radio', { name: /Inch/u }));
    fireEvent.click(within(view).getByRole('switch', { name: /Lock grid size/u }));

    expect(mocks.graphicsSend).toHaveBeenCalledWith({ type: 'setGridUnit', payload: { unit: 'in' } });
    expect(mocks.graphicsSend).toHaveBeenCalledWith({ type: 'setGridSizeLocked', payload: true });
    // A unit is a setting: the drawer and the sub-view stay open.
    expect(within(drawer).getByRole('group', { name: 'Grid & units' })).toBeVisible();

    // OP19: the header names the sub-view, and its Back is the header's 44px circle in place of Close.
    const bar = drawer.querySelector<HTMLElement>('[data-slot=drawer-bar]')!;
    expect(bar).toHaveTextContent('Grid & units');
    const back = within(bar).getByRole('button', { name: 'Back to Viewer settings' });
    expect(back).toHaveAttribute('data-slot', 'drawer-action');
    fireEvent.click(back);
    expect(within(drawer).queryByRole('group', { name: 'Grid & units' })).not.toBeInTheDocument();
    await waitFor(() => {
      expect(within(drawer).getByRole('button', { name: 'Grid & units, 1 mm' })).toHaveFocus();
    });
  });

  it('should choose a timeout in its sub-view and step back to the settings', async () => {
    const drawer = await openDrawer();

    fireEvent.click(within(drawer).getByRole('button', { name: 'Timeout, 1 min' }));
    const view = within(drawer).getByRole('group', { name: 'Timeout' });
    expect(within(view).getByRole('radio', { name: '1 min' })).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(within(view).getByRole('radio', { name: '5 min' }));

    expect(mocks.setOperationTimeout).toHaveBeenCalledWith(300_000);
    // Choosing a timeout steps back to the settings in the same, still open drawer.
    expect(within(drawer).queryByRole('group', { name: 'Timeout' })).not.toBeInTheDocument();
    expect(within(drawer).getByRole('switch', { name: 'Surfaces' })).toBeVisible();
  });

  it('should open Kernel settings with its switch, slider and preset rows, and step Back', async () => {
    const drawer = await openDrawer();

    fireEvent.click(within(drawer).getByRole('button', { name: 'Kernel settings, Defaults' }));
    const view = within(drawer).getByRole('group', { name: 'Kernel settings' });
    fireEvent.click(within(view).getByRole('switch', { name: 'Smooth' }));
    expect(kernelChange).toHaveBeenLastCalledWith(expect.objectContaining({ smooth: true }));
    expect(within(view).getByRole('group', { name: 'Tolerance' })).toHaveAttribute('data-slot', 'settings-number-row');
    expect(within(view).getByRole('spinbutton', { name: 'Tolerance' })).toBeInTheDocument();
    // The menu's one reset restores the kernel's settings too (OP17).
    expect(within(view).queryByRole('button', { name: 'Reset to defaults' })).not.toBeInTheDocument();

    // A preset list nests one level deeper; the header's Back then returns to Kernel settings.
    fireEvent.click(within(view).getByRole('button', { name: 'Quality, Draft' }));
    const quality = within(drawer).getByRole('group', { name: 'Quality' });
    fireEvent.click(within(quality).getByRole('radio', { name: 'Fine' }));
    expect(kernelChange).toHaveBeenLastCalledWith(expect.objectContaining({ quality: 'fine' }));
    fireEvent.click(within(drawer).getByRole('button', { name: 'Back to Kernel settings' }));
    expect(within(drawer).getByRole('group', { name: 'Kernel settings' })).toBeVisible();

    fireEvent.click(within(drawer).getByRole('button', { name: 'Back to Viewer settings' }));
    expect(within(drawer).queryByRole('group', { name: 'Kernel settings' })).not.toBeInTheDocument();
    expect(within(drawer).getByRole('switch', { name: 'Surfaces' })).toBeVisible();
  });

  it('should close from the drawer’s Close action', async () => {
    const drawer = await openDrawer();

    fireEvent.click(within(drawer).getByRole('button', { name: 'Close' }));

    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'Viewer settings' })).not.toBeInTheDocument();
    });
  });

  it('should keep the dropdown menu on a wide screen', async () => {
    const user = userEvent.setup();
    renderOnPhone(false);
    await user.click(screen.getByRole('button', { name: 'Viewer settings' }));

    expect(await screen.findByRole('menu')).toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: 'Viewer settings' })).not.toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Grid & units, 1 mm' })).toBeInTheDocument();
  });
});
