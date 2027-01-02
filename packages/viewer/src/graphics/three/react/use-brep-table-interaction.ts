import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Box3, Vector2 } from 'three';
import type { Camera, Group, Intersection, Mesh, Object3D, Raycaster } from 'three';
import { useFrame, useThree } from '@react-three/fiber';
import type { ThreeEvent } from '@react-three/fiber';
import type { ArtifactOutput } from '@taucad/brep-table-core';
import type { BrepTableComponents } from '#graphics/metadata/brep-table-component-manifest.js';
import { isModelComponentVisible } from '#graphics/metadata/gltf-component-visibility.js';
import { useViewerEnvironment } from '#environment/viewer-environment.jsx';
import { createBrepTableComponentMeshes } from '#graphics/three/materials/brep-table-component-meshes.js';
import type { BrepTableComponentMeshes } from '#graphics/three/materials/brep-table-component-meshes.js';
import { createBrepTableEdges } from '#graphics/three/materials/brep-table-edges.js';
import type { BrepTableEdges } from '#graphics/three/materials/brep-table-edges.js';
import type { BrepTablePack } from '#graphics/three/materials/brep-table-pack.js';
import type { BrepTablePresenter } from '#graphics/three/materials/brep-table-presenter.node.js';
import type { BrepTablePose } from '#graphics/three/materials/brep-table-pose.js';
import type { BrepTableMoved } from '#graphics/three/materials/brep-table-preview.js';
import { createBrepInstanceHolds } from '#graphics/three/materials/brep-table-holds.js';
import { brepInstanceTint } from '#graphics/three/materials/brep-table-instance-runs.js';
import { brepHostDrawWords } from '#graphics/three/materials/brep-table-wgsl.js';
import type { ModelComponentEmphasis } from '#graphics/three/materials/model-component-appearance.js';
import { emptyModelEmphasisSet, setModelEmphasisSet } from '#graphics/three/materials/model-emphasis-registry.js';
import type { ModelEmphasisSet } from '#graphics/three/materials/model-emphasis-registry.js';
import { subscribeToMatcapLoad } from '#graphics/three/materials/matcap-material.js';
import { gltfEdgeColorDarkMode, gltfEdgeColorLightMode } from '#graphics/three/overlay-colors.constants.js';
import { darkModeIntensityScale } from '#graphics/three/utils/lights.utils.js';
import { boxCrossesSectionRegion } from '#graphics/three/utils/section-regions.js';
import { getModelOwnMaterials } from '#graphics/three/materials/model-own-materials.js';
import { setSectionTableCaps } from '#graphics/three/utils/section-table-caps.js';
import type { SectionTablePart } from '#graphics/three/utils/section-table-caps.js';
import { setRaycasterFromCamera } from '#graphics/three/utils/raycaster-from-camera.js';
import { useModelGpuPick } from '#graphics/three/react/use-model-gpu-pick.js';
import { useSectionClip } from '#graphics/three/react/section-clipping-group.jsx';
import {
  createPendingModelPick,
  hasModelHitBlockingSceneUiHit,
  isPendingModelPick,
  resolveComponentVisualStateWithManifest,
  resolveModelComponentEmphasisWithManifest,
  resolveModelContextMenuAction,
  resolveModelPointerClickAction,
  resolveModelPointerClickDispatches,
  resolveModelPointerMissedAction,
  resolveViewerHoverUpdate,
  selectCameraDragging,
  selectPointerContext,
} from '#graphics/three/react/gltf-mesh.jsx';
import type { ModelComponentSecondaryPointerTarget } from '#graphics/three/react/gltf-mesh.jsx';
import { useSectionPieces } from '#graphics/three/use-section-view.js';
import {
  useGraphics,
  useGraphicsSelector,
  useKinematicsSelector,
  useModelInteractionSelector,
} from '#hooks/use-graphics.jsx';
import { selectRestedPoseRevision } from '#machines/graphics.machine.js';
import { getKinematicsUnitState } from '#machines/kinematics.machine.js';
import { getModelInteractionUnitState } from '#machines/model-interaction.machine.js';

/** The pointer handlers the table's group takes. */
export type BrepTableInteractionHandlers = Readonly<{
  onPointerMove: (event: ThreeEvent<PointerEvent>) => void;
  onPointerDown: (event: ThreeEvent<PointerEvent>) => void;
  onPointerOut: () => void;
  onClick: (event: ThreeEvent<MouseEvent>) => void;
  onPointerMissed: () => void;
}>;

/** The table on screen, and the components it is made of. */
export type ShownBrepTable = Readonly<{
  presenter: BrepTablePresenter;
  pack: BrepTablePack;
  components: BrepTableComponents;
  /** Where the joints put its parts, when it has any. */
  pose: BrepTablePose | undefined;
  /** The words the artifact's program writes, when it has one: the edge lines will follow its steps. */
  programOutputs: readonly ArtifactOutput[] | undefined;
}>;

/**
 * What the pointer is over in a table, by the ids of `TAU_cad_topology`: the component the viewer's verbs act on, and the
 * face and edge of it, as the glTF's `faceGroups` and `edgeGroups` number them.
 *
 * @public
 */
export type BrepTablePick = Readonly<{
  componentId: string;
  faceId: number;
  /** The edge within 3 pixels of the pointer, and its component: looked for when asked. */
  edge: () => Readonly<{ componentId: string; edgeId: number }> | undefined;
}>;

type BrepTableIntersection = Intersection & Readonly<{ brepTable: BrepTablePick }>;

/**
 * What an intersection with a table names.
 *
 * @param intersection - An R3F event or intersection.
 * @returns The component, face and edge, or `undefined` when it is not a hit on a table.
 * @public
 */
export const getBrepTablePick = (intersection: Intersection): BrepTablePick | undefined =>
  (intersection as Partial<BrepTableIntersection>).brepTable;

/** A face's or an edge's id: its index, or the one the table carries for a build whose ids are not their indices. */
const topologyId = (
  { table }: BrepTablePack,
  { part, index }: Readonly<{ part: number; index: number }>,
  kind: 'face' | 'edge',
): number => (table.header.ids.complete ? index : table.words(part, `${kind}Ids`)[index]!);

/** Where the pointer is, for the edge pick. */
type EdgePickView = Readonly<{ camera: Camera; pointer: Vector2; width: number; height: number }>;

/**
 * Names what a pick of the presenter's meshes hit.
 *
 * @param shown - The table on screen.
 * @param intersection - The pick: `instanceId` is the draw.
 * @param view - The view the pick was made in, and the edge lines in it.
 * @returns The component and face, and how to find the edge; `undefined` for a draw the table does not have.
 */
export const brepTablePickOf = (
  { pack, components }: Pick<ShownBrepTable, 'pack' | 'components'>,
  { instanceId, point }: Pick<Intersection, 'instanceId' | 'point'>,
  { edges, ...view }: EdgePickView & Readonly<{ edges: Pick<BrepTableEdges, 'pick'> | undefined }>,
): BrepTablePick | undefined => {
  if (instanceId === undefined || instanceId >= pack.counts.draws) {
    return undefined;
  }
  const at = pack.host[2]! + instanceId * brepHostDrawWords;
  const [instance, part, face] = [pack.host[at]!, pack.host[at + 1]!, pack.host[at + 2]!];
  const componentId = components.componentIds.get(instance);
  if (componentId === undefined) {
    return undefined;
  }
  return {
    componentId,
    faceId: topologyId(pack, { part, index: face }, 'face'),
    edge: () => {
      const hit = edges?.pick({ ...view, surface: { point, instance, face } });
      const owner = hit === undefined ? undefined : components.componentIds.get(hit.instance);
      return hit === undefined || owner === undefined
        ? undefined
        : { componentId: owner, edgeId: topologyId(pack, { part: hit.part, index: hit.edge }, 'edge') };
    },
  };
};

/** The emphasis passes a component can need, each drawn once with nothing in it after a table's first frame. */
const warmUpSets = (empty: readonly Mesh[]): readonly ModelEmphasisSet[] => [
  { hover: empty, selected: [] },
  { hover: [], selected: empty },
  { hover: empty, selected: empty },
  emptyModelEmphasisSet,
];

/** Publishes the warm-up beside the model's own set. */
const warmUpOwner = 'brep-table-warm-up';

/** Runs after the emphasis overlay and the pick's own pass (priority 1.5) drew the set published the frame before. */
const warmUpPriority = 1.6;

const noComponents: ReadonlySet<string> = new Set();
const noNames: readonly string[] = [];
const noParts: readonly SectionTablePart[] = [];

/**
 * A table's components in the viewer's model interaction (blueprint work package W42), as a glTF scene's are: the GPU pick
 * answers the group's rays with the component, the face and the edge under the pointer; hover, click, context menu and a
 * miss drive the unit's state; the unit's emphasis, hidden and isolated components reach the faces and the edge lines,
 * and its opacities and focus the faces.
 *
 * Emphasis is meshes and materials that exist already, so a hover or a selection compiles no shader: what the passes need
 * is compiled in the frames after the first table is drawn.
 *
 * @param options - The table on screen, its group, its unit and the host's display options.
 * @returns The group's pointer handlers, and the follower of a parameter preview's steps.
 */
export function useBrepTableInteraction({
  shown,
  isReplaced,
  groupRef,
  unitId,
  enableMatcap,
  enableSurfaces,
  enableLines,
  onModelComponentSecondaryPointerCandidate,
  onUncappedParts,
  onPrimaryPointerDown,
}: Readonly<{
  shown: ShownBrepTable | undefined;
  /** The artifact after the table on screen is loading. */
  isReplaced: boolean;
  // oxlint-disable-next-line typescript/no-restricted-types -- React refs use null
  groupRef: Readonly<{ current: Group | null }>;
  unitId: string;
  enableMatcap: boolean;
  enableSurfaces: boolean;
  enableLines: boolean;
  onModelComponentSecondaryPointerCandidate?: (target: ModelComponentSecondaryPointerTarget | undefined) => void;
  /** Called with the names of the parts in view that a section cuts but cannot cap: none while the section is off. */
  onUncappedParts?: (names: readonly string[]) => void;
  /** Called on a press of the primary button on the table, for the joints. */
  onPrimaryPointerDown: (event: ThreeEvent<PointerEvent>) => void;
}>): Readonly<{ handlers: BrepTableInteractionHandlers; follow: (moved: BrepTableMoved) => void }> {
  const graphicsActor = useGraphics();
  const sectionClip = useSectionClip();
  const { colorScheme } = useViewerEnvironment();
  const rootScene = useThree((state) => state.scene);
  const invalidate = useThree((state) => state.invalidate);
  const getState = useThree((state) => state.get);
  const presenter = shown?.presenter;
  const pack = shown?.pack;
  const components = shown?.components;
  const hasProgram = shown?.programOutputs !== undefined;
  const edgeColor = colorScheme === 'dark' ? gltfEdgeColorDarkMode : gltfEdgeColorLightMode;
  const edgeColorRef = useRef(edgeColor);
  edgeColorRef.current = edgeColor;

  const edgesRef = useRef<BrepTableEdges | undefined>(undefined);
  const componentMeshesRef = useRef<BrepTableComponentMeshes | undefined>(undefined);
  /** The warm-up set on screen, or `undefined` once every pass was drawn. */
  const warmUpRef = useRef<Readonly<{ sets: readonly ModelEmphasisSet[]; step: number }> | undefined>(undefined);

  // One set of lines for the life of the presenter: its materials, and so its pipelines, outlive every table.
  useLayoutEffect(() => {
    if (presenter === undefined) {
      return undefined;
    }
    return () => {
      edgesRef.current?.group.removeFromParent();
      edgesRef.current?.dispose();
      edgesRef.current = undefined;
      componentMeshesRef.current = undefined;
      warmUpRef.current = undefined;
      setModelEmphasisSet(rootScene, emptyModelEmphasisSet, warmUpOwner);
      setModelEmphasisSet(rootScene, emptyModelEmphasisSet);
    };
  }, [presenter, rootScene]);
  useLayoutEffect(() => {
    if (presenter === undefined || pack === undefined) {
      return;
    }
    componentMeshesRef.current = createBrepTableComponentMeshes(presenter);
    if (edgesRef.current !== undefined) {
      edgesRef.current.show(pack);
      return;
    }
    edgesRef.current = createBrepTableEdges(pack, edgeColorRef.current, { onChange: invalidate, sectionClip });
    groupRef.current?.add(edgesRef.current.group);
    warmUpRef.current = { sets: warmUpSets(componentMeshesRef.current.empty), step: -1 };
  }, [groupRef, invalidate, pack, presenter, sectionClip]);
  // Ahead of the first step: the program can come after its table, with the same pack. The search of a table that is on
  // its way out would only take time from its successor's load.
  useLayoutEffect(() => {
    if (isReplaced) {
      edgesRef.current?.abandon();
    } else if (hasProgram) {
      edgesRef.current?.prepare();
    }
  }, [hasProgram, isReplaced, pack, presenter]);

  useLayoutEffect(() => {
    edgesRef.current?.setColor(edgeColor);
    invalidate();
  }, [edgeColor, invalidate, presenter]);

  const getMeshes = useCallback(
    (): readonly Mesh[] => (presenter === undefined ? [] : [presenter.mesh, ...presenter.freeformMeshes]),
    [presenter],
  );
  const modelPick = useModelGpuPick({ getMeshes, sectionClip });

  useFrame(({ camera, raycaster }) => {
    const warmUp = warmUpRef.current;
    if (warmUp === undefined) {
      return;
    }
    if (warmUp.step < 0) {
      // The pick's own pass: its answer is for no event.
      const { ray } = raycaster;
      const kept = [ray.origin.clone(), ray.direction.clone()] as const;
      setRaycasterFromCamera(raycaster, new Vector2(), camera);
      modelPick.pick(raycaster);
      ray.set(...kept);
    }
    const step = warmUp.step + 1;
    const set = warmUp.sets[step];
    warmUpRef.current = set === undefined ? undefined : { ...warmUp, step };
    if (set !== undefined) {
      setModelEmphasisSet(rootScene, set, warmUpOwner);
      invalidate();
    }
  }, warmUpPriority);

  // The group answers R3F's rays from the GPU pick; its children are never walked.
  useLayoutEffect(() => {
    const group = groupRef.current;
    if (!group || shown === undefined) {
      return undefined;
    }
    const previousRaycast = group.raycast;
    let lastPicked: Object3D | undefined;
    // oxlint-disable-next-line react/immutability -- The table owns its group and restores the hook on teardown.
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
        return false;
      }
      lastPicked = undefined;
      if (result.status !== 'hit') {
        return false;
      }
      const { camera, size } = getState();
      const { x, y } = result.intersection.point.clone().project(camera);
      const brepTable = brepTablePickOf(shown, result.intersection, {
        edges: edgesRef.current,
        camera,
        pointer: new Vector2(x, y),
        width: size.width,
        height: size.height,
      });
      if (brepTable !== undefined) {
        lastPicked = result.intersection.object;
        intersections.push({ ...result.intersection, brepTable } as BrepTableIntersection);
      }
      return false;
    };
    return () => {
      group.raycast = previousRaycast;
    };
  }, [getState, graphicsActor, groupRef, modelPick, shown]);

  const unitState = useModelInteractionSelector((state) => getModelInteractionUnitState(state.context, unitId));
  const isHoverSuppressed = useGraphicsSelector((state) => state.context.viewerHoverSuppressionReasons.length > 0);
  const { hiddenComponentIds, isolatedComponentIds, focusedComponentId, selectedComponentIds, opacityByComponentId } =
    unitState;
  const hoveredComponentId = isHoverSuppressed ? undefined : unitState.hoveredComponentId;
  /** What the Motion pane points at. */
  const jointComponentIds = useKinematicsSelector(
    (state) => getKinematicsUnitState(state.context, unitId).hoveredComponentIds,
  );

  /** The parts in view that are not closed. */
  const [openParts, setOpenParts] = useState<readonly SectionTablePart[]>(noParts);
  /** The instances out of view; a new table starts with none hidden. */
  useLayoutEffect(() => {
    if (presenter === undefined || components === undefined || pack === undefined) {
      setOpenParts(noParts);
      return undefined;
    }
    const [hidden, isolated] = [new Set(hiddenComponentIds), new Set(isolatedComponentIds)];
    const [shownInstances, hiddenInstances] = [new Map<number, string>(), new Set<number>()];
    for (const [instance, componentId] of components.componentIds) {
      if (
        isModelComponentVisible({
          manifest: components.manifest,
          componentId,
          hiddenComponentIds: hidden,
          isolatedComponentIds: isolated,
        })
      ) {
        shownInstances.set(instance, componentId);
      } else {
        hiddenInstances.add(instance);
      }
    }
    presenter.setHiddenInstances(hiddenInstances);
    // What a section cuts: the caps pass counts and outlines each part on its own meshes.
    const parts = [...shownInstances].flatMap(([instance, componentId]): SectionTablePart[] => {
      const meshes = componentMeshesRef.current?.withEachSet(instance) ?? [];
      const { part } = pack.table.header.instances[instance]!;
      return meshes.length === 0
        ? []
        : [
            {
              componentId,
              name: components.manifest.nodesById[componentId]!.name,
              meshes,
              tintHex: brepInstanceTint(pack, instance),
              isClosed: pack.table.header.parts[part]!.closed,
              holds: createBrepInstanceHolds(pack, instance, {
                object: presenter.mesh,
                revision: () => getModelOwnMaterials(presenter.mesh)?.revision() ?? 0,
              }),
            },
          ];
    });
    setSectionTableCaps(presenter.mesh, { unitId, parts });
    const open = parts.filter(({ isClosed }) => !isClosed);
    // The same meshes are the same state, or every hidden part and new theme would render the table once more.
    setOpenParts((known) =>
      known.length === open.length && known.every(({ meshes }, index) => meshes === open[index]!.meshes) ? known : open,
    );
    invalidate();
    return () => {
      setSectionTableCaps(presenter.mesh, undefined);
    };
  }, [components, hiddenComponentIds, invalidate, isolatedComponentIds, pack, presenter, unitId]);

  // A part whose surface is not closed has no inside to cap: the host names those the section goes through.
  const sectionPieces = useSectionPieces();
  /** The parts are somewhere else once the joints rest. */
  const restedPose = useGraphicsSelector(selectRestedPoseRevision);
  const uncappedRef = useRef(onUncappedParts);
  uncappedRef.current = onUncappedParts;
  /** The names the host has. */
  const namedRef = useRef<readonly string[]>(noNames);
  useEffect(() => {
    if (sectionPieces.length > 0) {
      presenter?.mesh.updateWorldMatrix(true, false);
    }
    const names = openParts
      .filter(({ meshes }) => {
        const box = new Box3();
        for (const { geometry, matrixWorld } of meshes) {
          box.union(new Box3().copy(geometry.boundingBox!).applyMatrix4(matrixWorld));
        }
        return sectionPieces.some(({ halfSpaces }) => boxCrossesSectionRegion(box, halfSpaces));
      })
      .map(({ name }) => name);
    const named = namedRef.current;
    if (named.length !== names.length || named.some((name, index) => name !== names[index])) {
      namedRef.current = names;
      uncappedRef.current?.(names);
    }
  }, [openParts, presenter, restedPose, sectionPieces]);
  useEffect(
    () => () => {
      namedRef.current = noNames;
      uncappedRef.current?.(noNames);
    },
    [],
  );

  /** The faded instances; a new table starts with none. */
  useLayoutEffect(() => {
    if (presenter === undefined || components === undefined || pack === undefined) {
      return;
    }
    const isolated = new Set(isolatedComponentIds);
    const focused = focusedComponentId === undefined ? noComponents : new Set([focusedComponentId]);
    presenter.setOpacities(
      new Map(
        [...components.componentIds].map(([instance, componentId]) => [
          instance,
          resolveComponentVisualStateWithManifest({
            componentId,
            manifest: components.manifest,
            hiddenComponentIds: noComponents,
            isolatedComponentIds: isolated,
            focusedComponentIds: focused,
            opacityByComponentId,
          }).opacity,
        ]),
      ),
    );
    invalidate();
  }, [components, focusedComponentId, invalidate, isolatedComponentIds, opacityByComponentId, pack, presenter]);

  const matcapTint = colorScheme === 'dark' ? darkModeIntensityScale : 1;
  useLayoutEffect(() => {
    if (presenter === undefined) {
      return undefined;
    }
    presenter.setMatcap(enableMatcap ? matcapTint : undefined);
    invalidate();
    return enableMatcap ? subscribeToMatcapLoad(invalidate) : undefined;
  }, [enableMatcap, invalidate, matcapTint, presenter]);

  useLayoutEffect(() => {
    const [edges, componentMeshes] = [edgesRef.current, componentMeshesRef.current];
    if (
      presenter === undefined ||
      components === undefined ||
      pack === undefined ||
      edges === undefined ||
      componentMeshes === undefined
    ) {
      return;
    }
    const sets = {
      focused: focusedComponentId === undefined ? noComponents : new Set([focusedComponentId]),
      selected: new Set(selectedComponentIds),
      hovered: new Set([...(hoveredComponentId === undefined ? [] : [hoveredComponentId]), ...jointComponentIds]),
    };
    const [hidden, isolated] = [new Set(hiddenComponentIds), new Set(isolatedComponentIds)];
    const hover: Mesh[] = [];
    const selected: Mesh[] = [];
    const states = new Map<number, Readonly<{ visible: boolean; emphasis: ModelComponentEmphasis }>>();
    for (const [instance, componentId] of components.componentIds) {
      const visible = isModelComponentVisible({
        manifest: components.manifest,
        componentId,
        hiddenComponentIds: hidden,
        isolatedComponentIds: isolated,
      });
      const emphasis = resolveModelComponentEmphasisWithManifest(sets, components.manifest, componentId);
      states.set(instance, { visible, emphasis });
      if (visible && enableSurfaces && emphasis !== 'none') {
        (emphasis === 'hover' ? hover : selected).push(...componentMeshes.of(instance));
      }
    }
    // oxlint-disable-next-line react/immutability -- The host owns the presenter and drives its visibility.
    presenter.mesh.visible = enableSurfaces;
    edges.group.visible = enableLines;
    edges.present((instance) => states.get(instance)!);
    setModelEmphasisSet(rootScene, { hover, selected });
    invalidate();
  }, [
    components,
    enableLines,
    enableSurfaces,
    focusedComponentId,
    hiddenComponentIds,
    hoveredComponentId,
    invalidate,
    jointComponentIds,
    isolatedComponentIds,
    pack,
    presenter,
    rootScene,
    selectedComponentIds,
  ]);

  const lastHovered = useRef<string | undefined>(undefined);
  // The state can drop the hover by itself (another build, another view): the next move over the part sends it again.
  useEffect(() => {
    lastHovered.current = hoveredComponentId;
  }, [hoveredComponentId]);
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
  // A table that goes away leaves no part hovered.
  const sendHoverRef = useRef(sendHover);
  sendHoverRef.current = sendHover;
  useEffect(
    () => () => {
      sendHoverRef.current(undefined);
    },
    [],
  );

  const follow = useCallback((moved: BrepTableMoved): void => {
    edgesRef.current?.follow(moved);
    componentMeshesRef.current?.follow();
  }, []);

  const handlers = useMemo(
    (): BrepTableInteractionHandlers => ({
      onPointerMove(event) {
        if (isPendingModelPick(event)) {
          return;
        }
        if (selectPointerContext(graphicsActor).suppressNextModelPointerClick) {
          graphicsActor.send({ type: 'clearModelPointerClickGuard' });
        }
        event.stopPropagation();
        sendHover(getBrepTablePick(event)?.componentId);
      },
      onPointerDown(event) {
        if (event.nativeEvent.button === 0 && !isPendingModelPick(event)) {
          if (!hasModelHitBlockingSceneUiHit(event.intersections)) {
            onPrimaryPointerDown(event);
          }
          return;
        }
        if (
          isPendingModelPick(event) ||
          onModelComponentSecondaryPointerCandidate === undefined ||
          event.nativeEvent.button !== 2
        ) {
          return;
        }
        const context = selectPointerContext(graphicsActor);
        const action = resolveModelContextMenuAction({
          intersections: event.intersections,
          modelComponentId: getBrepTablePick(event)?.componentId,
          suppressNextModelPointerClick: context.suppressNextModelPointerClick,
          isModelPointerClickSuppressed: context.modelPointerClickSuppressionReasons.length > 0,
        });
        if (action.type === 'allowSceneUi') {
          return;
        }
        event.stopPropagation();
        if (action.type === 'consumeModelPointerGuard') {
          graphicsActor.send({ type: 'clearModelPointerClickGuard' });
        }
        onModelComponentSecondaryPointerCandidate(
          action.type === 'openComponentMenu' ? { unitId, componentId: action.componentId } : undefined,
        );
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
          modelComponentId: getBrepTablePick(event)?.componentId,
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
    [graphicsActor, onModelComponentSecondaryPointerCandidate, onPrimaryPointerDown, sendHover, unitId],
  );
  return { handlers, follow };
}
