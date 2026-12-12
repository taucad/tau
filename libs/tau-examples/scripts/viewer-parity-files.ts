/**
 * Viewer parity file layout, shared by the viewer references, the WASM pass in Chromium and the Node gate. No imports:
 * the gate's config loads it before any workspace package.
 */

/** A nanoraster build the gate renders through. @public */
export type ViewerParityBackend = 'native' | 'wasm';

/** Every nanoraster build the gate renders through: the native addon (desktop, CLI, MCP) and WASM (the web app). */
export const viewerParityBackends: readonly ViewerParityBackend[] = ['native', 'wasm'];

/**
 * A viewer reference frame: the scene (backdrop and ground, as the page shows it) with ambient occlusion on or off, or
 * the coverage frame (ground off, transparent canvas), whose alpha is the model's coverage.
 *
 * @public
 */
export type ViewerParityFrame = 'ao-on' | 'ao-off' | 'coverage';

/** The scene frames, scored in this order. @public */
export const viewerParitySceneFrames = ['ao-on', 'ao-off'] as const satisfies readonly ViewerParityFrame[];

/**
 * File name of a viewer reference's metadata (camera, size, backend) in a fixture's reference directory; the frame is
 * the PNG of the same stem.
 *
 * @param frame - The reference frame.
 * @returns The JSON file name.
 */
export const viewerParityReferenceName = (frame: ViewerParityFrame): string => `viewer.webgpu.${frame}.json`;

/**
 * File name of a nanoraster coverage render (ground and backdrop off) in a fixture's output directory. Each build's
 * scores mask with its own coverage, so geometry only one build draws stays in that build's mask.
 *
 * @param backend - The nanoraster build.
 * @returns The PNG file name.
 */
export const viewerParityCoverageRenderName = (backend: ViewerParityBackend): string =>
  `nanoraster.${backend}.coverage.png`;

/**
 * File name of a nanoraster render in a fixture's output directory.
 *
 * @param backend - The nanoraster build.
 * @param ao - Whether ambient occlusion is on.
 * @returns The PNG file name.
 */
export const viewerParityRenderName = (backend: ViewerParityBackend, ao: boolean): string =>
  `nanoraster.${backend}.${ao ? 'ao-on' : 'ao-off'}.png`;

/** File name of the WASM pass's record (nanoraster source, adapter, browser) in a fixture's output directory. */
export const viewerParityWasmRecordName = 'nanoraster.wasm.json';
