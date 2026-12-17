import { useCallback } from 'react';
import type { Rendering } from '@taucad/runtime';
import { ViewerControls } from '@taucad/viewer/cad/viewer-controls';
import type { ViewerViewFields } from '@taucad/viewer/cad/viewer-view-fields';
import { useChatSessionInScope } from '#hooks/active-chat-provider.js';
import { CaptureViewControl } from '#components/geometry/cad/capture-view-control.js';
import { useCad, useCadSelector } from '#hooks/use-cad.js';
import { selectCadOperationTimeout } from '#machines/cad.machine.js';
import { defaultOperationTimeout } from '@taucad/ui-core/constants/editor.constants';
import { useFeatureState } from '#flags/use-feature.js';
import { useViewerFrameRate } from '#components/geometry/use-viewer-frame-rate.js';

type ChatViewerControlsProps = Readonly<{
  /** Capture writes to the active chat draft and is unavailable in read-only shared sessions. */
  shouldEnableCapture?: boolean;
  mobileAction?: React.ReactNode;
  captureRendering?: () => Promise<Rendering>;
  /** The pane's kernel settings, shown in Viewer settings. */
  kernelSettings?: React.ReactNode;
  /** The view and instance menus and the build status segment, at the start of the controls line. */
  leading?: React.ReactNode;
  /** A row directly above the controls line, below any running tool's row: the open issues list. */
  aboveControls?: React.ReactNode;
  /** The view's commands (`useViewerViewFieldCommands`): per-view controls write the view record through them. */
  viewFields?: ViewerViewFields;
}>;

/**
 * The project viewer's bar: `@taucad/viewer`'s {@link ViewerControls} with the app's capture and the CAD actor's render
 * timeout. With `viewerControls` on, it turns on the navigation keys (N1).
 */
export function ChatViewerControls({
  shouldEnableCapture = true,
  captureRendering,
  mobileAction,
  kernelSettings,
  leading,
  aboveControls,
  viewFields,
}: ChatViewerControlsProps): React.JSX.Element {
  const cadRef = useCad();
  const isViewerControlsEnabled = useFeatureState('viewerControls') === 'on';
  const operationTimeoutValue = useCadSelector(selectCadOperationTimeout, defaultOperationTimeout);
  const [frameRateValue, setFrameRate] = useViewerFrameRate();
  const setOperationTimeout = useCallback(
    (operationTimeout: number) => {
      cadRef?.send({ type: 'setOperationTimeout', operationTimeout });
    },
    [cadRef],
  );
  return (
    <ViewerControls
      mobileAction={mobileAction}
      capture={shouldEnableCapture ? <AvailableCaptureViewControl captureRendering={captureRendering} /> : undefined}
      kernelSettings={kernelSettings}
      operationTimeout={{
        value: operationTimeoutValue,
        defaultValue: defaultOperationTimeout,
        onChange: setOperationTimeout,
      }}
      frameRate={{ value: frameRateValue, onChange: setFrameRate }}
      leading={leading}
      aboveControls={aboveControls}
      viewFields={viewFields}
      navigationKeys={isViewerControlsEnabled}
    />
  );
}

function AvailableCaptureViewControl({
  captureRendering,
}: {
  readonly captureRendering?: () => Promise<Rendering>;
}): React.JSX.Element | undefined {
  /* The control reads the chat's session: gated on the session in scope, not on the chat id (STO-25 E2b). */
  return useChatSessionInScope() ? <CaptureViewControl captureRendering={captureRendering} /> : undefined;
}
