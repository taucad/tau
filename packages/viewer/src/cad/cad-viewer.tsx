import type { RefCallback } from 'react';
import { memo, useCallback, useId, useState } from 'react';
import type { CanvasProps } from '@react-three/fiber';
import { asKnownArtifact } from '@taucad/runtime';
import type { Artifact } from '@taucad/runtime';
import { GltfMesh } from '#graphics/three/react/gltf-mesh.jsx';
import { FieldMesh } from '#graphics/three/react/field-mesh.jsx';
import type { ModelComponentSecondaryPointerTarget } from '#graphics/three/react/gltf-mesh.jsx';
import { ThreeProvider } from '#graphics/three/three-context.jsx';
import type { ThreeViewerProperties } from '#graphics/three/three-viewer-properties.js';
import { SvgViewer } from '#graphics/svg/svg-viewer.jsx';
import { WebglErrorBoundary } from '#cad/webgl-error-boundary.jsx';
import { WebglErrorFallback } from '#cad/webgl-fallback.jsx';
import { useGraphics, useGraphicsSelector } from '#hooks/use-graphics.jsx';
import { resolveGraphicsBackendPreference } from '#graphics/graphics-backend.js';
import { useViewerEnvironment } from '#environment/viewer-environment.jsx';

type CadViewerCanvasEventProperties = Pick<CanvasProps, 'eventSource' | 'eventPrefix'>;

type CadViewerProperties = Omit<ThreeViewerProperties, 'graphicsBackend'> &
  CadViewerCanvasEventProperties & {
    readonly artifact?: Artifact;
    readonly artifactHash?: string;
    readonly sourceFile?: string;
    readonly enableSurfaces?: boolean;
    readonly enableLines?: boolean;
    readonly enableMatcap?: boolean;
    readonly onModelComponentSecondaryPointerCandidate?: (
      target: ModelComponentSecondaryPointerTarget | undefined,
    ) => void;
  };

/**
 * Holds the canvas's place until the WebGPU capability probe answers. It declares a canvas that has not drawn, so the
 * stage stays busy for the whole wait rather than reporting ready before any canvas exists.
 *
 * @returns An empty stage-coloured placeholder.
 */
function CanvasPendingCapability(): React.JSX.Element {
  const graphicsRef = useGraphics();
  const placeholderId = useId();
  // Attached in the commit that mounts it, as a canvas's surface is: a placeholder canvas actor that never hosts a
  // renderer, so it stays `creating` until the canvas replaces it.
  const attachPlaceholder = useCallback<RefCallback<HTMLDivElement>>(
    (element) => {
      graphicsRef.send(
        element
          ? { type: 'canvasAttached', canvasId: placeholderId, kind: 'placeholder' }
          : { type: 'canvasDetached', canvasId: placeholderId },
      );
    },
    [graphicsRef, placeholderId],
  );
  return <div ref={attachPlaceholder} className='size-full bg-background' />;
}

/**
 * A centred status line in place of the canvas, for an artifact this viewer cannot draw.
 *
 * @param props - The message.
 * @returns The status element.
 */
function ViewerStatus({ children }: Readonly<{ children: React.ReactNode }>): React.JSX.Element {
  return (
    <div
      role='status'
      className='flex size-full items-center justify-center bg-background p-6 text-center text-sm text-muted-foreground'
    >
      <p className='max-w-md'>{children}</p>
    </div>
  );
}

/**
 * Renders a CAD artifact: SVG artifacts in the SVG viewer, GLTF artifacts in a Three.js canvas on the resolved graphics backend, and field artifacts ray-marched in that canvas on WebGPU, behind a WebGL error boundary.
 *
 * @public
 */
export const CadViewer = memo(
  ({
    artifact,
    artifactHash,
    sourceFile,
    enableSurfaces = true,
    enableLines = true,
    enableMatcap = false,
    onModelComponentSecondaryPointerCandidate,
    ...properties
  }: CadViewerProperties): React.JSX.Element => {
    const { graphicsBackend } = useViewerEnvironment();
    const gpuAvailable = useGraphicsSelector((state) => state.context.webGpuAvailable);
    const isGpuProbeSettled = useGraphicsSelector((state) => !state.hasTag('backend-probing'));

    const graphicsBackendEffective = resolveGraphicsBackendPreference(graphicsBackend, gpuAvailable);
    // A canvas whose WebGPU start fell back to WebGL reports it from the field mesh: the probe alone cannot tell.
    const [isFieldBackendRefused, setFieldBackendRefused] = useState(false);
    const refuseFieldBackend = useCallback(() => {
      setFieldBackendRefused(true);
    }, []);

    const known = artifact === undefined ? undefined : asKnownArtifact(artifact);
    if (known?.mimeType === 'image/svg+xml') {
      return <SvgViewer enableGrid={properties.enableGrid} enableAxes={properties.enableAxes} artifact={known} />;
    }

    let scene: React.ReactNode;
    if (known?.mimeType === 'model/vnd.tau.field+json') {
      if (isFieldBackendRefused || (isGpuProbeSettled && graphicsBackendEffective !== 'webgpu')) {
        // A field is ray-marched by a WebGPU shader; the WebGL2 presenter is a later stage (blueprint Q13).
        return (
          <ViewerStatus>
            This model draws as a GPU field, which needs WebGPU. This browser is showing the viewer with WebGL, so the
            field cannot be drawn here yet.
          </ViewerStatus>
        );
      }
      scene = <FieldMesh artifact={known} artifactKey={artifactHash} onBackendUnsupported={refuseFieldBackend} />;
    } else if (known?.mimeType === 'model/gltf-binary') {
      scene = (
        <GltfMesh
          sourceFile={sourceFile}
          geometryHash={artifactHash}
          enableMatcap={enableMatcap}
          enableSurfaces={enableSurfaces}
          enableLines={enableLines}
          onModelComponentSecondaryPointerCandidate={onModelComponentSecondaryPointerCandidate}
        />
      );
    } else if (artifact !== undefined) {
      return <ViewerStatus>No viewer is available for {artifact.mimeType}.</ViewerStatus>;
    }

    if (graphicsBackend === 'webgpu' && !isGpuProbeSettled) {
      // A WebGPU-preferring viewer mounts once, on the backend the probe picks: a canvas mounted on WebGL while the
      // probe runs would be replaced, and on a software adapter its GPU work delays the probe's answer by seconds.
      return <CanvasPendingCapability />;
    }

    return (
      <WebglErrorBoundary fallback={(errorProps) => <WebglErrorFallback {...errorProps} />}>
        <ThreeProvider {...properties} graphicsBackend={graphicsBackendEffective}>
          {scene}
        </ThreeProvider>
      </WebglErrorBoundary>
    );
  },
);
