import { useCallback, useLayoutEffect, useMemo, useRef } from 'react';
import type { Group, Intersection, Mesh, Object3D, Raycaster } from 'three';
import { useThree } from '@react-three/fiber';
import type { ThreeEvent } from '@react-three/fiber';
import type { FieldPart } from '@taucad/field-core';
import type { FieldPresenter } from '#graphics/three/materials/field-presenter.node.js';
import { emptyModelEmphasisSet, setModelEmphasisSet } from '#graphics/three/materials/model-emphasis-registry.js';
import { useModelGpuPick } from '#graphics/three/react/use-model-gpu-pick.js';
import { useSectionClip } from '#graphics/three/react/section-clipping-group.jsx';
import {
  createPendingModelPick,
  isPendingModelPick,
  resolveModelPointerClickAction,
  resolveModelPointerClickDispatches,
  resolveModelPointerMissedAction,
  resolveViewerHoverUpdate,
  selectCameraDragging,
  selectPointerContext,
} from '#graphics/three/react/gltf-mesh.jsx';
import { useGraphics, useGraphicsSelector, useModelInteractionSelector } from '#hooks/use-graphics.jsx';
import { getModelInteractionUnitState } from '#machines/model-interaction.machine.js';

/** The pointer handlers the field's group takes. */
export type FieldInteractionHandlers = Readonly<{
  onPointerMove: (event: ThreeEvent<PointerEvent>) => void;
  onPointerOut: () => void;
  onClick: (event: ThreeEvent<MouseEvent>) => void;
  onPointerMissed: () => void;
}>;

/**
 * The field's one part in the viewer's model interaction (blueprint section 4.4, Picking): the GPU pick of the
 * presenter's pick variant answers the group's rays with the part and the marched position; hover, click and a miss
 * drive the unit's hover and selection as a glTF part's do; the unit's emphasis and visibility reach the box.
 *
 * @param options - The presenter on screen, the field's group, its unit and its one part.
 * @returns The group's pointer handlers.
 */
export function useFieldInteraction({
  presenter,
  groupRef,
  unitId,
  part,
}: Readonly<{
  presenter: FieldPresenter | undefined;
  // oxlint-disable-next-line typescript/no-restricted-types -- React refs use null
  groupRef: Readonly<{ current: Group | null }>;
  unitId: string;
  part: FieldPart;
}>): FieldInteractionHandlers {
  const { id: partId } = part;
  const graphicsActor = useGraphics();
  const sectionClip = useSectionClip();
  const rootScene = useThree((state) => state.scene);
  const invalidate = useThree((state) => state.invalidate);
  const getMeshes = useCallback((): readonly Mesh[] => (presenter === undefined ? [] : [presenter.mesh]), [presenter]);
  const modelPick = useModelGpuPick({ getMeshes, sectionClip });

  // The group answers R3F's rays from the GPU pick; its children are never walked.
  useLayoutEffect(() => {
    const group = groupRef.current;
    if (!group) {
      return undefined;
    }
    const previousRaycast = group.raycast;
    let lastPicked: Object3D | undefined;
    // oxlint-disable-next-line react/immutability -- The field owns its group and restores the hook on teardown.
    group.raycast = (raycaster: Raycaster, intersections: Intersection[]): false => {
      const context = selectPointerContext(graphicsActor);
      if (
        selectCameraDragging(context.cameraRef) ||
        context.viewerHoverSuppressionReasons.includes('sectionViewTransform')
      ) {
        return false;
      }
      const result = modelPick.pick(raycaster);
      if (result.status === 'pending') {
        intersections.push(createPendingModelPick(lastPicked ?? group, raycaster));
      } else if (result.status === 'hit') {
        lastPicked = result.intersection.object;
        intersections.push(result.intersection);
      } else {
        lastPicked = undefined;
      }
      return false;
    };
    return () => {
      group.raycast = previousRaycast;
    };
  }, [graphicsActor, groupRef, modelPick, presenter]);

  const unitState = useModelInteractionSelector((state) => getModelInteractionUnitState(state.context, unitId));
  const isHoverSuppressed = useGraphicsSelector((state) => state.context.viewerHoverSuppressionReasons.length > 0);
  const isSelected = unitState.selectedComponentIds.includes(partId) || unitState.focusedComponentId === partId;
  const isHovered = !isHoverSuppressed && unitState.hoveredComponentId === partId;
  const isHidden =
    unitState.hiddenComponentIds.includes(partId) ||
    (unitState.isolatedComponentIds.length > 0 && !unitState.isolatedComponentIds.includes(partId));

  // Emphasis and visibility of the one part; the emphasis overlay draws the box through its own variants.
  useLayoutEffect(() => {
    if (presenter === undefined) {
      return undefined;
    }
    presenter.mesh.visible = !isHidden;
    const shown = isHidden ? [] : [presenter.mesh];
    setModelEmphasisSet(rootScene, {
      hover: isHovered && !isSelected ? shown : [],
      selected: isSelected ? shown : [],
    });
    invalidate();
    return () => {
      setModelEmphasisSet(rootScene, emptyModelEmphasisSet);
    };
  }, [invalidate, isHidden, isHovered, isSelected, presenter, rootScene]);

  const lastHovered = useRef<string | undefined>(undefined);
  const sendHover = useCallback(
    (componentId: string | undefined) => {
      const update = resolveViewerHoverUpdate({
        isViewerHoverSuppressed: isHoverSuppressed,
        previousComponentId: lastHovered.current,
        nextComponentId: componentId,
      });
      lastHovered.current = update.nextCachedComponentId;
      if (update.shouldSend) {
        graphicsActor.send({
          type: 'setHoveredModelComponent',
          unitId,
          componentId: update.componentId,
          source: 'viewer',
        });
      }
    },
    [graphicsActor, isHoverSuppressed, unitId],
  );

  return useMemo(
    () => ({
      onPointerMove(event) {
        if (isPendingModelPick(event)) {
          return;
        }
        if (selectPointerContext(graphicsActor).suppressNextModelPointerClick) {
          graphicsActor.send({ type: 'clearModelPointerClickGuard' });
        }
        event.stopPropagation();
        sendHover(partId);
      },
      onPointerOut() {
        sendHover(undefined);
      },
      onClick(event) {
        if (isPendingModelPick(event)) {
          event.stopPropagation();
          return;
        }
        const context = selectPointerContext(graphicsActor);
        const clickAction = resolveModelPointerClickAction({
          intersections: event.intersections,
          modelComponentId: partId,
          suppressNextModelPointerClick: context.suppressNextModelPointerClick,
          isModelPointerClickSuppressed: context.modelPointerClickSuppressionReasons.length > 0,
        });
        if (clickAction.type === 'allowSceneUi') {
          return;
        }
        event.stopPropagation();
        for (const dispatch of resolveModelPointerClickDispatches({ clickAction, unitId })) {
          graphicsActor.send(dispatch);
        }
      },
      onPointerMissed() {
        sendHover(undefined);
        const context = selectPointerContext(graphicsActor);
        const missedAction = resolveModelPointerMissedAction({
          suppressNextModelPointerClick: context.suppressNextModelPointerClick,
          isModelPointerClickSuppressed: context.modelPointerClickSuppressionReasons.length > 0,
        });
        if (missedAction.type === 'consumeModelPointerGuard') {
          graphicsActor.send({ type: 'clearModelPointerClickGuard' });
          return;
        }
        graphicsActor.send({ type: 'clearModelComponentFocus', unitId, source: 'viewer' });
        graphicsActor.send({ type: 'clearModelComponentSelection', unitId, source: 'viewer' });
      },
    }),
    [graphicsActor, partId, sendHover, unitId],
  );
}
