import { useMemo } from 'react';
import { effectiveGizmoStyle, effectivePreset } from '@taucad/preferences';
import type { PersonProfile, ViewerPreferences } from '@taucad/preferences';
import type { CameraInput } from '@taucad/viewer/graphics/three/controls/camera-wheel-router';
import type { GizmoStyleId } from '@taucad/viewer/graphics/three/controls/viewport-gizmo-styles';
import { usePersonRecord } from '#preferences/use-person-record.js';

/** What the project viewer passes `CadViewer` for the person's navigation. */
export type ViewerCameraInputProps = Readonly<{ cameraInput?: CameraInput; gizmoStyle?: GizmoStyleId }>;

/**
 * The person's camera input and gizmo style: the stored preset, else the suggestion for the tool answer (never
 * stored, so a changed answer still moves it, C9); the three toggles and the orbit style as stored, absent
 * where unset so the viewer applies its built-in values (Turntable for the orbit style); and the stored gizmo style, else the suggestion.
 *
 * @param input - The person record.
 * @returns The props for `CadViewer`.
 */
export const resolveViewerCameraInput = ({
  profile,
  viewer,
}: Readonly<{
  profile: PersonProfile;
  viewer: ViewerPreferences;
}>): ViewerCameraInputProps => {
  const { zoomToCursor, orbitAboutCursor, invertZoom, orbitStyle } = viewer.controls;
  return {
    cameraInput: {
      preset: effectivePreset(viewer, profile),
      ...(zoomToCursor === undefined ? {} : { zoomToCursor }),
      ...(orbitAboutCursor === undefined ? {} : { orbitAboutCursor }),
      ...(invertZoom === undefined ? {} : { invertZoom }),
      ...(orbitStyle === undefined ? {} : { orbitStyle }),
    },
    gizmoStyle: effectiveGizmoStyle(viewer, profile),
  };
};

/**
 * {@link resolveViewerCameraInput} from the person record on this device. A change to the record, in this tab or another, reaches every open viewer without a reload.
 *
 * @returns The props for `CadViewer`.
 */
export const useViewerCameraInput = (): ViewerCameraInputProps => {
  const { profile, viewer } = usePersonRecord();
  return useMemo(() => resolveViewerCameraInput({ profile, viewer }), [profile, viewer]);
};
