/**
 * What the page adds to the shared viewer bar (workbench parity PAR-8), as the Tau app adds its own: Capture, which
 * saves the canvas as a PNG under the project's `exports/` (`app_save_capture`). An older `tau` does not serve that
 * tool: the bar then leaves Capture out.
 *
 * Kernel (view) settings and the view and instance menus stay out: `tau mcp` renders an entry's default view, so a
 * choice there could not reach the render yet.
 */
import { useCallback, useState } from 'react';
import type { TauViewerModel } from '@taucad/mcp/viewer-protocol';
import type { ViewerControlsProps } from '@taucad/viewer/cad/viewer-controls';
import { CaptureViewControl } from '@taucad/workbench-panes/shell/capture-view-control';
import { ToolCallError } from '#app/host-bridge.js';
import type { HostBridge } from '#app/host-bridge.js';
import { captureLiveView } from '#app/live-link.js';

/** The page-only tool the bar calls. */
export const viewerChromeToolName = {
  saveCapture: 'app_save_capture',
} as const;

const isUnknownTool = (error: unknown): boolean => error instanceof ToolCallError && error.code === 'UNKNOWN_TOOL';

type PageViewerControlsInput = Readonly<{
  bridge: HostBridge;
  /** The shown model; nothing is offered before one is shown. */
  model: TauViewerModel | undefined;
  /** The element whose canvas Capture reads: the canvas region alone, as `view_state` captures it. */
  captureRegion: () => ParentNode | undefined;
  /** Tells the person what a capture did. */
  onNotice: (text: string) => void;
}>;

/**
 * The page's Capture for the shared viewer bar.
 *
 * @param input - The bridge, the shown model, where the canvas is and where notices go.
 * @returns The `capture` prop of `ViewerControls`.
 */
export function usePageViewerControls({
  bridge,
  model,
  captureRegion,
  onNotice,
}: PageViewerControlsInput): Pick<ViewerControlsProps, 'capture'> {
  const modelId = model?.id;
  const [canSave, setCanSave] = useState(true);

  const capture = useCallback(async (): Promise<boolean> => {
    const region = captureRegion();
    if (modelId === undefined || region === undefined) {
      return false;
    }
    const image = captureLiveView(region);
    if ('error' in image) {
      onNotice(image.error);
      return false;
    }
    try {
      const saved = await bridge.callTool(viewerChromeToolName.saveCapture, { modelId, data: image.data });
      const path = typeof saved === 'object' && saved !== null && 'path' in saved ? saved.path : undefined;
      onNotice(typeof path === 'string' ? `Saved ${path}` : 'Capture saved to exports');
      return true;
    } catch (error) {
      if (isUnknownTool(error)) {
        setCanSave(false);
        onNotice('This tau cannot save captures; update the Tau CLI');
        return false;
      }
      onNotice(error instanceof Error ? `Capture not saved: ${error.message}` : 'Capture not saved');
      return false;
    }
  }, [bridge, captureRegion, modelId, onNotice]);

  return {
    capture:
      modelId === undefined || !canSave ? undefined : (
        <CaptureViewControl onCapture={capture} label='Capture view to exports' doneLabel='Saved to exports' />
      ),
  };
}
