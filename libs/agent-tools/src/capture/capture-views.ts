/**
 * The canonical agent capture recipe: one set of views, one option builder.
 *
 * Both hosts render through the same raster backend, so the *only* thing that
 * may differ between a browser-placed and a daemon-placed `screenshot` is who
 * owns the pixels — never the camera, the framing or the annotation. Keeping
 * the recipe here is what makes that true by construction; it used to be three
 * literal copies drifting apart.
 *
 * @module
 */

import type { ScreenshotAngle, ScreenshotSection } from '@taucad/chat/schemas/tools/screenshot';
import { cameraPresetOrientations } from '@taucad/workbench';
import type { cameraPresets } from '@taucad/workbench';

import type {
  MaterializedCaptureCamera,
  WorkbenchCaptureCamera,
  WorkbenchCapturePlane,
} from '#capture/capture-workbench-view.js';
import { buildViewerCaptureImageOptions, createIsometricCaptureCamera } from '#capture/viewer-capture-options.js';
import { buildCardLookOptions } from '#runtime/card-look.js';

type OrthographicPreset = Exclude<(typeof cameraPresets)[number], 'isometric'>;

const captureView = <Id extends OrthographicPreset>(id: Id, label: string) => {
  const { direction, up } = cameraPresetOrientations[id];
  return { id, label, direction, up: up ?? ([0, 0, 1] as const) } as const;
};

/**
 * The six canonical orthographic views a capture can name in `angles`, oriented by the workbench presets
 * (`cameraPresetOrientations`), so a capture and a view record's preset look from the same side.
 *
 * @public
 */
export const canonicalCaptureViews = [
  captureView('front', 'Front — View From −Y'),
  captureView('back', 'Back — View From +Y'),
  captureView('right', 'Right — View From +X'),
  captureView('left', 'Left — View From −X'),
  captureView('top', 'Top — View From +Z'),
  captureView('bottom', 'Bottom — View From −Z'),
] as const;

/**
 * The note a capture of a 2D view carries when it asked for other `angles` than the isometric default: a drawing has
 * one canonical view, so the agent receives one image and is told why. Both hosts return it, so the wording cannot
 * drift.
 *
 * @public
 */
export const planarMultiAngleNotice = (view: string): string =>
  `View ${view} is a 2D drawing with one canonical view, so angles returned one image; camera angles apply to 3D views only.`;

/** Inputs the agent `screenshot` tool varies. @public */
export type CaptureExportOptionsInput = {
  /** `screenshot`'s camera angles, each once, in order; `['isometric']` is the single isometric image. */
  readonly angles: readonly ScreenshotAngle[];
  /** Draw edge lines. Defaults to true. */
  readonly includeEdges?: boolean | undefined;
  /** Square capture edge length in pixels. */
  readonly size: number;
  /** One axis-aligned cut, in metres in `tau:root` (Z-up), the capture's own world. */
  readonly section?: ScreenshotSection | undefined;
  /**
   * A saved workbench view, resolved by `workbenchViewCamera` and `workbenchViewSections`: one image from its camera,
   * with its cuts and display. `section` and `angles` do not combine with it.
   */
  readonly workbench?:
    | Readonly<{
        camera: WorkbenchCaptureCamera;
        planes: readonly WorkbenchCapturePlane[];
        display: Readonly<{ surfaces: boolean; lines: boolean; gizmo: boolean }>;
      }>
    | undefined;
};

const isometricDirection: readonly [number, number, number] = createIsometricCaptureCamera().direction;

const sectionAxes = { xy: 2, xz: 1, yz: 0 } as const;
const axisNames = ['x', 'y', 'z'] as const;

/**
 * The side a section keeps: the caller's, else the one whose cut face looks at the isometric
 * camera, the rule the viewer's own section tool uses (`resolveSectionPlaneFlip`).
 *
 * @param section - The requested cut.
 * @returns The retained side along the plane's normal axis.
 * @public
 */
export const resolveCaptureSectionKeep = (section: ScreenshotSection): 'negative' | 'positive' =>
  section.keep ?? (isometricDirection[sectionAxes[section.plane]] > 0 ? 'negative' : 'positive');

/**
 * One sentence naming what a sectioned capture kept, for the screenshot result's `message`.
 *
 * @param section - The requested cut.
 * @returns For example `Section xy: kept z ≤ 0.006 m; the cut face is capped.`
 * @public
 */
export const describeCaptureSection = (section: ScreenshotSection): string =>
  `Section ${section.plane}: kept ${axisNames[sectionAxes[section.plane]]} ${
    resolveCaptureSectionKeep(section) === 'negative' ? '≤' : '≥'
  } ${section.offset} m; the cut face is capped.`;

/** The renderer's retained half-space for one cut, in the capture's metre world. */
const sectionPlanes = (section: ScreenshotSection) => {
  const axis = sectionAxes[section.plane];
  const sign = resolveCaptureSectionKeep(section) === 'negative' ? -1 : 1;
  const point: [number, number, number] = [0, 0, 0];
  const normal: [number, number, number] = [0, 0, 0];
  point[axis] = section.offset;
  normal[axis] = sign;
  return { planes: [{ point, normal }] as [{ point: typeof point; normal: typeof normal }] } as const;
};

/** A canonical angle's bounds-framed camera, as {@link captureAngleCamera} returns it. @public */
export type CaptureAngleCamera =
  | ReturnType<typeof createIsometricCaptureCamera>
  | {
      readonly framing: 'bounds';
      readonly direction: (typeof canonicalCaptureViews)[number]['direction'];
      readonly up: (typeof canonicalCaptureViews)[number]['up'];
      readonly margin: 0.1;
      readonly projection: { readonly kind: 'orthographic' };
    };

/**
 * A canonical angle's bounds-framed camera: the isometric perspective, or an orthographic preset.
 *
 * @param angle - One `screenshot` angle.
 * @returns A fresh camera for a raster export.
 * @public
 */
export const captureAngleCamera = (angle: ScreenshotAngle): CaptureAngleCamera => {
  if (angle === 'isometric') {
    return createIsometricCaptureCamera();
  }
  const view = canonicalCaptureViews.find(({ id }) => id === angle)!;
  return {
    framing: 'bounds',
    direction: view.direction,
    up: view.up,
    margin: 0.1,
    projection: { kind: 'orthographic' },
  } as const;
};

/**
 * The label a working capture draws on an angle of a batch.
 *
 * @param angle - One `screenshot` angle.
 * @returns `Isometric`, or the orthographic view's label, such as `Front — View From −Y`.
 * @public
 */
export const captureAngleLabel = (angle: ScreenshotAngle): string =>
  angle === 'isometric' ? 'Isometric' : canonicalCaptureViews.find(({ id }) => id === angle)!.label;

/**
 * Whether a capture draws one image from the default isometric camera rather than a batch.
 *
 * @param angles - The requested angles.
 * @returns `true` for `['isometric']`.
 */
const isSingleIsometric = (angles: readonly ScreenshotAngle[]): boolean =>
  angles.length === 1 && angles[0] === 'isometric';

const workbenchSections = (planes: readonly WorkbenchCapturePlane[]) =>
  planes.length === 0
    ? {}
    : {
        sections: {
          planes: planes.map(({ point, normal }) => ({
            point: [point[0], point[1], point[2]] as [number, number, number],
            normal: [normal[0], normal[1], normal[2]] as [number, number, number],
          })),
        },
      };

const buildOptions = (options: CaptureExportOptionsInput) => {
  const { workbench } = options;
  // The agent sees the light-scheme viewer's look, chosen by the operator on 2026-11-05 for black edges, on its background.
  const look = buildViewerCaptureImageOptions({ width: options.size, height: options.size, colorScheme: 'light' });
  if (workbench !== undefined) {
    const lines = options.includeEdges ?? workbench.display.lines;
    return {
      width: options.size,
      height: options.size,
      ...look,
      background: '#242424',
      ...(workbench.display.surfaces ? {} : { surfaces: false }),
      ...(lines ? {} : { lines: false }),
      world: { up: '+z', forward: '-y', unit: 'meter' },
      axes: workbench.display.gizmo,
      scaleBar: true,
      ...workbenchSections(workbench.planes),
      mode: 'single',
      camera: workbench.camera,
      quality: 1,
    } as const;
  }
  const common = {
    width: options.size,
    height: options.size,
    ...look,
    background: '#242424',
    ...((options.includeEdges ?? true) ? {} : { lines: false }),
    world: { up: '+z', forward: '-y', unit: 'meter' },
    axes: true,
    scaleBar: true,
    ...(options.section === undefined ? {} : { sections: sectionPlanes(options.section) }),
  } as const;
  return isSingleIsometric(options.angles)
    ? ({
        ...common,
        mode: 'single',
        camera: createIsometricCaptureCamera(),
        quality: 1,
      } as const)
    : ({
        ...common,
        mode: 'batch',
        views: options.angles.map((angle) => ({
          id: angle,
          label: captureAngleLabel(angle),
          camera: captureAngleCamera(angle),
        })),
        quality: 1,
      } as const);
};

/** Raster export options for one agent capture. @public */
export type CaptureExportOptions = ReturnType<typeof buildOptions>;

/**
 * Build the raster export options one agent capture needs.
 *
 * @param options - Capture angles, edge preference and pixel size.
 * @returns Export options for a `single` raster export of the isometric default or a saved view, else one `batch`
 * export with a view per angle in the order given.
 * @public
 *
 * @example <caption>Six orthographic views at 1600², one batch</caption>
 * ```typescript
 * import { buildCaptureExportOptions } from '@taucad/agent-tools/capture';
 *
 * const exportOptions = buildCaptureExportOptions({
 *   angles: ['front', 'back', 'right', 'left', 'top', 'bottom'],
 *   size: 1600,
 * });
 * ```
 */
export const buildCaptureExportOptions = (options: CaptureExportOptionsInput): CaptureExportOptions =>
  buildOptions(options);

/**
 * A card picture's size: 4:3, the delivery card's aspect, large enough for the card's tile, the carousel and a
 * download; `displayWidth` is the width its edge weight is drawn for (blueprint, Feature views).
 *
 * @public
 */
export const cardPictureSize = { width: 800, height: 600, displayWidth: 400 } as const;

/**
 * How long a capture's card pictures may take, in milliseconds: the render budget a model render on send has. A card
 * picture past it is dropped, never waited for; the card then shows the capture.
 *
 * @public
 */
export const cardPictureBudget = 2000;

/** Inputs of {@link buildCardPictureExportOptions}: the working capture's, less its size. @public */
export type CardPictureExportOptionsInput = Omit<CaptureExportOptionsInput, 'size'>;

/** A camera with fresh vectors, as a raster export takes it. */
const freshCamera = (camera: WorkbenchCaptureCamera | CaptureAngleCamera): MaterializedCaptureCamera => {
  const vector = (value: readonly [number, number, number]): [number, number, number] => [value[0], value[1], value[2]];
  return camera.framing === 'fixed'
    ? {
        ...camera,
        position: vector(camera.position),
        target: vector(camera.target),
        up: vector(camera.up),
        projection: { ...camera.projection },
      }
    : { ...camera, direction: vector(camera.direction), up: vector(camera.up), projection: { ...camera.projection } };
};

/** The card picture options of {@link buildCardPictureExportOptions}. */
const cardPictureOptions = (options: CardPictureExportOptionsInput) => {
  const { workbench } = options;
  const {
    mode: _single,
    camera: _isometric,
    ...look
  } = buildCardLookOptions({
    camera: createIsometricCaptureCamera(),
    ...cardPictureSize,
  });
  const lines = options.includeEdges ?? workbench?.display.lines ?? true;
  const common = {
    ...look,
    ...(workbench === undefined || workbench.display.surfaces ? {} : { surfaces: false }),
    ...(lines ? {} : { lines: false }),
    ...(workbench === undefined
      ? options.section === undefined
        ? {}
        : { sections: sectionPlanes(options.section) }
      : workbenchSections(workbench.planes)),
  } as const;
  if (workbench !== undefined) {
    return { ...common, mode: 'single', camera: freshCamera(workbench.camera) } as const;
  }
  const [first] = options.angles;
  return options.angles.length === 1 && first !== undefined
    ? ({ ...common, mode: 'single', camera: freshCamera(captureAngleCamera(first)) } as const)
    : ({
        ...common,
        mode: 'batch',
        views: options.angles.map((angle) => ({ id: angle, camera: freshCamera(captureAngleCamera(angle)) })),
      } as const);
};

/** Raster export options for the card pictures of one capture. @public */
export type CardPictureExportOptions = ReturnType<typeof cardPictureOptions>;

/**
 * Raster export options for the card pictures of one capture of a 3D view: the same angles, cuts, pose and display
 * as the working capture, drawn in the card look (`buildCardLookOptions`: light, edged, transparent, no gizmo, scale
 * bar or drawn label) at {@link cardPictureSize}. One angle is a `single` export; several are one `batch`, in order.
 * The working capture is unchanged; this is a second image job on the same GLB.
 *
 * @param options - The working capture's angles, edges, section or saved view.
 * @returns Export options for one card picture per angle.
 * @public
 *
 * @example <caption>The card pictures of a capture from the front and the top</caption>
 * ```typescript
 * import { buildCardPictureExportOptions } from '@taucad/agent-tools/capture';
 *
 * const card = buildCardPictureExportOptions({ angles: ['front', 'top'] });
 * // card.mode === 'batch', card.axes === false, card.scaleBar === false
 * ```
 */
export const buildCardPictureExportOptions = (options: CardPictureExportOptionsInput): CardPictureExportOptions =>
  cardPictureOptions(options);
