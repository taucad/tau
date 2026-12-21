/**
 * The viewer's hover label: the hovered part's name beside the pointer, as the Model pane names it, with what the part
 * does in the mechanism while kinematics is live. {@link useHoveredModelComponentName} reads both from the nearest
 * `GraphicsProvider`; {@link HoveredModelComponentBadge} draws them. Pointer moves arrive at display rate, also through
 * a camera orbit, so a {@link ModelComponentNameBadgePlacement} places the label outside React: a move with no label
 * drawn only keeps the point, and a drawn label is moved by its own `translate`, which restyles that one element. The
 * host keeps only whether the pointer is over the canvas as React state.
 */
import { useCallback } from 'react';
import { popoverSurfaceVariants } from '@taucad/ui/components/popover.variants';
import { cn } from '@taucad/ui/utils/cn';
import {
  useGraphicsSelector,
  useKinematicsSelector,
  useModelInteractionSelector,
} from '@taucad/viewer/hooks/use-graphics';
import {
  describeElectricalObject,
  inspectedElectricalDocument,
} from '@taucad/viewer/graphics/metadata/electrical-inspect';
import { describeKinematicsHover, getKinematicsUnitState } from '@taucad/viewer/machines/kinematics.machine';
import { getModelInteractionUnitState } from '@taucad/viewer/machines/model-interaction.machine';

/**
 * Within this distance of the layout's right edge the label flips to the pointer's left: the label's 18rem maximum
 * width plus its 8 px offset from the pointer, so even the longest name it draws never clips past the right edge.
 */
const rightEdgeThresholdPx = 18 * 16 + 8;

/** Within this distance of the bottom controls' top edge the label flips above the pointer. */
const bottomThresholdPx = 56;

/**
 * A pointer position in viewport coordinates.
 *
 * @public
 */
export type ModelComponentNameBadgePoint = {
  readonly clientX: number;
  readonly clientY: number;
};

/**
 * The label's `translate` for a pointer: below and right of it, flipped to its left near the layout's right edge and
 * above it near the controls over the canvas, kept inside the layout when the pointer has left it.
 *
 * @param layout - The positioned element's box, in viewport coordinates.
 * @param point - The pointer, in viewport coordinates.
 * @param controlsTop - The top of the bar over the bottom of the canvas, in viewport coordinates; the layout's bottom
 *   edge when there is none.
 * @returns The CSS `translate` that puts the label's top left corner where it belongs.
 * @public
 */
export function modelComponentNameBadgeTranslate(
  layout: Pick<DOMRectReadOnly, 'left' | 'top' | 'width' | 'height'>,
  point: ModelComponentNameBadgePoint,
  controlsTop = layout.top + layout.height,
): string {
  const x = Math.max(0, Math.min(point.clientX - layout.left, layout.width));
  const y = Math.max(0, Math.min(point.clientY - layout.top, layout.height));
  const translateX = x > layout.width - rightEdgeThresholdPx ? `calc(${x}px - 100% - 8px)` : `${x + 8}px`;
  const translateY = y > controlsTop - layout.top - bottomThresholdPx ? `calc(${y}px - 100% - 10px)` : `${y + 10}px`;
  return `${translateX} ${translateY}`;
}

/**
 * Where the hover label goes, kept outside React and outside the document until a label is drawn. A pointer move
 * arrives at display rate, so it must cost nothing while no label shows: {@link ModelComponentNameBadgePlacement.hover}
 * only keeps the point then. A drawn label is placed by its own `translate`, a property no other element inherits, so
 * a move restyles that one element. An inherited custom property on the viewer would restyle every element under it at
 * every move, which in WebKit took most of a frame.
 *
 * @public
 */
export type ModelComponentNameBadgePlacement = {
  /**
   * A hover move: keep the point and place the drawn label there.
   *
   * @param layout - The positioned element the label is drawn in.
   * @param point - The pointer, in viewport coordinates.
   * @param controls - The bar over the bottom of the canvas, read at each placement because it grows as tools start;
   *   the layout's bottom edge when there is none.
   */
  // oxlint-disable-next-line @typescript-eslint/no-restricted-types -- a React ref's `current`, passed as is
  hover: (layout: HTMLElement, point: ModelComponentNameBadgePoint, controls?: Element | null) => void;
  /** A move with a button held is a drag (an orbit, a pan, a touch): the label hides until the next hover move. */
  drag: () => void;
  /**
   * Draw the placement on a label element, placed at once from the last hover move.
   *
   * @param label - The label element.
   * @returns Detaches the label.
   */
  attach: (label: HTMLElement) => () => void;
};

/**
 * Create the placement one viewer's hover label follows.
 *
 * @returns The placement, holding no point and no label.
 * @public
 */
export function createModelComponentNameBadgePlacement(): ModelComponentNameBadgePlacement {
  let last:
    | Readonly<{ layout: HTMLElement; point: ModelComponentNameBadgePoint; controls: Element | undefined }>
    | undefined;
  let label: HTMLElement | undefined;
  let isDragging = false;
  const place = (): void => {
    if (label === undefined) {
      return;
    }
    if (isDragging) {
      label.style.visibility = 'hidden';
      return;
    }
    label.style.removeProperty('visibility');
    if (last !== undefined) {
      label.style.translate = modelComponentNameBadgeTranslate(
        last.layout.getBoundingClientRect(),
        last.point,
        last.controls?.getBoundingClientRect().top,
      );
    }
  };
  return {
    hover(layout, point, controls) {
      last = { layout, point, controls: controls ?? undefined };
      isDragging = false;
      place();
    },
    drag() {
      if (isDragging) {
        return;
      }
      isDragging = true;
      place();
    },
    attach(element) {
      label = element;
      place();
      return () => {
        if (label === element) {
          label = undefined;
        }
      };
    },
  };
}

/**
 * Props for {@link ModelComponentNameBadge}.
 *
 * @public
 */
export type ModelComponentNameBadgeProps = {
  /** The hovered part's name, as the Model pane's row names it. */
  readonly componentName: string;
  /** A second, quieter line: what the part does in the mechanism while the Motion pane is open. */
  readonly detail?: string;
  /** Where the label goes; without one it sits at the top left of its positioned parent. */
  readonly placement?: ModelComponentNameBadgePlacement;
};

/**
 * The hover label. Draw it inside the layout element its {@link ModelComponentNameBadgePlacement} is given, only while the
 * pointer is over the canvas and a part is hovered, and not while the part menu is open: the menu names its part.
 * It is decorative (the Model pane and the part menu carry the name for assistive technology) and never takes the
 * pointer, so picking and the part menu work through it.
 *
 * @param props - The part's name and the optional detail line.
 * @returns The label.
 * @public
 */
export function ModelComponentNameBadge({
  componentName,
  detail,
  placement,
}: ModelComponentNameBadgeProps): React.JSX.Element {
  const attach = useCallback((label: HTMLDivElement) => placement?.attach(label), [placement]);
  return (
    <div
      ref={attach}
      aria-hidden='true'
      data-testid='model-component-name-badge'
      className={cn(
        popoverSurfaceVariants(),
        'pointer-events-none absolute top-0 left-0 z-20 flex max-w-[min(18rem,calc(100%-1rem))] flex-col px-2 py-1 text-xs',
      )}
    >
      <span className='truncate font-medium'>{componentName}</span>
      {detail ? <span className='truncate text-muted-foreground'>{detail}</span> : null}
    </div>
  );
}

/**
 * The hovered part, as {@link useHoveredModelComponentName} names it.
 *
 * @public
 */
export type HoveredModelComponentName = {
  /** The part's name, as the Model pane's row names it. */
  readonly name: string;
  /** What the part does in the mechanism, when the unit has a live mechanism that moves it. */
  readonly detail?: string;
};

/**
 * The part the pointer is over in one model unit, read from the nearest `GraphicsProvider`'s model interaction and
 * kinematics actors. On a board (a unit whose manifest carries an electrical document) it is the part, pad, trace, via
 * or pour under the pointer, named from the document.
 *
 * @param unitId - The model interaction unit the viewer draws; `undefined` before it has one.
 * @returns The hovered part's name and detail, or `undefined` when no named part is hovered.
 * @public
 */
export function useHoveredModelComponentName(unitId: string | undefined): HoveredModelComponentName | undefined {
  const componentId = useModelInteractionSelector((state) =>
    unitId === undefined ? undefined : getModelInteractionUnitState(state.context, unitId).hoveredComponentId,
  );
  const featureId = useModelInteractionSelector((state) =>
    unitId === undefined ? undefined : getModelInteractionUnitState(state.context, unitId).hoveredFeatureId,
  );
  const document = useModelInteractionSelector((state) =>
    unitId === undefined
      ? undefined
      : inspectedElectricalDocument(getModelInteractionUnitState(state.context, unitId).manifest),
  );
  const lengthUnit = useGraphicsSelector((state) => state.context.displayUnits.length);
  const name = useModelInteractionSelector((state) =>
    unitId === undefined || componentId === undefined
      ? undefined
      : getModelInteractionUnitState(state.context, unitId).manifest?.nodesById[componentId]?.name,
  );
  const detail = useKinematicsSelector((state) =>
    unitId === undefined || componentId === undefined
      ? undefined
      : describeKinematicsHover(getKinematicsUnitState(state.context, unitId), componentId),
  );
  // On a board the label names what the document says is there: `U1` over `pin 3 · GND`, or a trace's net over its
  // layer and width. A trace has no part, so the board's label stands without one.
  const board =
    document === undefined || (componentId === undefined && featureId === undefined)
      ? undefined
      : describeElectricalObject(document, { componentId, featureId }, lengthUnit);
  if (board !== undefined) {
    return board.detail === undefined ? { name: board.name } : { name: board.name, detail: board.detail };
  }
  if (name === undefined || name === '') {
    return undefined;
  }
  return detail === undefined ? { name } : { name, detail };
}

/**
 * Props for {@link HoveredModelComponentBadge}.
 *
 * @public
 */
export type HoveredModelComponentBadgeProps = {
  /** The model interaction unit the viewer draws; `undefined` before it has one. */
  readonly unitId: string | undefined;
  /**
   * Hides the label: while the pointer is off the canvas, while the part menu is open (it names its part) or while
   * the viewer draws no model.
   */
  readonly isSuppressed: boolean;
  /** Where the label goes: the placement the viewer's pointer moves feed. */
  readonly placement: ModelComponentNameBadgePlacement;
};

/**
 * The hover label for the part under the pointer, inside the layout element its placement is given. Both the Tau app's viewer and the agent plugin's viewer page draw this one component.
 *
 * @param props - The unit and whether the label is suppressed.
 * @returns The label, or nothing while suppressed or with no named part hovered.
 * @public
 */
export function HoveredModelComponentBadge({
  unitId,
  isSuppressed,
  placement,
}: HoveredModelComponentBadgeProps): React.JSX.Element | undefined {
  const hovered = useHoveredModelComponentName(unitId);
  return isSuppressed || hovered === undefined ? undefined : (
    <ModelComponentNameBadge componentName={hovered.name} detail={hovered.detail} placement={placement} />
  );
}
