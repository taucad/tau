import { useCallback, useLayoutEffect, useRef } from 'react';
import type { Group } from 'three';
import { isModelComponentVisible } from '#graphics/metadata/gltf-component-visibility.js';
import { createBrepTableMeasure } from '#graphics/three/materials/brep-table-measure.js';
import type { BrepTableMeasure } from '#graphics/three/materials/brep-table-measure.js';
import type { BrepTableMoved } from '#graphics/three/materials/brep-table-preview.js';
import type { ShownBrepTable } from '#graphics/three/react/use-brep-table-interaction.js';
import { sceneTag } from '#graphics/three/utils/scene-tags.js';
import { useGraphics, useGraphicsSelector, useModelInteractionSelector } from '#hooks/use-graphics.jsx';
import { selectRestedPoseRevision } from '#machines/graphics.machine.js';
import { getModelInteractionUnitState } from '#machines/model-interaction.machine.js';

/**
 * Puts a table before the measure tool (blueprint work package W42 slice 4): an object that draws nothing for each
 * instance in view, which the tool finds in the scene as it finds a mesh, and which answers from the committed table's
 * records. While a step of a parameter drag is on screen there is nothing to measure, and Graphics is told, so what was
 * measured before is out of date. A pose of the joints is measured once it rests, and nothing is while they move.
 *
 * @param options - The table on screen, its group, its unit and whether its faces are drawn.
 * @returns The follower of a parameter preview's steps.
 */
export function useBrepTableMeasure({
  shown,
  groupRef,
  unitId,
  enableSurfaces,
}: Readonly<{
  shown: ShownBrepTable | undefined;
  // oxlint-disable-next-line typescript/no-restricted-types -- React refs use null
  groupRef: Readonly<{ current: Group | null }>;
  unitId: string;
  enableSurfaces: boolean;
}>): (moved: BrepTableMoved) => void {
  const graphicsActor = useGraphics();
  const presenter = shown?.presenter;
  const pack = shown?.pack;
  const components = shown?.components;
  const hiddenComponentIds = useModelInteractionSelector(
    (state) => getModelInteractionUnitState(state.context, unitId).hiddenComponentIds,
  );
  const isolatedComponentIds = useModelInteractionSelector(
    (state) => getModelInteractionUnitState(state.context, unitId).isolatedComponentIds,
  );
  // The program of a table on screen can come later, with the same components in new objects: the same objects measure it.
  const { componentIds } = components ?? {};
  const instances = componentIds === undefined ? undefined : [...componentIds].join(' ');
  const componentIdsRef = useRef(componentIds);
  componentIdsRef.current = componentIds;
  const poseRef = useRef(shown?.pose);
  poseRef.current = shown?.pose;
  /** `undefined` while the joints move: their parts are measured where they come to rest. */
  const restedPose = useGraphicsSelector(selectRestedPoseRevision);
  const measureRef = useRef<BrepTableMeasure | undefined>(undefined);
  /** Shows the tool what is on screen now; nothing while a preview is. */
  const presentRef = useRef<() => void>(() => undefined);
  const isPreviewingRef = useRef(false);
  const setPreviewing = useCallback(
    (isPreviewing: boolean): void => {
      if (isPreviewingRef.current === isPreviewing) {
        return;
      }
      isPreviewingRef.current = isPreviewing;
      presentRef.current();
      graphicsActor.send({ type: 'brepTablePreviewChanged', isPreviewing });
    },
    [graphicsActor],
  );

  useLayoutEffect(() => {
    if (presenter !== undefined) {
      // oxlint-disable-next-line react/immutability -- The host owns the presenter: its boxes are no shape to measure.
      presenter.mesh.userData[sceneTag.brepTablePresentation] = true;
    }
  }, [presenter]);
  useLayoutEffect(() => {
    if (pack === undefined || instances === undefined || restedPose === undefined) {
      return undefined;
    }
    const measure = createBrepTableMeasure(
      poseRef.current?.table() ?? pack.table,
      componentIdsRef.current ?? new Map(),
    );
    measureRef.current = measure;
    groupRef.current?.add(...measure.carriers.values());
    return () => {
      measureRef.current = undefined;
      for (const carrier of measure.carriers.values()) {
        carrier.removeFromParent();
      }
      measure.dispose();
    };
  }, [groupRef, instances, pack, restedPose]);
  useLayoutEffect(
    () => () => {
      // Another table replaces what was previewed on this one; a step for it is drawn after this.
      setPreviewing(false);
    },
    [instances, pack, setPreviewing],
  );
  useLayoutEffect(() => {
    const [hidden, isolated] = [new Set(hiddenComponentIds), new Set(isolatedComponentIds)];
    presentRef.current = () => {
      measureRef.current?.present((instance) => {
        const componentId = components?.componentIds.get(instance);
        return (
          !isPreviewingRef.current &&
          components !== undefined &&
          componentId !== undefined &&
          isModelComponentVisible({
            manifest: components.manifest,
            componentId,
            hiddenComponentIds: hidden,
            isolatedComponentIds: isolated,
          })
        );
      }, enableSurfaces);
    };
    presentRef.current();
  }, [components, enableSurfaces, hiddenComponentIds, isolatedComponentIds, pack, restedPose]);

  return useCallback(
    ({ isCommitted }: BrepTableMoved) => {
      setPreviewing(!isCommitted);
    },
    [setPreviewing],
  );
}
