/**
 * The contract between `tau mcp` and the Tau viewer page.
 *
 * The page imports this module, so it holds names, shapes and pure helpers
 * only: no SDK, no zod and no Node built-ins. The runtime's issue and source revision types are imported as types only.
 */
import type {
  ComponentDisplay,
  ViewFieldValues,
  ViewSettings,
  WorkbenchView,
  WorkbenchViewId,
} from '@taucad/workbench';

import type { KernelIssue, SourceRevision } from '@taucad/runtime/types';
import type { ViewerCaptureId, ViewerModelId } from '#viewer-ids.js';

/** Tools the viewer page and its host entrypoints call. @public */
export const tauViewerToolName = {
  /** Show a project model in the viewer (the thread and global entrypoints). */
  showModel: 'show_model',
  /** Open one model file the host hands over (the file entrypoint). */
  openModelFile: 'open_model_file',
  /** Read a byte range of a shown model; only the page calls it. */
  appRead: 'app_read',
  /** What the person sees in the viewer, and optionally a capture of it (the model calls it). */
  viewState: 'view_state',
  /** The page's long poll: it reports its view and hears of shown models, highlights and capture requests. */
  appSync: 'app_sync',
  /** The page's answer to a capture request. */
  appCaptureReply: 'app_capture_reply',
  /** The shown model's project packed for the page's direct share link. */
  appShareLink: 'app_share_link',
  /** The view the project's `.tau/workbench` records keep for a shown model, which the page restores. */
  appWorkbenchState: 'app_workbench_state',
  /** One folder of the project, or the files a search finds, for the page's Files pane. */
  appListFiles: 'app_list_files',
  /** Show one project file in the calling page only. */
  appOpenFile: 'app_open_file',
  /** Render transient parameter values on a shown source's watched document, for a drag in the Parameters pane. */
  appPreviewParameters: 'app_preview_parameters',
  /** Drive and read the shown model's mechanism: play, pause, seek or reset an animation, or set coordinates. */
  poseModel: 'pose_model',
} as const;

/**
 * Arguments of `app_preview_parameters`.
 *
 * @public
 */
export type TauViewerPreviewParametersInput = Readonly<{
  /** The shown model; it must be a render of a watched source. */
  modelId: ViewerModelId;
  /** Partial values over the committed record's active group; omitted, the preview ends and the committed render returns. */
  parameters?: Readonly<Record<string, unknown>> | undefined;
}>;

/**
 * What `app_preview_parameters` answers.
 *
 * @public
 */
export type TauViewerPreviewResult = Readonly<{
  /** `false` when a newer preview or a committed change superseded this one. */
  accepted: boolean;
}>;

/** Name of one viewer tool. @public */
export type TauViewerToolName = (typeof tauViewerToolName)[keyof typeof tauViewerToolName];

/** Largest byte range one `app_read` reply carries (blueprint D4). @public */
export const tauViewerReadLimit = 4 * 1024 * 1024;

/** The MCP Apps resource media type. @public */
export const tauViewerResourceMimeType = 'text/html;profile=mcp-app';

/** The client capability extension that marks an MCP Apps host. @public */
export const tauViewerUiExtension = 'io.modelcontextprotocol/ui';

/** Formats the page draws itself; every other format is converted by the server (blueprint D3). @public */
export const tauViewerMimeTypes = ['model/gltf-binary', 'image/svg+xml'] as const;

/** One format the page draws. @public */
export type TauViewerMimeType = (typeof tauViewerMimeTypes)[number];

/**
 * How `tau mcp` presents the viewer to one client (blueprint D5).
 *
 * - `inline`: an MCP Apps host; tools name the `ui://` page.
 * - `openai`: Codex desktop; the page plus OpenAI entrypoints (thread tab, sidebar, file handler).
 * - `text`: everything else; tools return a loopback link and screenshots.
 *
 * @public
 */
export type TauViewerPresentation = 'inline' | 'openai' | 'text';

/** One model the server prepared for the page. @public */
export type TauViewerModel = Readonly<{
  /** Opaque handle `app_read` takes; valid for the server process that issued it. */
  id: ViewerModelId;
  /** What the person sees as the model's name. */
  title: string;
  /**
   * Project-relative path of the file the page draws; for a rendered source, the source itself (its render lives in the
   * server's memory, never in the project).
   */
  path: string;
  /** Project-relative CAD source the model was rendered from, when there is one. */
  sourceFile?: string | undefined;
  mimeType: TauViewerMimeType;
  byteLength: number;
  /** Hex SHA-256 of the bytes, so the page can tell a re-render from the model it already shows. */
  sha256: string;
  /** For a rendered source, the exact source this render read. */
  sourceRevision?: SourceRevision | undefined;
  /** What the runtime reported while rendering the source, such as warnings; absent when it reported nothing. */
  issues?: readonly TauViewerIssue[] | undefined;
  /**
   * An opaque key for the model's project (the first 16 hex digits of the SHA-256 of its folder), so the page keeps
   * its own per-project state without seeing the path. An older server omits it.
   */
  projectKey?: string | undefined;
}>;

/** What a shown GLB carries of its source's mechanism, for the page's Motion pane. @public */
export type TauViewerMechanism = Readonly<{
  /** The GLB carries a mechanism payload for the page's Motion pane. */
  preserved: boolean;
  /** Joints in that payload; 0 when there is none. */
  joints: number;
  /** Animation ids, in authored order. */
  animations: readonly string[];
}>;

/**
 * One issue as the page receives it: the runtime's issue without its raw `stack` text, whose classified
 * `stackFrames` it keeps. `details` stays, because pages act on it: a `KERNEL_NOT_PREPARED` issue names its `kernel`,
 * and a rejected mechanism carries `mechanism`. Branch on `code`, never on `message`.
 *
 * @public
 */
export type TauViewerIssue = Readonly<Omit<KernelIssue, 'stack'>>;

/** The live state of one source the page shows, which the server watches. @public */
export type TauViewerEntryStatus = Readonly<{
  /** The watched document is evaluating or rendering a newer revision; the shown bytes are the previous one. */
  building: boolean;
  /** What the shown bytes were rendered from; absent before the first render settles. */
  sourceRevision?: SourceRevision | undefined;
  /** Issues of the latest settled evaluation and render, errors first; empty when it rendered cleanly. */
  issues: readonly TauViewerIssue[];
}>;

/** Structured result of `show_model` and `open_model_file`. @public */
export type TauViewerShowResult = Readonly<{
  model: TauViewerModel;
  /** What the shown GLB carries of a mechanism; absent for an SVG. */
  mechanism?: TauViewerMechanism | undefined;
  /** What the agent should know about the shown file, such as the source an export was made from. */
  hint?: string | undefined;
  /** The loopback page showing this model, when the server runs one. */
  viewerUrl?: string | undefined;
  /** Component ids the agent asked the page to select, as the model tree names them. */
  select?: readonly string[] | undefined;
}>;

/** One file or folder `app_list_files` lists. @public */
export type TauViewerFileEntry = Readonly<{
  name: string;
  /** Project-relative POSIX path. */
  path: string;
  isFolder: boolean;
  /** Bytes, for a file. */
  size?: number | undefined;
  /** The viewer can show it (a source, an exchange format, GLB or SVG). */
  renderable: boolean;
}>;

/** Arguments of `app_list_files`: a folder to list, or a search, never both. @public */
export type TauViewerListFilesInput = Readonly<{
  /** A model the page shows; its project is the one listed. Without it, the project of the call. */
  modelId?: ViewerModelId | undefined;
  /** The folder to list; `''` is the project root. */
  path?: string | undefined;
  /** Find the files whose path contains this text, ignoring case. */
  query?: string | undefined;
}>;

/** Structured result of `app_list_files`; `.tau` and dependency folders are never listed. @public */
export type TauViewerListFilesResult = Readonly<{
  /** Folders first, then by name; search results by path. */
  entries: readonly TauViewerFileEntry[];
  /** Whether more entries matched than the answer carries. */
  truncated: boolean;
  /** Moves whenever a listed file is created, changed or removed, as `app_sync`'s `filesVersion` does. */
  filesVersion: number;
}>;

/** Arguments of `app_open_file`; it answers a {@link TauViewerShowResult} for the calling page alone. @public */
export type TauViewerOpenFileInput = Readonly<{
  /** The calling page, as its `app_sync` names it. */
  pageId: string;
  /** A model the page shows; the file is opened in that model's project. Without it, the project of the call. */
  modelId?: ViewerModelId | undefined;
  /** Project-relative path of the file to show. */
  path: string;
}>;

/** Content encodings a page can undo on an `app_read` slice. @public */
export const tauViewerReadEncodings = ['gzip'] as const;

/** One content encoding of an `app_read` slice. @public */
export type TauViewerReadEncoding = (typeof tauViewerReadEncodings)[number];

/** Arguments of `app_read`. @public */
export type TauViewerReadInput = Readonly<{
  modelId: ViewerModelId;
  offset: number;
  length: number;
  /** Encodings the page can undo; the server uses one only when it makes the reply smaller (blueprint W9). */
  encodings?: readonly TauViewerReadEncoding[] | undefined;
}>;

/** Structured result of `app_read`: one base64 slice of the model. @public */
export type TauViewerReadResult = Readonly<{
  offset: number;
  /** Bytes of the model this slice covers, before any encoding. */
  byteLength: number;
  totalBytes: number;
  /** How `data` is encoded beneath its base64; absent for the bytes as they are. */
  encoding?: TauViewerReadEncoding | undefined;
  /** The slice, base64-encoded. */
  data: string;
}>;

/** A point or direction in the model's frame, in metres. @public */
export type TauViewerVector = readonly [number, number, number];

/** The live camera: where it looks, from which direction, and how much of the model fits the frame's height. @public */
export type TauViewerCamera = Readonly<{
  target: TauViewerVector;
  direction: TauViewerVector;
  up: TauViewerVector;
  /** Metres of the model the frame's height spans. */
  verticalSpan: number;
  /** The frame the vectors are in; `tau:root` when absent. */
  frameId?: string | undefined;
  /** The perspective camera's zoom; 1 when absent. */
  perspectiveZoom?: number | undefined;
}>;

/** One component of the shown model, as the page's model tree names it. @public */
export type TauViewerComponent = Readonly<{
  /** The id `arrange_workbench` component lists and `@cad[...]` references take. */
  componentId: string;
  label: string;
  kind: string;
  /** The renderer's node selector, when the component has one. */
  selector?: string | undefined;
}>;

/** What the person sees in one viewer page. @public */
export type TauViewerViewState = Readonly<{
  model: Readonly<{
    id: ViewerModelId;
    title: string;
    path: string;
    sourceFile?: string | undefined;
  }>;
  selected: readonly TauViewerComponent[];
  hidden: readonly string[];
  isolated: readonly string[];
  camera?: TauViewerCamera | undefined;
  sectionActive: boolean;
  measurementCount: number;
  /** `inline` for a card in the conversation; `tab` for a thread tab, fullscreen or the browser page. */
  composition: 'inline' | 'tab';
  /** Milliseconds since the epoch of the person's last pointer or keyboard input on the page. */
  interactedAt: number;
  /**
   * The components the person added to chat from this model, in the order added. A page sends it only to a server
   * whose `app_sync` lists it under {@link TauViewerSyncResult.accepts}.
   */
  references?: readonly TauViewerComponent[] | undefined;
  /**
   * The exact source of the model the page draws, as {@link TauViewerModel.sourceRevision} names it. A page sends it
   * only to a server whose `app_sync` lists it under {@link TauViewerSyncResult.accepts}. On the wire its digests are
   * plain text.
   */
  sourceRevision?: Readonly<{ entry: string; files: Readonly<Record<string, string>> }> | undefined;
  /**
   * The view's section and pinned measurements, which the server keeps in the view record. A page sends it only to a
   * server whose `app_sync` lists it under {@link TauViewerSyncResult.accepts}; `view_state` leaves it out. The server
   * takes no inheritable leaf (display, grid unit, field of view, up direction) from it, even when an older page sends
   * one: those reach the record only as {@link TauViewerViewState.viewFields}.
   */
  settings?: (Pick<TauViewerViewSettings, 'section' | 'measurements'> & Partial<TauViewerViewSettings>) | undefined;
  /**
   * The inheritable view leaves (display toggles, grid unit, field of view, up direction) the person set or reset from
   * the page's controls since the page seeded this model's view, with the values set; a reset sends the format value.
   * The server writes these leaves and no other, and never takes them from `settings`. A page sends it only to a server
   * whose `app_sync` lists it under {@link TauViewerSyncResult.accepts}; `view_state` leaves it out.
   */
  viewFields?: TauViewerViewFields | undefined;
  /**
   * For each leaf in {@link TauViewerViewState.viewFields}, the sequence number of the person's command that gave it
   * its value. The page's sequence rises with every set or reset, so the server writes a repeated command (the same
   * value again, after another writer changed the record) and never a report that merely repeats one. Sent with
   * `viewFields`, only to a server whose `app_sync` lists it under {@link TauViewerSyncResult.accepts}; `view_state`
   * leaves it out.
   */
  viewFieldSequence?: TauViewerViewFieldSequence | undefined;
  /** The mechanism the page's Motion pane loaded from the shown GLB. Sent only to a server that `accepts` it. */
  mechanism?: TauViewerMechanism | undefined;
  /** The animation playback. Sent only to a server that `accepts` it. */
  playback?: TauViewerPlayback | undefined;
  /** Every degree of freedom at the current pose, in mechanism units. Sent only to a server that `accepts` it. */
  coordinates?: Readonly<Record<string, number>> | undefined;
}>;

/** The page's playback of one model's animation, as its Motion pane runs it. @public */
export type TauViewerPlayback = Readonly<{
  status: 'stopped' | 'playing' | 'paused';
  /** The selected animation; absent for none. */
  animationId?: string | undefined;
  /** Seconds into the animation. */
  time: number;
  /** Playback rate; 1 is real time. */
  speed: number;
}>;

/**
 * A `pose_model` command for the pages that show its model: an animation action, or driver coordinates. `sequence`
 * rises with each command, so a page applies each one once.
 *
 * @public
 */
export type TauViewerPoseCommand = Readonly<{
  sequence: number;
  /** The model the command poses; a page showing another model ignores it. */
  modelId: ViewerModelId;
  animation?:
    | Readonly<{
        id: string;
        action: 'play' | 'pause' | 'seek' | 'reset';
        time?: number | undefined;
        speed?: number | undefined;
      }>
    | undefined;
  /** Driver coordinates in mechanism units. */
  coordinates?: Readonly<Record<string, number>> | undefined;
}>;

/** The fields of a `.tau/workbench` view record a viewer owns besides its camera. @public */
export type TauViewerViewSettings = ViewSettings;

/** The inheritable view leaves a page's person set, keyed by leaf path (`display.grid`, `grid.unit`, ...). @public */
export type TauViewerViewFields = Readonly<Partial<ViewFieldValues>>;

/** Per inheritable leaf, the sequence number of the person's latest command on a page. @public */
export type TauViewerViewFieldSequence = Readonly<Partial<Record<keyof ViewFieldValues, number>>>;

/**
 * The optional {@link TauViewerViewState} fields this server's `app_sync` takes. Its schema is strict, so a page sends
 * one of them only after a sync result listed it: an older server rejects the whole sync otherwise.
 *
 * @public
 */
export const tauViewerAcceptedViewFields = [
  'references',
  'sourceRevision',
  'settings',
  'viewFields',
  'viewFieldSequence',
  'mechanism',
  'playback',
  'coordinates',
] as const;

/** Arguments of `app_sync`. @public */
export type TauViewerSyncInput = Readonly<{
  /** Random id the page picks once. */
  pageId: string;
  /** The last `version` the page saw; 0 at first. */
  version: number;
  /** Whether the page follows `show_model` (a page the person opened does; a card keeps the model it was made for). */
  follow: boolean;
  /** Hold the reply until something changes, at most a few seconds. */
  wait: boolean;
  view?: TauViewerViewState | undefined;
  /**
   * The id of the `tools/call` whose result opened the page (the host's `toolInfo.id`), so a server serving several
   * conversations knows which one the page belongs to; absent for a page the person opened.
   */
  toolCallId?: string | undefined;
}>;

/** Structured result of `app_sync`. @public */
export type TauViewerSyncResult = Readonly<{
  version: number;
  /**
   * A model the page has not seen: the one `show_model` handed over last, for a page that follows, or a newer render of
   * the source the page shows, after its file or parameters changed.
   */
  show?: TauViewerShowResult | undefined;
  /**
   * The live state of each watched source this page shows (or the one `show` hands over), by its project-relative
   * path; absent for a drawn file and from a server older than it.
   */
  status?: Readonly<Record<string, TauViewerEntryStatus>> | undefined;
  /** A capture of this page's view the agent is waiting for. */
  capture?: Readonly<{ requestId: ViewerCaptureId }> | undefined;
  /** The latest `pose_model` command for the pages of this conversation. */
  pose?: TauViewerPoseCommand | undefined;
  /**
   * The optional view fields the server takes ({@link tauViewerAcceptedViewFields}); absent from a server older than
   * them. A page may read names it does not know.
   */
  accepts?: readonly string[] | undefined;
  /**
   * Bumped when the file list of this page's project changes, once a Files pane listed it; the pane lists again when it
   * moves. Absent before then, and from an older server.
   */
  filesVersion?: number | undefined;
}>;

/** Arguments of `app_workbench_state`. @public */
export type TauViewerWorkbenchStateInput = Readonly<{ modelId: ViewerModelId }>;

/**
 * Structured result of `app_workbench_state`: what the project's `.tau/workbench` records keep for the shown model's
 * entry, which the page seeds its viewer from before the first frame, as the Tau app does. Each part is absent when
 * there is no record, or the record is invalid or from a newer Tau.
 *
 * @public
 */
export type TauViewerWorkbenchState = Readonly<{
  /** The view the entry's layout shows first, its camera the active kernel view's when one is selected. */
  view?:
    | Readonly<Omit<WorkbenchView, 'version' | 'entryPath' | 'name' | 'kernelViews' | 'selectedKernelView'>>
    | undefined;
  /** That view's id in `.tau/workbench/views`. */
  viewId?: WorkbenchViewId | undefined;
  /** The entry's component display in `.tau/workbench/entries.json`. */
  components?: Readonly<Pick<ComponentDisplay, 'hidden' | 'isolated'>> | undefined;
}>;

/** One captured image of the live view. @public */
export type TauViewerImage = Readonly<{
  mimeType: 'image/png' | 'image/jpeg';
  data: string;
}>;

/** Arguments of `app_capture_reply`. @public */
export type TauViewerCaptureReplyInput = Readonly<{
  requestId: ViewerCaptureId;
  pageId: string;
  image?: TauViewerImage | undefined;
  /** Why the page could not capture, instead of an image. */
  error?: string | undefined;
}>;

/** Arguments of `view_state`. @public */
export type TauViewerViewStateInput = Readonly<{
  /** Also capture the live view, once its model is drawn. */
  capture?: boolean | undefined;
}>;

/** Structured result of `view_state` (the image travels as an image block). @public */
export type TauViewerViewStateResult = Readonly<{
  view: TauViewerViewState;
  /** Why the capture is missing when one was asked for. */
  captureError?: string | undefined;
}>;

/** Arguments of `pose_model`. @public */
export type TauViewerPoseInput = Readonly<{
  targetFile?: string | undefined;
  animation?: TauViewerPoseCommand['animation'];
  coordinates?: Readonly<Record<string, number>> | undefined;
}>;

/** Structured result of `pose_model`. @public */
export type TauViewerPoseResult = Readonly<{
  model: Readonly<{ path: string; sourceFile?: string | undefined }>;
  mechanism: Readonly<{ joints: number; animations: readonly string[] }>;
  playback: TauViewerPlayback;
  /** Every degree of freedom at the pose, in mechanism units. */
  coordinates: Readonly<Record<string, number>>;
  /** Degrees of freedom clamped to, or outside, their limits. */
  atLimit: readonly string[];
  /** Open viewer pages that apply the pose. */
  viewers: number;
}>;

/** What `initialize` told the server about its client, as far as presentation is concerned. @public */
export type TauViewerClient = Readonly<{
  capabilities?:
    | Readonly<
        Record<string, unknown> & {
          extensions?: Readonly<Record<string, unknown>> | undefined;
        }
      >
    | undefined;
  clientInfo?: Readonly<{ name: string }> | undefined;
}>;

/** The client name Codex's MCP client sends, from the desktop app and the CLI alike. @public */
export const codexClientName = 'codex-mcp-client';

/**
 * Choose the presentation for one client (blueprint D5).
 *
 * The standard capability decides first: only a client declaring the MCP Apps
 * extension with the page's media type gets the page. Codex's desktop app
 * declares it and the Codex CLI does not, so the client name only chooses
 * OpenAI entrypoints over plain inline cards.
 *
 * @param client - The client's `initialize` capabilities and identity.
 * @returns The presentation to use for the session.
 * @public
 *
 * @example <caption>Codex desktop gets the entrypoints</caption>
 * ```typescript
 * import { resolveTauViewerPresentation } from '@taucad/mcp/viewer-protocol';
 *
 * resolveTauViewerPresentation({
 *   capabilities: { extensions: { 'io.modelcontextprotocol/ui': { mimeTypes: ['text/html;profile=mcp-app'] } } },
 *   clientInfo: { name: 'codex-mcp-client' },
 * }); // 'openai'
 * ```
 */
export const resolveTauViewerPresentation = (client: TauViewerClient): TauViewerPresentation => {
  const extension = client.capabilities?.extensions?.[tauViewerUiExtension];
  const mimeTypes =
    typeof extension === 'object' && extension !== null && 'mimeTypes' in extension ? extension.mimeTypes : undefined;
  if (!Array.isArray(mimeTypes) || !mimeTypes.includes(tauViewerResourceMimeType)) {
    return 'text';
  }
  return client.clientInfo?.name === codexClientName ? 'openai' : 'inline';
};

/**
 * The `ui://` URI of one build of the page.
 *
 * Hosts cache a resource by its URI, so the URI carries the page's digest and
 * a new build is a new resource (blueprint D2).
 *
 * @param sha256 - Hex SHA-256 of the page's HTML.
 * @returns `ui://tau/<first 16 hex digits>/app.html`.
 * @public
 */
export const tauViewerResourceUri = (sha256: string): string => `ui://tau/${sha256.slice(0, 16)}/app.html`;

/**
 * What `app_share_link` answers: the shown model's project as the deterministic portable share ZIP
 * (`@taucad/project-core/share-artifact`), base64url. The page makes the direct link from it, and seals it under a
 * password itself, so a password never reaches the server.
 * @public
 */
export type TauViewerDirectShare = Readonly<{
  kind: 'direct';
  /** The Tau web origin the link opens on. */
  origin: string;
  /** The entry the link opens, project-relative; the packed `tau.json` names it as the main entry. */
  entryPath: string;
  /** The portable share ZIP, base64url. */
  encodedArchive: string;
  /** How the files were chosen: the runtime's source closure of the entry. */
  closure: 'runtime';
  fileCount: number;
  uncompressedBytes: number;
  archiveBytes: number;
  /** Non-blocking diagnostics safe to show the person sharing. */
  warnings: ReadonlyArray<Readonly<{ code: string; message: string }>>;
}>;
