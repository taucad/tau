import type { RefCallback } from 'react';
import { memo, useCallback, useEffect, useId, useLayoutEffect, useState, useSyncExternalStore } from 'react';
import type { CanvasProps } from '@react-three/fiber';
import { asKnownArtifact, readFieldProgram } from '@taucad/runtime';
import type { Artifact } from '@taucad/runtime';
import { Button } from '@taucad/ui/components/button';
import { GltfMesh } from '#graphics/three/react/gltf-mesh.jsx';
import { FieldMesh } from '#graphics/three/react/field-mesh.jsx';
import { BrepTableMesh, hasBrepTablePresenter, warmBrepTables } from '#graphics/three/react/brep-table-mesh.jsx';
import type { BrepTableMeshProperties } from '#graphics/three/react/brep-table-mesh.jsx';
import type { BrepTableRefusal } from '#graphics/three/materials/brep-table-pack.js';
import type { FieldGpuIssue, FieldGpuReport } from '#graphics/three/react/field-mesh.jsx';
import {
  isFieldQuarantined,
  listenFieldQuarantine,
  releaseFieldQuarantine,
} from '#graphics/three/materials/field-guards.js';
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
    /** The GPU's issues for a field module, published under the `gpu` diagnostics owner. */
    readonly onFieldGpuIssues?: (report: FieldGpuReport) => void;
    /** The steps of a parameter drag a BRep table draws with no kernel run. Keep one for the life of the viewer. */
    readonly brepTablePreview?: BrepTableMeshProperties['preview'];
    /** What the table view read of each BRep table, once it is on screen. */
    readonly onBrepTablePresented?: BrepTableMeshProperties['onPresented'];
    /** Called with the bytes of a BRep table this viewer does not draw: refused on load, or no WebGPU here. */
    readonly onBrepTableRefused?: (content: Uint8Array<ArrayBuffer>) => void;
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
function ViewerStatus({
  children,
  action,
}: Readonly<{ children: React.ReactNode; action?: React.ReactNode }>): React.JSX.Element {
  return (
    <div
      role='status'
      className='flex size-full flex-col items-center justify-center gap-3 bg-background p-6 text-center text-sm text-muted-foreground'
    >
      <p className='max-w-md'>{children}</p>
      {action}
    </div>
  );
}

/**
 * Why the field on screen did not change: the first error the GPU reported for the module, on the author's line.
 *
 * @param props - The error, already located in the author's file.
 * @returns A status over the canvas.
 */
function FieldRefusal({ issue }: Readonly<{ issue: FieldGpuIssue }>): React.JSX.Element {
  const where = issue.file === undefined ? '' : ` (${issue.file}, line ${String(issue.line ?? 1)})`;
  const verdict =
    issue.code === 'SHADER_INVALID'
      ? 'The GPU refused this version of the field'
      : 'This version of the field was not drawn';
  return (
    <div
      role='status'
      className='pointer-events-none absolute inset-x-0 top-0 border-b border-border bg-background/90 px-3 py-1.5 text-center text-xs text-muted-foreground'
    >
      {`${verdict}: ${issue.message}${where}. The last version that drew stays on screen.`}
    </div>
  );
}

/**
 * Why the BRep view draws nothing for this build: the refusal's code, its first finding and the way to the mesh.
 *
 * @param props - The refusal of the table on screen.
 * @returns A status over the canvas.
 */
function BrepTableRefusalStatus({ refusal }: Readonly<{ refusal: BrepTableRefusal }>): React.JSX.Element {
  const code = refusal.detail === refusal.code ? refusal.code : `${refusal.code}, ${refusal.detail}`;
  return (
    <div
      role='status'
      className='pointer-events-none absolute inset-0 flex items-center justify-center p-6 text-center text-sm text-muted-foreground'
    >
      <p className='max-w-md'>
        {`This build's BRep table cannot be drawn here (${code}): ${refusal.message}. The Model view shows the same build as a mesh.`}
      </p>
    </div>
  );
}

/** How many parts a message names before it counts the rest. */
const namedParts = 3;

/**
 * Which parts a section leaves open: a surface that is not closed has no inside to cap.
 *
 * @param props - The parts' names.
 * @returns A status over the canvas.
 */
function UncappedPartsStatus({ names }: Readonly<{ names: readonly string[] }>): React.JSX.Element {
  const [listed, others] = [names.slice(0, namedParts).join(', '), names.length - namedParts];
  const parts = others > 0 ? `${listed} and ${String(others)} more` : listed;
  return (
    <div
      role='status'
      className='pointer-events-none absolute inset-x-0 top-0 border-b border-border bg-background/90 px-3 py-1.5 text-center text-xs text-muted-foreground'
    >
      {`The section leaves ${parts} open: ${names.length === 1 ? 'its surface is' : 'their surfaces are'} not closed, so there is no solid to cap (TABLE_PART_NOT_CLOSED).`}
    </div>
  );
}

/**
 * Whether a field module is quarantined, following changes.
 *
 * @param moduleHash - The module, or `undefined` for none.
 * @returns `true` while it may not be drawn.
 */
function useFieldQuarantined(moduleHash: string | undefined): boolean {
  return useSyncExternalStore(listenFieldQuarantine, () =>
    moduleHash === undefined ? false : isFieldQuarantined(moduleHash),
  );
}

/**
 * Renders a CAD artifact: SVG artifacts in the SVG viewer, GLTF artifacts in a Three.js canvas on the resolved graphics backend, and field and BRep table artifacts traced in that canvas on WebGPU, behind a WebGL error boundary.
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
    onFieldGpuIssues,
    brepTablePreview,
    onBrepTablePresented,
    onBrepTableRefused,
    ...properties
  }: CadViewerProperties): React.JSX.Element => {
    const { graphicsBackend } = useViewerEnvironment();
    const gpuAvailable = useGraphicsSelector((state) => state.context.webGpuAvailable);
    const isGpuProbeSettled = useGraphicsSelector((state) => !state.hasTag('backend-probing'));

    const graphicsBackendEffective = resolveGraphicsBackendPreference(graphicsBackend, gpuAvailable);
    // A canvas whose WebGPU start fell back to WebGL reports it from the field mesh: the probe alone cannot tell. The
    // refusal belongs to that attempt: another artifact mounts a new field mesh, which asks its canvas again.
    // A BRep table is refused the same way.
    const [refusedFieldArtifact, setRefusedFieldArtifact] = useState<Artifact | undefined>(undefined);
    const refuseFieldBackend = useCallback(() => {
      setRefusedFieldArtifact(artifact);
    }, [artifact]);
    // The table presenter's refusal of the table it loaded, kept with that table's bytes: another table is a new load.
    const [tableRefusal, setTableRefusal] = useState<
      Readonly<{ content: Uint8Array<ArrayBuffer>; refusal: BrepTableRefusal }> | undefined
    >(undefined);
    const [uncappedParts, setUncappedParts] = useState<readonly string[]>([]);
    // The GPU's refusal of a module: the last field that drew stays on screen, and the viewer says why it did not change.
    const [shaderRefusal, setShaderRefusal] = useState<
      Readonly<{ moduleHash: string; issue: FieldGpuIssue }> | undefined
    >(undefined);

    const known = artifact === undefined ? undefined : asKnownArtifact(artifact);
    const fieldModuleHash =
      known?.mimeType === 'model/vnd.tau.field+json' ? readFieldProgram(known).module.hash : undefined;
    const isFieldQuarantined = useFieldQuarantined(fieldModuleHash);
    const reportFieldGpuIssues = useCallback(
      (report: FieldGpuReport) => {
        const error = report.issues.find((issue) => issue.severity === 'error');
        setShaderRefusal(error === undefined ? undefined : { moduleHash: report.moduleHash, issue: error });
        onFieldGpuIssues?.(report);
      },
      [onFieldGpuIssues],
    );
    const hasNoTablePresenter =
      !hasBrepTablePresenter ||
      refusedFieldArtifact === artifact ||
      (isGpuProbeSettled && graphicsBackendEffective !== 'webgpu');
    const undrawnTable =
      known?.mimeType === 'model/vnd.tau.brep-table' && hasNoTablePresenter ? known.content : undefined;
    useEffect(() => {
      if (undrawnTable !== undefined) {
        onBrepTableRefused?.(undrawnTable);
      }
    }, [onBrepTableRefused, undrawnTable]);
    // The canvas and its renderer take longer to start than the worker: a large table then finds it running.
    const willDrawTable =
      hasBrepTablePresenter &&
      known?.mimeType === 'model/vnd.tau.brep-table' &&
      (isGpuProbeSettled ? graphicsBackendEffective : graphicsBackend) === 'webgpu';
    useLayoutEffect(() => {
      if (willDrawTable) {
        warmBrepTables();
      }
    }, [willDrawTable]);
    if (known?.mimeType === 'image/svg+xml') {
      return (
        <SvgViewer
          enableGrid={properties.enableGrid}
          enableAxes={properties.enableAxes}
          artifact={known}
          onComponentSecondaryPointerCandidate={onModelComponentSecondaryPointerCandidate}
        />
      );
    }

    let scene: React.ReactNode;
    switch (known?.mimeType) {
      case 'model/vnd.tau.field+json': {
        if (refusedFieldArtifact === artifact || (isGpuProbeSettled && graphicsBackendEffective !== 'webgpu')) {
          // A field is ray-marched by a WebGPU shader; the WebGL2 presenter is a later stage (blueprint Q13).
          return (
            <ViewerStatus>
              This model draws as a GPU field, which needs WebGPU. This browser is showing the viewer with WebGL, so the
              field cannot be drawn here yet.
            </ViewerStatus>
          );
        }
        if (isFieldQuarantined && fieldModuleHash !== undefined) {
          return (
            <ViewerStatus
              action={
                <Button
                  variant='outline'
                  size='sm'
                  onClick={() => {
                    releaseFieldQuarantine(fieldModuleHash);
                  }}
                >
                  Draw it again
                </Button>
              }
            >
              The graphics device stopped while this field was drawn, so it is not drawn again on its own. A change to
              its WGSL draws the new version; drawing this one again may stop the device again.
            </ViewerStatus>
          );
        }
        scene = (
          <FieldMesh
            artifact={known}
            artifactKey={artifactHash}
            sourceFile={sourceFile}
            onBackendUnsupported={refuseFieldBackend}
            onGpuIssues={reportFieldGpuIssues}
          />
        );
        break;
      }
      case 'model/vnd.tau.brep-table': {
        if (!hasBrepTablePresenter) {
          // A host built with the mesh view only (the agent plugin's page, charter D25 and W60) has no table presenter.
          return (
            <ViewerStatus>
              This viewer draws builds as meshes only, so it cannot draw the BRep table. Choose the Model view to see
              the same build as a mesh.
            </ViewerStatus>
          );
        }
        if (hasNoTablePresenter) {
          // The table presenter is a WebGPU program; WebGL2 sessions keep the mesh view (blueprint D8).
          return (
            <ViewerStatus>
              The BRep view draws this build&apos;s faces on the GPU, which needs WebGPU. This browser is showing the
              viewer with WebGL, so choose the Model view to see the same build as a mesh.
            </ViewerStatus>
          );
        }
        scene = (
          <BrepTableMesh
            artifact={known}
            artifactKey={artifactHash}
            sourceFile={sourceFile}
            enableMatcap={enableMatcap}
            enableSurfaces={enableSurfaces}
            enableLines={enableLines}
            onModelComponentSecondaryPointerCandidate={onModelComponentSecondaryPointerCandidate}
            preview={brepTablePreview}
            onPresented={onBrepTablePresented}
            onUncappedParts={setUncappedParts}
            onBackendUnsupported={refuseFieldBackend}
            onRefusal={(refusal, content) => {
              setTableRefusal(refusal === undefined ? undefined : { content, refusal });
              if (refusal !== undefined) {
                onBrepTableRefused?.(content);
              }
            }}
          />
        );
        break;
      }
      case 'model/gltf-binary': {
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
        break;
      }
      default: {
        if (artifact !== undefined) {
          return <ViewerStatus>No viewer is available for {artifact.mimeType}.</ViewerStatus>;
        }
      }
    }

    if (graphicsBackend === 'webgpu' && !isGpuProbeSettled) {
      // A WebGPU-preferring viewer mounts once, on the backend the probe picks: a canvas mounted on WebGL while the
      // probe runs would be replaced, and on a software adapter its GPU work delays the probe's answer by seconds.
      return <CanvasPendingCapability />;
    }

    const refusal = shaderRefusal?.moduleHash === fieldModuleHash ? shaderRefusal?.issue : undefined;
    const canvas = (
      <WebglErrorBoundary fallback={(errorProps) => <WebglErrorFallback {...errorProps} />}>
        <ThreeProvider {...properties} graphicsBackend={graphicsBackendEffective}>
          {scene}
        </ThreeProvider>
      </WebglErrorBoundary>
    );
    // One root whether or not a refusal shows: a changed root element would remount the canvas and its presenter.
    return (
      <div className='relative size-full'>
        {canvas}
        {refusal !== undefined && known?.mimeType === 'model/vnd.tau.field+json' ? (
          <FieldRefusal issue={refusal} />
        ) : undefined}
        {tableRefusal !== undefined &&
        known?.mimeType === 'model/vnd.tau.brep-table' &&
        tableRefusal.content === known.content ? (
          <BrepTableRefusalStatus refusal={tableRefusal.refusal} />
        ) : undefined}
        {uncappedParts.length > 0 && known?.mimeType === 'model/vnd.tau.brep-table' ? (
          <UncappedPartsStatus names={uncappedParts} />
        ) : undefined}
      </div>
    );
  },
);
