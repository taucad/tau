import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Artifact } from '@taucad/runtime';
import { createFieldRender } from '@taucad/field-core';
import { CadViewer } from '#cad/cad-viewer.jsx';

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

vi.mock('#graphics/three/three-context.jsx', () => ({
  ThreeProvider: ({
    graphicsBackend,
    children,
  }: {
    readonly graphicsBackend: string;
    readonly children?: React.ReactNode;
  }) => (
    <div role='img' aria-label={`Canvas on ${graphicsBackend}`}>
      {children}
    </div>
  ),
}));

vi.mock('#graphics/svg/svg-viewer.jsx', () => ({
  SvgViewer: () => <div role='img' aria-label='SVG drawing' />,
}));

vi.mock('#graphics/three/react/gltf-mesh.jsx', () => ({ GltfMesh: () => null }));

const fieldMesh = vi.hoisted(() => ({ backendUnsupported: false }));

vi.mock('#graphics/three/react/field-mesh.jsx', async () => {
  const { useEffect } = await import('react');
  return {
    // The real mesh reports a canvas that started on WebGL though the probe found an adapter.
    FieldMesh: ({ onBackendUnsupported }: { readonly onBackendUnsupported?: () => void }) => {
      useEffect(() => {
        if (fieldMesh.backendUnsupported) {
          onBackendUnsupported?.();
        }
      }, [onBackendUnsupported]);
      return null;
    },
  };
});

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

const canvasEvents = (): string[] =>
  (graphics.send.mock.calls as Array<[{ type: string }]>).map(([event]) => event.type);

describe('CadViewer capability wait', () => {
  beforeEach(() => {
    graphics.send.mockClear();
    graphics.context = { webGpuAvailable: false, gltfPresentation: { requestedRevision: 0 } };
    graphics.probing = true;
    graphics.backend = 'webgpu';
    fieldMesh.backendUnsupported = false;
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

  it('should name a media type it cannot draw', () => {
    graphics.probing = false;
    render(<CadViewer artifact={{ mimeType: 'model/stl', content: '' } as unknown as Artifact} />);

    expect(screen.getByRole('status')).toHaveTextContent('No viewer is available for model/stl.');
  });
});
