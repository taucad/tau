import '#test/browser.css';
import { cleanup, render } from '@testing-library/react';
import type { ReactNode } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import type { RootState } from '@react-three/fiber';
import * as THREE from 'three';
import { createActor, createAsyncLogic } from 'xstate';
import { expect, inject, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { electricalNetIdSchema, electricalPourIdSchema } from '@taucad/electrical';
import type { TauElectricalPayload } from '@taucad/electrical';
import { tauElectricalExtension } from '@taucad/types/constants';
import drawing from '#graphics/svg/fixtures/pcb-electrical.svg?raw';
import { readGltfElectrical } from '#graphics/metadata/electrical-manifest.js';
import { createElectricalBoardFrame } from '#graphics/three/electrical-board-frame.js';
import { ElectricalEmphasisOverlay } from '#graphics/three/react/electrical-emphasis-overlay.jsx';
import type { ElectricalEmphasisState } from '#graphics/three/react/electrical-emphasis-overlay.jsx';
import type { PostProcessingSettings } from '#graphics/three/post-processing-settings.js';
import { GraphicsProvider } from '#hooks/use-graphics.jsx';
import { defaultViewerEnvironment, ViewerEnvironmentProvider } from '#environment/viewer-environment.jsx';
import { graphicsMachine } from '#machines/graphics.machine.js';
import { ThreeCanvasInstance } from '#graphics/three/three-canvas-instance.jsx';
import type * as rendererModule from '#graphics/three/renderer.js';
import {
  captureRendererOutput,
  disposeRendererOutput,
  installRendererOutput,
} from '@taucad/runtime-testing/browser/three-renderer-output';

vi.mock('#graphics/three/renderer.js', async (importOriginal) => {
  const actual = await importOriginal<typeof rendererModule>();
  return {
    ...actual,
    createRenderer: async (...args: Parameters<typeof actual.createRenderer>) => {
      const renderer = await actual.createRenderer(...args);
      installRendererOutput(renderer, inject('webGpuProfile'));
      return renderer;
    },
  };
});

const yUpBinding = [-1, 0, 0, 0, 0, 0, 1, 0, 0, 1, 0, 0, 0, 0, 0, 1];
const jstDocument = (): TauElectricalPayload => {
  const parsed = new DOMParser().parseFromString(drawing, 'image/svg+xml');
  const text = parsed.querySelector('metadata[data-tau-electrical]')?.textContent ?? '';
  const bin = new TextEncoder().encode(text);
  return readGltfElectrical({
    json: {
      bufferViews: [{ byteOffset: 0, byteLength: bin.byteLength }],
      extensions: {
        [tauElectricalExtension]: {
          schemaVersion: 1,
          payloadBufferView: 0,
          boards: { 'board:0': { node: 0, matrix: yUpBinding } },
        },
      },
    },
    bin,
  })!;
};

type Capture = Readonly<{
  pixels: Uint8ClampedArray;
  width: number;
  height: number;
}>;

/** One frame of the JST board seen from below, its bottom pour inspected as `emphasis` says, with or without AO. */
const capture = async (
  emphasis: ElectricalEmphasisState,
  displayMode: PostProcessingSettings['displayMode'],
): Promise<Capture> => {
  await page.viewport(800, 600);
  const document = jstDocument();
  const scene = new THREE.Group();
  const node = new THREE.Group();
  const outline = document.boards[0]!.outline[0]!;
  const xs = outline.filter((_, index) => index % 2 === 0);
  const ys = outline.filter((_, index) => index % 2 === 1);
  const [w, h] = [Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)];
  const [cx, cy] = [(Math.max(...xs) + Math.min(...xs)) / 2, (Math.max(...ys) + Math.min(...ys)) / 2];
  const slab = new THREE.Mesh(
    new THREE.BoxGeometry(w, document.boards[0]!.thickness, h),
    // oxlint-disable-next-line tau-lint/no-hardcoded-color -- Test geometry colour, read back as pixels, not UI styling.
    new THREE.MeshStandardMaterial({ color: 0x2a_6b_3c, roughness: 0.6 }),
  );
  slab.position.set(-cx, 0, cy);
  node.add(slab);
  scene.add(node);
  scene.updateMatrixWorld(true);
  const frame = createElectricalBoardFrame({
    document,
    scene,
    associations: new Map([[node, { nodes: 0 }]]),
  })!;
  const span = Math.max(w, h) * 1.2;
  const actor = createActor(
    graphicsMachine.provide({
      actors: { probeWebGpu: createAsyncLogic({ run: async () => true }) },
    }),
    {
      input: {
        camera: {
          cameraFovAngle: 0,
          cameraView: {
            frameId: 'tau:root',
            target: [-cx, 0, cy],
            direction: [0.3, -1, 0.5],
            up: [0, 0, -1],
            verticalSpan: span,
            perspectiveZoom: 1,
          },
        },
      },
    },
  ).start();
  let state: RootState | undefined;
  let pending: Promise<void> | undefined;
  let pixels: Uint8ClampedArray | undefined;
  let captured = 0;
  let retired = false;
  const Probe = (): ReactNode => {
    state = useThree();
    useFrame((current) => {
      state = current;
      if (!pending && !retired) {
        pending = (async () => {
          try {
            pixels = await captureRendererOutput(current.gl);
            captured++;
          } finally {
            pending = undefined;
          }
        })();
      }
    }, 4);
    return null;
  };
  try {
    render(
      <div style={{ width: 800, height: 600 }}>
        <ViewerEnvironmentProvider
          value={{
            ...defaultViewerEnvironment,
            renderTierOverride: { features: { ambientOcclusion: true } },
          }}
        >
          <GraphicsProvider graphicsRef={actor}>
            <ThreeCanvasInstance
              graphicsBackend='webgpu'
              upDirection='y'
              postProcessingSettings={{ displayMode, radiusCssPixels: 24 }}
              onRetry={() => undefined}
            >
              <ambientLight intensity={1.5} />
              <directionalLight position={[1, 3, 2]} intensity={1.5} />
              <directionalLight position={[1, -3, 2]} intensity={1.5} />
              <primitive object={scene} />
              <ElectricalEmphasisOverlay document={document} frame={frame} visible state={emphasis} />
              <Probe />
            </ThreeCanvasInstance>
          </GraphicsProvider>
        </ViewerEnvironmentProvider>
      </div>,
    );
    await vi.waitFor(
      () => {
        if (!pending && captured < 6) {
          state?.advance(performance.now(), true);
        }
        expect(captured).toBeGreaterThanOrEqual(6);
      },
      { timeout: 45_000 },
    );
    retired = true;
    await pending;
    const { width, height } = state!.gl.domElement;
    return { pixels: new Uint8ClampedArray(pixels!), width, height };
  } finally {
    retired = true;
    await pending;
    if (state) {
      await disposeRendererOutput(state.gl);
    }
    cleanup();
    actor.stop();
  }
};

/** Mean of each channel over the middle of the frame, where the board's bottom face fills every pixel. */
const meanOfBoard = ({ pixels, width, height }: Capture): number[] => {
  const sums = [0, 0, 0];
  let count = 0;
  for (let y = Math.round(height * 0.4); y < Math.round(height * 0.6); y++) {
    for (let x = Math.round(width * 0.45); x < Math.round(width * 0.55); x++) {
      for (const channel of [0, 1, 2]) {
        sums[channel]! += pixels[(y * width + x) * 4 + channel]!;
      }
      count++;
    }
  }
  return sums.map((sum) => sum / count);
};

const pour = electricalPourIdSchema.parse('pour:0');
const idle: ElectricalEmphasisState = {
  highlightedNetIds: [],
  selectedFeatureId: undefined,
  hoveredFeatureId: undefined,
};

/*
 * The board's tints once drew in the model's pass, writing depth and a normal the AO pass read: a flat tint over the
 * board, seen from below, turned its whole pour black. They now draw after the frame, and hover is an outline.
 */
it.each([
  ['hovered', { ...idle, hoveredFeatureId: pour }],
  ['selected', { ...idle, selectedFeatureId: pour }],
  ['net-highlighted', { ...idle, highlightedNetIds: [electricalNetIdSchema.parse('net:GND')] }],
] as const)('should leave a %s bottom pour out of ambient occlusion', async (_name, state) => {
  const withAo = meanOfBoard(await capture(state, 'combined'));
  const withoutAo = meanOfBoard(await capture(state, 'no-ao'));
  const diagnostic = JSON.stringify({ withAo, withoutAo });
  for (const channel of [0, 1, 2]) {
    expect(Math.abs(withAo[channel]! - withoutAo[channel]!), diagnostic).toBeLessThan(6);
  }
});

/** How far the board's middle moved between two frames, summed over the channels. */
const shift = (before: Capture, after: Capture): number => {
  const [a, b] = [meanOfBoard(before), meanOfBoard(after)];
  return [0, 1, 2].reduce((sum, channel) => sum + Math.abs(b[channel]! - a[channel]!), 0);
};

it('should mark a hovered pour with a faint glow and its outline, far below the selected wash', async () => {
  const bare = await capture(idle, 'no-ao');
  const hovered = await capture({ ...idle, hoveredFeatureId: pour }, 'no-ao');
  const selected = await capture({ ...idle, selectedFeatureId: pour }, 'no-ao');
  const [hoverShift, selectShift] = [shift(bare, hovered), shift(bare, selected)];
  const diagnostic = JSON.stringify({ hoverShift, selectShift });
  // Seen, but subtle: a hovered pour brightens a little; the selection wash moves the board at least twice as far, outlines and all.
  expect(hoverShift, diagnostic).toBeGreaterThan(4);
  expect(hoverShift, diagnostic).toBeLessThan(selectShift * 0.5);
  // It only ever brightens: no channel of the hovered board is darker than the bare one.
  const [plain, glowing] = [meanOfBoard(bare), meanOfBoard(hovered)];
  for (const channel of [0, 1, 2]) {
    expect(glowing[channel]!, diagnostic).toBeGreaterThanOrEqual(plain[channel]! - 1);
  }
});
