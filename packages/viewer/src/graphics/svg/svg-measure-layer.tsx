/**
 * Measure on a board drawing (electronics viewer charter W8): while Measure is on, a click places a point and the next
 * click finishes the measurement, so no drag is involved (WCAG 2.2 2.5.7). Points snap to pad centres, via centres and
 * trace ends when the drawing carries an electrical document; without one they sit where they were clicked. The
 * measurement is drawn after the kernel's drawing and never inside it (I10), placed by the drawing's declared
 * transform, so it holds on the mirrored bottom view.
 */
import { useCallback, useMemo, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent, ReactNode } from 'react';
import type { ElectricalPoint, TauElectricalPayload } from '@taucad/electrical';
import { formatReadoutLength, measurementDecimals } from '#cad/readout-length.js';
import { applyAffine, invertAffine } from '#graphics/svg/svg-board-frame.js';
import type { PlanePoint } from '#graphics/svg/svg-board-frame.js';
import { svgBoardPointAt } from '#graphics/svg/svg-inspect-layer.jsx';
import type { SvgInspectFrame } from '#graphics/svg/svg-inspect-layer.jsx';
import { visibleSvgLayers } from '#graphics/svg/svg-layer-style.js';
import { createSvgSnapTargets, snapSvgBoardPoint } from '#graphics/svg/svg-measure-snap.js';
import type { SvgSnapTarget } from '#graphics/svg/svg-measure-snap.js';
import { useGraphics, useGraphicsSelector } from '#hooks/use-graphics.jsx';

/** How far from a snap target the pointer still snaps to it, in CSS pixels. */
const snapRadiusPx = 10;
/** A press that travels further than this before its release is a pan, not a click, in CSS pixels. */
const clickSlopPx = 4;
const millimetersPerMeter = 1000;

/**
 * What the overlay of a board drawing is given: the part of the drawing on screen and user units per CSS pixel.
 *
 * @public
 */
export type SvgOverlayView = Readonly<{
  viewBox: Readonly<{ xMin: number; yMin: number; width: number; height: number }>;
  unitsPerPixel: number;
}>;

/** Where the pointer is while measuring, in board millimetres, and what it snaps to there. */
type MeasureHover = Readonly<{ point: ElectricalPoint; snap: SvgSnapTarget | undefined }>;

/**
 * The length between two board points in the display unit, with its symbol.
 *
 * @param meters - The length in metres.
 * @param unit - Metres per display unit and its symbol.
 * @returns The text, such as `3.400 mm` or `133.9 mil`.
 * @public
 */
export const formatMeasureLength = (
  meters: number,
  unit: Readonly<{ metersPerUnit: number; symbol: string }>,
): string =>
  `${formatReadoutLength(meters, { metersPerUnit: unit.metersPerUnit, decimals: measurementDecimals(unit.metersPerUnit) })} ${unit.symbol}`;

type MeasureLineProps = Readonly<{
  from: PlanePoint;
  to: PlanePoint;
  unitsPerPixel: number;
  label: string;
  isPreview: boolean;
}>;

/**
 * One measurement in user units: a line over a halo, its two ends, and its length beside its middle.
 *
 * @param props - The ends in user units, user units per CSS pixel, the label and whether it is a preview.
 * @returns The line's group.
 */
function MeasureLine({ from, to, unitsPerPixel, label, isPreview }: MeasureLineProps): ReactNode {
  const [x1, y1] = from;
  const [x2, y2] = to;
  const radius = 3.5 * unitsPerPixel;
  const fontSize = 12 * unitsPerPixel;
  const length = Math.hypot(x2 - x1, y2 - y1);
  // The label sits off the line's middle along its normal, on the side towards the top of the screen (to the right of
  // an upright line), so it never covers the line.
  let [normalX, normalY] = length === 0 ? [0, -1] : [(y1 - y2) / length, (x2 - x1) / length];
  if (normalY > 1e-9 || (Math.abs(normalY) <= 1e-9 && normalX < 0)) {
    [normalX, normalY] = [-normalX, -normalY];
  }
  const offset = 16 * unitsPerPixel;
  const [labelX, labelY] = [(x1 + x2) / 2 + normalX * offset, (y1 + y2) / 2 + normalY * offset];
  const anchor = Math.abs(normalX) > Math.abs(normalY) ? 'start' : 'middle';
  return (
    <g data-slot={isPreview ? 'measure-preview' : 'measure-result'}>
      <line
        x1={x1}
        y1={y1}
        x2={x2}
        y2={y2}
        stroke='var(--background)'
        strokeWidth={4}
        strokeLinecap='round'
        vectorEffect='non-scaling-stroke'
      />
      <line
        x1={x1}
        y1={y1}
        x2={x2}
        y2={y2}
        stroke='var(--primary)'
        strokeWidth={1.75}
        strokeLinecap='round'
        strokeDasharray={isPreview ? `${6 * unitsPerPixel} ${4 * unitsPerPixel}` : undefined}
        vectorEffect='non-scaling-stroke'
      />
      {[from, to].map(([x, y], index) => (
        <circle
          // oxlint-disable-next-line react/no-array-index-key -- The two ends of one line, in a fixed order.
          key={index}
          data-slot='measure-end'
          cx={x}
          cy={y}
          r={radius}
          fill='var(--primary)'
          stroke='var(--background)'
          strokeWidth={1.5}
          vectorEffect='non-scaling-stroke'
        />
      ))}
      {length > 0 ? (
        <text
          data-slot='measure-label'
          x={labelX}
          y={labelY}
          fontSize={fontSize}
          fontFamily='var(--font-sans, sans-serif)'
          fontWeight={600}
          textAnchor={anchor}
          dominantBaseline='middle'
          fill='var(--foreground)'
          stroke='var(--background)'
          strokeWidth={3}
          paintOrder='stroke'
          vectorEffect='non-scaling-stroke'
          style={{ fontVariantNumeric: 'tabular-nums' }}
        >
          {label}
        </text>
      ) : null}
    </g>
  );
}

/**
 * The ring that marks the snap target under the pointer, at a constant size on screen.
 *
 * @param props - The target in user units and user units per CSS pixel.
 * @returns The marker.
 */
function SnapMarker({
  point: [x, y],
  unitsPerPixel,
}: Readonly<{ point: PlanePoint; unitsPerPixel: number }>): ReactNode {
  const radius = 7 * unitsPerPixel;
  return (
    <g data-slot='measure-snap' pointerEvents='none'>
      <circle
        cx={x}
        cy={y}
        r={radius}
        fill='none'
        stroke='var(--background)'
        strokeWidth={4}
        vectorEffect='non-scaling-stroke'
      />
      <circle
        cx={x}
        cy={y}
        r={radius}
        fill='none'
        stroke='var(--primary)'
        strokeWidth={1.75}
        vectorEffect='non-scaling-stroke'
      />
    </g>
  );
}

/**
 * Props for {@link SvgMeasure}.
 *
 * @public
 */
export type SvgMeasureProps = Readonly<{
  /** The drawing's electrical document, whose pads, vias and trace ends the points snap to; none snaps nothing. */
  document: TauElectricalPayload | undefined;
  frame: SvgInspectFrame;
  /** Whether Measure is on: the surface then owns the drawing's clicks. */
  isActive: boolean;
  /** Renders the drawing, given the measure overlay to draw after it. */
  children: (overlay: (view: SvgOverlayView) => ReactNode) => ReactNode;
}>;

/**
 * The measure surface of a board drawing: pointer handlers on the drawing's box while Measure is on, and the overlay
 * its child draws after the kernel's drawing. While Measure is off it adds nothing but an empty wrapper, so turning
 * it on or off never remounts the drawing.
 *
 * @param props - The document, frame, whether Measure is on, and the drawing.
 * @returns The surface.
 * @public
 */
export function SvgMeasure({ document, frame, isActive, children }: SvgMeasureProps): ReactNode {
  const graphicsRef = useGraphics();
  const measurement = useGraphicsSelector((state) => state.context.svgMeasurement);
  const metersPerUnit = useGraphicsSelector((state) => state.context.displayUnits.length.metersPerUnit);
  const symbol = useGraphicsSelector((state) => state.context.displayUnits.length.symbol);
  const drawnLayers = useGraphicsSelector((state) => state.context.svgLayers?.layers);
  const layerView = useGraphicsSelector((state) => state.context.svgLayerView);
  const visibleLayers = useMemo(
    () =>
      drawnLayers === undefined || drawnLayers.length === 0 ? undefined : visibleSvgLayers(drawnLayers, layerView),
    [drawnLayers, layerView],
  );
  // The board drawn: the one the drawing names, or the first board when it names none. A drawing that names a board
  // its document lacks snaps to nothing, rather than to another board's copper.
  const targets = useMemo(() => {
    if (document === undefined) {
      return [];
    }
    const board = frame.board === undefined ? undefined : document.boards.find(({ id }) => id === frame.board)?.id;
    return frame.board !== undefined && board === undefined ? [] : createSvgSnapTargets(document, board);
  }, [document, frame.board]);
  const screenToReal = useMemo(() => invertAffine(frame.realToScreen), [frame.realToScreen]);
  const [hover, setHover] = useState<MeasureHover | undefined>(undefined);
  // The press waiting for its release: the drawing it began on (a press carried over to a replacement drawing places
  // nothing), and whether it has travelled past the click slop (a pan, even if it comes back).
  const press = useRef<
    | {
        readonly pointerId: number;
        readonly clientX: number;
        readonly clientY: number;
        readonly frame: SvgInspectFrame;
        travelled: boolean;
      }
    | undefined
  >(undefined);

  const locate = useCallback(
    (event: ReactPointerEvent<HTMLElement>): MeasureHover | undefined => {
      const geometry = event.currentTarget.querySelector<SVGGElement>('[data-slot="geometry"]');
      const located =
        geometry === null
          ? undefined
          : svgBoardPointAt(geometry, { clientX: event.clientX, clientY: event.clientY, screenToReal });
      if (located === undefined) {
        return undefined;
      }
      const snap = snapSvgBoardPoint(targets, located.point, {
        tolerance: snapRadiusPx,
        visibleLayers,
        scale: located.pixelsPerMillimeter,
      });
      return { point: snap?.point ?? located.point, snap };
    },
    [screenToReal, targets, visibleLayers],
  );

  const handlers = useMemo(
    () => ({
      onPointerMove(event: ReactPointerEvent<HTMLElement>) {
        // A move with a button held is a pan; once it has travelled past the click slop, its release places nothing.
        if (event.buttons === 0) {
          setHover(locate(event));
          return;
        }
        const pressed = press.current;
        if (
          pressed?.pointerId === event.pointerId &&
          Math.hypot(event.clientX - pressed.clientX, event.clientY - pressed.clientY) > clickSlopPx
        ) {
          pressed.travelled = true;
        }
      },
      onPointerLeave() {
        setHover(undefined);
      },
      onPointerDown(event: ReactPointerEvent<HTMLElement>) {
        press.current =
          event.button === 0
            ? { pointerId: event.pointerId, clientX: event.clientX, clientY: event.clientY, frame, travelled: false }
            : undefined;
      },
      onPointerUp(event: ReactPointerEvent<HTMLElement>) {
        const pressed = press.current;
        press.current = undefined;
        if (
          pressed?.pointerId !== event.pointerId ||
          pressed.frame !== frame ||
          pressed.travelled ||
          Math.hypot(event.clientX - pressed.clientX, event.clientY - pressed.clientY) > clickSlopPx
        ) {
          return;
        }
        const placed = locate(event);
        if (placed === undefined) {
          return;
        }
        setHover(placed);
        graphicsRef.send({
          type: 'svgMeasurePointPlaced',
          point: {
            point: [placed.point[0] / millimetersPerMeter, placed.point[1] / millimetersPerMeter],
            ...(placed.snap === undefined ? {} : { snap: placed.snap.label }),
          },
        });
      },
    }),
    [frame, graphicsRef, locate],
  );

  const toUser = useCallback(
    ([x, y]: readonly [number, number], scale: number): PlanePoint =>
      applyAffine(frame.realToScreen, [x * scale, y * scale]),
    [frame.realToScreen],
  );
  const unit = { metersPerUnit, symbol };

  const overlay = (view: SvgOverlayView): ReactNode => {
    if (!isActive) {
      return null;
    }
    const start = measurement?.start.point;
    const end = measurement?.end?.point;
    // The second end: placed, or the pointer while the first waits for it.
    const previewEnd =
      end === undefined && start !== undefined && hover !== undefined
        ? ([hover.point[0] / millimetersPerMeter, hover.point[1] / millimetersPerMeter] as const)
        : undefined;
    const to = end ?? previewEnd;
    return (
      <g data-slot='measure' pointerEvents='none'>
        {start !== undefined && to !== undefined ? (
          <MeasureLine
            from={toUser(start, millimetersPerMeter)}
            to={toUser(to, millimetersPerMeter)}
            unitsPerPixel={view.unitsPerPixel}
            label={formatMeasureLength(Math.hypot(to[0] - start[0], to[1] - start[1]), unit)}
            isPreview={end === undefined}
          />
        ) : null}
        {start !== undefined && to === undefined ? (
          <circle
            data-slot='measure-end'
            cx={toUser(start, millimetersPerMeter)[0]}
            cy={toUser(start, millimetersPerMeter)[1]}
            r={3.5 * view.unitsPerPixel}
            fill='var(--primary)'
            stroke='var(--background)'
            strokeWidth={1.5}
            vectorEffect='non-scaling-stroke'
          />
        ) : null}
        {hover?.snap === undefined ? null : (
          <SnapMarker point={toUser(hover.snap.point, 1)} unitsPerPixel={view.unitsPerPixel} />
        )}
      </g>
    );
  };

  return (
    <div
      data-slot='measure-surface'
      data-measuring={isActive}
      style={{ position: 'absolute', inset: 0, ...(isActive ? { cursor: 'crosshair' } : undefined) }}
      {...(isActive ? handlers : undefined)}
    >
      {children(overlay)}
    </div>
  );
}
