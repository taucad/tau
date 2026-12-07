import { afterEach, describe, expect, it } from 'vitest';
import { resolveCameraControlProps } from '#graphics/three/controls/camera-controls-feel.js';
import { readCamera, startNavigableViewer } from '#graphics/three/adapters/controls-adapter.test-utils.js';
import type { NavigableViewer } from '#graphics/three/adapters/controls-adapter.test-utils.js';

/*
 * Frame demand (research: touch-orbit redundant frame). The canvas renders on demand, so every frame is one the
 * controls adapter asked for. A frame is owed only for a pose the canvas has not drawn yet: a change made outside the
 * frame (a pointer step, a navigation key, a presented pose), or motion that is still under way when the frame's own
 * controls step ends. The step the frame runs is drawn by that same frame, so it must never ask for another one.
 */

const viewers: NavigableViewer[] = [];

/** A viewer whose controls take the viewer's feel, as `ViewerCameraControls` applies it, at rest with no frame owed. */
const startSettledViewer = (): NavigableViewer => {
  const viewer = startNavigableViewer();
  viewers.push(viewer);
  Object.assign(viewer.controls, resolveCameraControlProps({ enablePan: true, enableZoom: true }));
  drainFrames(viewer);
  return viewer;
};

/** Renders every frame the demand loop owes, bounded so a runaway loop fails instead of hanging. */
const drainFrames = (viewer: NavigableViewer, limit = 600): number => {
  let rendered = 0;
  while (viewer.owedFrames() > 0 && rendered < limit) {
    viewer.renderFrame();
    rendered += 1;
  }
  return rendered;
};

describe('controls adapter frame demand', () => {
  afterEach(() => {
    for (const viewer of viewers.splice(0)) {
      viewer.stop();
    }
  });

  it('draws a drag step in exactly one frame: the frame that draws it owes no other', () => {
    const viewer = startSettledViewer();
    const before = readCamera(viewer);

    // One pointer move of a one-finger orbit, as `camera-controls` applies it between frames.
    void viewer.controls.rotate(0.2, 0.05, true);
    expect(viewer.owedFrames()).toBe(1);

    viewer.renderFrame();
    expect(readCamera(viewer).azimuth).toBeCloseTo(before.azimuth + 0.2, 4);
    expect(viewer.owedFrames()).toBe(0);
  });

  it('draws a held orbit at one frame per pointer step', () => {
    const viewer = startSettledViewer();

    let rendered = 0;
    for (let step = 0; step < 30; step += 1) {
      void viewer.controls.rotate(0.01, 0, true);
      rendered += drainFrames(viewer);
    }

    expect(rendered).toBe(30);
  });

  it('retargets the retained consumers to each step inside the frame that draws it', () => {
    const viewer = startSettledViewer();
    const seen: Array<Readonly<{ revision: number; inFrame: boolean }>> = [];
    let inFrame = false;
    viewer.consumers.add((_camera, snapshot) => {
      seen.push({ revision: snapshot.revision, inFrame });
    });

    for (let step = 0; step < 3; step += 1) {
      void viewer.controls.rotate(0.05, 0, true);
      inFrame = true;
      viewer.renderFrame();
      inFrame = false;
      expect(viewer.owedFrames()).toBe(0);
    }

    // One presented change per step, each taken while its frame was drawing: the consumer's change is that frame's.
    expect(seen).toHaveLength(3);
    expect(seen.every((entry) => entry.inFrame)).toBe(true);
    expect(new Set(seen.map((entry) => entry.revision)).size).toBe(3);
  });

  it('keeps the grid through a held orbit: turning about the target changes no visible span', () => {
    const viewer = startSettledViewer();
    const { cameraVisibleSpan, gridSizes } = viewer.graphics.getSnapshot().context;

    for (let step = 0; step < 60; step += 1) {
      void viewer.controls.rotate(0.037, 0.011 * Math.sin(step), true);
      drainFrames(viewer);
    }

    // The span is re-derived from each pose, with float noise; a noise-only change would re-render the grid through
    // React and ask for a frame from outside the one that drew the pose.
    const after = viewer.graphics.getSnapshot().context;
    expect(after.cameraVisibleSpan).toBe(cameraVisibleSpan);
    expect(after.gridSizes).toBe(gridSizes);
  });

  it('keeps asking for frames while a damped transition moves, and stops when it rests', () => {
    const viewer = startSettledViewer();
    viewer.controls.smoothTime = 0.25;
    const before = readCamera(viewer);

    void viewer.controls.rotate(0.5, 0, true);
    const rendered = drainFrames(viewer);

    expect(rendered).toBeGreaterThan(1);
    expect(rendered).toBeLessThan(600);
    expect(readCamera(viewer).azimuth).toBeCloseTo(before.azimuth + 0.5, 3);
  });

  it('keeps asking for frames while a damped zoom moves, and stops when it rests', () => {
    const viewer = startSettledViewer();
    viewer.controls.smoothTime = 0.25;

    void viewer.controls.zoomTo(2, true);
    const rendered = drainFrames(viewer);

    expect(rendered).toBeGreaterThan(1);
    expect(rendered).toBeLessThan(600);
    expect(viewer.controls.camera.zoom).toBeCloseTo(2, 3);
  });

  it('draws a navigation key step in one frame', () => {
    const viewer = startSettledViewer();
    const before = readCamera(viewer);

    viewer.graphics.send({ type: 'navigateCamera', step: { kind: 'orbit', direction: 'left' } });
    const rendered = drainFrames(viewer);

    expect(rendered).toBe(1);
    expect(readCamera(viewer).azimuth).not.toBeCloseTo(before.azimuth, 6);
  });
});
