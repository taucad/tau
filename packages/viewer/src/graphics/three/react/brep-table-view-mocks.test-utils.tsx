/*
 * What brep-table-view.test-utils.tsx has mocked in the production viewer, as factories for a test file's own `vi.mock`,
 * and what the mocks share with it. Nothing imported here may load a mocked module: its factory would wait for itself.
 */
import { useFrame } from '@react-three/fiber';
import type { RootState } from '@react-three/fiber';
import type { ComponentProps } from 'react';
import { inject } from 'vitest';
import { installRendererOutput } from '@taucad/runtime-testing/browser/three-renderer-output';
import { createBrepTablePreviewSource } from '#graphics/three/materials/brep-table-preview-source.js';
import type * as tableMeshModule from '#graphics/three/react/brep-table-mesh.jsx';
import type * as rendererModule from '#graphics/three/renderer.js';
import type * as threeContextModule from '#graphics/three/three-context.jsx';

/** The viewer on the page: its last frame's state, its frames so far, and what is to run after the next one. */
export const probe: { state?: RootState; frames: number; captureFrame?: () => Promise<void> } = { frames: 0 };

/** The host's drag feeds the viewer's own preview (W43); the tests hand the table view this source of theirs. */
export const preview = createBrepTablePreviewSource();

function FrameProbe(): undefined {
  useFrame((current) => {
    probe.state = current;
    probe.frames += 1;
    const requested = probe.captureFrame;
    probe.captureFrame = undefined;
    if (requested) {
      void requested();
    }
  }, 4);
  return undefined;
}

/** `#graphics/three/renderer.js`, whose output can be read back. */
export const readableRenderer = (actual: typeof rendererModule): Readonly<Record<string, unknown>> => ({
  ...actual,
  createRenderer: async (...args: Parameters<typeof actual.createRenderer>) => {
    const renderer = await actual.createRenderer(...args);
    installRendererOutput(renderer, inject('webGpuProfile'));
    return renderer;
  },
});

/** `#graphics/three/three-context.jsx`, with the probe among its children. */
export const probedThreeContext = (actual: typeof threeContextModule): typeof threeContextModule => ({
  ...actual,
  ThreeProvider: (props: ComponentProps<typeof actual.ThreeProvider>): React.JSX.Element => (
    <actual.ThreeProvider {...props}>
      {props.children}
      <FrameProbe />
    </actual.ThreeProvider>
  ),
});

/** `#graphics/three/react/brep-table-mesh.jsx`, whose table takes its preview from `preview`. */
export const previewedTableMesh = (actual: typeof tableMeshModule): typeof tableMeshModule => ({
  ...actual,
  BrepTableMesh: (props: ComponentProps<typeof actual.BrepTableMesh>): React.JSX.Element => (
    <actual.BrepTableMesh {...props} preview={preview} />
  ),
});
