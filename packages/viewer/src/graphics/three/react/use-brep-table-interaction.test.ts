import { renderHook } from '@testing-library/react';
import { Group, Scene } from 'three';
import { describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';
import type { BrepTableEdges } from '#graphics/three/materials/brep-table-edges.js';
import { useBrepTableInteraction } from '#graphics/three/react/use-brep-table-interaction.js';
import type { ShownBrepTable } from '#graphics/three/react/use-brep-table-interaction.js';

const stage = vi.hoisted((): { state: unknown; edges: unknown } => ({ state: undefined, edges: undefined }));
vi.mock('@react-three/fiber', async (importActual) => ({
  ...(await importActual<Record<string, unknown>>()),
  useThree: (select: (state: unknown) => unknown) => select(stage.state),
  useFrame: () => undefined,
}));
vi.mock('#environment/viewer-environment.jsx', async (importActual) => ({
  ...(await importActual<Record<string, unknown>>()),
  useViewerEnvironment: () => ({ colorScheme: 'light' }),
}));
vi.mock('#hooks/use-graphics.jsx', async (importActual) => ({
  ...(await importActual<Record<string, unknown>>()),
  useGraphics: () => ({ send: vi.fn<() => void>() }),
  useGraphicsSelector: () => false,
  useKinematicsSelector: () => [],
  useModelInteractionSelector: () => ({ hiddenComponentIds: [], isolatedComponentIds: [], selectedComponentIds: [] }),
}));
vi.mock('#graphics/three/react/use-model-gpu-pick.js', () => ({ useModelGpuPick: () => ({ pick: vi.fn() }) }));
vi.mock('#graphics/three/use-section-view.js', () => ({ useSectionPieces: () => [] }));
vi.mock('#graphics/three/react/section-clipping-group.jsx', () => ({ useSectionClip: () => undefined }));
vi.mock('#graphics/three/materials/brep-table-component-meshes.js', () => ({
  createBrepTableComponentMeshes: () => ({ empty: [], of: () => [], withEachSet: () => [], follow: () => undefined }),
}));
vi.mock('#graphics/three/materials/brep-table-edges.js', () => ({ createBrepTableEdges: () => stage.edges }));

describe('useBrepTableInteraction', () => {
  it('should search the edges of a table with a program, end the search while the table is replaced, and search again if it stays', () => {
    const calls: string[] = [];
    stage.state = { scene: new Scene(), invalidate: () => undefined, get: () => undefined };
    stage.edges = mock<BrepTableEdges>({
      group: new Group(),
      prepare: () => calls.push('prepare'),
      abandon: () => calls.push('abandon'),
    });
    const shown = {
      presenter: {
        mesh: {},
        freeformMeshes: [],
        setHiddenInstances: () => undefined,
        setOpacities: () => undefined,
        setMatcap: () => undefined,
      },
      pack: {},
      components: { componentIds: new Map(), manifest: {} },
      programOutputs: [],
    } as unknown as ShownBrepTable;
    const groupRef = { current: new Group() };
    const { rerender, unmount } = renderHook(
      ({ isReplaced }) =>
        useBrepTableInteraction({
          shown,
          isReplaced,
          groupRef,
          unitId: 'unit',
          enableSurfaces: true,
          enableLines: true,
          enableMatcap: false,
          onPrimaryPointerDown: vi.fn(),
        }),
      { initialProps: { isReplaced: false } },
    );
    expect(calls).toEqual(['prepare']);
    rerender({ isReplaced: true });
    expect(calls).toEqual(['prepare', 'abandon']);
    rerender({ isReplaced: false });
    expect(calls).toEqual(['prepare', 'abandon', 'prepare']);
    unmount();
  });
});
