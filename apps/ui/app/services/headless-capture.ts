import type { ActorRefFrom, SnapshotFrom } from 'xstate';
import { asKnownArtifact, isGpuPresentedArtifact } from '@taucad/runtime';
import { recordMemoryBreadcrumb } from '#lib/memory-kill-signal.js';
import type { Rendering } from '@taucad/runtime';
import {
  buildCardPictureExportOptions,
  buildViewerCaptureImageOptions,
  canonicalCaptureViews,
  captureAngleCamera,
  captureAngleLabel,
  cardPictureBudget,
  createIsometricCaptureCamera,
  captureFilesToDataUrls as encodeCaptureDataUrls,
} from '@taucad/agent-tools/capture';
import type { ScreenshotAngle } from '@taucad/chat/schemas/tools/screenshot';
import type { ExportFile } from '@taucad/types';
import { hashString } from '@taucad/utils/hash';
import type { CameraState } from '@taucad/camera';
import { toNanorasterCamera } from '@taucad/image/camera';
import { normalizeImageLabel } from '@taucad/image/label';
import { selectCadFailureIssues } from '#machines/cad.machine.js';
import type { cadMachine } from '#machines/cad.machine.js';
import type { graphicsMachine } from '@taucad/viewer/machines/graphics.machine';
import { selectFieldClockStatus, selectFieldClockValue } from '@taucad/viewer/machines/field-clock.machine';
import { getGraphicsCameraState } from '@taucad/viewer/graphics/graphics-camera';
import { getModelInteractionUnitState } from '@taucad/viewer/machines/model-interaction.machine';
import { getKinematicsUnitState } from '@taucad/viewer/machines/kinematics.machine';
import { prepareCapturePresentation } from '@taucad/ui-core/services/headless-capture-presentation';
import type { CaptureModelPresentation } from '@taucad/ui-core/services/headless-capture-presentation';
import { awaitFreshRender } from '#machines/await-fresh-render.js';
import type { HeadlessImageJob, HeadlessImageService } from '#services/headless-image.service.js';
import { recordHeadlessImageTiming } from '#services/headless-image-debug.js';
import { fieldMimeType, isFieldCostRefusal, renderFieldMeshView } from '#services/field-picture.js';
import {
  buildGltfComponentManifest,
  listReachableGltfPrimitiveReferences,
} from '@taucad/viewer/graphics/metadata/gltf-component-manifest';
import { filterVisibleGltfPrimitives } from '@taucad/viewer/graphics/metadata/gltf-component-visibility';
import { resolveSectionFaces, resolveSectionPieces } from '@taucad/viewer/graphics/section-cuts';
import type { SectionCut, SectionVector } from '@taucad/viewer/graphics/section-cuts';

/* The canonical views live with the agent capture recipe so a browser-placed
 * and a daemon-placed `screenshot` cannot drift. Re-exported rather than
 * `export … from` because this module also consumes them. */
// oxlint-disable-next-line no-barrel-files/no-barrel-files, unicorn-js/prefer-export-from -- relocation shim over a value this module itself uses.
export { canonicalCaptureViews };

export type HeadlessCaptureRecipe =
  | { readonly purpose: 'chat'; readonly mode: 'current' | 'isometric' | 'orthographic' }
  /** The agent's `screenshot`: its angles, each once, in order; `['isometric']` is one image, any other list a batch. */
  | { readonly purpose: 'agent'; readonly angles: readonly ScreenshotAngle[]; readonly includeEdges: boolean }
  | { readonly purpose: 'utility'; readonly mode: 'current' }
  /** A comment pin's picture: the view as the person saw it, with nothing drawn over the model (charter D7). */
  | { readonly purpose: 'pin'; readonly mode: 'current' };

/** The long side of a pin's picture, in pixels: the largest a vision model reads without downscaling. */
export const pinPictureLongSide = 1568;

/**
 * The size a pin's picture is taken at for a camera.
 *
 * @param aspect - The camera's width over height.
 * @returns The width and height in pixels.
 */
export const pinPictureSize = (aspect: number): readonly [number, number] =>
  aspect >= 1
    ? [pinPictureLongSide, Math.max(16, Math.round(pinPictureLongSide / aspect))]
    : [Math.max(16, Math.round(pinPictureLongSide * aspect)), pinPictureLongSide];

type CaptureCadImagesOptions = {
  readonly cadRef: ActorRefFrom<typeof cadMachine>;
  readonly graphicsRef?: ActorRefFrom<typeof graphicsMachine>;
  readonly cameraState?: CameraState;
  readonly imageService: Pick<HeadlessImageService, 'export'>;
  readonly recipe: HeadlessCaptureRecipe;
  /** The active pane owns its view, options, instance and freshness. */
  readonly captureRendering?: () => Promise<Rendering>;
  /**
   * A rendering already held, drawn as it is with no wait for a newer build, as the thumbnail does. A pin passes the
   * one it was placed on, so its picture always shows the geometry under its point, even while a newer build fails.
   */
  readonly heldRendering?: Rendering;
};

type CaptureSettledCadImagesOptions = Omit<
  CaptureCadImagesOptions,
  'cadRef' | 'graphicsRef' | 'captureRendering' | 'heldRendering'
> & {
  readonly cadSnapshot: SnapshotFrom<typeof cadMachine>;
  readonly cameraState?: CameraState;
  readonly presentation?: CapturePresentationIntent;
  readonly rendering?: Rendering;
};

export type CapturePresentationIntent = {
  readonly upDirection: 'x' | 'y' | 'z';
  readonly enableSurfaces: boolean;
  readonly enableLines: boolean;
  readonly hiddenComponentIds: readonly string[];
  readonly isolatedComponentIds: readonly string[];
  readonly model?: CaptureModelPresentation;
  /** The cuts the viewer draws: its committed cut list while Section is on. */
  readonly sectionCuts?: readonly SectionCut[];
  /**
   * The clock value on screen, in seconds, of a field with a clock (blueprint section 4.11): a workbench capture draws
   * what the view shows. Absent for a model without a clock, and for a field at rest at its `time.default`.
   */
  readonly fieldTime?: number;
};

/**
 * A capture's images, and the ids of the committed cuts they leave out. An agent capture of a 3D view also carries
 * its card pictures, one per image in the same order, when they were drawn inside their budget.
 */
export type CadImageCapture = {
  readonly files: ExportFile[];
  readonly omittedSectionCutIds: readonly string[];
  readonly cardPictures?: ExportFile[];
};

/** The line a capture's caller shows the person, or gives the agent, when the capture leaves cuts out. */
export const omittedSectionCutsNotice = 'Section cutaways narrower than 180° are not shown in captures.';

/** A cutaway narrower than 180° removes an intersection of half-spaces, which the image cannot draw. */
const isOmittedFromCapture = (cut: SectionCut): boolean => cut.kind === 'revolution' && cut.sweep < 180;

type RetainedHalfSpace = { point: [number, number, number]; normal: [number, number, number] };

// Adding zero turns a negative zero into zero.
const scaled = (vector: SectionVector, factor: number): [number, number, number] => [
  vector[0] * factor + 0,
  vector[1] * factor + 0,
  vector[2] * factor + 0,
];

/**
 * The image's section options for the cuts, as retained half-spaces in metres in the Tau root frame. The image keeps
 * only the points inside every one, so it removes a union of half-spaces: a plane removes its face's half-space, and a
 * cutaway of 180° or more the union of its two faces' half-spaces, each kept as its complement. A narrower cutaway
 * removes an intersection, which the image cannot draw, so it is left out with a diagnostic naming it. Four cuts need
 * at most eight half-spaces, the image's limit.
 */
const toSectionExportOptions = (
  cuts: readonly SectionCut[] = [],
): { readonly sections?: { planes: RetainedHalfSpace[]; clipSurfaces: boolean; clipLines: boolean } } => {
  const planes: RetainedHalfSpace[] = [];
  const omittedCutIds: string[] = [];
  for (const cut of cuts) {
    if (isOmittedFromCapture(cut)) {
      omittedCutIds.push(cut.id);
      continue;
    }
    for (const { plane } of resolveSectionFaces(resolveSectionPieces([cut]))) {
      planes.push({ point: scaled(plane.normal, plane.constant), normal: scaled(plane.normal, -1) });
    }
  }
  if (omittedCutIds.length > 0) {
    recordHeadlessImageTiming('capture.section-omitted', performance.now(), { cutIds: omittedCutIds });
  }
  // The viewer's cuts clip surfaces and lines alike.
  return planes.length > 0 ? { sections: { planes, clipSurfaces: true, clipLines: true } } : {};
};

const copyCameraState = (cameraState: CameraState | undefined): CameraState | undefined =>
  cameraState
    ? {
        ...cameraState,
        position: [...cameraState.position],
        target: [...cameraState.target],
        up: [...cameraState.up],
        projection: { ...cameraState.projection },
        clipping: { ...cameraState.clipping },
      }
    : undefined;

const snapshotPresentationIntent = (
  graphicsSnapshot: SnapshotFrom<typeof graphicsMachine> | undefined,
): CapturePresentationIntent | undefined => {
  if (!graphicsSnapshot) {
    return undefined;
  }
  const { context } = graphicsSnapshot;
  const modelContext = context.modelInteractionRef.getSnapshot().context;
  const unit = context.modelInteractionUnitId
    ? getModelInteractionUnitState(modelContext, context.modelInteractionUnitId)
    : undefined;
  const kinematics = context.modelInteractionUnitId
    ? getKinematicsUnitState(context.kinematicsRef.getSnapshot().context, context.modelInteractionUnitId)
    : undefined;
  return {
    upDirection: context.upDirection,
    enableSurfaces: context.enableSurfaces,
    enableLines: context.enableLines,
    hiddenComponentIds: [...(unit?.hiddenComponentIds ?? [])],
    isolatedComponentIds: [...(unit?.isolatedComponentIds ?? [])],
    model: {
      mechanism: kinematics?.mechanism,
      pose: kinematics?.pose ? structuredClone(kinematics.pose) : undefined,
      opacityByComponentId: { ...unit?.opacityByComponentId },
    },
    sectionCuts: context.isSectionViewActive ? context.committedSectionCuts : [],
    ...fieldTimeOnScreen(context.fieldClockRef),
  };
};

/** The field clock's value when it has left rest; a clock at rest draws its default, which every still uses. */
const fieldTimeOnScreen = (
  clockRef: SnapshotFrom<typeof graphicsMachine>['context']['fieldClockRef'],
): Pick<CapturePresentationIntent, 'fieldTime'> => {
  const snapshot = clockRef.getSnapshot();
  const value = selectFieldClockValue(snapshot);
  return value === undefined || selectFieldClockStatus(snapshot) === 'stopped' ? {} : { fieldTime: value };
};

/**
 * An opaque hash of what a viewer presents beside its camera and geometry: display, hidden parts, pose and section.
 * Two pins placed while it is equal can share one picture.
 *
 * @param graphicsRef - The viewer's graphics.
 * @returns The hash.
 */
export const presentedSceneHash = (graphicsRef: ActorRefFrom<typeof graphicsMachine>): string =>
  hashString(JSON.stringify(snapshotPresentationIntent(graphicsRef.getSnapshot())));

const recipeSize = (recipe: HeadlessCaptureRecipe, cameraState?: CameraState): readonly [number, number] => {
  if (recipe.purpose === 'agent' || recipe.mode === 'orthographic') {
    return [1600, 1600];
  }
  if (recipe.purpose === 'pin' && cameraState) {
    return pinPictureSize(cameraState.aspect);
  }
  if (cameraState) {
    return cameraState.aspect >= 1
      ? [2400, Math.max(16, Math.round(2400 / cameraState.aspect))]
      : [Math.max(16, Math.round(2400 * cameraState.aspect)), 2400];
  }
  return [2400, 1350];
};

const captureBackground = '#242424';
/** A pin's picture is light, as the viewer it was pinned in (operator choice, 2026-11-28); other captures stay dark. */
const pinCaptureBackground = '#fafafa';
const tauWorld = { up: '+z', forward: '-y', unit: 'meter' } as const;
type GlbCaptureOptions = Extract<HeadlessImageJob, { sourceFormat: 'glb' }>['exportOptions'];
type SingleGlbCamera = Extract<GlbCaptureOptions, { mode?: 'single' }>['camera'];
const copyCameraVector = (vector: readonly [number, number, number]): [number, number, number] => [
  vector[0],
  vector[1],
  vector[2],
];

/** A recipe's part of an image identity: its mode, or an agent capture's angles in order. */
const recipeKey = (recipe: HeadlessCaptureRecipe): string =>
  recipe.purpose === 'agent' ? recipe.angles.join(',') : recipe.mode;

/** The recipe's camera mode; an agent capture has angles instead. */
const recipeMode = (recipe: HeadlessCaptureRecipe) => (recipe.purpose === 'agent' ? undefined : recipe.mode);

/** Whether a recipe draws a batch: the six orthographic views, or any agent angle list but the isometric default. */
const isBatchRecipe = (recipe: HeadlessCaptureRecipe): boolean =>
  recipe.purpose === 'agent'
    ? !(recipe.angles.length === 1 && recipe.angles[0] === 'isometric')
    : recipe.mode === 'orthographic';

/** The views a batch recipe draws, in order. */
const batchViews = (recipe: HeadlessCaptureRecipe) =>
  recipe.purpose === 'agent'
    ? recipe.angles.map((angle) => ({ id: angle, label: captureAngleLabel(angle), camera: captureAngleCamera(angle) }))
    : canonicalCaptureViews.map((view) => ({ id: view.id, label: view.label, camera: captureAngleCamera(view.id) }));

/** How many images a recipe draws for a 3D view. */
const recipeImageCount = (recipe: HeadlessCaptureRecipe): number =>
  isBatchRecipe(recipe) ? batchViews(recipe).length : 1;

/** A batch view's camera with fresh vectors, as the export options take them. */
const copyViewCamera = (camera: ReturnType<typeof captureAngleCamera>) => ({
  ...camera,
  direction: copyCameraVector(camera.direction),
  up: copyCameraVector(camera.up),
});

const requireSettledArtifact = (
  snapshot: SnapshotFrom<typeof cadMachine>,
  selectedRendering?: Rendering,
  allowTransient = false,
) => {
  const { context } = snapshot;
  const failedIssues = selectedRendering
    ? selectedRendering.success
      ? undefined
      : selectedRendering.issues
    : selectCadFailureIssues(snapshot);
  if (failedIssues) {
    throw new Error(failedIssues.map((issue) => issue.message).join('; '));
  }
  const rendering = selectedRendering ?? context.rendering;
  // The entry the rendering names first: a good rendering is never refused for the unit's own state.
  const entryPath = rendering?.success ? (rendering.sourceRevision?.entry ?? context.entryPath) : undefined;
  if (!rendering?.success || (rendering.transient && !allowTransient) || !entryPath) {
    throw new Error('The selected CAD view has no committed rendering');
  }
  const artifact = asKnownArtifact(rendering.artifact);
  // A capture draws a drawing, a mesh or a field. Another GPU-presented kind (a BRep table) has no capture route: its
  // build's mesh view is captured instead (D25).
  if (!artifact || (isGpuPresentedArtifact(artifact) && artifact.mimeType !== fieldMimeType)) {
    throw new Error(`Unsupported CAD artifact: ${rendering.artifact.mimeType}`);
  }
  return { artifact, rendering, entryPath };
};

const requireImages = (
  files: ExportFile[] | undefined,
  options: {
    readonly count: number;
    readonly mimeType: 'image/png' | 'image/webp';
  },
): ExportFile[] => {
  const startedAt = performance.now();
  try {
    if (!files || files.length !== options.count) {
      throw new Error(`Image capture expected ${options.count} artifact(s), received ${files?.length ?? 0}`);
    }
    for (const file of files) {
      if (file.mimeType !== options.mimeType || file.bytes.length === 0) {
        throw new Error(`Image capture expected non-empty ${options.mimeType} artifacts`);
      }
    }
    return files;
  } finally {
    recordHeadlessImageTiming('capture.validate', startedAt, { count: files?.length ?? 0 });
  }
};

/** What one settled capture drew: its images, and an agent capture's card pictures when it drew them. */
type SettledCapture = { readonly files: ExportFile[]; readonly cardPictures?: ExportFile[] };

/** Capture from an already-settled CAD snapshot through the shared image service. */
export const captureSettledCadImages = async (options: CaptureSettledCadImagesOptions): Promise<ExportFile[]> => {
  const { files } = await captureSettled(options);
  return files;
};

/**
 * Draw an agent capture's card pictures: the same angles, cuts, pose and display in the delivery card's look, as a
 * second image job on the same GLB (chat file delivery blueprint, Feature views). Best effort: a failure or a job past
 * {@link cardPictureBudget} leaves the capture as it was, and the time each picture added is recorded.
 *
 * @returns One picture per image of the capture, or `undefined`.
 */
const drawCardPictures = async ({
  imageService,
  job,
  exportOptions,
  count,
}: {
  readonly imageService: Pick<HeadlessImageService, 'export'>;
  readonly job: Omit<
    Extract<HeadlessImageJob, { sourceFormat: 'glb'; format: 'webp' }>,
    'format' | 'exportOptions' | 'kind'
  >;
  readonly exportOptions: Extract<HeadlessImageJob, { sourceFormat: 'glb'; format: 'webp' }>['exportOptions'];
  readonly count: number;
}): Promise<ExportFile[] | undefined> => {
  const startedAt = performance.now();
  try {
    const files = await imageService.export({
      ...job,
      kind: 'capture',
      identity: `${job.identity}:card`,
      format: 'webp',
      exportOptions,
      signal: AbortSignal.timeout(cardPictureBudget),
    });
    return requireImages(files, { count, mimeType: 'image/webp' });
  } catch (error) {
    console.warn('Tau could not draw the card pictures of a capture; the card shows the capture.', error);
    return undefined;
  } finally {
    recordHeadlessImageTiming('capture.card-picture', startedAt, {
      count,
      // Milliseconds each picture added.
      perView: (performance.now() - startedAt) / count,
    });
  }
};

const captureSettled = async (options: CaptureSettledCadImagesOptions): Promise<SettledCapture> => {
  const { cadSnapshot, cameraState, imageService, presentation, recipe } = options;
  // A pin's picture may draw the preview frame it was placed on; every other capture waits for a committed one.
  const { artifact, rendering, entryPath } = requireSettledArtifact(
    cadSnapshot,
    options.rendering,
    recipe.purpose === 'pin' && options.rendering !== undefined,
  );
  const [width, height] = recipeSize(recipe, artifact.mimeType === 'image/svg+xml' ? undefined : cameraState);
  // A pin's picture carries no label, axes or scale bar: its pins are painted over it when the message is sent.
  const annotated = recipe.purpose !== 'utility' && recipe.purpose !== 'pin';
  const background = recipe.purpose === 'pin' ? pinCaptureBackground : captureBackground;

  if (artifact.mimeType === 'image/svg+xml') {
    const files = await imageService.export({
      kind: 'capture',
      identity: `capture:${entryPath}:${rendering.hash}:${recipe.purpose}:drawing`,
      sourceFormat: 'svg',
      sourcePath: entryPath,
      content: artifact.content,
      format: 'png',
      exportOptions: {
        width,
        height,
        margin: 0.1,
        background,
        ...(annotated ? { label: normalizeImageLabel(entryPath), axes: true, scaleBar: true } : {}),
        ...(annotated ? { lengthSymbol: artifact.units?.length ?? 'mm' } : {}),
      },
    });
    return { files: requireImages(files, { count: 1, mimeType: 'image/png' }) };
  }

  /* A field draws through the field edges (WP-12): it has no edges, components or presentation GLB. */
  const fieldContent = artifact.mimeType === fieldMimeType ? artifact.content : undefined;
  const glbContent = artifact.mimeType === fieldMimeType ? undefined : artifact.content;
  const includeEdges = fieldContent === undefined && (recipe.purpose === 'agent' ? recipe.includeEdges : true);
  const format = recipe.purpose === 'utility' ? 'png' : 'webp';
  const visiblePrimitives =
    glbContent &&
    presentation &&
    (presentation.hiddenComponentIds.length > 0 || presentation.isolatedComponentIds.length > 0)
      ? filterVisibleGltfPrimitives({
          primitives: listReachableGltfPrimitiveReferences(glbContent),
          manifest: buildGltfComponentManifest(glbContent, {
            sourceFile: entryPath,
            geometryHash: rendering.hash,
          }),
          hiddenComponentIds: presentation.hiddenComponentIds,
          isolatedComponentIds: presentation.isolatedComponentIds,
        })
      : undefined;
  const prepared =
    glbContent && recipeMode(recipe) === 'current' && presentation?.model
      ? await prepareCapturePresentation(glbContent, {
          ...presentation.model,
          sourceFile: entryPath,
          geometryHash: rendering.hash,
        })
      : undefined;
  const shownPrimitives = visiblePrimitives
    ? (prepared?.remapPrimitives(visiblePrimitives) ?? visiblePrimitives)
    : undefined;
  const drawsEdges = includeEdges && presentation?.enableLines !== false;
  const common = {
    width,
    height,
    // The light-scheme viewer's look, chosen by the operator on 2026-11-05 for black edges, on the capture background.
    ...buildViewerCaptureImageOptions({ width, height, colorScheme: 'light' }),
    background,
    ...(presentation?.enableSurfaces === false ? { surfaces: false } : {}),
    ...(drawsEdges ? {} : { lines: false }),
    world: tauWorld,
    ...(shownPrimitives === undefined ? {} : { visiblePrimitives: shownPrimitives }),
    ...toSectionExportOptions(presentation?.sectionCuts),
    ...(annotated ? { axes: true, scaleBar: true } : {}),
  } as const;
  let exportOptions: GlbCaptureOptions;
  if (isBatchRecipe(recipe)) {
    exportOptions = {
      ...common,
      mode: 'batch',
      views: batchViews(recipe).map((view) => ({
        id: view.id,
        label: annotated ? normalizeImageLabel(view.label) : view.label,
        camera: copyViewCamera(view.camera),
      })),
      quality: 1,
    } as const;
  } else {
    let camera: SingleGlbCamera | undefined;
    if (recipe.purpose === 'agent' || recipe.mode === 'isometric') {
      camera = createIsometricCaptureCamera();
    } else if (cameraState) {
      const fixed = toNanorasterCamera({ cameraState });
      if (fixed.framing !== 'fixed') {
        throw new Error('The selected viewer camera state is not fixed');
      }
      camera = {
        ...fixed,
        position: copyCameraVector(fixed.position),
        target: copyCameraVector(fixed.target),
        up: copyCameraVector(fixed.up),
      };
    }
    if (!camera) {
      throw new Error('The selected viewer camera state is not ready');
    }
    exportOptions = {
      ...common,
      mode: 'single',
      camera,
      ...(annotated ? { label: normalizeImageLabel(recipe.purpose === 'agent' ? 'Isometric' : entryPath) } : {}),
      ...(format === 'webp' ? { quality: 1 } : {}),
    } as const;
  }

  let geometryHash = prepared?.geometryHash ?? rendering.hash;
  let identity = `capture:${entryPath}:${geometryHash}:${recipe.purpose}:${recipeKey(recipe)}`;
  const imageType = {
    count: recipeImageCount(recipe),
    mimeType: format === 'webp' ? 'image/webp' : 'image/png',
  } as const;
  let meshContent = prepared?.content ?? glbContent;
  if (fieldContent !== undefined) {
    /* A workbench capture draws the clock value on screen; every other still draws the field's default. */
    const fieldTime = recipe.purpose === 'agent' ? undefined : presentation?.fieldTime;
    const fieldJob = {
      kind: 'capture',
      identity: `${identity}:field${fieldTime === undefined ? '' : `:t${String(fieldTime)}`}`,
      sourceFormat: 'field',
      sourcePath: entryPath,
      geometryHash,
      content: fieldContent,
      exportOptions: { ...exportOptions, route: 'auto', ...(fieldTime === undefined ? {} : { time: fieldTime }) },
    } as const;
    try {
      return {
        files: requireImages(
          await imageService.export(
            format === 'webp' ? { ...fieldJob, format: 'webp' } : { ...fieldJob, format: 'png' },
          ),
          imageType,
        ),
      };
    } catch (error) {
      if (!isFieldCostRefusal(error)) {
        throw error;
      }
      /* The mesh is the field at its default clock, so it cannot stand in for the frame on screen. */
      if (fieldTime !== undefined) {
        throw new Error(
          `This field is too costly to draw at ${String(fieldTime)} s, and its mesh shows only its default clock. Stop the clock to capture the mesh.`,
          { cause: error },
        );
      }
    }
    /* Too costly to march: the picture comes from the kernel's meshed model view. */
    const mesh = await renderFieldMeshView(cadSnapshot.context.document, cadSnapshot.context.evaluation, {
      fieldRendering: rendering,
    });
    meshContent = mesh.content;
    geometryHash = mesh.hash;
    identity = `capture:${entryPath}:${geometryHash}:${recipe.purpose}:${recipeKey(recipe)}`;
  }
  const job = {
    kind: 'capture',
    identity,
    sourceFormat: 'glb',
    sourcePath: entryPath,
    geometryHash,
    content: meshContent!,
    exportOptions,
  } as const;
  const files = requireImages(
    await imageService.export(format === 'webp' ? { ...job, format: 'webp' } : { ...job, format: 'png' }),
    imageType,
  );
  if (recipe.purpose !== 'agent' || fieldContent !== undefined) {
    return { files };
  }
  /* The card picture shows what the capture shows: its components, cuts and display, never its gizmo or scale bar. */
  const card = buildCardPictureExportOptions({ angles: recipe.angles, includeEdges: drawsEdges });
  const cardPictures = await drawCardPictures({
    imageService,
    job,
    exportOptions: {
      ...card,
      ...(presentation?.enableSurfaces === false ? { surfaces: false } : {}),
      ...(shownPrimitives === undefined ? {} : { visiblePrimitives: shownPrimitives }),
      ...toSectionExportOptions(presentation?.sectionCuts),
    },
    count: files.length,
  });
  return cardPictures === undefined ? { files } : { files, cardPictures };
};

/**
 * Capture current CAD intent, copying live camera state before awaiting render freshness. The capture also names the
 * committed cuts it leaves out, so its caller can say so.
 */
export const captureCadImages = async (options: CaptureCadImagesOptions): Promise<CadImageCapture> => {
  const graphicsSnapshot = options.graphicsRef?.getSnapshot();
  const cameraState =
    recipeMode(options.recipe) === 'current'
      ? copyCameraState(options.cameraState ?? getGraphicsCameraState(options.graphicsRef))
      : undefined;
  const presentation = snapshotPresentationIntent(graphicsSnapshot);
  recordMemoryBreadcrumb('capture');
  const freshnessStartedAt = performance.now();
  const rendering = options.heldRendering ?? (options.captureRendering ? await options.captureRendering() : undefined);
  const cadSnapshot = rendering === undefined ? await awaitFreshRender(options.cadRef) : options.cadRef.getSnapshot();
  recordHeadlessImageTiming('capture.freshness', freshnessStartedAt);
  const { files, cardPictures } = await captureSettled({
    cadSnapshot,
    cameraState,
    presentation,
    imageService: options.imageService,
    recipe: options.recipe,
    rendering,
  });
  const omittedSectionCutIds = (presentation?.sectionCuts ?? [])
    .filter((cut) => isOmittedFromCapture(cut))
    .map(({ id }) => id);
  return cardPictures === undefined ? { files, omittedSectionCutIds } : { files, omittedSectionCutIds, cardPictures };
};

/**
 * Encode validated image files for the existing chat draft pipeline.
 *
 * The encoding itself lives with the capture recipe in
 * `@taucad/agent-tools/capture`: `uint8array-extras` spreads 65 535 arguments
 * per chunk and overflows the stack on a capture-sized image
 * (`agent-host-transports-and-offline.md` § "Addendum: FIX-SCREENSHOT",
 * defect 3). This wrapper is the page's timed call site, nothing more.
 */
export const captureFilesToDataUrls = (files: readonly ExportFile[]): string[] => {
  const startedAt = performance.now();
  const dataUrls = encodeCaptureDataUrls(files);
  recordHeadlessImageTiming('capture.encode-data-url', startedAt, { count: files.length });
  return dataUrls;
};
