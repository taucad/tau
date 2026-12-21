/**
 * The PCB view's inspect aids: hover and selection outlines, the net highlight with the rest of the board dimmed, the
 * pointer that finds what is under it, and a live region that says what is selected and highlighted. Everything here
 * is drawn from the admitted electrical document in board millimetres and placed by the drawing's declared transform.
 * The aids are overlays (I10): they sit after the kernel's drawing and never touch, reorder, clip or hide it.
 */
import { useCallback, useEffect, useId, useMemo, useRef } from 'react';
import type { PointerEvent as ReactPointerEvent, ReactNode } from 'react';
import { createElectricalHitIndex } from '@taucad/electrical';
import type {
  ElectricalBoardId,
  ElectricalHit,
  ElectricalLayerId,
  ElectricalMarker,
  ElectricalMarkerSeverity,
  ElectricalNetId,
  ElectricalPad,
  ElectricalPoint,
  ElectricalPolyline,
  ElectricalPour,
  ElectricalTrace,
  ElectricalVia,
  TauElectricalPayload,
} from '@taucad/electrical';
import type { ElectricalFeatureId } from '#graphics/metadata/electrical-manifest.js';
import {
  componentOutline,
  describeElectricalObject,
  electricalBoardOf,
  electricalClickTarget,
  electricalComponentAt,
  electricalDisplayedBoard,
  electricalLookup,
  electricalNetName,
  formatBoardLength,
  electricalPadBoard,
} from '#graphics/metadata/electrical-inspect.js';
import type { ElectricalInspectTarget, ElectricalLookup } from '#graphics/metadata/electrical-inspect.js';
import { applyAffine, invertAffine } from '#graphics/svg/svg-board-frame.js';
import type { AffineMatrix } from '#graphics/svg/svg-board-frame.js';
import { useGraphics, useGraphicsSelector, useModelInteractionSelector } from '#hooks/use-graphics.jsx';
import { getModelInteractionUnitState } from '#machines/model-interaction.machine.js';
import { visibleSvgLayers } from '#graphics/svg/svg-layer-style.js';
import type { SvgSnapScale } from '#graphics/svg/svg-measure-snap.js';
import type { ModelComponentSecondaryPointerTarget } from '#graphics/three/react/gltf-mesh.jsx';

/** How far from a shape the pointer still finds it, in CSS pixels. */
const pointerSlackPx = 3;
/** A press that travels further than this before its release is a pan, not a click, in CSS pixels. */
const clickSlopPx = 4;
/** How strongly the rest of the board is dimmed under a net highlight. */
const dimOpacity = 0.7;

/**
 * The drawing's board frame, as the inspect layer needs it.
 *
 * @public
 */
export type SvgInspectFrame = Readonly<{
  /** Board millimetres to the drawing's user units. */
  realToScreen: AffineMatrix;
  /** The board drawn, when the drawing names it. */
  board: string | undefined;
  /** The side the board is seen from. */
  side: 'top' | 'bottom';
}>;

/** One candidate under the pointer: what hovering or clicking it targets. */
type InspectCandidate = Readonly<{ componentId?: string; featureId?: ElectricalFeatureId }>;

const candidateOfHit = (hit: ElectricalHit): InspectCandidate =>
  hit.kind === 'pad' ? { componentId: hit.component, featureId: hit.id } : { featureId: hit.id };

/**
 * Everything under a board point, best first: pads, vias and traces as the hit test orders them, then the part whose
 * body is there, then pours. A pour floods the board under everything else, so a part's body outranks it.
 *
 * @param input - The document, its hit index, the point and the frame.
 * @returns The candidates, best first.
 */
const candidatesAt = ({
  document,
  board,
  hitTest,
  point,
  side,
  tolerance,
  visibleLayers,
}: Readonly<{
  document: TauElectricalPayload;
  /** The board the hit index holds: a part of another board is never found. */
  board: ElectricalBoardId | undefined;
  hitTest: ReturnType<typeof createElectricalHitIndex>['hitTest'];
  point: ElectricalPoint;
  side: 'top' | 'bottom';
  tolerance: number;
  /** The layers the pane shows; a hidden layer's copper is never found. `undefined` searches every layer. */
  visibleLayers: readonly ElectricalLayerId[] | undefined;
}>): readonly InspectCandidate[] => {
  const hits = hitTest(point, { side, tolerance, ...(visibleLayers === undefined ? {} : { visibleLayers }) });
  const copper = hits.filter(({ kind }) => kind !== 'pour').map((hit) => candidateOfHit(hit));
  const body = board === undefined ? undefined : electricalComponentAt(document, { point, side, board });
  const pours = hits.filter(({ kind }) => kind === 'pour').map((hit) => candidateOfHit(hit));
  return [...copper, ...(body === undefined ? [] : [{ componentId: body }]), ...pours];
};

/** The document and unit the pointer's remembered hover and click cycle belong to. */
type InspectScope = Readonly<{ document: TauElectricalPayload; unitId: string | undefined }>;

const sameCandidate = (left: InspectCandidate | undefined, right: InspectCandidate | undefined): boolean =>
  left?.componentId === right?.componentId && left?.featureId === right?.featureId;

/**
 * The board point under a client point, board millimetres per CSS pixel there, and the map of a board offset to CSS
 * pixels.
 *
 * @param geometry - The drawing's group, in user units.
 * @param input - The client point and the frame's inverse.
 * @returns The point, the scale along the client x axis, and the full board-to-pixel map (which keeps a view stretched
 * more one way than the other), or `undefined` while the group has no screen transform.
 * @public
 */
export const svgBoardPointAt = (
  geometry: Pick<SVGGraphicsElement, 'getScreenCTM'>,
  input: Readonly<{ clientX: number; clientY: number; screenToReal: AffineMatrix }>,
): Readonly<{ point: ElectricalPoint; millimetersPerPixel: number; pixelsPerMillimeter: SvgSnapScale }> | undefined => {
  const matrix = geometry.getScreenCTM();
  if (matrix === null) {
    return undefined;
  }
  const inverse = matrix.inverse();
  const toBoard = (x: number, y: number): ElectricalPoint => {
    const user = new DOMPoint(x, y).matrixTransform(inverse);
    return applyAffine(input.screenToReal, [user.x, user.y]);
  };
  const point = toBoard(input.clientX, input.clientY);
  const [nextX, nextY] = toBoard(input.clientX + 1, input.clientY);
  const [belowX, belowY] = toBoard(input.clientX, input.clientY + 1);
  // Board millimetres per client pixel along x and y, inverted into client pixels per board millimetre.
  const [ux, uy, vx, vy] = [nextX - point[0], nextY - point[1], belowX - point[0], belowY - point[1]];
  const determinant = ux * vy - vx * uy;
  return {
    point,
    millimetersPerPixel: Math.hypot(ux, uy),
    pixelsPerMillimeter: [vy / determinant, -uy / determinant, -vx / determinant, ux / determinant],
  };
};

/**
 * Props for {@link useSvgInspectPointer}.
 *
 * @public
 */
export type SvgInspectPointerOptions = Readonly<{
  document: TauElectricalPayload;
  frame: SvgInspectFrame;
  /** The model interaction unit the drawing belongs to; nothing is sent before there is one. */
  unitId: string | undefined;
  /** Called on a secondary press with the part under it, for the part menu. */
  onComponentSecondaryPointerCandidate?: (target: ModelComponentSecondaryPointerTarget | undefined) => void;
  /**
   * Whether the pointer inspects; `false` while another tool (Measure) owns the clicks, when it hovers and selects
   * nothing. Defaults to `true`.
   */
  isEnabled?: boolean;
}>;

/** The wrapper's pointer handlers. */
type SvgInspectPointerHandlers = Readonly<{
  onPointerMove: (event: ReactPointerEvent<HTMLElement>) => void;
  onPointerLeave: () => void;
  onPointerDown: (event: ReactPointerEvent<HTMLElement>) => void;
  onPointerUp: (event: ReactPointerEvent<HTMLElement>) => void;
}>;

/**
 * The inspect pointer: hovering sets the hovered part and feature, a click selects what is under the pointer (a second
 * click at the same spot steps to the next object under it), a click on the selected object with nothing left to step to
 * or on nothing clears the selection, and a secondary press selects the part (or its pad) under it and names the part to
 * the part menu. A press that travels is a pan and selects nothing.
 *
 * @param options - The document, frame, unit and part-menu callback.
 * @returns Handlers for the element that holds the drawing.
 * @public
 */
export function useSvgInspectPointer({
  document,
  frame,
  unitId,
  onComponentSecondaryPointerCandidate,
  isEnabled = true,
}: SvgInspectPointerOptions): SvgInspectPointerHandlers {
  const graphicsRef = useGraphics();
  const board = useMemo(() => electricalDisplayedBoard(document, frame.board), [document, frame.board]);
  const index = useMemo(
    () => createElectricalHitIndex(document, board === undefined ? {} : { board }),
    [document, board],
  );
  const screenToReal = useMemo(() => invertAffine(frame.realToScreen), [frame.realToScreen]);
  // The Layers section's ticks change what the pointer can find: a hidden layer's copper is never hit (W9). The same
  // layers as `selectSvgVisibleLayers`, from the two context values that change only when the pane's layers do.
  const drawnLayers = useGraphicsSelector((state) => state.context.svgLayers?.layers);
  const layerView = useGraphicsSelector((state) => state.context.svgLayerView);
  const visibleLayers = useMemo(
    () =>
      drawnLayers === undefined || drawnLayers.length === 0 ? undefined : visibleSvgLayers(drawnLayers, layerView),
    [drawnLayers, layerView],
  );
  const selectedComponentId = useModelInteractionSelector((state) =>
    unitId === undefined ? undefined : getModelInteractionUnitState(state.context, unitId).selectedComponentIds[0],
  );
  const selectedFeatureId = useModelInteractionSelector((state) =>
    unitId === undefined ? undefined : getModelInteractionUnitState(state.context, unitId).selectedFeatureId,
  );
  // The hover last sent and the click cycle belong to one document of one unit: a new drawing, or another unit, starts
  // them afresh, since its reconciliation may have cleared the hover this would otherwise think is still set.
  const hovered = useRef<Readonly<{ scope: InspectScope; candidate: InspectCandidate | undefined }> | undefined>(
    undefined,
  );
  const press = useRef<
    { readonly pointerId: number; readonly clientX: number; readonly clientY: number; travelled: boolean } | undefined
  >(undefined);
  const lastClick = useRef<
    Readonly<{ scope: InspectScope; key: string; clientX: number; clientY: number }> | undefined
  >(undefined);
  const scope = useMemo((): InspectScope => ({ document, unitId }), [document, unitId]);
  // Handing the pointer to another tool ends inspect's gestures there and then, whether or not the pointer moves: the
  // press in progress selects nothing on its release, and the hover graphics cleared for the tool is sent again when
  // inspecting resumes, even over the same object.
  useEffect(() => {
    if (!isEnabled) {
      hovered.current = undefined;
      press.current = undefined;
    }
  }, [isEnabled]);

  const candidatesFor = useCallback(
    (event: ReactPointerEvent<HTMLElement>): readonly InspectCandidate[] => {
      const geometry = event.currentTarget.querySelector<SVGGElement>('[data-slot="geometry"]');
      const located =
        geometry === null
          ? undefined
          : svgBoardPointAt(geometry, { clientX: event.clientX, clientY: event.clientY, screenToReal });
      return located === undefined
        ? []
        : candidatesAt({
            document,
            board,
            hitTest: index.hitTest,
            point: located.point,
            side: frame.side,
            tolerance: located.millimetersPerPixel * pointerSlackPx,
            visibleLayers,
          });
    },
    [board, document, frame.side, index, screenToReal, visibleLayers],
  );

  const hover = useCallback(
    (next: InspectCandidate | undefined) => {
      if (
        unitId === undefined ||
        (hovered.current?.scope === scope && sameCandidate(hovered.current.candidate, next))
      ) {
        return;
      }
      hovered.current = { scope, candidate: next };
      graphicsRef.send({
        type: 'setHoveredModelComponent',
        unitId,
        componentId: next?.componentId,
        ...(next?.featureId === undefined ? {} : { featureId: next.featureId }),
        source: 'viewer',
      });
    },
    [graphicsRef, scope, unitId],
  );

  const select = useCallback(
    (target: InspectCandidate | undefined) => {
      if (unitId === undefined) {
        return;
      }
      graphicsRef.send(
        target?.componentId === undefined
          ? { type: 'clearModelComponentSelection', unitId, source: 'viewer' }
          : { type: 'selectModelComponent', unitId, componentId: target.componentId, source: 'viewer' },
      );
      graphicsRef.send({ type: 'selectModelFeature', unitId, featureId: target?.featureId, source: 'viewer' });
    },
    [graphicsRef, unitId],
  );

  return useMemo(
    (): SvgInspectPointerHandlers => ({
      onPointerMove(event) {
        if (!isEnabled) {
          return;
        }
        // A move with a button held is a pan, which hovers nothing. Once the press has travelled past the click slop it
        // is a pan to its end, even if it comes back to where it started.
        if (event.buttons !== 0) {
          const pressed = press.current;
          if (
            pressed?.pointerId === event.pointerId &&
            Math.hypot(event.clientX - pressed.clientX, event.clientY - pressed.clientY) > clickSlopPx
          ) {
            pressed.travelled = true;
          }
          return;
        }
        hover(candidatesFor(event)[0]);
      },
      onPointerLeave() {
        if (isEnabled) {
          hover(undefined);
        }
      },
      onPointerDown(event) {
        if (!isEnabled) {
          press.current = undefined;
          return;
        }
        if (event.button === 2) {
          // A secondary press selects the part, or the part's pad, under it, so its menu acts on what was pressed and
          // can offer that pad's net.
          const part = candidatesFor(event).find(({ componentId }) => componentId !== undefined);
          if (part !== undefined) {
            select(part);
          }
          onComponentSecondaryPointerCandidate?.(
            part?.componentId === undefined || unitId === undefined
              ? undefined
              : { unitId, componentId: part.componentId },
          );
          return;
        }
        press.current =
          event.button === 0
            ? { pointerId: event.pointerId, clientX: event.clientX, clientY: event.clientY, travelled: false }
            : undefined;
      },
      onPointerUp(event) {
        const pressed = press.current;
        press.current = undefined;
        if (
          !isEnabled ||
          pressed?.pointerId !== event.pointerId ||
          pressed.travelled ||
          Math.hypot(event.clientX - pressed.clientX, event.clientY - pressed.clientY) > clickSlopPx
        ) {
          return;
        }
        const candidates = candidatesFor(event);
        const key = candidates.map(({ componentId, featureId }) => `${componentId}\0${featureId}`).join('\n');
        // A second click steps to the next object only at the same spot, over the same objects, of the same drawing.
        const previous = lastClick.current;
        const isRepeat =
          previous !== undefined &&
          previous.scope === scope &&
          previous.key === key &&
          Math.hypot(event.clientX - previous.clientX, event.clientY - previous.clientY) <= clickSlopPx;
        lastClick.current = { scope, key, clientX: event.clientX, clientY: event.clientY };
        select(
          electricalClickTarget(candidates, {
            selected: { componentId: selectedComponentId, featureId: selectedFeatureId },
            isRepeat,
          }),
        );
      },
    }),
    [
      candidatesFor,
      hover,
      isEnabled,
      onComponentSecondaryPointerCandidate,
      scope,
      select,
      selectedComponentId,
      selectedFeatureId,
      unitId,
    ],
  );
}

const ringPath = (ring: ElectricalPolyline): string => {
  let path = '';
  for (let index = 0; index + 1 < ring.length; index += 2) {
    path += `${index === 0 ? 'M' : 'L'}${ring[index]!} ${ring[index + 1]!}`;
  }
  return `${path}Z`;
};

const strokePath = (points: ElectricalPolyline): string => {
  let path = '';
  for (let index = 0; index + 1 < points.length; index += 2) {
    path += `${index === 0 ? 'M' : 'L'}${points[index]!} ${points[index + 1]!}`;
  }
  return path;
};

/** One shape in board millimetres: an area to fill, or a stroke of a width. */
type BoardShape =
  | Readonly<{ kind: 'area'; key: string; element: 'circle'; cx: number; cy: number; r: number }>
  | Readonly<{ kind: 'area'; key: string; element: 'path'; d: string }>
  | Readonly<{ kind: 'stroke'; key: string; d: string; width: number }>;

const padShape = (pad: ElectricalPad): BoardShape | undefined => {
  const { shape } = pad;
  switch (shape.type) {
    case 'circle': {
      return { kind: 'area', key: pad.id, element: 'circle', cx: shape.at[0], cy: shape.at[1], r: shape.diameter / 2 };
    }
    case 'rect': {
      return { kind: 'area', key: pad.id, element: 'path', d: rectPath(shape) };
    }
    case 'polygon': {
      return { kind: 'area', key: pad.id, element: 'path', d: shape.rings.map((ring) => ringPath(ring)).join('') };
    }
    case 'unknown': {
      return undefined;
    }
  }
};

const rotatedRect = (shape: Extract<ElectricalPad['shape'], { type: 'rect' }>): ElectricalPolyline => {
  const angle = ((shape.rotation ?? 0) * Math.PI) / 180;
  const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
  const [halfWidth, halfHeight] = [shape.size[0] / 2, shape.size[1] / 2];
  return [
    [-halfWidth, -halfHeight],
    [halfWidth, -halfHeight],
    [halfWidth, halfHeight],
    [-halfWidth, halfHeight],
  ].flatMap(([x = 0, y = 0]) => [shape.at[0] + x * cos - y * sin, shape.at[1] + x * sin + y * cos]);
};

/**
 * A rect pad's outline: its four corners, or, with a corner radius, straight sides joined by quarter arcs, rotated as
 * the pad is so the outline follows the copper the hit index tests.
 *
 * @param shape - The pad's rect copper.
 * @returns The outline's path data, in board millimetres.
 */
const rectPath = (shape: Extract<ElectricalPad['shape'], { type: 'rect' }>): string => {
  const [halfWidth, halfHeight] = [shape.size[0] / 2, shape.size[1] / 2];
  const radius = Math.min(shape.radius ?? 0, halfWidth, halfHeight);
  if (!(radius > 0)) {
    return ringPath(rotatedRect(shape));
  }
  const angle = ((shape.rotation ?? 0) * Math.PI) / 180;
  const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
  const at = (x: number, y: number): string => `${shape.at[0] + x * cos - y * sin} ${shape.at[1] + x * sin + y * cos}`;
  // Counter-clockwise from the bottom edge; each arc turns the positive way (sweep 1), which a rotation keeps.
  const arc = (x: number, y: number): string => `A${radius} ${radius} 0 0 1 ${at(x, y)}`;
  const [innerX, innerY] = [halfWidth - radius, halfHeight - radius];
  return [
    `M${at(-innerX, -halfHeight)}`,
    `L${at(innerX, -halfHeight)}`,
    arc(halfWidth, -innerY),
    `L${at(halfWidth, innerY)}`,
    arc(innerX, halfHeight),
    `L${at(-innerX, halfHeight)}`,
    arc(-halfWidth, innerY),
    `L${at(-halfWidth, -innerY)}`,
    arc(-innerX, -halfHeight),
    'Z',
  ].join('');
};

const traceShape = (trace: ElectricalTrace): BoardShape => ({
  kind: 'stroke',
  key: trace.id,
  d: strokePath(trace.points),
  width: trace.width,
});

const viaShape = (via: ElectricalVia): BoardShape => ({
  kind: 'area',
  key: via.id,
  element: 'circle',
  cx: via.at[0],
  cy: via.at[1],
  r: via.diameter / 2,
});

const pourShape = (pour: ElectricalPour): BoardShape => ({
  kind: 'area',
  key: pour.id,
  element: 'path',
  d: pour.rings.map((ring) => ringPath(ring)).join(''),
});

/**
 * The shapes of one target: a feature's copper, or a part's body when no feature is named.
 *
 * @param lookup - The document's lookup.
 * @param target - The part and feature.
 * @returns The shapes, possibly none.
 */
const targetShapes = (lookup: ElectricalLookup, target: ElectricalInspectTarget): readonly BoardShape[] => {
  const { featureId, componentId } = target;
  if (featureId !== undefined) {
    const pad = lookup.pads.get(featureId);
    const trace = lookup.traces.get(featureId);
    const via = lookup.vias.get(featureId);
    const pour = lookup.pours.get(featureId);
    const shape =
      pad === undefined
        ? trace === undefined
          ? via === undefined
            ? pour === undefined
              ? undefined
              : pourShape(pour)
            : viaShape(via)
          : traceShape(trace)
        : padShape(pad);
    return shape === undefined ? [] : [shape];
  }
  const component = componentId === undefined ? undefined : lookup.components.get(componentId);
  const outline = component === undefined ? undefined : componentOutline(lookup, component);
  return outline === undefined || component === undefined
    ? []
    : [{ kind: 'area', key: component.id, element: 'path', d: ringPath(outline) }];
};

/**
 * The copper of the highlighted nets on the board on screen: another board's copper of the same net is not drawn
 * through this board's transform, nor cut out of its dimming.
 *
 * @param lookup - The document's lookup.
 * @param netIds - The highlighted nets.
 * @param board - The board on screen.
 * @returns The shapes, possibly none.
 */
const netShapes = (
  lookup: ElectricalLookup,
  netIds: readonly ElectricalNetId[],
  board: ElectricalBoardId | undefined,
): readonly BoardShape[] =>
  netIds.flatMap((netId) => {
    const members = lookup.membersByNet.get(netId);
    if (members === undefined || board === undefined) {
      return [];
    }
    const onBoard = (object: Readonly<{ board?: ElectricalBoardId }>): boolean =>
      electricalBoardOf(lookup, object) === board;
    return [
      ...members.pours.filter((pour) => onBoard(pour)).map((pour) => pourShape(pour)),
      ...members.traces.filter((trace) => onBoard(trace)).map((trace) => traceShape(trace)),
      ...members.vias.filter((via) => onBoard(via)).map((via) => viaShape(via)),
      ...members.pads.flatMap((pad) => {
        const shape = electricalPadBoard(lookup, pad) === board ? padShape(pad) : undefined;
        return shape === undefined ? [] : [shape];
      }),
    ];
  });

type ShapePaint = Readonly<{
  fill: string;
  stroke: string;
  /** CSS pixels, drawn at that width at every zoom. */
  outlineWidth: number;
  /** For a trace, the opacity of its full-width tint under the outline; 0 for none. */
  traceTint: number;
}>;

/**
 * One shape, in board millimetres. An area is outlined at a constant on-screen width; a trace is tinted at its copper
 * width with its centre line drawn over it, since the outline of a stroke is not a path SVG can stroke.
 */
function InspectShape({ shape, paint }: Readonly<{ shape: BoardShape; paint: ShapePaint }>): ReactNode {
  if (shape.kind === 'stroke') {
    return (
      <g>
        {paint.traceTint > 0 ? (
          <path
            d={shape.d}
            fill='none'
            stroke={paint.stroke}
            strokeOpacity={paint.traceTint}
            strokeWidth={shape.width}
            strokeLinecap='round'
            strokeLinejoin='round'
          />
        ) : null}
        <path
          d={shape.d}
          fill='none'
          stroke={paint.stroke}
          strokeWidth={paint.outlineWidth}
          strokeLinecap='round'
          strokeLinejoin='round'
          vectorEffect='non-scaling-stroke'
        />
      </g>
    );
  }
  const common = {
    fill: paint.fill,
    stroke: paint.stroke,
    strokeWidth: paint.outlineWidth,
    vectorEffect: 'non-scaling-stroke',
    fillRule: 'evenodd',
  } as const;
  return shape.element === 'circle' ? (
    <circle cx={shape.cx} cy={shape.cy} r={shape.r} {...common} />
  ) : (
    <path d={shape.d} {...common} />
  );
}

/** A shape cut out of the dimming mask, so the kernel's drawing shows there at full strength. */
function MaskCutout({ shape }: Readonly<{ shape: BoardShape }>): ReactNode {
  if (shape.kind === 'stroke') {
    return (
      <path
        d={shape.d}
        fill='none'
        stroke='black'
        strokeWidth={shape.width}
        strokeLinecap='round'
        strokeLinejoin='round'
      />
    );
  }
  return shape.element === 'circle' ? (
    <circle cx={shape.cx} cy={shape.cy} r={shape.r} fill='black' />
  ) : (
    <path d={shape.d} fill='black' fillRule='evenodd' />
  );
}

const hoverPaint: ShapePaint = { fill: 'none', stroke: 'var(--primary)', outlineWidth: 1.5, traceTint: 0.35 };
const selectionPaint: ShapePaint = { fill: 'none', stroke: 'var(--primary)', outlineWidth: 2.5, traceTint: 0.5 };
const selectionHalo: ShapePaint = { fill: 'none', stroke: 'var(--background)', outlineWidth: 5, traceTint: 0 };
const highlightPaint: ShapePaint = { fill: 'none', stroke: 'var(--primary)', outlineWidth: 1, traceTint: 0 };

/** A viewBox, in the drawing's user units. */
type InspectViewBox = Readonly<{ xMin: number; yMin: number; width: number; height: number }>;

/**
 * Props for {@link SvgInspectLayer}.
 *
 * @public
 */
export type SvgInspectLayerProps = Readonly<{
  document: TauElectricalPayload;
  frame: SvgInspectFrame;
  /** The model interaction unit the drawing belongs to. */
  unitId: string | undefined;
  /** The part of the drawing on screen, which the dimming covers. */
  viewBox: InspectViewBox;
  /** The drawing's user units per CSS pixel at the current zoom, which keeps the check markers one size on screen. */
  unitsPerPixel: number;
}>;

const matrixAttribute = (matrix: AffineMatrix): string => `matrix(${matrix.join(' ')})`;

/**
 * The overlay drawn after the kernel's drawing: with a net highlighted, the rest of the view is dimmed through a mask
 * that leaves the net's copper at full strength and outlines it; the selection is outlined over a halo, and the hovered
 * object more lightly. With nothing hovered, selected or highlighted it draws an empty group.
 *
 * @param props - The document, frame, unit and visible viewBox.
 * @returns The overlay group.
 * @public
 */
export function SvgInspectLayer({ document, frame, unitId, viewBox, unitsPerPixel }: SvgInspectLayerProps): ReactNode {
  const maskId = `tau-inspect-dim-${useId().replaceAll(/[^\w-]/gu, '')}`;
  const unit = useModelInteractionSelector((state) =>
    unitId === undefined ? undefined : getModelInteractionUnitState(state.context, unitId),
  );
  const lookup = electricalLookup(document);
  const highlighted = unit?.highlightedNetIds ?? [];
  const board = electricalDisplayedBoard(document, frame.board);
  const highlightShapes = useMemo(() => netShapes(lookup, highlighted, board), [board, highlighted, lookup]);
  const selectedComponentId = unit?.selectedComponentIds[0];
  const selectedShapes = targetShapes(lookup, {
    componentId: selectedComponentId,
    featureId: unit?.selectedFeatureId,
  });
  const hoveredShapes = targetShapes(lookup, {
    componentId: unit?.hoveredComponentId,
    featureId: unit?.hoveredFeatureId,
  });
  const transform = matrixAttribute(frame.realToScreen);
  const margin = Math.max(viewBox.width, viewBox.height);

  return (
    <g data-slot='inspect' pointerEvents='none'>
      {highlightShapes.length > 0 ? (
        <g data-slot='inspect-highlight' data-net-count={highlighted.length}>
          <mask id={maskId} maskUnits='userSpaceOnUse'>
            <rect
              x={viewBox.xMin - margin}
              y={viewBox.yMin - margin}
              width={viewBox.width + 2 * margin}
              height={viewBox.height + 2 * margin}
              fill='white'
            />
            <g transform={transform}>
              {highlightShapes.map((shape) => (
                <MaskCutout key={shape.key} shape={shape} />
              ))}
            </g>
          </mask>
          <rect
            data-slot='inspect-dim'
            x={viewBox.xMin - margin}
            y={viewBox.yMin - margin}
            width={viewBox.width + 2 * margin}
            height={viewBox.height + 2 * margin}
            fill='var(--background)'
            fillOpacity={dimOpacity}
            mask={`url(#${maskId})`}
          />
          <g transform={transform}>
            {highlightShapes.map((shape) => (
              <g key={shape.key} data-inspect-shape={shape.key}>
                <InspectShape shape={shape} paint={highlightPaint} />
              </g>
            ))}
          </g>
        </g>
      ) : null}
      <g data-slot='inspect-selection' transform={transform}>
        {selectedShapes.map((shape) => (
          <g key={shape.key} data-inspect-shape={shape.key}>
            <InspectShape shape={shape} paint={selectionHalo} />
            <InspectShape shape={shape} paint={selectionPaint} />
          </g>
        ))}
      </g>
      <g data-slot='inspect-hover' transform={transform}>
        {hoveredShapes.map((shape) => (
          <g key={shape.key} data-inspect-shape={shape.key}>
            <InspectShape shape={shape} paint={hoverPaint} />
          </g>
        ))}
      </g>
      <SvgCheckMarkers document={document} frame={frame} unitsPerPixel={unitsPerPixel} />
    </g>
  );
}

/** Each severity's glyph colour: the dock's status tokens (`packages/ui/src/styles/tokens.css`). */
const severityColors: Readonly<Record<ElectricalMarkerSeverity, string>> = {
  error: 'var(--destructive)',
  warning: 'var(--warning)',
  info: 'var(--information)',
  unknown: 'var(--muted-foreground)',
};

/** A marker glyph's radius, in CSS pixels; a marker an issue revealed is drawn larger, inside a ring. */
const markerRadiusPx = 7;
const revealedScale = 1.5;

/**
 * One check's glyph, centred on the origin, in CSS pixels. Severity is a shape as well as a colour, as in the issues
 * dock (accessibility policy: never colour alone): an error is a circle with a cross, a warning a triangle with a bar
 * and dot, a note a circle with an `i`, and a check of unknown severity a diamond with a dot. Each is outlined in the
 * background colour so it stands off any copper under it.
 *
 * @param props - The check's severity.
 * @returns The glyph.
 */
function MarkerGlyph({ severity }: Readonly<{ severity: ElectricalMarkerSeverity }>): ReactNode {
  const fill = severityColors[severity];
  const outline = { stroke: 'var(--background)', strokeWidth: 1.5, strokeLinejoin: 'round' } as const;
  const ink = { stroke: 'var(--background)', strokeWidth: 1.75, strokeLinecap: 'round', fill: 'none' } as const;
  const r = markerRadiusPx;
  switch (severity) {
    case 'error': {
      const arm = r * 0.42;
      return (
        <g data-marker-shape='circle-cross'>
          <circle r={r} fill={fill} {...outline} />
          <path d={`M${-arm} ${-arm}L${arm} ${arm}M${arm} ${-arm}L${-arm} ${arm}`} {...ink} />
        </g>
      );
    }
    case 'warning': {
      const top = -r * 1.15;
      const base = r * 0.85;
      const half = r * 1.1;
      return (
        <g data-marker-shape='triangle-bang'>
          <path d={`M0 ${top}L${half} ${base}L${-half} ${base}Z`} fill={fill} {...outline} />
          <path d={`M0 ${-r * 0.45}L0 ${r * 0.15}`} {...ink} />
          <circle cy={r * 0.5} r={0.95} fill='var(--background)' />
        </g>
      );
    }
    case 'info': {
      return (
        <g data-marker-shape='circle-i'>
          <circle r={r} fill={fill} {...outline} />
          <path d={`M0 ${-r * 0.05}L0 ${r * 0.5}`} {...ink} />
          <circle cy={-r * 0.42} r={0.95} fill='var(--background)' />
        </g>
      );
    }
    case 'unknown': {
      return (
        <g data-marker-shape='diamond-dot'>
          <path d={`M0 ${-r * 1.1}L${r * 1.1} 0L0 ${r * 1.1}L${-r * 1.1} 0Z`} fill={fill} {...outline} />
          <circle r={1.5} fill='var(--background)' />
        </g>
      );
    }
  }
}

/** The order markers paint in: notes first, errors last and so on top. */
const paintRank: Readonly<Record<ElectricalMarkerSeverity, number>> = { unknown: 0, info: 1, warning: 2, error: 3 };

/**
 * The board's check markers (charter W6): a glyph per marker of the document at its board point, one size on screen
 * at every zoom. The pane's Check markers switch hides them; a marker an issue's "Show on board" revealed stays drawn,
 * larger and ringed, above the rest.
 *
 * @param props - The document, the frame and the drawing's user units per CSS pixel.
 * @returns The markers' group, or nothing when none is drawn.
 */
function SvgCheckMarkers({
  document,
  frame,
  unitsPerPixel,
}: Readonly<{ document: TauElectricalPayload; frame: SvgInspectFrame; unitsPerPixel: number }>): ReactNode {
  const isShown = useGraphicsSelector((state) => state.context.isSvgMarkersShown);
  const revealedId = useGraphicsSelector((state) => state.context.revealedSvgMarkerId);
  const markers = useMemo(
    () =>
      document.markers
        .filter((marker) => marker.board === undefined || frame.board === undefined || marker.board === frame.board)
        .toSorted((left, right) => paintRank[left.severity] - paintRank[right.severity]),
    [document.markers, frame.board],
  );
  const revealed = markers.find(({ id }) => id === revealedId);
  const shown = isShown ? markers.filter((marker) => marker !== revealed) : [];
  if (shown.length === 0 && revealed === undefined) {
    return null;
  }
  const placed = (marker: ElectricalMarker, scale: number): string => {
    const [x, y] = applyAffine(frame.realToScreen, marker.at);
    return `translate(${x} ${y}) scale(${unitsPerPixel * scale})`;
  };
  return (
    <g data-slot='check-markers'>
      {shown.map((marker) => (
        <g
          key={marker.id}
          data-marker-id={marker.id}
          data-marker-severity={marker.severity}
          transform={placed(marker, 1)}
        >
          <MarkerGlyph severity={marker.severity} />
        </g>
      ))}
      {revealed === undefined ? null : (
        <g
          data-marker-id={revealed.id}
          data-marker-severity={revealed.severity}
          data-revealed=''
          transform={placed(revealed, revealedScale)}
        >
          <circle r={markerRadiusPx * 1.9} fill='none' stroke='var(--background)' strokeWidth={4} />
          <circle r={markerRadiusPx * 1.9} fill='none' stroke='var(--primary)' strokeWidth={2} />
          <MarkerGlyph severity={revealed.severity} />
        </g>
      )}
    </g>
  );
}

/** Visually hidden, still read: the inspect live region sits inside the viewer's shadow root, where no class applies. */
const visuallyHidden = {
  position: 'absolute',
  width: 1,
  height: 1,
  margin: -1,
  padding: 0,
  overflow: 'hidden',
  clip: 'rect(0 0 0 0)',
  whiteSpace: 'nowrap',
  border: 0,
} as const;

const plural = (count: number, noun: string): string => `${count} ${noun}${count === 1 ? '' : 's'}`;

/**
 * The sentence the live region says for the unit's selection and highlight.
 *
 * @param document - The admitted document.
 * @param state - The selected part and feature and the highlighted nets.
 * @returns The sentence, empty when nothing is selected or highlighted.
 * @public
 */
export const describeInspectState = (
  document: TauElectricalPayload,
  state: Readonly<{
    componentId: string | undefined;
    featureId: ElectricalFeatureId | undefined;
    netIds: readonly ElectricalNetId[];
  }>,
): string => {
  const lookup = electricalLookup(document);
  const parts: string[] = [];
  const selected = describeElectricalObject(document, { componentId: state.componentId, featureId: state.featureId });
  if (selected !== undefined) {
    parts.push(`${selected.detail === undefined ? selected.name : `${selected.name}, ${selected.detail}`} selected.`);
  }
  for (const netId of state.netIds) {
    const members = lookup.membersByNet.get(netId);
    const counts =
      members === undefined
        ? ''
        : `: ${[
            plural(members.pads.length, 'pad'),
            plural(members.traces.length, 'trace'),
            plural(members.vias.length, 'via'),
            plural(members.pours.length, 'pour'),
          ].join(', ')}`;
    parts.push(`Net ${electricalNetName(lookup, netId)} highlighted${counts}.`);
  }
  return parts.join(' ');
};

/**
 * The sentence the live region says for a marker an issue revealed: its severity, where it is and its message.
 *
 * @param marker - The marker.
 * @returns The sentence.
 * @public
 */
export const describeMarker = (marker: Pick<ElectricalMarker, 'severity' | 'at' | 'message'>): string => {
  const [x, y] = marker.at;
  const severity =
    marker.severity === 'unknown' ? 'Check' : `${marker.severity[0]!.toUpperCase()}${marker.severity.slice(1)}`;
  return `${severity} shown on the board at ${formatBoardLength(x)}, ${formatBoardLength(y)}: ${marker.message}`;
};

/**
 * The inspect live region: it says what is selected and which net is highlighted, whether the change came from the
 * canvas, the Model pane or a key, so a person who selects from the tree by keyboard hears what the canvas now marks.
 *
 * @param props - The document and the unit.
 * @returns The region.
 * @public
 */
export function SvgInspectStatus({
  document,
  unitId,
}: Readonly<{ document: TauElectricalPayload; unitId: string | undefined }>): ReactNode {
  const componentId = useModelInteractionSelector((state) =>
    unitId === undefined ? undefined : getModelInteractionUnitState(state.context, unitId).selectedComponentIds[0],
  );
  const featureId = useModelInteractionSelector((state) =>
    unitId === undefined ? undefined : getModelInteractionUnitState(state.context, unitId).selectedFeatureId,
  );
  const netIds = useModelInteractionSelector((state) =>
    unitId === undefined ? undefined : getModelInteractionUnitState(state.context, unitId).highlightedNetIds,
  );
  const revealedId = useGraphicsSelector((state) => state.context.revealedSvgMarkerId);
  const revealed = document.markers.find(({ id }) => id === revealedId);
  return (
    <div role='status' aria-label='Board inspection' data-slot='inspect-status' style={visuallyHidden}>
      {[
        describeInspectState(document, { componentId, featureId, netIds: netIds ?? [] }),
        revealed === undefined ? '' : describeMarker(revealed),
      ]
        .filter((sentence) => sentence !== '')
        .join(' ')}
    </div>
  );
}
