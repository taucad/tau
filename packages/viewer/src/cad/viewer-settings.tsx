import React, { useCallback, useEffect, useRef, useState, useMemo, useSyncExternalStore } from 'react';
import type { ClassValue } from 'clsx';
import {
  Aperture,
  Axis3D,
  Box,
  Grid3X3,
  Info,
  Lock,
  LockOpen,
  Rotate3D,
  Ruler,
  Settings,
  Spline,
  Sparkles,
  SunDim,
  Lamp,
  ArrowUp,
  RotateCcw,
  Timer,
  Gauge,
} from 'lucide-react';
import { Tooltip, TooltipContent, TooltipTrigger } from '@taucad/ui/components/tooltip';
import { Button } from '@taucad/ui/components/button';
import { DrawerAction } from '@taucad/ui/components/drawer';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSwitchItem,
  DropdownMenuToggleGroupItem,
  DropdownMenuTrigger,
} from '@taucad/ui/components/dropdown-menu';
import { useIsMobile } from '@taucad/ui/hooks/use-mobile';
import { cn } from '@taucad/ui/utils/cn';
import { AxisLabel } from '#cad/section-tool-row.jsx';
import { InfoTooltip } from '@taucad/ui/components/info-tooltip';
import { DropdownMenuSliderItem, preventMenuSliderEscapeDismissal } from '@taucad/ui/components/menu-slider-item';
import { useCameraRig, useCameraSelector, useGraphics, useGraphicsSelector } from '#hooks/use-graphics.jsx';
import type { ThreeCameraRig } from '@taucad/three/camera';
import { clamp } from '@taucad/ui/utils/number';
import { formatNumberEngineeringNotation } from '#utils/number.js';
import { gridUnitOptions, maxGridDigits } from '#cad/grid-unit-options.js';
import { keepMenuOpen, SettingsSubViewRow } from '#cad/settings-sub-view-row.jsx';
import { measureViewerSettingsPlacement } from '#cad/viewer-settings-placement.js';
import type { ViewerSettingsPlacement } from '#cad/viewer-settings-placement.js';
import { useViewerViewFields, viewerViewFieldDefaults, viewerViewFieldPaths } from '#cad/viewer-view-fields.jsx';
import type { ViewerViewFieldPath, ViewerViewFields, ViewerViewFieldValues } from '#cad/viewer-view-fields.jsx';
import { SettingsNumberRow, useIsSettingsSheet } from '#cad/settings-number-row.jsx';
import { useViewerSettingsResetParts } from '#cad/viewer-settings-reset.jsx';
import type { ViewerFrameRateLimit } from '#graphics/graphics-settings.js';
import { displayRefresh } from '#graphics/three/display-refresh.js';
import { pacedFrameRate } from '#graphics/three/frame-pacer.js';

// Up direction options
type UpDirection = 'x' | 'y' | 'z';

type TimeoutOption = {
  /** Render timeout. Milliseconds. */
  value: number;
  label: string;
};

const timeoutOptions: TimeoutOption[] = [
  { value: 0, label: 'Disabled' },
  { value: 15_000, label: '15s' },
  { value: 30_000, label: '30s' },
  { value: 60_000, label: '1 min' },
  { value: 180_000, label: '3 min' },
  { value: 300_000, label: '5 min' },
  { value: 600_000, label: '10 min' },
];

const upDirectionOptions: Array<{
  value: UpDirection;
  label: React.ReactNode;
  ariaLabel: string;
}> = [
  { value: 'x', label: <AxisLabel axis='x' />, ariaLabel: 'X-up' },
  { value: 'y', label: <AxisLabel axis='y' />, ariaLabel: 'Y-up' },
  { value: 'z', label: <AxisLabel axis='z' />, ariaLabel: 'Z-up' },
];

/** The line under a leaf the person sets and this view does not. */
const fromMyDefaults = 'From my defaults';

/**
 * Where one leaf's shown value comes from, as the menu marks it: nothing without the host's `sourceOf`. The marks are
 * text only: viewer settings has one reset, "Reset viewer settings" (OP17), and no per-setting reset.
 */
type LeafMark = 'person' | 'view' | undefined;

/**
 * One leaf's mark, from the host's view commands.
 *
 * @param viewFields - The host's view commands.
 * @param leaf - The leaf.
 * @returns The mark; none when the host gives no `sourceOf` or the leaf has Tau's default.
 */
const leafMark = (viewFields: ViewerViewFields | undefined, leaf: ViewerViewFieldPath): LeafMark => {
  const source = viewFields?.sourceOf?.(leaf);
  return source === 'person' || source === 'view' ? source : undefined;
};

/**
 * A row's second line: "From my defaults" when the person sets the leaf and this view does not. A leaf the view sets
 * has no line: the header's reset turning on says the view differs.
 *
 * @param mark - The leaf's mark.
 * @param otherwise - The row's own second line, if it has one.
 * @returns The line, or `undefined` for none.
 */
const sourceLine = (mark: LeafMark, otherwise?: string): string | undefined => {
  const own = otherwise === undefined ? '' : ` · ${otherwise}`;
  if (mark === 'person') {
    return `${fromMyDefaults}${own}`;
  }
  return otherwise;
};

/** A line of text in the phone drawer starts at the drawer rows' 16px inset, where their icons and labels start. */
const inSettingsDrawerInset = 'in-[[data-slot=dropdown-menu-drawer-items]]:px-4';

/** The widest field of view in degrees; 0° is orthographic. */
const maxVerticalFieldOfView = 90;
/** Degrees per arrow-key step while Shift is held. */
const shiftVerticalFieldOfViewStep = 5;

type DropdownMenuContentProps = React.ComponentProps<typeof DropdownMenuContent>;

type ViewerSettingsProps = {
  /**
   * Optional className for styling
   */
  readonly className?: ClassValue;
  /**
   * The side of the trigger the menu opens on. Inside a viewer bar the menu opens to the right of the bar when the
   * viewer pane has room for it; this side and `align` are where it opens otherwise. A centred bar opens it upward.
   */
  readonly side?: DropdownMenuContentProps['side'];
  /** How the menu aligns against the trigger when it does not open beside the bar. */
  readonly align?: DropdownMenuContentProps['align'];
  /** The current view's kernel settings, closing the Rendering section; the viewer supplies them per pane. */
  readonly kernelSettings?: React.ReactNode;
  /** The CAD operation timeout row; absent when the embedder runs no CAD operations. */
  readonly operationTimeout?: ViewerOperationTimeout;
  /** The Frame rate row; absent when the embedder keeps no device setting for it. */
  readonly frameRate?: ViewerFrameRate;
};

/**
 * How often kinematic playback draws, which the settings menu edits. Native is the default.
 *
 * @public
 */
export type ViewerFrameRate = Readonly<{
  /** The current setting. */
  value: ViewerFrameRateLimit;
  /** Called with the chosen setting. */
  onChange: (frameRate: ViewerFrameRateLimit) => void;
}>;

/**
 * The CAD operation timeout the settings menu edits. All values are milliseconds; 0 disables the timeout.
 *
 * @public
 */
export type ViewerOperationTimeout = Readonly<{
  /** The current timeout. */
  value: number;
  /** The option shown when `value` matches none of the menu's options. */
  defaultValue: number;
  /** Called with the chosen timeout. */
  onChange: (operationTimeout: number) => void;
}>;

/**
 * A tooltip trigger around a menu slider row. The row stops pointer events from bubbling, so Radix's pointer
 * handlers run in the capture phase, where the row cannot stop them.
 */
function SliderRowTrigger({
  onPointerMove,
  onPointerDown,
  ...properties
}: React.ComponentProps<'div'>): React.JSX.Element {
  return <div {...properties} onPointerMoveCapture={onPointerMove} onPointerDownCapture={onPointerDown} />;
}

/**
 * The angle the camera shows now, read at the moment of a step or a settled write rather than from the last render.
 *
 * @param cameraRig - The view's camera rig.
 * @returns The requested vertical field of view in degrees; 0 is orthographic.
 */
const selectRequestedFieldOfView = (cameraRig: ThreeCameraRig): number =>
  cameraRig.actorRef.getSnapshot().context.view.requestedVerticalFieldOfView;

/**
 * The camera throws on an angle outside its range, so typed values are clamped as well as stepped ones.
 *
 * @param value - A dragged, typed or stepped value.
 * @returns The whole angle in 0–90°.
 */
const toFieldOfViewAngle = (value: number): number => clamp(Math.round(value), 0, maxVerticalFieldOfView);

/**
 * The field of view, 0–90° where 0° is orthographic. The row owns its camera subscription, so a scrub re-renders
 * only this row.
 */
function FieldOfViewRow(): React.JSX.Element {
  const cameraRig = useCameraRig();
  const viewFields = useViewerViewFields();
  const fieldOfView = useCameraSelector((state) => state.context.view.requestedVerticalFieldOfView);
  const mark = leafMark(viewFields, 'fieldOfView');
  /*
   * The camera shows every angle at once; the host's view record is written only for an angle the person settles on
   * (a released drag, a typed value, an arrow step). A record write is a file write whose own publication reaches the
   * camera much later, so a drag that waited on it moved the view a few times a second.
   *
   * `saved` is the angle the record holds while a drag previews or a write is in flight, and `writing` the angle the
   * latest write is saving. An abandoned drag goes back to the angle being written, else the saved one; a refused
   * latest write goes back to the saved one. `write` names each command, so an older write that settles late never
   * touches a newer one.
   */
  const savedRef = useRef<number | undefined>(undefined);
  const writingRef = useRef<Readonly<{ angle: number; write: number }> | undefined>(undefined);
  const writesRef = useRef(0);

  const readFieldOfView = useCallback(() => selectRequestedFieldOfView(cameraRig), [cameraRig]);
  const showFieldOfView = useCallback(
    (verticalFieldOfView: number) => {
      const current = readFieldOfView();
      savedRef.current ??= current;
      if (current !== verticalFieldOfView) {
        cameraRig.actorRef.send({ type: 'setVerticalFieldOfView', verticalFieldOfView });
      }
    },
    [cameraRig, readFieldOfView],
  );

  const previewFieldOfView = useCallback(
    (value: number) => {
      showFieldOfView(toFieldOfViewAngle(value));
    },
    [showFieldOfView],
  );

  const cancelFieldOfView = useCallback(() => {
    const back = writingRef.current?.angle ?? savedRef.current;
    if (writingRef.current === undefined) {
      savedRef.current = undefined;
    }
    if (back !== undefined && back !== readFieldOfView()) {
      cameraRig.actorRef.send({ type: 'setVerticalFieldOfView', verticalFieldOfView: back });
    }
  }, [cameraRig, readFieldOfView]);

  const setFieldOfView = useCallback(
    (value: number) => {
      const verticalFieldOfView = toFieldOfViewAngle(value);
      showFieldOfView(verticalFieldOfView);
      const written = viewFields?.set('fieldOfView', verticalFieldOfView);
      if (written === undefined) {
        // No host, or one that wrote at once: the camera's angle is the saved one.
        savedRef.current = undefined;
        writingRef.current = undefined;
        return;
      }
      writesRef.current += 1;
      const write = writesRef.current;
      writingRef.current = { angle: verticalFieldOfView, write };
      const settle = async (): Promise<void> => {
        let saved = false;
        try {
          saved = await written;
        } catch {
          // The host reports its own failure.
        }
        if (writingRef.current?.write !== write) {
          return;
        }
        writingRef.current = undefined;
        const back = savedRef.current;
        // A drag still previewing past the saved angle keeps it as the angle to go back to.
        savedRef.current = saved && readFieldOfView() !== verticalFieldOfView ? verticalFieldOfView : undefined;
        if (!saved && back !== undefined && back !== readFieldOfView()) {
          cameraRig.actorRef.send({ type: 'setVerticalFieldOfView', verticalFieldOfView: back });
        }
      };
      void settle();
    },
    [cameraRig, readFieldOfView, showFieldOfView, viewFields],
  );

  const stepFieldOfView = useCallback(
    (direction: -1 | 1, { shift }: { shift: boolean }) => {
      // The camera already shows the last step, so the next one counts from it.
      setFieldOfView(readFieldOfView() + direction * (shift ? shiftVerticalFieldOfViewStep : 1));
    },
    [readFieldOfView, setFieldOfView],
  );

  const isSheet = useIsSettingsSheet();
  const label = fieldOfView === 0 ? 'Orthographic' : 'Field of view';

  return (
    <>
      {isSheet ? (
        // OP86: in a sheet the row takes the Parameters pane's number field, fitted to the row.
        <SettingsNumberRow
          icon={<Aperture />}
          label={label}
          aria-label='Field of view, 0° is orthographic'
          value={fieldOfView}
          min={0}
          max={maxVerticalFieldOfView}
          step={1}
          unit='°'
          onValueChange={previewFieldOfView}
          onValueCommit={setFieldOfView}
          onValueCancel={cancelFieldOfView}
        />
      ) : (
        <Tooltip>
          <TooltipTrigger asChild>
            <SliderRowTrigger>
              <DropdownMenuSliderItem
                value={fieldOfView}
                min={0}
                max={maxVerticalFieldOfView}
                step={1}
                trailingAdornment='°'
                aria-label='Field of view, 0° is orthographic'
                onValueChange={previewFieldOfView}
                onValueCommit={setFieldOfView}
                onValueCancel={cancelFieldOfView}
                onStep={stepFieldOfView}
              >
                <Aperture />
                {label}
              </DropdownMenuSliderItem>
            </SliderRowTrigger>
          </TooltipTrigger>
          <TooltipContent side='right' sideOffset={12}>
            Drag for field of view · 0° is orthographic
            <br />
            <span className='text-xs opacity-70'>
              Click or Enter to type · ←→ step 1° · Shift 5° · P toggles orthographic
            </span>
          </TooltipContent>
        </Tooltip>
      )}
      {mark === 'person' ? (
        <div
          data-slot='viewer-field-of-view-source'
          className={cn('flex items-center gap-2 px-3 pb-1.5 text-xs text-muted-foreground', inSettingsDrawerInset)}
        >
          {sourceLine(mark)}
        </div>
      ) : undefined}
    </>
  );
}

/**
 * Grid & units: the grid size and its unit, opening the Unit list, the Lock grid size switch and the zoom hint. The
 * sub-view stays open on a choice, as it holds more than one control.
 *
 * @returns The row and its sub-view; nothing until the grid has a size.
 */
function GridUnitsRow(): React.JSX.Element | undefined {
  const graphicsRef = useGraphics();
  const viewFields = useViewerViewFields();
  const gridSizes = useGraphicsSelector((state) => state.context.gridSizes);
  const isGridSizeLocked = useGraphicsSelector((state) => state.context.isGridSizeLocked);
  const metersPerDisplayUnit = useGraphicsSelector((state) => state.context.displayUnits.length.metersPerUnit);
  const unit = useGraphicsSelector((state) => state.context.displayUnits.length.symbol);

  const handleUnitChange = useCallback(
    (selectedUnit: string) => {
      if (viewFields) {
        void viewFields.set('grid.unit', selectedUnit);
        return;
      }
      graphicsRef.send({ type: 'setGridUnit', payload: { unit: selectedUnit } });
    },
    [graphicsRef, viewFields],
  );
  const handleLockToggle = useCallback(
    (checked: boolean) => {
      graphicsRef.send({ type: 'setGridSizeLocked', payload: checked });
    },
    [graphicsRef],
  );

  if (!gridSizes.smallSize) {
    return undefined;
  }
  const gridLabel = `${formatNumberEngineeringNotation(gridSizes.smallSize / metersPerDisplayUnit, maxGridDigits)} ${unit}`;

  return (
    <SettingsSubViewRow
      icon={<Ruler />}
      label='Grid & units'
      value={
        <>
          <span className='truncate'>{gridLabel}</span>
          {isGridSizeLocked ? <Lock aria-hidden='true' className='size-3' /> : undefined}
        </>
      }
      valueText={`${gridLabel}${isGridSizeLocked ? ', locked' : ''}`}
    >
      <DropdownMenuLabel>Unit</DropdownMenuLabel>
      <DropdownMenuRadioGroup aria-label='Unit' value={unit} onValueChange={handleUnitChange}>
        {gridUnitOptions.map((option) => (
          <DropdownMenuRadioItem
            key={option.value}
            className='flex items-center justify-between gap-2'
            value={option.value}
            onSelect={keepMenuOpen}
          >
            <span>{option.label}</span>
            <span className='flex w-8 items-center justify-center rounded-xs bg-neutral/20 px-1 py-0.5 font-mono text-xs'>
              {option.value}
            </span>
          </DropdownMenuRadioItem>
        ))}
      </DropdownMenuRadioGroup>
      <DropdownMenuSeparator />
      <DropdownMenuLabel>Grid</DropdownMenuLabel>
      <DropdownMenuSwitchItem isChecked={isGridSizeLocked} onIsCheckedChange={handleLockToggle}>
        {isGridSizeLocked ? <Lock /> : <LockOpen />}
        Lock grid size ({gridLabel})
      </DropdownMenuSwitchItem>
      <span
        className={cn(
          'inline-flex items-center gap-1 p-2 text-xs font-medium text-muted-foreground/80',
          inSettingsDrawerInset,
        )}
      >
        <Info className='size-3 stroke-2' /> Adjust grid size by changing zoom level
      </span>
    </SettingsSubViewRow>
  );
}

/**
 * Timeout: the CAD operation timeout, opening its options. Choosing one steps back to the menu.
 *
 * @param props - The embedder's timeout.
 * @returns The row and its sub-view.
 */
function TimeoutRow({ operationTimeout }: { readonly operationTimeout: ViewerOperationTimeout }): React.JSX.Element {
  const [isOpen, setIsOpen] = useState(false);
  const { value, defaultValue, onChange } = operationTimeout;
  const current =
    timeoutOptions.find((option) => option.value === value) ??
    timeoutOptions.find((option) => option.value === defaultValue) ??
    timeoutOptions[0]!;
  const handleChange = useCallback(
    (next: string) => {
      onChange(Number(next));
      setIsOpen(false);
    },
    [onChange],
  );
  return (
    <SettingsSubViewRow
      icon={<Timer />}
      label='Timeout'
      value={current.label}
      infoTooltip={
        <InfoTooltip>
          Maximum time to wait for CAD rendering before timing out.
          <br /> Set to &quot;Disabled&quot; to turn off timeout.
        </InfoTooltip>
      }
      isOpen={isOpen}
      onOpenChange={setIsOpen}
    >
      <DropdownMenuLabel>Timeout</DropdownMenuLabel>
      {/* The sub-view is the group named Timeout; its radio rows need no second name. */}
      <DropdownMenuRadioGroup value={String(current.value)} onValueChange={handleChange}>
        {timeoutOptions.map((option) => (
          <DropdownMenuRadioItem key={option.value} value={String(option.value)} onSelect={keepMenuOpen}>
            {option.label}
          </DropdownMenuRadioItem>
        ))}
      </DropdownMenuRadioGroup>
    </SettingsSubViewRow>
  );
}

/** The display's refresh rate as the page sees it; measured when the row shows. Hertz. */
const useDisplayRefreshRate = (): number | undefined => {
  useEffect(() => {
    void displayRefresh.measure();
  }, []);
  return useSyncExternalStore(displayRefresh.subscribe, displayRefresh.hz, () => undefined);
};

/**
 * Frame rate: how often kinematic playback draws, on every display refresh or at about 60 a second. Native names the
 * display's measured refresh rate; 60 fps names the rate it gives where the display's is not a multiple of 60.
 *
 * @param props - The embedder's setting.
 * @returns The row and its sub-view.
 */
function FrameRateRow({ frameRate }: { readonly frameRate: ViewerFrameRate }): React.JSX.Element {
  const [isOpen, setIsOpen] = useState(false);
  const hz = useDisplayRefreshRate();
  const { value, onChange } = frameRate;
  const cappedRate = pacedFrameRate('60', hz);
  const labels: Record<ViewerFrameRateLimit, string> = {
    native: hz === undefined ? 'Native' : `Native (${hz} Hz)`,
    '60': cappedRate === undefined || cappedRate === 60 ? '60 fps' : `60 fps (${cappedRate} on this display)`,
  };
  const handleChange = useCallback(
    (next: string) => {
      onChange(next === '60' ? '60' : 'native');
      setIsOpen(false);
    },
    [onChange],
  );
  return (
    <SettingsSubViewRow
      icon={<Gauge />}
      label='Frame rate'
      value={value === 'native' ? labels.native : '60 fps'}
      infoTooltip={
        <InfoTooltip>
          How often motion playback draws. Native draws on every display refresh;
          <br /> 60 fps halves the GPU work on a 120 Hz display.
        </InfoTooltip>
      }
      isOpen={isOpen}
      onOpenChange={setIsOpen}
    >
      <DropdownMenuLabel>Frame rate</DropdownMenuLabel>
      <DropdownMenuRadioGroup value={value} onValueChange={handleChange}>
        {(['native', '60'] as const).map((option) => (
          <DropdownMenuRadioItem key={option} value={option} onSelect={keepMenuOpen}>
            {labels[option]}
          </DropdownMenuRadioItem>
        ))}
      </DropdownMenuRadioGroup>
    </SettingsSubViewRow>
  );
}

/** The graphics event that sets each display leaf on the live owner. */
const displayEvents = {
  'display.surfaces': 'setSurfaceVisibility',
  'display.lines': 'setLinesVisibility',
  'display.gizmo': 'setGizmoVisibility',
  'display.grid': 'setGridVisibility',
  'display.axes': 'setAxesVisibility',
  'display.matcap': 'setMatcapVisibility',
} as const satisfies Partial<Record<ViewerViewFieldPath, string>>;

/**
 * "Reset viewer settings" (OP17): whether anything in the menu differs from its default, and the reset of all of it at
 * once. With the host's `sourceOf`, a leaf differs when this view sets it, and the reset makes it inherit again; without
 * it, a leaf differs from Tau's default, and the reset restores that, through the host's view commands when it gave
 * them. The grid size lock, the render timeout and the kernel settings (`parts`) reset with them.
 *
 * @param embedder - The embedder's render timeout and frame rate setting, where it has them.
 * @param isPartChanged - Whether a part outside the menu's own rows (a kernel's settings) differs.
 * @param resetParts - Resets those parts.
 * @returns Whether a reset would change anything, and the reset.
 */
function useResetViewerSettings(
  { operationTimeout, frameRate }: Readonly<{ operationTimeout?: ViewerOperationTimeout; frameRate?: ViewerFrameRate }>,
  isPartChanged: boolean,
  resetParts: () => void,
): Readonly<{ isChanged: boolean; reset: () => void }> {
  const graphicsRef = useGraphics();
  const cameraRig = useCameraRig();
  const viewFields = useViewerViewFields();
  const live: ViewerViewFieldValues = {
    upDirection: useGraphicsSelector((state) => state.context.upDirection),
    fieldOfView: useCameraSelector((state) => state.context.view.requestedVerticalFieldOfView),
    'display.surfaces': useGraphicsSelector((state) => state.context.enableSurfaces),
    'display.lines': useGraphicsSelector((state) => state.context.enableLines),
    'display.gizmo': useGraphicsSelector((state) => state.context.enableGizmo),
    'display.grid': useGraphicsSelector((state) => state.context.enableGrid),
    'display.axes': useGraphicsSelector((state) => state.context.enableAxes),
    'display.matcap': useGraphicsSelector((state) => state.context.enableMatcap),
    'grid.unit': useGraphicsSelector((state) => state.context.displayUnits.length.symbol),
  };
  const isGridSizeLocked = useGraphicsSelector((state) => state.context.isGridSizeLocked);
  const enableShadows = useGraphicsSelector((state) => state.context.enableShadows);
  const isLightsOn = useGraphicsSelector((state) => state.context.isLightsOn);
  const changedLeaves = viewerViewFieldPaths.filter((leaf) =>
    viewFields?.sourceOf === undefined
      ? !Object.is(live[leaf], viewerViewFieldDefaults[leaf])
      : viewFields.sourceOf(leaf) === 'view',
  );
  const isTimeoutChanged = operationTimeout !== undefined && operationTimeout.value !== operationTimeout.defaultValue;
  const isFrameRateChanged = frameRate !== undefined && frameRate.value !== 'native';
  const isChanged =
    changedLeaves.length > 0 ||
    isGridSizeLocked ||
    !enableShadows ||
    isLightsOn ||
    isTimeoutChanged ||
    isFrameRateChanged ||
    isPartChanged;
  const reset = (): void => {
    for (const leaf of changedLeaves) {
      if (viewFields) {
        viewFields.reset(leaf);
        continue;
      }
      switch (leaf) {
        case 'upDirection': {
          graphicsRef.send({ type: 'setUpDirection', payload: viewerViewFieldDefaults.upDirection });
          break;
        }
        case 'fieldOfView': {
          cameraRig.actorRef.send({
            type: 'setVerticalFieldOfView',
            verticalFieldOfView: viewerViewFieldDefaults.fieldOfView,
          });
          break;
        }
        case 'grid.unit': {
          graphicsRef.send({ type: 'setGridUnit', payload: { unit: viewerViewFieldDefaults['grid.unit'] } });
          break;
        }
        default: {
          graphicsRef.send({ type: displayEvents[leaf], payload: viewerViewFieldDefaults[leaf] });
        }
      }
    }
    if (isGridSizeLocked) {
      graphicsRef.send({ type: 'setGridSizeLocked', payload: false });
    }
    if (!enableShadows) {
      graphicsRef.send({ type: 'setShadowsVisibility', payload: true });
    }
    if (isLightsOn) {
      graphicsRef.send({ type: 'setLightsOn', payload: false });
    }
    if (isTimeoutChanged) {
      operationTimeout.onChange(operationTimeout.defaultValue);
    }
    if (isFrameRateChanged) {
      frameRate.onChange('native');
    }
    resetParts();
  };
  return { isChanged, reset };
}

/**
 * The menu's one reset, last in its root view: always rendered, so nothing moves when it turns on, and disabled while
 * every setting has its default (OP17, D12). A phone's drawer has it in its header instead
 * ({@link ResetViewerSettingsButton}).
 */
function ResetViewerSettingsItem({
  isChanged,
  onReset,
}: Readonly<{ isChanged: boolean; onReset: () => void }>): React.JSX.Element {
  return (
    <>
      <DropdownMenuSeparator />
      <DropdownMenuItem
        data-slot='viewer-settings-reset'
        disabled={!isChanged}
        onSelect={(event) => {
          // The menu stays open, so the reset is seen.
          event.preventDefault();
          onReset();
        }}
      >
        <RotateCcw />
        Reset viewer settings
      </DropdownMenuItem>
    </>
  );
}

/**
 * The phone drawer's one reset, in its header's end slot (OP17, WP5b's `drawerHeaderEnd`): the header's own action
 * circle, as Close is, always rendered and disabled while every setting has its default.
 */
function ResetViewerSettingsButton({
  isChanged,
  onReset,
}: Readonly<{ isChanged: boolean; onReset: () => void }>): React.JSX.Element {
  return (
    <DrawerAction aria-label='Reset viewer settings' disabled={!isChanged} onClick={onReset}>
      <RotateCcw />
    </DrawerAction>
  );
}

/**
 * One section of the root view: a label over its rows, a separator before every section but the first. It is called
 * as a function, so the menu sees a fragment of its parts: on a phone's drawer the menu's own grouping then draws the
 * label as the muted label over one card of the section's rows (OP2, OP65, Rule 5), as every responsive menu does.
 *
 * @param section - The section's label, whether it is the first and its rows.
 * @returns The section's separator, label and rows.
 */
function viewerSettingsSection({
  label,
  isFirst = false,
  children,
}: Readonly<{ label: string; isFirst?: boolean; children: React.ReactNode }>): React.JSX.Element {
  return (
    <>
      {isFirst ? undefined : <DropdownMenuSeparator />}
      <DropdownMenuLabel>{label}</DropdownMenuLabel>
      {children}
    </>
  );
}

/**
 * Component that provides camera and visibility settings for the 3D viewer.
 * All settings are per-view, read from the per-view GraphicsMachine state via GraphicsProvider;
 * the embedder supplies the CAD operation timeout.
 * @public
 */
export function ViewerSettings({
  className,
  side = 'right',
  align = 'end',
  kernelSettings,
  operationTimeout,
  frameRate,
}: ViewerSettingsProps): React.ReactNode {
  const graphicsRef = useGraphics();

  const [isOpen, setIsOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [placement, setPlacement] = useState<ViewerSettingsPlacement>({ side, align });
  const handleOpenChange = useCallback(
    (next: boolean) => {
      if (next) {
        // Decided as the menu opens, before it is placed, and kept while it is open.
        setPlacement(measureViewerSettingsPlacement(triggerRef.current ?? undefined, { side, align }));
      }
      setIsOpen(next);
    },
    [align, side],
  );
  // A press outside leaves focus with the pointer; a keyboard close returns it to the trigger.
  const isClosingFromPointerRef = useRef(false);

  // Read all settings from per-view graphicsMachine state via context
  const enableSurfaces = useGraphicsSelector((state) => state.context.enableSurfaces);
  const enableLines = useGraphicsSelector((state) => state.context.enableLines);
  const enableGizmo = useGraphicsSelector((state) => state.context.enableGizmo);
  const enableGrid = useGraphicsSelector((state) => state.context.enableGrid);
  const enableAxes = useGraphicsSelector((state) => state.context.enableAxes);
  const enableMatcap = useGraphicsSelector((state) => state.context.enableMatcap);
  const enableShadows = useGraphicsSelector((state) => state.context.enableShadows);
  const isLightsOn = useGraphicsSelector((state) => state.context.isLightsOn);
  const hasLightSources = useGraphicsSelector((state) => state.context.hasLightSources);
  const upDirection = useGraphicsSelector((state) => state.context.upDirection);
  const is2dGeometry = useGraphicsSelector((state) => state.context.artifact?.mimeType === 'image/svg+xml');

  const viewFields = useViewerViewFields();
  const marks = useMemo(
    () =>
      Object.fromEntries(viewerViewFieldPaths.map((leaf) => [leaf, leafMark(viewFields, leaf)])) as Record<
        ViewerViewFieldPath,
        LeafMark
      >,
    [viewFields],
  );
  /* With the host's view commands each control sets its leaf in the view; without them it changes the live owner. */
  const handlers = useMemo(() => {
    const toggle =
      (
        leaf: Extract<ViewerViewFieldPath, `display.${string}`>,
        type:
          | 'setSurfaceVisibility'
          | 'setLinesVisibility'
          | 'setGizmoVisibility'
          | 'setGridVisibility'
          | 'setAxesVisibility'
          | 'setMatcapVisibility',
      ) =>
      (checked: boolean): void => {
        if (viewFields) {
          void viewFields.set(leaf, checked);
          return;
        }
        graphicsRef.send({ type, payload: checked });
      };
    return {
      surfaces: toggle('display.surfaces', 'setSurfaceVisibility'),
      lines: toggle('display.lines', 'setLinesVisibility'),
      gizmo: toggle('display.gizmo', 'setGizmoVisibility'),
      grid: toggle('display.grid', 'setGridVisibility'),
      axes: toggle('display.axes', 'setAxesVisibility'),
      matcap: toggle('display.matcap', 'setMatcapVisibility'),
      // The ground shadow is this view's own, not a view-record leaf: it changes the live owner only.
      shadows: (checked: boolean): void => {
        graphicsRef.send({ type: 'setShadowsVisibility', payload: checked });
      },
      // "Lights on" is a session presentation of this view, like the shadow.
      lightsOn: (checked: boolean): void => {
        graphicsRef.send({ type: 'setLightsOn', payload: checked });
      },
      upDirection: (value: UpDirection): void => {
        if (viewFields) {
          void viewFields.set('upDirection', value);
          return;
        }
        graphicsRef.send({ type: 'setUpDirection', payload: value });
      },
    };
  }, [graphicsRef, viewFields]);

  const resetParts = useViewerSettingsResetParts();
  const viewerReset = useResetViewerSettings(
    { operationTimeout, frameRate },
    resetParts.isChanged,
    resetParts.parts.reset,
  );
  /* The responsive menu opens as a drawer on a phone (`DropdownMenu`'s own test), with cards and a header reset. */
  const isDrawer = useIsMobile();

  return (
    // On a phone the settings open in a bottom drawer (the responsive menu), where the placement is not read.
    <DropdownMenu isResponsive open={isOpen} onOpenChange={handleOpenChange}>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <Button
              ref={triggerRef}
              variant='ghost'
              size='icon-dense'
              surface='toolbar'
              shape='round'
              aria-label='Viewer settings'
              className={cn(className)}
            >
              <Settings />
            </Button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent side='top'>Viewer settings</TooltipContent>
      </Tooltip>
      <DropdownMenuContent
        align={placement.align}
        side={placement.side}
        sideOffset={placement.sideOffset}
        alignOffset={placement.alignOffset}
        // Its width is the placement's `viewerSettingsMenuWidthPx`.
        className='w-72'
        drawerTitle='Viewer settings'
        drawerHeaderEnd={<ResetViewerSettingsButton isChanged={viewerReset.isChanged} onReset={viewerReset.reset} />}
        onEscapeKeyDown={preventMenuSliderEscapeDismissal}
        onPointerDownOutside={() => {
          isClosingFromPointerRef.current = true;
        }}
        onCloseAutoFocus={(event) => {
          if (isClosingFromPointerRef.current) {
            event.preventDefault();
          }
          isClosingFromPointerRef.current = false;
        }}
      >
        {viewerSettingsSection({
          label: 'Viewport',
          isFirst: true,
          children: (
            <>
              {/* A phone's viewer draws no view cube, so it offers no switch for one. */}
              <DropdownMenuSwitchItem
                className={cn((is2dGeometry || isDrawer) && 'hidden')}
                icon={<Rotate3D />}
                description={sourceLine(marks['display.gizmo'])}
                isChecked={enableGizmo}
                onIsCheckedChange={handlers.gizmo}
              >
                Gizmo
              </DropdownMenuSwitchItem>
              <DropdownMenuSwitchItem
                className={cn(is2dGeometry && 'hidden')}
                icon={<SunDim />}
                isChecked={enableShadows}
                onIsCheckedChange={handlers.shadows}
              >
                Shadows
              </DropdownMenuSwitchItem>
              {/* Offered only while the model has a light source to show off. */}
              {hasLightSources || isLightsOn ? (
                <DropdownMenuSwitchItem
                  icon={<Lamp />}
                  description='Dim the studio so lit parts light the model'
                  isChecked={isLightsOn}
                  onIsCheckedChange={handlers.lightsOn}
                >
                  Lights on
                </DropdownMenuSwitchItem>
              ) : undefined}
              <DropdownMenuSwitchItem
                icon={<Grid3X3 />}
                description={sourceLine(marks['display.grid'])}
                isChecked={enableGrid}
                onIsCheckedChange={handlers.grid}
              >
                Grid
              </DropdownMenuSwitchItem>
              <DropdownMenuSwitchItem
                icon={<Axis3D />}
                description={sourceLine(marks['display.axes'])}
                isChecked={enableAxes}
                onIsCheckedChange={handlers.axes}
              >
                Axes
              </DropdownMenuSwitchItem>
              {!is2dGeometry && (
                <>
                  <DropdownMenuToggleGroupItem
                    value={upDirection}
                    options={upDirectionOptions}
                    onValueChange={handlers.upDirection}
                  >
                    <ArrowUp />
                    Up Direction
                  </DropdownMenuToggleGroupItem>
                  <FieldOfViewRow />
                </>
              )}
              <GridUnitsRow />
            </>
          ),
        })}
        {viewerSettingsSection({
          label: 'Rendering',
          children: (
            <>
              {frameRate ? <FrameRateRow frameRate={frameRate} /> : undefined}
              {operationTimeout ? <TimeoutRow operationTimeout={operationTimeout} /> : undefined}
              <resetParts.Provider value={resetParts.parts}>{kernelSettings}</resetParts.Provider>
            </>
          ),
        })}
        {/* Model comes last: it is changed rarely, the viewport and rendering often. */}
        {!is2dGeometry &&
          viewerSettingsSection({
            label: 'Model',
            children: (
              <>
                <DropdownMenuSwitchItem
                  icon={<Box />}
                  description={sourceLine(marks['display.surfaces'])}
                  isChecked={enableSurfaces}
                  onIsCheckedChange={handlers.surfaces}
                >
                  Surfaces
                </DropdownMenuSwitchItem>
                <DropdownMenuSwitchItem
                  icon={<Spline />}
                  description={sourceLine(marks['display.lines'])}
                  isChecked={enableLines}
                  onIsCheckedChange={handlers.lines}
                >
                  Edges
                </DropdownMenuSwitchItem>
                <DropdownMenuSwitchItem
                  icon={<Sparkles />}
                  description={sourceLine(
                    marks['display.matcap'],
                    `Lighting effects are ${enableMatcap ? 'inactive' : 'active'}`,
                  )}
                  isChecked={enableMatcap}
                  onIsCheckedChange={handlers.matcap}
                >
                  Matcap{' '}
                  <InfoTooltip>
                    A material that gives models a consistent appearance independent of scene lighting.
                    <br /> Rendering performance is improved with this enabled.
                  </InfoTooltip>
                </DropdownMenuSwitchItem>
              </>
            ),
          })}
        {isDrawer ? undefined : (
          <ResetViewerSettingsItem isChanged={viewerReset.isChanged} onReset={viewerReset.reset} />
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
