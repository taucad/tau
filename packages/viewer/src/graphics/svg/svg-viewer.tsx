import { useCallback, useId, useLayoutEffect, useMemo, useReducer, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import DOMPurify from 'dompurify';
import type { ReactNode, RefCallback } from 'react';
import type { KnownArtifact } from '@taucad/runtime';
import { SvgGrid } from '#graphics/svg/svg-grid.jsx';
import { createSvgViewAdapter } from '#graphics/svg/svg-view-adapter.js';
import type { SvgViewBoard, SvgViewLayout, SvgViewTransform } from '#graphics/svg/svg-view-adapter.js';
import {
  affineScale,
  applyAffine,
  invertAffine,
  parseAffineTransform,
  parseExtentSize,
} from '#graphics/svg/svg-board-frame.js';
import type { AffineMatrix, PlanePoint } from '#graphics/svg/svg-board-frame.js';
import { axesColors } from '#constants/axes-colors.js';
import { electricalSvgAttributes } from '@taucad/electrical';
import type { TauElectricalPayload } from '@taucad/electrical';
import { extractSvgElectrical, screenSvgElectrical } from '#graphics/metadata/electrical-manifest.js';
import { useGraphics, useGraphicsSelector } from '#hooks/use-graphics.jsx';
import {
  activeSvgLayer,
  createSvgLayerOrder,
  readSvgDrawnLayers,
  svgLayerStyleSheet,
} from '#graphics/svg/svg-layer-style.js';
import type { SvgLayerOrder } from '#graphics/svg/svg-layer-style.js';
import { SvgInspectLayer, SvgInspectStatus, useSvgInspectPointer } from '#graphics/svg/svg-inspect-layer.jsx';
import type { SvgInspectFrame } from '#graphics/svg/svg-inspect-layer.jsx';
import { SvgMeasure } from '#graphics/svg/svg-measure-layer.jsx';
import type { SvgOverlayView } from '#graphics/svg/svg-measure-layer.jsx';
import type { ModelComponentSecondaryPointerTarget } from '#graphics/three/react/gltf-mesh.jsx';

type Viewbox = {
  xMin: number;
  yMin: number;
  xMax: number;
  yMax: number;
  width: number;
  height: number;
};

/**
 * The board frame a drawing declares: `data-real-to-screen-transform` maps its real units (millimetres) to user units,
 * and the optional `data-tau-board-extent` gives the board's `minX minY maxX maxY` in those real units.
 */
type SvgDrawingFrame = {
  /** Real units (millimetres) to user units; a board seen from below includes its left-to-right mirror. */
  realToScreen: AffineMatrix;
  /** The board's width and height in real units, when the drawing declares its extent. */
  boardExtent: PlanePoint | undefined;
  /** The board drawn (`data-tau-board`), when the drawing names it. */
  board: string | undefined;
  /** The side the board is seen from (`data-tau-side`); a drawing that does not say is seen from the top. */
  side: 'top' | 'bottom';
};

type ParsedSvgDocument = {
  /** The sanitized drawing's nodes: here while no view shows them, and in the view's own group while one does. */
  drawing: DocumentFragment;
  viewBox: Viewbox;
  /** Metres per SVG user unit, so the grid and its readout are physical lengths. */
  metersPerUnit: number;
  /** The drawing's board frame, when it declares one. A mechanical drawing has none. */
  frame: SvgDrawingFrame | undefined;
  /** The electrical document admitted from the drawing's metadata block; the block itself is never injected. */
  electrical: TauElectricalPayload | undefined;
};

type ParsedSvgResult =
  | {
      data: ParsedSvgDocument;
      error: undefined;
    }
  | {
      data: undefined;
      error: Error;
    };

const metersPerMillimeter = 0.001;
const initialViewBoxMargin = 0.1;
const fallbackViewBox: Viewbox = { xMin: -10, yMin: -10, xMax: 10, yMax: 10, width: 20, height: 20 };
const drawingElementSelector = 'path,line,polyline,polygon,circle,ellipse,rect';
const nonScalingStroke = 'non-scaling-stroke';
/**
 * Root attribute and value by which a drawing declares its stroke widths as physical lengths in user units, such as
 * the trace widths of a PCB. Such strokes scale with zoom like the rest of the geometry.
 */
const strokeScalingAttribute = 'data-stroke-scaling';
const physicalStrokeScaling = 'physical';

const getAttributeValue = (element: Element, name: string): string | undefined =>
  element.getAttribute(name) ?? undefined;

const createViewBox = ({ xMin, yMin, width, height }: Omit<Viewbox, 'xMax' | 'yMax'>): Viewbox => ({
  xMin,
  yMin,
  xMax: xMin + width,
  yMax: yMin + height,
  width,
  height,
});

const parseViewBox = (value: string | undefined): Viewbox | undefined => {
  if (!value) {
    return undefined;
  }

  const [xMin, yMin, width, height] = value
    .trim()
    .split(/[\s,]+/)
    .map((part) => Number.parseFloat(part));

  if (
    xMin === undefined ||
    yMin === undefined ||
    width === undefined ||
    height === undefined ||
    !Number.isFinite(xMin) ||
    !Number.isFinite(yMin) ||
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width <= 0 ||
    height <= 0
  ) {
    return undefined;
  }

  return createViewBox({ xMin, yMin, width, height });
};

const stringifyViewBox = ({ xMin, yMin, width, height }: Viewbox): string =>
  [xMin, yMin, width, height].map((part) => part.toString()).join(' ');

const parseLength = (value: string | undefined): number | undefined => {
  if (!value) {
    return undefined;
  }

  const length = Number.parseFloat(value);
  return Number.isFinite(length) && length > 0 ? length : undefined;
};

const hasExplicitVisibleStroke = (element: Element): boolean => {
  const stroke = element.getAttribute('stroke')?.trim().toLowerCase();
  if (stroke !== undefined) {
    return stroke !== '' && stroke !== 'none';
  }

  const style = element.getAttribute('style');
  if (!style) {
    return false;
  }

  return style.split(';').some((declaration) => {
    const separatorIndex = declaration.indexOf(':');
    if (separatorIndex === -1) {
      return false;
    }

    const property = declaration.slice(0, separatorIndex).trim().toLowerCase();
    if (property !== 'stroke') {
      return false;
    }

    const value = declaration
      .slice(separatorIndex + 1)
      .trim()
      .toLowerCase();
    return value !== '' && value !== 'none';
  });
};

/**
 * Draws authored strokes at a constant width on screen, as line drawings from mechanical kernels expect, unless the
 * root declares physical stroke widths (`data-stroke-scaling="physical"`). An element's own `vector-effect` wins.
 *
 * @param root - The sanitized SVG root element.
 */
const applySvgDrawingDefaults = (root: Element): void => {
  if (root.getAttribute(strokeScalingAttribute) === physicalStrokeScaling) {
    return;
  }
  for (const element of root.querySelectorAll(drawingElementSelector)) {
    if (hasExplicitVisibleStroke(element) && !element.hasAttribute('vector-effect')) {
      element.setAttribute('vector-effect', nonScalingStroke);
    }
  }
};

/**
 * The drawing's board frame. A PCB or schematic declares its millimetres-to-user-units map in
 * `data-real-to-screen-transform`, the whole matrix (a bottom view's includes its mirror); any other drawing has none
 * and is read in Tau's CAD millimetres.
 *
 * @param root - The sanitized SVG root element.
 * @returns The frame, or `undefined` when the drawing declares no invertible transform.
 */
const parseDrawingFrame = (root: Element): SvgDrawingFrame | undefined => {
  const realToScreen = parseAffineTransform(getAttributeValue(root, 'data-real-to-screen-transform'));
  return realToScreen === undefined
    ? undefined
    : {
        realToScreen,
        boardExtent: parseExtentSize(getAttributeValue(root, electricalSvgAttributes.boardExtent)),
        board: getAttributeValue(root, electricalSvgAttributes.board),
        side: getAttributeValue(root, electricalSvgAttributes.side) === 'bottom' ? 'bottom' : 'top',
      };
};

const moveChildren = (from: ParentNode & Node, to: ParentNode & Node): void => {
  while (from.firstChild) {
    to.append(from.firstChild);
  }
};

/**
 * The drawing's root when a sanitized document is one `<svg>` element and nothing else.
 *
 * @param sanitized - The sanitizer's output.
 * @returns The root, or `undefined` for anything that is not an SVG document.
 */
const documentRoot = (sanitized: DocumentFragment): Element | undefined => {
  const root = sanitized.firstElementChild;
  return root?.localName === 'svg' &&
    sanitized.childElementCount === 1 &&
    [...sanitized.childNodes].every((node) => node === root || node.textContent?.trim() === '')
    ? root
    : undefined;
};

/**
 * Sanitizes and reads a drawing: its viewBox, board frame and electrical document, and the nodes to show.
 *
 * The nodes shown are the nodes the sanitizer checked. Taking them as markup would parse the drawing three times, and
 * let the later parses read it differently from the one that was checked.
 *
 * @param content - The SVG text.
 * @returns The parsed drawing.
 * @throws When the text is not an SVG document.
 */
const parseSvgDocument = (content: string): ParsedSvgDocument => {
  // A metadata block holding markup is cut before parsing, so a hostile document cannot reshape the drawing (I4).
  const screened = screenSvgElectrical(content);
  const sanitized = DOMPurify.sanitize(screened.content, {
    /* eslint-disable @typescript-eslint/naming-convention -- DOMPurify API. */
    ADD_ATTR: ['vector-effect'],
    USE_PROFILES: { svg: true },
    RETURN_DOM_FRAGMENT: true,
    /* eslint-enable @typescript-eslint/naming-convention -- End of the DOMPurify options. */
  });
  const root = documentRoot(sanitized);

  if (root === undefined) {
    throw new Error('Invalid SVG document');
  }

  const width = parseLength(getAttributeValue(root, 'width'));
  const height = parseLength(getAttributeValue(root, 'height'));
  const inferredViewBox =
    width !== undefined && height !== undefined ? createViewBox({ xMin: 0, yMin: 0, width, height }) : fallbackViewBox;
  const viewBox = parseViewBox(getAttributeValue(root, 'viewBox')) ?? inferredViewBox;
  // The metadata block leaves the drawing before anything else reads it, so its JSON never enters the live DOM (I4).
  const electrical = extractSvgElectrical(root, screened);
  applySvgDrawingDefaults(root);
  const frame = parseDrawingFrame(root);
  const drawing = sanitized.ownerDocument.createDocumentFragment();
  moveChildren(root, drawing);

  return {
    drawing,
    viewBox,
    // A mirror or a rotation leaves the length scale: one millimetre spans the square root of the area scale.
    metersPerUnit: frame ? metersPerMillimeter / affineScale(frame.realToScreen) : metersPerMillimeter,
    frame,
    electrical,
  };
};

const addMarginToViewBox = (viewBox: Viewbox, margin: number): Viewbox =>
  createViewBox({
    xMin: viewBox.xMin - margin * viewBox.width,
    yMin: viewBox.yMin - margin * viewBox.height,
    width: viewBox.width * (1 + 2 * margin),
    height: viewBox.height * (1 + 2 * margin),
  });

const adaptViewBoxToClientRect = (viewBox: Viewbox, clientRect: DOMRect | undefined): Viewbox => {
  const marginedViewBox = addMarginToViewBox(viewBox, initialViewBoxMargin);
  if (!clientRect || clientRect.width <= 0 || clientRect.height <= 0) {
    return marginedViewBox;
  }

  const rectRatio = clientRect.width / clientRect.height;
  const boxRatio = marginedViewBox.width / marginedViewBox.height;

  if (rectRatio > boxRatio) {
    const padding = rectRatio * marginedViewBox.height - marginedViewBox.width;
    return createViewBox({
      xMin: marginedViewBox.xMin - padding / 2,
      yMin: marginedViewBox.yMin,
      width: marginedViewBox.width + padding,
      height: marginedViewBox.height,
    });
  }

  const padding = marginedViewBox.width / rectRatio - marginedViewBox.height;
  return createViewBox({
    xMin: marginedViewBox.xMin,
    yMin: marginedViewBox.yMin - padding / 2,
    width: marginedViewBox.width,
    height: marginedViewBox.height + padding,
  });
};

/** The part of the drawing a transform and viewport show, as a viewBox. */
const resolveVisibleViewBox = (viewBox: Viewbox, { transform, clientRect }: SvgViewLayout): Viewbox => {
  const fitted = adaptViewBoxToClientRect(viewBox, clientRect);
  const scale = transform.scale || 1;
  const unitsPerPixel = clientRect && clientRect.height > 0 ? fitted.height / clientRect.height : 1;
  return createViewBox({
    xMin: fitted.xMin - transform.x * unitsPerPixel,
    yMin: fitted.yMin - transform.y * unitsPerPixel,
    width: fitted.width / scale,
    height: fitted.height / scale,
  });
};

/** The view's layout, and the layout its viewBox was last written from: the two differ only by the pan of a drag. */
type AnchoredLayout = Readonly<{ layout: SvgViewLayout; anchor: SvgViewLayout }>;

const initialLayout: SvgViewLayout = { transform: { scale: 1, x: 0, y: 0 }, clientRect: undefined };
const initialAnchoredLayout: AnchoredLayout = { layout: initialLayout, anchor: initialLayout };

const nextAnchoredLayout = ({ anchor }: AnchoredLayout, next: SvgViewLayout): AnchoredLayout => ({
  layout: next,
  anchor:
    next.isDragging &&
    next.transform.scale === anchor.transform.scale &&
    next.clientRect?.width === anchor.clientRect?.width &&
    next.clientRect?.height === anchor.clientRect?.height
      ? anchor
      : next,
});

/** Where the axes start and which way each points, in user units: a board's origin and axes, or the drawing's. */
type AxesFrame = Readonly<{ origin: PlanePoint; xDirection: PlanePoint; yDirection: PlanePoint }>;

/** A drawing without a board frame: x right and y up from the user-space origin, as before. */
const drawingAxes: AxesFrame = { origin: [0, 0], xDirection: [1, 0], yDirection: [0, -1] };

const unitVector = ([x, y]: PlanePoint): PlanePoint => {
  const length = Math.hypot(x, y) || 1;
  return [x / length, y / length];
};

/**
 * The board's origin and the images of its +X and +Y axes in user units. A bottom view's +X points left.
 *
 * @param realToScreen - The board-to-user-units transform.
 * @returns The axes' frame in user units.
 */
const boardAxes = ([xx, xy, yx, yy, originX, originY]: AffineMatrix): AxesFrame => ({
  origin: [originX, originY],
  xDirection: unitVector([xx, xy]),
  yDirection: unitVector([yx, yy]),
});

type SvgAxesProps = {
  readonly viewBox: Viewbox;
  readonly frame: AxesFrame;
};

function SvgAxes({ viewBox, frame }: SvgAxesProps): ReactNode {
  const extension = Math.max(viewBox.width, viewBox.height, 1) * 1000;
  const [x0, y0] = frame.origin;

  return (
    <g data-slot='axes' pointerEvents='none' strokeLinecap='round'>
      <line
        data-slot='axes-x'
        x1={x0}
        y1={y0}
        x2={x0 + frame.xDirection[0] * extension}
        y2={y0 + frame.xDirection[1] * extension}
        stroke={axesColors.x}
        strokeWidth={2}
        vectorEffect='non-scaling-stroke'
      />
      <line
        data-slot='axes-y'
        x1={x0}
        y1={y0}
        x2={x0 + frame.yDirection[0] * extension}
        y2={y0 + frame.yDirection[1] * extension}
        stroke={axesColors.y}
        strokeWidth={2}
        vectorEffect='non-scaling-stroke'
      />
    </g>
  );
}

/** The origin marker's radius in CSS pixels: it keeps its size on screen at any zoom. */
const originMarkerRadius = 6;

type SvgOriginMarkerProps = {
  /** The marker's centre in user units. */
  readonly point: PlanePoint;
  /** User units per CSS pixel. */
  readonly unitsPerPixel: number;
  /** Whether the point is the pane's own origin rather than the board's. */
  readonly isUserOrigin: boolean;
};

/**
 * The readout's zero: a ring and cross at the board's origin, or at the pane's own origin once one is set. A halo in
 * the background colour under a foreground stroke keeps it visible on copper, mask and the surround alike.
 */
function SvgOriginMarker({ point: [x, y], unitsPerPixel, isUserOrigin }: SvgOriginMarkerProps): ReactNode {
  const radius = originMarkerRadius * unitsPerPixel;
  const arm = radius * 1.75;
  const shape = (
    <>
      <circle cx={x} cy={y} r={radius} fill='none' />
      <path d={`M${x - arm} ${y}H${x + arm}M${x} ${y - arm}V${y + arm}`} fill='none' />
    </>
  );
  return (
    <g data-slot='origin-marker' data-origin={isUserOrigin ? 'user' : 'board'} pointerEvents='none'>
      <g stroke='var(--background)' strokeWidth={4} vectorEffect='non-scaling-stroke'>
        {shape}
      </g>
      <g stroke='var(--foreground)' strokeWidth={1.5} vectorEffect='non-scaling-stroke'>
        {shape}
      </g>
    </g>
  );
}

/** The drawing's extent in real units: the width and height of its viewBox mapped back onto the board. */
const drawingExtentInRealUnits = (viewBox: Viewbox, screenToReal: AffineMatrix): PlanePoint => {
  const viewBoxCorners: readonly PlanePoint[] = [
    [viewBox.xMin, viewBox.yMin],
    [viewBox.xMax, viewBox.yMin],
    [viewBox.xMin, viewBox.yMax],
    [viewBox.xMax, viewBox.yMax],
  ];
  const corners = viewBoxCorners.map((corner) => applyAffine(screenToReal, corner));
  const xs = corners.map(([x]) => x);
  const ys = corners.map(([, y]) => y);
  return [Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)];
};

/**
 * The board readouts an SVG view hands its adapter: the board's size, and the board point under a viewport point.
 *
 * @param viewBox - The drawing's viewBox.
 * @param frame - The drawing's board frame.
 * @returns The adapter's board.
 */
const createViewBoard = (viewBox: Viewbox, frame: SvgDrawingFrame): SvgViewBoard => {
  const screenToReal = invertAffine(frame.realToScreen);
  const [width, height] = frame.boardExtent ?? drawingExtentInRealUnits(viewBox, screenToReal);
  return {
    size: [width * metersPerMillimeter, height * metersPerMillimeter],
    isBoardExtent: frame.boardExtent !== undefined,
    pointAt(layout, [offsetX, offsetY]) {
      const visible = resolveVisibleViewBox(viewBox, layout);
      const rect = layout.clientRect;
      const [unitsPerPixelX, unitsPerPixelY] =
        rect && rect.width > 0 && rect.height > 0 ? [visible.width / rect.width, visible.height / rect.height] : [1, 1];
      const [x, y] = applyAffine(screenToReal, [
        visible.xMin + offsetX * unitsPerPixelX,
        visible.yMin + offsetY * unitsPerPixelY,
      ]);
      return [x * metersPerMillimeter, y * metersPerMillimeter];
    },
    transformFor(layout, [minX, minY, maxX, maxY]) {
      const rect = layout.clientRect;
      if (!rect || rect.width <= 0 || rect.height <= 0) {
        return undefined;
      }
      const fitted = adaptViewBoxToClientRect(viewBox, rect);
      const corners = [
        applyAffine(frame.realToScreen, [minX, minY]),
        applyAffine(frame.realToScreen, [maxX, maxY]),
        applyAffine(frame.realToScreen, [minX, maxY]),
        applyAffine(frame.realToScreen, [maxX, minY]),
      ];
      const xs = corners.map(([x]) => x);
      const ys = corners.map(([, y]) => y);
      const [width, height] = [Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)];
      const scale = Math.min(fitted.width / (width * framedBoxMargin), fitted.height / (height * framedBoxMargin));
      const unitsPerPixel = fitted.height / rect.height;
      const center = [(Math.max(...xs) + Math.min(...xs)) / 2, (Math.max(...ys) + Math.min(...ys)) / 2] as const;
      // The visible box's corner is `fitted - pan * unitsPerPixel` (`resolveVisibleViewBox`), solved for the pan.
      return {
        scale,
        x: (fitted.xMin - (center[0] - fitted.width / scale / 2)) / unitsPerPixel,
        y: (fitted.yMin - (center[1] - fitted.height / scale / 2)) / unitsPerPixel,
      };
    },
  };
};

/** How much larger than a framed board box the view shows, so the box sits clear of the viewport's edges. */
const framedBoxMargin = 1.5;

type SvgWindowProps = {
  /** The drawing's text, which names the drawing graphics' electrical read belongs to. */
  readonly content: string;
  /** The electrical document admitted from the drawing, when it carries one. */
  readonly electrical: TauElectricalPayload | undefined;
  readonly viewBox: Viewbox;
  readonly drawing: DocumentFragment;
  readonly metersPerUnit: number;
  readonly frame: SvgDrawingFrame | undefined;
  readonly enableGrid: boolean;
  readonly enableAxes: boolean;
  readonly defaultColor?: string;
  readonly onComponentSecondaryPointerCandidate?: (target: ModelComponentSecondaryPointerTarget | undefined) => void;
};

type SvgInspectProps = Readonly<{
  document: TauElectricalPayload;
  frame: SvgInspectFrame;
  unitId: string | undefined;
  onComponentSecondaryPointerCandidate?: (target: ModelComponentSecondaryPointerTarget | undefined) => void;
  /** Whether the pointer inspects; off while Measure owns the drawing's clicks. */
  isPointerEnabled: boolean;
  children: (overlay: (view: SvgOverlayView) => ReactNode) => ReactNode;
}>;

/**
 * The inspect aids of a board drawing: the pointer handlers on the drawing's box, the overlay its child draws after the
 * kernel's drawing, and the live region. Only a drawing with a board frame and an admitted document mounts it.
 */
function SvgInspect({
  document,
  frame,
  unitId,
  onComponentSecondaryPointerCandidate,
  isPointerEnabled,
  children,
}: SvgInspectProps): ReactNode {
  const handlers = useSvgInspectPointer({
    document,
    frame,
    unitId,
    onComponentSecondaryPointerCandidate,
    isEnabled: isPointerEnabled,
  });
  return (
    <div data-slot='inspect-surface' style={{ position: 'absolute', inset: 0 }} {...handlers}>
      {children((view) => (
        <SvgInspectLayer
          document={document}
          frame={frame}
          unitId={unitId}
          viewBox={view.viewBox}
          unitsPerPixel={view.unitsPerPixel}
        />
      ))}
      <SvgInspectStatus document={document} unitId={unitId} />
    </div>
  );
}

function SvgWindow({
  content,
  electrical,
  viewBox,
  drawing,
  metersPerUnit,
  frame,
  enableGrid,
  enableAxes,
  defaultColor,
  onComponentSecondaryPointerCandidate,
}: SvgWindowProps): ReactNode {
  const graphicsActor = useGraphics();
  const unitId = useGraphicsSelector((state) => state.context.modelInteractionUnitId);
  const gridSizes = useGraphicsSelector((state) => state.context.gridSizes);
  const userOrigin = useGraphicsSelector((state) => state.context.svgOrigin);
  const drawnLayers = useGraphicsSelector((state) => state.context.svgLayers);
  const layerView = useGraphicsSelector((state) => state.context.svgLayerView);
  // Measure works on any drawing that declares its board frame (charter D16); while it is on, clicks place points.
  const isMeasuring = useGraphicsSelector((state) => state.context.isMeasureActive) && frame !== undefined;
  const side = frame?.side ?? 'top';
  const layers = drawnLayers?.layers;
  const layerStyle = useMemo(
    () => (layers === undefined ? '' : svgLayerStyleSheet(layers, layerView, side)),
    [layerView, layers, side],
  );
  const raisedLayer = layers !== undefined && layerView.dim ? activeSvgLayer(layers, layerView, side) : undefined;
  /** The paint order of the shown drawing, made anew for each drawing. */
  const layerOrderRef = useRef<SvgLayerOrder | undefined>(undefined);
  // The group takes the drawing's nodes while it is mounted and gives them back in the drawing's own order, so a
  // remount shows the same drawing. It runs before the `<svg>`'s own ref, which reads the layers the drawing holds.
  const attachDrawing = useCallback<RefCallback<SVGGElement>>(
    (geometry) => {
      if (!geometry) {
        return undefined;
      }
      moveChildren(drawing, geometry);
      const order = createSvgLayerOrder(geometry);
      layerOrderRef.current = order;
      return () => {
        order.raise(undefined);
        layerOrderRef.current = undefined;
        moveChildren(geometry, drawing);
      };
    },
    [drawing],
  );
  // "Dim others" paints the active layer above the others by moving its elements within their parents; turning it
  // off, or a new active layer, puts the drawing's order back first. Only the injected drawing's DOM changes.
  useLayoutEffect(() => {
    layerOrderRef.current?.raise(raisedLayer);
  }, [drawing, raisedLayer]);
  const board = useMemo(() => (frame ? createViewBoard(viewBox, frame) : undefined), [frame, viewBox]);
  const viewId = useId();
  const [{ layout, anchor }, setLayout] = useReducer(nextAnchoredLayout, initialAnchoredLayout);
  /** The transform the last adapter reported, so the adapter for a new drawing resumes the person's pan and zoom. */
  const lastTransformRef = useRef<SvgViewTransform | undefined>(undefined);
  const { transform, clientRect } = layout;
  const fittedViewBox = useMemo(() => adaptViewBoxToClientRect(viewBox, clientRect), [clientRect, viewBox]);

  /*
   * Graphics runs the view's panzoom, listeners and resize observer as a callback actor (charter D4): the `<svg>` ref
   * callback only hands the element over and takes it back. A new drawing or unit is a new adapter, which resumes the
   * transform the previous one left and reports the new visible span to graphics for the grid. The same hand-over
   * delivers the drawing's electrical document, so no effect sends it.
   */
  const attachView = useCallback<RefCallback<SVGSVGElement>>(
    (svg) => {
      const container = svg?.parentElement;
      if (!svg || !container) {
        graphicsActor.send({ type: 'svgViewDetached', viewId });
        return;
      }
      graphicsActor.send({
        type: 'svgViewAttached',
        viewId,
        adapter: createSvgViewAdapter({
          svg,
          container,
          verticalSpan: (next) => resolveVisibleViewBox(viewBox, next).height * metersPerUnit,
          ...(lastTransformRef.current === undefined ? {} : { initialTransform: lastTransformRef.current }),
          ...(board === undefined ? {} : { board }),
          onLayout: (next) => {
            lastTransformRef.current = next.transform;
            setLayout(next);
          },
        }),
      });
      // Graphics offers the unit a manifest built from the drawing's document, used while no GLB manifest is loaded (D11).
      graphicsActor.send({ type: 'svgElectricalRead', content, electrical });
      // The same hand-over reports the layers the drawing holds, for the Layers section and the bar's chip (W9).
      const geometry = svg.querySelector('[data-slot=geometry]');
      graphicsActor.send({
        type: 'svgLayersRead',
        content,
        side: frame?.side ?? 'top',
        layers: geometry ? readSvgDrawnLayers(geometry, electrical, frame?.board) : [],
      });
    },
    [board, content, electrical, frame, graphicsActor, metersPerUnit, viewBox, viewId],
  );

  // Panzoom's model for an SVG child is `screen = scale * (fitted + pan)` in CSS pixels from the viewport's corner.
  // The view is that model written as a viewBox and a pan inside it, so the drawing, the axes and the grid share one mapping.
  const scale = transform.scale || 1;
  const unitsPerPixel = clientRect && clientRect.height > 0 ? fittedViewBox.height / clientRect.height : 1;
  const pixelsPerUnit = scale / unitsPerPixel;
  const visibleViewBox = resolveVisibleViewBox(viewBox, layout);
  // A drag moves the drawing under a still viewBox, because rewriting the viewBox makes the browser lay out all its
  // text again; the release writes the viewBox once.
  const anchorViewBox = resolveVisibleViewBox(viewBox, anchor);
  const panX = anchorViewBox.xMin - visibleViewBox.xMin;
  const panY = anchorViewBox.yMin - visibleViewBox.yMin;
  // A board's grid and axes start at the image of its origin, and draw over the drawing: a PCB is opaque edge to edge.
  const axesFrame = frame ? boardAxes(frame.realToScreen) : drawingAxes;
  const [originX, originY] = axesFrame.origin;
  const grid =
    enableGrid && clientRect && clientRect.width > 0 && clientRect.height > 0 ? (
      <SvgGrid
        width={clientRect.width}
        height={clientRect.height}
        originX={(originX - visibleViewBox.xMin) * pixelsPerUnit}
        originY={(originY - visibleViewBox.yMin) * pixelsPerUnit}
        smallCell={(gridSizes.smallSize / metersPerUnit) * pixelsPerUnit}
        largeCell={(gridSizes.largeSize / metersPerUnit) * pixelsPerUnit}
      />
    ) : null;
  const axes = enableAxes ? <SvgAxes viewBox={fittedViewBox} frame={axesFrame} /> : null;
  const markerPoint =
    frame && userOrigin
      ? applyAffine(frame.realToScreen, [userOrigin[0] / metersPerMillimeter, userOrigin[1] / metersPerMillimeter])
      : axesFrame.origin;

  const drawingView = (overlay?: (view: SvgOverlayView) => ReactNode): ReactNode => (
    <>
      {frame ? null : grid}
      {/* The pane's layers: hidden and dimmed by `data-tau-layer`, inside the shadow root only (charter W9, AR7). */}
      {layerStyle === '' ? null : <style data-slot='svg-layer-style'>{layerStyle}</style>}
      <svg
        ref={attachView}
        role='img'
        aria-label='SVG view'
        viewBox={stringifyViewBox(anchorViewBox)}
        width='100%'
        height='100%'
        xmlns='http://www.w3.org/2000/svg'
        preserveAspectRatio='xMidYMid meet'
        style={{
          position: 'absolute',
          inset: 0,
          ...(defaultColor ? { color: defaultColor, stroke: defaultColor } : undefined),
        }}
      >
        <g id='panzoom-root' transform={panX === 0 && panY === 0 ? undefined : `translate(${panX} ${panY})`}>
          {frame ? null : axes}
          <g ref={attachDrawing} data-slot='geometry' />
          {/* The inspect aids draw after the kernel's drawing and never inside it (I10). */}
          {overlay?.({ viewBox: visibleViewBox, unitsPerPixel: 1 / pixelsPerUnit })}
          {frame ? axes : null}
          {/* The marker goes with the axes setting: both say where the board's coordinates start. */}
          {frame && enableAxes ? (
            <SvgOriginMarker
              point={markerPoint}
              unitsPerPixel={1 / pixelsPerUnit}
              isUserOrigin={userOrigin !== undefined}
            />
          ) : null}
        </g>
      </svg>
      {frame ? grid : null}
    </>
  );

  // The measure overlay draws after the inspect overlay, so a measurement reads over a selection.
  const inspected = (measureOverlay?: (view: SvgOverlayView) => ReactNode): ReactNode =>
    frame && electrical ? (
      <SvgInspect
        document={electrical}
        frame={frame}
        unitId={unitId}
        onComponentSecondaryPointerCandidate={onComponentSecondaryPointerCandidate}
        isPointerEnabled={!isMeasuring}
      >
        {(inspectOverlay): ReactNode =>
          drawingView(
            (view): ReactNode => (
              <>
                {inspectOverlay(view)}
                {measureOverlay?.(view)}
              </>
            ),
          )
        }
      </SvgInspect>
    ) : (
      drawingView(measureOverlay)
    );

  return (
    <div style={{ position: 'relative', width: '100%', height: '100%', overflow: 'hidden', touchAction: 'none' }}>
      {frame ? (
        <SvgMeasure document={electrical} frame={frame} isActive={isMeasuring}>
          {inspected}
        </SvgMeasure>
      ) : (
        inspected()
      )}
    </div>
  );
}

type SvgViewerProps = {
  readonly artifact: Extract<KnownArtifact, { mimeType: 'image/svg+xml' }>;
  readonly enableGrid?: boolean;
  readonly enableAxes?: boolean;
  readonly defaultColor?: string;
  /**
   * Called on a right press over a board drawing with the part under it, or `undefined` when it missed every part, for
   * the host's part menu (the same contract as the 3D canvas's).
   */
  readonly onComponentSecondaryPointerCandidate?: (target: ModelComponentSecondaryPointerTarget | undefined) => void;
};

/**
 * Views an SVG artifact: drag to pan, wheel or pinch to zoom about the pointer, and the viewer's fit control to
 * return to the fitted view. The grid matches the 3D viewer's grid: behind a line drawing, and over a drawing that
 * declares a board frame (`data-real-to-screen-transform`), whose grid and axes start at the board's origin and whose
 * pointer the bar reads out in board units. A board drawing that carries an electrical document also gets the inspect
 * aids: hover and click its parts, pads, traces, vias and pours, and see the highlighted net with the rest dimmed.
 *
 * @param props - The SVG artifact, the grid and axes switches and an optional default stroke colour.
 * @returns The SVG viewer.
 * @public
 */
export function SvgViewer({
  artifact,
  enableGrid = true,
  enableAxes = true,
  defaultColor,
  onComponentSecondaryPointerCandidate,
}: SvgViewerProps): ReactNode {
  const [shadowRoot, setShadowRoot] = useState<ShadowRoot>();
  const attachHost = useCallback<RefCallback<HTMLDivElement>>((host) => {
    if (host) {
      setShadowRoot(host.shadowRoot ?? host.attachShadow({ mode: 'open' }));
    }
  }, []);
  const parsed = useMemo<ParsedSvgResult>(() => {
    try {
      return { data: parseSvgDocument(artifact.content), error: undefined };
    } catch (error) {
      return { data: undefined, error: error instanceof Error ? error : new Error('Invalid SVG document') };
    }
  }, [artifact.content]);
  const graphicsActor = useGraphics();
  // A drawing that does not parse has no electrical document: its read is terminal, so graphics withdraws the offer a
  // previous drawing of this file left. The error surface delivers it as it mounts, as a drawing's view does.
  const reportUnreadable = useCallback<RefCallback<HTMLDivElement>>(
    (surface) => {
      if (surface) {
        graphicsActor.send({ type: 'svgElectricalRead', content: artifact.content, electrical: undefined });
      }
    },
    [artifact.content, graphicsActor],
  );

  if (parsed.error !== undefined) {
    return (
      <div
        ref={reportUnreadable}
        role='alert'
        aria-label='Invalid SVG'
        className='flex size-full items-center justify-center bg-background'
      >
        <p className='max-w-sm text-center text-sm text-feature'>{parsed.error.message}</p>
      </div>
    );
  }

  return (
    <div ref={attachHost} className='relative h-full w-full bg-background' data-testid='svg-viewer-host'>
      {shadowRoot
        ? createPortal(
            <SvgWindow
              content={artifact.content}
              electrical={parsed.data.electrical}
              viewBox={parsed.data.viewBox}
              drawing={parsed.data.drawing}
              metersPerUnit={parsed.data.metersPerUnit}
              frame={parsed.data.frame}
              enableGrid={enableGrid}
              enableAxes={enableAxes}
              defaultColor={defaultColor}
              onComponentSecondaryPointerCandidate={onComponentSecondaryPointerCandidate}
            />,
            shadowRoot,
          )
        : null}
    </div>
  );
}
