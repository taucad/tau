import type { JSX } from 'react';
import { useEffect, useMemo } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import {
  AdditiveBlending,
  DoubleSide,
  Group,
  LessDepth,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  NormalBlending,
  Vector3,
} from 'three';
import type { BufferGeometry, Camera, Object3D } from 'three';
import type { ElectricalNetId, TauElectricalPayload } from '@taucad/electrical';
import type { ElectricalFeatureId } from '#graphics/metadata/electrical-manifest.js';
import { electricalBoardToWorld } from '#graphics/three/electrical-board-frame.js';
import type { ElectricalBoardFrame } from '#graphics/three/electrical-board-frame.js';
import {
  createElectricalEmphasisShapes,
  createElectricalFaceGeometry,
} from '#graphics/three/electrical-emphasis-geometry.js';
import type { ElectricalFaceTriangles } from '#graphics/three/electrical-emphasis-geometry.js';
import { silhouetteColor } from '#graphics/three/materials/model-emphasis-silhouette.js';
import { emptyModelEmphasisSet, setModelEmphasisSet } from '#graphics/three/materials/model-emphasis-registry.js';
import { installSectionClip } from '#graphics/three/materials/section-clip.js';
import { modelEmphasisOverlayPriority } from '#graphics/three/react/model-emphasis-overlay.jsx';
import { useSectionClip } from '#graphics/three/react/section-clipping-group.jsx';
import { SceneOverlay } from '#graphics/three/scene-overlay.jsx';

/*
 * The 3D board's inspect emphasis (electronics viewer charter W7), beside the parts' silhouette overlay
 * (`model-emphasis-overlay.tsx`). A hovered pad, trace, via or pour is outlined as a hovered part is: its copper's shape
 * joins the parts' emphasis set, and the same silhouette draws it, with no wash. The selected feature and a highlighted
 * net's copper are drawn from the document as flat tints just above each outer face of the board, with the rest of the
 * board dimmed while a net is highlighted, as the PCB view dims it.
 *
 * The tints are drawn after the frame, in an overlay pass against its depth, never in the model's pass: a surface there
 * writes the depth and normal that ambient occlusion reads, and a flat tint floating over the board, with no normal of
 * its own, turned the board under it black from below. A part standing on the board still hides what is under it, and
 * a section cut clips them as it clips the board.
 */

/** Where the board's tints draw: after the frame, before the parts' outline, so an outline lies over a tint. */
export const electricalEmphasisPriority = modelEmphasisOverlayPriority - 0.05;

/** The owner of the board's share of the parts' emphasis set. */
export const electricalEmphasisOwner = 'electrical-board';

/**
 * The four tints, in drawing order: the first drawn owns a pixel, and each is drawn a step nearer the camera than the
 * next (see `electricalEmphasisWorldMatrix`).
 */
export const electricalEmphasisLayers = ['hover', 'selected', 'net', 'dim'] as const;
const layers = electricalEmphasisLayers;
/** One of the overlay's tints. @public */
export type ElectricalEmphasisLayer = (typeof electricalEmphasisLayers)[number];
type EmphasisLayer = ElectricalEmphasisLayer;

/**
 * Each tint's colour, strength and blend. The model's emphasis colour, as a selected part's outline is drawn. Hover is
 * the outline a hovered part takes (see {@link electricalHoverSource}) over a faint glow: the emphasis colour added at
 * {@link electricalHoverGlow} of its strength, so the copper under it only ever brightens, keeps its own shading, and
 * reads as one hovered shape where a pour's outline alone is a tangle of clearances.
 */
export const electricalEmphasisPaint: Readonly<
  Record<EmphasisLayer, Readonly<{ color: number; opacity: number; additive?: boolean }>>
> = {
  hover: { color: silhouetteColor, opacity: 0.06, additive: true },
  selected: { color: silhouetteColor, opacity: 0.75 },
  net: { color: silhouetteColor, opacity: 0.6 },
  dim: { color: 0x00_00_00, opacity: 0.45 },
};

/**
 * How far above the board's outermost surface the tints lie, in millimetres: clear of the silkscreen and the solder
 * mask's relief, far below anything a part's body leaves between itself and the board.
 */
export const electricalEmphasisLift = 0.01;

/**
 * How much nearer the camera the tints are drawn than the copper they mark, as a fraction of the camera's distance.
 * The tints are moved along each view ray, so every one stays on the pixels of its copper; only its depth changes,
 * enough to clear the board's own surfaces at any zoom (a fixed lift in millimetres loses to depth precision far
 * away), and far less than the height of any part standing on the board, which still hides what is under it. This is
 * the last drawn tint's (the dim's); each tint drawn before it is nearer by {@link electricalEmphasisNudgeStep}.
 */
export const electricalEmphasisNudge = 0.002;

/**
 * How much nearer the camera each tint is drawn than the tint drawn after it, as a fraction of the camera's distance:
 * all four lie in one plane, so the strict depth test separates them only by this margin, hundreds of depth-buffer
 * steps, and the first drawn owns a pixel. The hover tint, drawn first, ends 0.0026 of the distance from the board.
 */
export const electricalEmphasisNudgeStep = 2e-4;

/**
 * The nudge of the tint drawn at `order`: the last drawn takes {@link electricalEmphasisNudge}, each earlier one a step
 * more.
 *
 * @param order - The tint's place in {@link electricalEmphasisLayers}, its mesh's `renderOrder`.
 * @returns The fraction of the camera's distance the tint is drawn nearer the camera.
 * @public
 */
export const electricalEmphasisLayerNudge = (order: number): number =>
  electricalEmphasisNudge + electricalEmphasisNudgeStep * (layers.length - 1 - order);

const cameraPoint = new Vector3();
const anchorPoint = new Vector3();
const viewDirection = new Vector3();
const nudge = new Matrix4();

/**
 * A tint's world matrix for a camera: the board's frame, pulled toward the camera along its view rays by the tint's
 * nudge. A perspective camera scales the board about its own position, which keeps every point on its ray; an
 * orthographic one moves it along its view direction, whose rays are parallel.
 *
 * @param input - The board's frame, the camera that draws it, the matrix to write and the tint's drawing order (the
 * last tint's when omitted).
 * @returns `target`.
 * @public
 */
export const electricalEmphasisWorldMatrix = ({
  frame,
  camera,
  target,
  order = layers.length - 1,
}: Readonly<{ frame: ElectricalBoardFrame; camera: Camera; target: Matrix4; order?: number }>): Matrix4 => {
  const fraction = electricalEmphasisLayerNudge(order);
  electricalBoardToWorld(frame, target);
  cameraPoint.setFromMatrixPosition(camera.matrixWorld);
  const distance = cameraPoint.distanceTo(anchorPoint.setFromMatrixPosition(target));
  if ('isPerspectiveCamera' in camera && camera.isPerspectiveCamera === true) {
    const scale = 1 - fraction;
    // Scale about the camera: x' = c + s·(x − c).
    nudge
      .makeScale(scale, scale, scale)
      .setPosition(cameraPoint.x * (1 - scale), cameraPoint.y * (1 - scale), cameraPoint.z * (1 - scale));
  } else {
    camera.getWorldDirection(viewDirection);
    nudge.makeTranslation(viewDirection.multiplyScalar(-fraction * distance));
  }
  return target.premultiply(nudge);
};

/**
 * Places the overlay's meshes for a camera, each tint at its own depth: writes every mesh's world matrix from its
 * `renderOrder` and turns off its automatic matrix updates, so the scene's world update keeps it.
 *
 * @param input - The board's frame, the camera that draws it and the meshes of {@link createElectricalEmphasisMeshes}.
 * @public
 */
export const placeElectricalEmphasisMeshes = ({
  frame,
  camera,
  meshes,
}: Readonly<{ frame: ElectricalBoardFrame; camera: Camera; meshes: readonly Object3D[] }>): void => {
  for (const mesh of meshes) {
    mesh.matrixAutoUpdate = false;
    mesh.matrixWorldAutoUpdate = false;
    electricalEmphasisWorldMatrix({ frame, camera, target: mesh.matrixWorld, order: mesh.renderOrder });
  }
};

const disableRaycast = (): void => undefined;

/** How much of the emphasis colour a hovered copper shape adds: subtle on mask green, blue or black alike. */
export const electricalHoverGlow = electricalEmphasisPaint.hover.opacity;

/**
 * One tint's material. Depth-tested against the frame, so parts hide it; depth-writing with a strict test, so where
 * two tints cover one pixel only the first drawn, which lies a step nearer the camera, blends. A tint's own triangles
 * do not overlap (`createElectricalEmphasisShapes`), so each blends once.
 *
 * @param layer - The tint.
 * @returns A new material; its owner disposes it.
 * @public
 */
export function createElectricalEmphasisMaterial(layer: ElectricalEmphasisLayer): MeshBasicMaterial {
  const { color, opacity, additive = false } = electricalEmphasisPaint[layer];
  const material = new MeshBasicMaterial({
    color,
    opacity,
    transparent: true,
    blending: additive ? AdditiveBlending : NormalBlending,
    side: DoubleSide,
    depthTest: true,
    depthWrite: true,
    depthFunc: LessDepth,
    toneMapped: false,
    fog: false,
  });
  material.name = `tau-electrical-emphasis-${layer}`;
  return material;
}

/**
 * What the overlay draws: the unit's highlighted nets and its selected and hovered board features.
 *
 * @public
 */
export type ElectricalEmphasisState = Readonly<{
  highlightedNetIds: readonly ElectricalNetId[];
  selectedFeatureId: ElectricalFeatureId | undefined;
  hoveredFeatureId: ElectricalFeatureId | undefined;
}>;

/**
 * The hovered feature, unless it is the selected one, which its selection already marks.
 *
 * @param state - What is highlighted, selected and hovered.
 * @returns The feature to outline, if any.
 */
const hoveredOnly = (state: ElectricalEmphasisState): ElectricalFeatureId | undefined =>
  state.hoveredFeatureId === state.selectedFeatureId ? undefined : state.hoveredFeatureId;

/**
 * The triangles each tint draws for a state.
 *
 * @param shapes - The board's shape builders.
 * @param state - What is highlighted, selected and hovered.
 * @returns The triangles per tint.
 * @public
 */
export const electricalEmphasisTriangles = (
  shapes: ReturnType<typeof createElectricalEmphasisShapes>,
  state: ElectricalEmphasisState,
): Readonly<Record<EmphasisLayer, ElectricalFaceTriangles>> => ({
  hover: shapes.feature(hoveredOnly(state)),
  selected: shapes.feature(state.selectedFeatureId),
  net: shapes.nets(state.highlightedNetIds),
  dim: state.highlightedNetIds.length > 0 ? shapes.outline() : { top: [], bottom: [] },
});

/**
 * The overlay's meshes for a state, in board millimetres: each tint's triangles lifted just clear of its face, drawn in
 * tint order and never picked.
 *
 * @param input - The board's shapes and frame, the state and a material per tint.
 * @returns The meshes; the caller disposes their geometry.
 * @public
 */
export const createElectricalEmphasisMeshes = ({
  shapes,
  frame,
  state,
  materials,
}: Readonly<{
  shapes: ReturnType<typeof createElectricalEmphasisShapes>;
  frame: Pick<ElectricalBoardFrame, 'top' | 'bottom'>;
  state: ElectricalEmphasisState;
  materials: Readonly<Record<ElectricalEmphasisLayer, MeshBasicMaterial>>;
}>): Mesh[] => {
  const triangles = electricalEmphasisTriangles(shapes, state);
  const heights = { top: frame.top + electricalEmphasisLift, bottom: frame.bottom - electricalEmphasisLift };
  const meshes: Mesh[] = [];
  for (const [order, layer] of layers.entries()) {
    if (electricalEmphasisPaint[layer].opacity === 0) {
      continue;
    }
    const geometry = createElectricalFaceGeometry(triangles[layer], heights);
    if (geometry === undefined) {
      continue;
    }
    const mesh = new Mesh(geometry, materials[layer]);
    mesh.name = `tau-electrical-emphasis-${layer}`;
    mesh.renderOrder = order;
    mesh.raycast = disableRaycast;
    meshes.push(mesh);
  }
  return meshes;
};

/** The hover source's own material: the silhouette draws the source with its own, so this one is never compiled. */
const hoverSourceMaterial = new MeshBasicMaterial({ side: DoubleSide });

/**
 * The hovered feature's copper as a mesh for the parts' silhouette: the outline's source, never drawn itself. It lies
 * where the tints lie, so the outline follows the copper's shape on whichever face the camera sees.
 *
 * @param input - The board's shapes and frame and the state.
 * @returns The source mesh, or `undefined` while nothing is hovered; the caller disposes its geometry.
 * @public
 */
export const electricalHoverSource = ({
  shapes,
  frame,
  state,
}: Readonly<{
  shapes: ReturnType<typeof createElectricalEmphasisShapes>;
  frame: Pick<ElectricalBoardFrame, 'top' | 'bottom'>;
  state: ElectricalEmphasisState;
}>): Mesh | undefined => {
  const triangles = shapes.feature(hoveredOnly(state));
  const geometry: BufferGeometry | undefined = createElectricalFaceGeometry(triangles, {
    top: frame.top + electricalEmphasisLift,
    bottom: frame.bottom - electricalEmphasisLift,
  });
  if (geometry === undefined) {
    return undefined;
  }
  // The top face's vertices come first: `showElectricalHoverFace` draws only the face the camera looks at.
  geometry.userData['topVertices'] = triangles.top.length / 2;
  const mesh = new Mesh(geometry, hoverSourceMaterial);
  mesh.name = 'tau-electrical-emphasis-hover';
  mesh.matrixAutoUpdate = false;
  mesh.matrixWorldAutoUpdate = false;
  mesh.raycast = disableRaycast;
  return mesh;
};

const boardDirection = new Vector3();
const boardToWorld = new Matrix4();

/**
 * Keeps the outline's source to the face of the board the camera looks at. The silhouette also draws an outline where
 * it is hidden, at a lower strength, so a through feature's far face would otherwise show a second, offset outline
 * through the board, a board's thickness away from the copper under the pointer.
 *
 * @param input - The source, the board's frame and the camera.
 * @public
 */
export const showElectricalHoverFace = ({
  source,
  frame,
  camera,
}: Readonly<{ source: Mesh; frame: ElectricalBoardFrame; camera: Camera }>): void => {
  const { geometry } = source;
  const topVertices = Number(geometry.userData['topVertices'] ?? 0);
  const vertices = geometry.getAttribute('position').count;
  camera.getWorldDirection(boardDirection);
  // The view direction in the board's frame: looking down its normal (-z) sees the top face.
  boardDirection.transformDirection(electricalBoardToWorld(frame, boardToWorld).invert());
  if (boardDirection.z <= 0) {
    geometry.setDrawRange(0, topVertices);
  } else {
    geometry.setDrawRange(topVertices, vertices - topVertices);
  }
};

/**
 * Props of {@link ElectricalEmphasisOverlay}.
 *
 * @public
 */
export type ElectricalEmphasisOverlayProps = Readonly<{
  document: TauElectricalPayload;
  frame: ElectricalBoardFrame;
  state: ElectricalEmphasisState;
  /** Whether the board is shown: a hidden board, or one outside an isolation, draws no tints. */
  visible: boolean;
}>;

/**
 * Tints the 3D board's copper for the board's inspect state. It draws nothing while nothing is hovered, selected or
 * highlighted.
 *
 * @param props - The document, the board's frame, the state and whether the board is shown.
 * @returns The overlay's group.
 * @public
 */
export function ElectricalEmphasisOverlay({
  document,
  frame,
  state,
  visible,
}: ElectricalEmphasisOverlayProps): JSX.Element {
  const invalidate = useThree((three) => three.invalidate);
  const rootScene = useThree((three) => three.scene);
  const clip = useSectionClip();
  const shapes = useMemo(() => createElectricalEmphasisShapes(document, frame.board), [document, frame.board]);
  const group = useMemo(() => {
    const root = new Group();
    root.name = 'tau-electrical-emphasis';
    root.matrixAutoUpdate = false;
    root.matrixWorldAutoUpdate = false;
    return root;
  }, []);
  const materials = useMemo(() => {
    const created = Object.fromEntries(
      layers.map((layer) => [layer, createElectricalEmphasisMaterial(layer)]),
    ) as Record<EmphasisLayer, MeshBasicMaterial>;
    for (const material of Object.values(created)) {
      installSectionClip(material, clip);
    }
    return created;
  }, [clip]);
  useEffect(
    () => () => {
      for (const material of Object.values(materials)) {
        material.dispose();
      }
    },
    [materials],
  );

  const { highlightedNetIds, selectedFeatureId, hoveredFeatureId } = state;
  useEffect(() => {
    const meshes = createElectricalEmphasisMeshes({
      shapes,
      frame,
      state: { highlightedNetIds, selectedFeatureId, hoveredFeatureId },
      materials,
    });
    if (meshes.length > 0) {
      group.add(...meshes);
    }
    invalidate();
    return () => {
      for (const mesh of meshes) {
        group.remove(mesh);
        mesh.geometry.dispose();
      }
      invalidate();
    };
  }, [frame, group, highlightedNetIds, hoveredFeatureId, invalidate, materials, selectedFeatureId, shapes]);

  // The hovered copper joins the parts' emphasis set, so the parts' silhouette outlines it as it outlines a part.
  const hoverSource = useMemo(
    () =>
      visible
        ? electricalHoverSource({
            shapes,
            frame,
            state: { highlightedNetIds: [], selectedFeatureId, hoveredFeatureId },
          })
        : undefined,
    [frame, hoveredFeatureId, selectedFeatureId, shapes, visible],
  );
  useEffect(() => {
    if (hoverSource === undefined) {
      return undefined;
    }
    setModelEmphasisSet(rootScene, { hover: [hoverSource], selected: [] }, electricalEmphasisOwner);
    invalidate();
    return () => {
      setModelEmphasisSet(rootScene, emptyModelEmphasisSet, electricalEmphasisOwner);
      hoverSource.geometry.dispose();
      invalidate();
    };
  }, [hoverSource, invalidate, rootScene]);

  useEffect(() => {
    group.visible = visible;
    invalidate();
  }, [group, invalidate, visible]);

  // The board can move with the stage (a render frame retarget): follow its node before the frame is drawn. Each tint
  // takes its own world matrix, a step nearer the camera than the tint drawn after it.
  useFrame(({ camera }) => {
    frame.node.updateWorldMatrix(true, false);
    camera.updateMatrixWorld();
    placeElectricalEmphasisMeshes({ frame, camera, meshes: group.children });
    // The outline's source lies where the hover tint lies; the parts' mask pass copies its matrix after this.
    if (hoverSource) {
      electricalEmphasisWorldMatrix({ frame, camera, target: hoverSource.matrixWorld, order: 0 });
      showElectricalHoverFace({ source: hoverSource, frame, camera });
    }
  });

  const tinted =
    visible && (highlightedNetIds.length > 0 || selectedFeatureId !== undefined || hoveredFeatureId !== undefined);
  return (
    <SceneOverlay overlayActive={tinted} renderPriority={electricalEmphasisPriority}>
      <primitive object={group} />
    </SceneOverlay>
  );
}
