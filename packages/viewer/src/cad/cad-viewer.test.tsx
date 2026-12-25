import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createFieldRender } from '@taucad/field-core';
import { CadViewer } from '#cad/cad-viewer.jsx';
import { readFieldProgram } from '@taucad/runtime';
import type { Artifact, FieldArtifact } from '@taucad/runtime';
import { holdFieldOnScreen, quarantineFieldsOnScreen } from '#graphics/three/materials/field-guards.js';

/** Mounts of the canvas: a remount would rebuild the WebGPU renderer and the field presenter. */
const canvasMounts = vi.hoisted(() => ({ count: 0 }));

const graphics = vi.hoisted(() => ({
  send: vi.fn(),
  context: { webGpuAvailable: false, gltfPresentation: { requestedRevision: 0 } },
  probing: true,
  backend: 'webgpu' as 'webgpu' | 'webgl',
}));

vi.mock('#hooks/use-graphics.jsx', () => ({
  useGraphics: () => ({ send: graphics.send }),
  useGraphicsSelector: (
    selector: (state: { context: typeof graphics.context; hasTag: (tag: string) => boolean }) => unknown,
  ) => selector({ context: graphics.context, hasTag: (tag) => tag === 'backend-probing' && graphics.probing }),
}));

vi.mock('#environment/viewer-environment.jsx', () => ({
  useViewerEnvironment: () => ({ graphicsBackend: graphics.backend }),
}));

vi.mock('#graphics/three/three-context.jsx', async () => {
  const { useEffect } = await import('react');
  return {
    ThreeProvider: ({
      graphicsBackend,
      children,
    }: {
      readonly graphicsBackend: string;
      readonly children?: React.ReactNode;
    }) => {
      useEffect(() => {
        canvasMounts.count += 1;
      }, []);
      return (
        <div role='img' aria-label={`Canvas on ${graphicsBackend}`}>
          {children}
        </div>
      );
    },
  };
});

vi.mock('#graphics/svg/svg-viewer.jsx', () => ({
  SvgViewer: () => <div role='img' aria-label='SVG drawing' />,
}));

vi.mock('#graphics/three/react/gltf-mesh.jsx', () => ({ GltfMesh: () => null }));

const fieldMesh = vi.hoisted(() => ({
  backendUnsupported: false,
  /** The last `onGpuIssues` the mesh was given, so a test can report after the canvas is up. */
  reportGpuIssues: undefined as
    | undefined
    | ((report: {
        moduleHash: string;
        issues: Array<{ code: 'SHADER_INVALID'; severity: 'error'; message: string; file?: string; line?: number }>;
      }) => void),
  /** The GPU's issues the mesh reports for the module it is given. */
  issues: undefined as
    | undefined
    | Array<{ code: 'SHADER_INVALID'; severity: 'error'; message: string; file?: string; line?: number }>,
}));

vi.mock('#graphics/three/react/field-mesh.jsx', async () => {
  const { useEffect } = await import('react');
  return {
    // The real mesh reports a canvas that started on WebGL though the probe found an adapter.
    FieldMesh: ({
      artifact,
      onBackendUnsupported,
      onGpuIssues,
    }: {
      readonly artifact: { readonly content: string };
      readonly onBackendUnsupported?: () => void;
      readonly onGpuIssues?: (report: { moduleHash: string; issues: NonNullable<typeof fieldMesh.issues> }) => void;
    }) => {
      // The viewer narrows a new artifact object every render; the content is the field's identity.
      const { content } = artifact;
      fieldMesh.reportGpuIssues = onGpuIssues;
      useEffect(() => {
        if (fieldMesh.backendUnsupported) {
          onBackendUnsupported?.();
        }
        if (fieldMesh.issues) {
          onGpuIssues?.({
            moduleHash: (JSON.parse(content) as { module: { hash: string } }).module.hash,
            issues: fieldMesh.issues,
          });
        }
      }, [content, onBackendUnsupported, onGpuIssues]);
      return null;
    },
  };
});

const brepTableMesh = vi.hoisted(() => ({
  warm: vi.fn<() => void>(),
  /** Whether the host carries the table presenter (`false` in a mesh-only build such as the agent plugin's page). */
  hasPresenter: true,
  backendUnsupported: false,
  /** The refusal the mesh reports for the table it is given. */
  refusal: undefined as undefined | { code: string; detail: string; message: string; issues: readonly unknown[] },
  /** The parts the mesh reports as cut and not closed. */
  uncappedParts: [] as readonly string[],
}));

vi.mock('#graphics/three/react/brep-table-mesh.jsx', async () => {
  const { useEffect } = await import('react');
  return {
    get hasBrepTablePresenter() {
      return brepTableMesh.hasPresenter;
    },
    warmBrepTables: brepTableMesh.warm,
    BrepTableMesh: ({
      artifact,
      onBackendUnsupported,
      onRefusal,
      onUncappedParts,
    }: {
      readonly artifact: { readonly content: Uint8Array<ArrayBuffer> };
      readonly onUncappedParts?: (names: readonly string[]) => void;
      readonly onBackendUnsupported?: () => void;
      readonly onRefusal?: (refusal: typeof brepTableMesh.refusal, content: Uint8Array<ArrayBuffer>) => void;
    }) => {
      const { content } = artifact;
      useEffect(() => {
        if (brepTableMesh.backendUnsupported) {
          onBackendUnsupported?.();
        }
        onRefusal?.(brepTableMesh.refusal, content);
        onUncappedParts?.(brepTableMesh.uncappedParts);
        // The real mesh reports once for each table's bytes.
        // oxlint-disable-next-line react-hooks/exhaustive-deps -- keyed by the table's bytes alone.
      }, [content]);
      return <div role='img' aria-label='BRep table' />;
    },
  };
});

/** A `brep-table` artifact: the runtime admits it by its `TFT1` prefix; the viewer's mesh validates the rest. */
const createTableArtifact = (): Artifact =>
  ({
    mimeType: 'model/vnd.tau.brep-table',
    content: Uint8Array.from({ length: 16 }, (_, index) => [0x54, 0x46, 0x54, 0x31, 1][index] ?? 0),
  }) as unknown as Artifact;

const fieldArtifact = {
  mimeType: 'model/vnd.tau.field+json',
  content: createFieldRender({
    code: 'fn m_field(p: vec3f) -> f32 { return length(p) - 10.0; }',
    entries: { field: 'm_field' },
    uniforms: [],
    bounds: { min: [-10, -10, -10], max: [10, 10, 10] },
    part: { id: 'ball', name: 'Ball' },
  }).content,
} as unknown as Artifact;

const otherFieldArtifact = {
  mimeType: 'model/vnd.tau.field+json',
  content: createFieldRender({
    code: 'fn m_field(p: vec3f) -> f32 { return length(p) - 12.0; }',
    entries: { field: 'm_field' },
    uniforms: [],
    bounds: { min: [-12, -12, -12], max: [12, 12, 12] },
    part: { id: 'ball', name: 'Ball' },
    sources: [{ file: 'ball.wgsl', line: 1, at: 1, count: 1 }],
  }).content,
} as unknown as Artifact;

const canvasEvents = (): string[] =>
  (graphics.send.mock.calls as Array<[{ type: string }]>).map(([event]) => event.type);

describe('CadViewer capability wait', () => {
  beforeEach(() => {
    graphics.send.mockClear();
    graphics.context = { webGpuAvailable: false, gltfPresentation: { requestedRevision: 0 } };
    graphics.probing = true;
    graphics.backend = 'webgpu';
    fieldMesh.backendUnsupported = false;
    fieldMesh.issues = undefined;
    fieldMesh.reportGpuIssues = undefined;
    brepTableMesh.warm.mockClear();
    brepTableMesh.hasPresenter = true;
    brepTableMesh.backendUnsupported = false;
    brepTableMesh.refusal = undefined;
    brepTableMesh.uncappedParts = [];
    canvasMounts.count = 0;
  });

  it('should mount no canvas while the WebGPU probe runs, and keep the stage waiting meanwhile', () => {
    const view = render(<CadViewer />);

    expect(screen.queryByRole('img')).toBeNull();
    // The placeholder attaches a canvas actor that never hosts a renderer, so the stage waits.
    expect(canvasEvents()).toEqual(['canvasAttached']);
    expect(graphics.send).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'placeholder' }));

    view.unmount();
    expect(canvasEvents()).toEqual(['canvasAttached', 'canvasDetached']);
    const [[mounted], [unmounted]] = graphics.send.mock.calls as [[{ canvasId: string }], [{ canvasId: string }]];
    expect(unmounted.canvasId).toBe(mounted.canvasId);
  });

  it('should mount once, on WebGPU, when the probe finds an adapter', () => {
    graphics.context = { ...graphics.context, webGpuAvailable: true };
    graphics.probing = false;
    render(<CadViewer />);

    expect(screen.getByRole('img', { name: 'Canvas on webgpu' })).toBeInTheDocument();
  });

  it('should mount on WebGL when the probe finds no adapter, fails or runs out of time', () => {
    graphics.probing = false;
    render(<CadViewer />);

    expect(screen.getByRole('img', { name: 'Canvas on webgl' })).toBeInTheDocument();
  });

  it('should not wait on the probe when WebGL is preferred', () => {
    graphics.backend = 'webgl';
    render(<CadViewer />);

    expect(screen.getByRole('img', { name: 'Canvas on webgl' })).toBeInTheDocument();
  });

  it('should show an SVG drawing without waiting on the probe', () => {
    const artifact = { mimeType: 'image/svg+xml', content: '<svg />' } as unknown as Artifact;
    render(<CadViewer artifact={artifact} />);

    expect(screen.getByRole('img', { name: 'SVG drawing' })).toBeInTheDocument();
    expect(graphics.send).not.toHaveBeenCalled();
  });

  it('should draw a field artifact in the canvas on WebGPU', () => {
    graphics.context = { ...graphics.context, webGpuAvailable: true };
    graphics.probing = false;
    render(<CadViewer artifact={fieldArtifact} />);

    expect(screen.getByRole('img', { name: 'Canvas on webgpu' })).toBeInTheDocument();
  });

  it('should say a field needs WebGPU when the viewer runs on WebGL', () => {
    graphics.probing = false;
    render(<CadViewer artifact={fieldArtifact} />);

    expect(screen.getByRole('status')).toHaveTextContent('This model draws as a GPU field, which needs WebGPU.');
    expect(screen.queryByRole('img')).toBeNull();
  });

  it('should say a field needs WebGPU when the canvas started on WebGL though the probe found an adapter', () => {
    graphics.context = { ...graphics.context, webGpuAvailable: true };
    graphics.probing = false;
    fieldMesh.backendUnsupported = true;
    render(<CadViewer artifact={fieldArtifact} />);

    expect(screen.getByRole('status')).toHaveTextContent('This model draws as a GPU field, which needs WebGPU.');
  });

  it('should ask the canvas again for another field after one canvas started on WebGL', () => {
    graphics.context = { ...graphics.context, webGpuAvailable: true };
    graphics.probing = false;
    fieldMesh.backendUnsupported = true;
    const { rerender } = render(<CadViewer artifact={fieldArtifact} />);
    expect(screen.getByRole('status')).toHaveTextContent('This model draws as a GPU field, which needs WebGPU.');

    fieldMesh.backendUnsupported = false;
    rerender(<CadViewer artifact={otherFieldArtifact} />);
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.getByRole('img', { name: 'Canvas on webgpu' })).toBeInTheDocument();
  });

  it('should say why a field did not change when the GPU refused its module, on the author’s line', () => {
    graphics.context = { ...graphics.context, webGpuAvailable: true };
    graphics.probing = false;
    fieldMesh.issues = [
      {
        code: 'SHADER_INVALID',
        severity: 'error',
        message: "unresolved value 'm_missing'",
        file: 'ball.wgsl',
        line: 1,
      },
    ];
    const { rerender } = render(<CadViewer artifact={otherFieldArtifact} />);
    fieldMesh.issues = undefined;

    expect(screen.getByRole('img', { name: 'Canvas on webgpu' })).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent(
      "The GPU refused this version of the field: unresolved value 'm_missing' (ball.wgsl, line 1).",
    );
    // A new module is a new attempt; the refusal belonged to the one before.
    rerender(<CadViewer artifact={fieldArtifact} />);
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('should keep the canvas mounted when a refusal arrives and when it clears', () => {
    graphics.context = { ...graphics.context, webGpuAvailable: true };
    graphics.probing = false;
    render(<CadViewer artifact={otherFieldArtifact} />);
    const canvas = screen.getByRole('img', { name: 'Canvas on webgpu' });
    expect(canvasMounts.count).toBe(1);

    const moduleHash = readFieldProgram(otherFieldArtifact as FieldArtifact).module.hash;
    act(() => {
      fieldMesh.reportGpuIssues?.({
        moduleHash,
        issues: [{ code: 'SHADER_INVALID', severity: 'error', message: "unresolved value 'm_missing'" }],
      });
    });
    expect(screen.getByRole('status')).toHaveTextContent('The GPU refused this version of the field');
    act(() => {
      fieldMesh.reportGpuIssues?.({ moduleHash, issues: [] });
    });
    expect(screen.queryByRole('status')).toBeNull();

    expect(screen.getByRole('img', { name: 'Canvas on webgpu' })).toBe(canvas);
    expect(canvasMounts.count).toBe(1);
  });

  it('should not draw a field quarantined by a lost device until the person asks', () => {
    graphics.context = { ...graphics.context, webGpuAvailable: true };
    graphics.probing = false;
    render(<CadViewer artifact={fieldArtifact} />);
    expect(screen.getByRole('img', { name: 'Canvas on webgpu' })).toBeInTheDocument();

    const release = holdFieldOnScreen(readFieldProgram(fieldArtifact as FieldArtifact).module.hash);
    act(() => {
      quarantineFieldsOnScreen('unknown');
    });
    release();
    expect(screen.getByRole('status')).toHaveTextContent('The graphics device stopped while this field was drawn');
    expect(screen.queryByRole('img')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Draw it again' }));
    expect(screen.getByRole('img', { name: 'Canvas on webgpu' })).toBeInTheDocument();
  });

  it('should draw a BRep table artifact in the canvas on WebGPU', () => {
    graphics.context = { ...graphics.context, webGpuAvailable: true };
    graphics.probing = false;
    render(<CadViewer artifact={createTableArtifact()} />);

    expect(screen.getByRole('img', { name: 'Canvas on webgpu' })).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'BRep table' })).toBeInTheDocument();
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('should start the table worker with the first BRep table, while the canvas still waits for the probe', () => {
    const view = render(<CadViewer artifact={fieldArtifact} />);
    expect(brepTableMesh.warm).not.toHaveBeenCalled();
    view.rerender(<CadViewer artifact={createTableArtifact()} />);
    expect(brepTableMesh.warm).toHaveBeenCalledOnce();
    expect(screen.queryByRole('img')).toBeNull();

    graphics.context = { ...graphics.context, webGpuAvailable: true };
    graphics.probing = false;
    view.rerender(<CadViewer artifact={createTableArtifact()} />);
    expect(brepTableMesh.warm).toHaveBeenCalledOnce();
  });

  it('should send a WebGL session to the Model view for a BRep table', () => {
    graphics.probing = false;
    render(<CadViewer artifact={createTableArtifact()} />);

    expect(screen.getByRole('status')).toHaveTextContent(
      "The BRep view draws this build's faces on the GPU, which needs WebGPU.",
    );
    expect(screen.getByRole('status')).toHaveTextContent('choose the Model view');
    expect(screen.queryByRole('img')).toBeNull();
    expect(brepTableMesh.warm).not.toHaveBeenCalled();
  });

  it('should send a canvas that started on WebGL to the Model view for a BRep table', () => {
    graphics.context = { ...graphics.context, webGpuAvailable: true };
    graphics.probing = false;
    brepTableMesh.backendUnsupported = true;
    render(<CadViewer artifact={createTableArtifact()} />);

    expect(screen.getByRole('status')).toHaveTextContent('needs WebGPU');
  });

  it('should name the refusal code of a table it does not present, over the kept canvas', () => {
    graphics.context = { ...graphics.context, webGpuAvailable: true };
    graphics.probing = false;
    brepTableMesh.refusal = {
      code: 'TABLE_FACE_KIND_UNSUPPORTED',
      detail: 'TABLE_FACE_KIND_UNSUPPORTED',
      message: 'part 0 face 3 is kind 7 (Bézier set, W41), which no program here draws',
      issues: [],
    };
    const { rerender } = render(<CadViewer artifact={createTableArtifact()} />);
    const canvas = screen.getByRole('img', { name: 'Canvas on webgpu' });

    expect(screen.getByRole('status')).toHaveTextContent(
      "This build's BRep table cannot be drawn here (TABLE_FACE_KIND_UNSUPPORTED): part 0 face 3 is kind 7",
    );
    expect(screen.getByRole('status')).toHaveTextContent('The Model view shows the same build as a mesh.');

    // Another table is a new load: the refusal belonged to the one before.
    brepTableMesh.refusal = undefined;
    rerender(<CadViewer artifact={createTableArtifact()} />);
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.getByRole('img', { name: 'Canvas on webgpu' })).toBe(canvas);
  });

  it('should tell the host of each table it does not draw, by its bytes', () => {
    const artifact = createTableArtifact();
    const onBrepTableRefused = vi.fn();
    graphics.probing = false;
    // No WebGPU: the table's mesh is never mounted.
    render(<CadViewer artifact={artifact} onBrepTableRefused={onBrepTableRefused} />).unmount();
    expect(onBrepTableRefused.mock.calls).toEqual([[artifact.content]]);

    graphics.context = { ...graphics.context, webGpuAvailable: true };
    onBrepTableRefused.mockClear();
    const { unmount } = render(<CadViewer artifact={artifact} onBrepTableRefused={onBrepTableRefused} />);
    expect(onBrepTableRefused).not.toHaveBeenCalled();
    unmount();

    brepTableMesh.refusal = { code: 'BREP_TABLE_INVALID', detail: '', message: '', issues: [] };
    render(<CadViewer artifact={artifact} onBrepTableRefused={onBrepTableRefused} />);
    expect(onBrepTableRefused.mock.calls).toEqual([[artifact.content]]);
  });

  it.each([
    [['shell'], 'The section leaves shell open: its surface is not closed'],
    [['a', 'b', 'c', 'd', 'e'], 'The section leaves a, b, c and 2 more open: their surfaces are not closed'],
  ])('should name the parts a section cuts and cannot cap: %j', (names, message) => {
    graphics.context = { ...graphics.context, webGpuAvailable: true };
    graphics.probing = false;
    brepTableMesh.uncappedParts = names;
    render(<CadViewer artifact={createTableArtifact()} />);
    expect(screen.getByRole('status').textContent).toContain(message);
    expect(screen.getByRole('status').textContent).toContain('TABLE_PART_NOT_CLOSED');
  });

  it('should name the first validator code of an invalid table', () => {
    graphics.context = { ...graphics.context, webGpuAvailable: true };
    graphics.probing = false;
    brepTableMesh.refusal = {
      code: 'BREP_TABLE_INVALID',
      detail: 'TABLE_HEADER_INVALID',
      message: 'the header is not JSON',
      issues: [],
    };
    render(<CadViewer artifact={createTableArtifact()} />);

    expect(screen.getByRole('status')).toHaveTextContent('(BREP_TABLE_INVALID, TABLE_HEADER_INVALID)');
  });

  it('should send a BRep table to the Model view in a mesh-only build, with no canvas', async () => {
    const meshOnly = await import('#graphics/three/react/brep-table-mesh.mesh-only.jsx');
    graphics.context = { ...graphics.context, webGpuAvailable: true };
    graphics.probing = false;
    brepTableMesh.hasPresenter = meshOnly.hasBrepTablePresenter;
    render(<CadViewer artifact={createTableArtifact()} />);

    expect(screen.getByRole('status')).toHaveTextContent('This viewer draws builds as meshes only');
    expect(screen.getByRole('status')).toHaveTextContent('Choose the Model view');
    expect(screen.queryByRole('img')).toBeNull();
    expect(brepTableMesh.warm).not.toHaveBeenCalled();
  });

  it('should name a media type it cannot draw', () => {
    graphics.probing = false;
    render(<CadViewer artifact={{ mimeType: 'model/stl', content: '' } as unknown as Artifact} />);

    expect(screen.getByRole('status')).toHaveTextContent('No viewer is available for model/stl.');
  });
});
