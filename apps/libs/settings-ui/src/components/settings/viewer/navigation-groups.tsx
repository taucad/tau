/**
 * The Navigation and Gizmo groups (onboarding blueprint, Finding 6 and Finding 7, V2 and V3). The mouse preset and
 * gizmo style follow the tool answer's suggestion until the person chooses one, and Reset returns them to it. The
 * three toggles show their built-in values until set. Every open viewer reads
 * the same records, so a change applies without a reload. "Show gizmo" is the View defaults row: a style change never
 * touches it, and it never touches the style.
 */
import { ModifiedIndicator } from '@taucad/ui/components/modified-indicator';
import { Switch } from '@taucad/ui/components/switch';
import {
  effectiveGizmoStyle,
  effectivePreset,
  gizmoStyleIds,
  mousePresetIds,
  orbitStyleIds,
  resetLeaf,
  suggestedGizmo,
  suggestedPreset,
} from '@taucad/preferences';
import type {
  GizmoStyleId,
  LeafPatch,
  MousePresetId,
  OrbitStyleId,
  PersonProfile,
  ViewerPreferences,
} from '@taucad/preferences';
import { SettingsGroup, SettingsRow } from '#components/settings/settings-item.js';
import { SettingsChoice } from '#components/settings/settings-choice.js';
import type { SettingsChoiceOption } from '#components/settings/settings-choice.js';
import {
  gizmoStyleCopy,
  linuxAltNote,
  mousePresetCopy,
  orbitStyleCopy,
  resetToSuggestion,
  resetToTauDefault,
  suggestedLabel,
  viewerControlCopy,
} from '#components/settings/viewer/viewer-settings-copy.js';
import { setViewerPersonProperties } from '#components/settings/viewer/viewer-person-properties.js';
import { usePersonSettings } from '#components/settings/person-settings.js';
import type { PersonSettingsWriteResult } from '#components/settings/person-settings.js';

type ViewerWrites = Readonly<{
  profile: PersonProfile;
  viewer: ViewerPreferences;
  writeViewer: (patch: LeafPatch<ViewerPreferences>) => PersonSettingsWriteResult;
  onWrite: (result: PersonSettingsWriteResult) => void;
}>;

/** The desktop trigger keeps its shipped width. */
const choiceTriggerClassName = 'w-64';

/** A choice's options from its copy, the tool answer's suggestion marked inside the open choice only (OP77). */
function choiceOptions<Id extends string>(
  ids: readonly Id[],
  copy: Readonly<Record<Id, Readonly<{ name: string; hint: string }>>>,
  suggestion?: Id,
): ReadonlyArray<SettingsChoiceOption<Id>> {
  return ids.map((id) => ({
    value: id,
    name: copy[id].name,
    description: copy[id].hint,
    ...(id === suggestion ? { badge: suggestedLabel } : {}),
  }));
}

/**
 * The Navigation group.
 *
 * @param props - The records, their writers and where to report what each write did.
 * @returns The group.
 */
export function NavigationGroup({ profile, viewer, writeViewer, onWrite }: ViewerWrites): React.JSX.Element {
  const { telemetry, analytics, osClass } = usePersonSettings();
  const suggestion = suggestedPreset(profile.tool);
  const preset = effectivePreset(viewer, profile);
  const { controls } = viewer;

  const choosePreset = (next: MousePresetId): void => {
    onWrite(writeViewer({ controls: { preset: next } }));
    telemetry.viewerPresetSelected({ preset: next, suggested: next === suggestion, source: 'settings' });
    setViewerPersonProperties(analytics, { mousePreset: next });
  };
  const resetPreset = (): void => {
    onWrite(writeViewer({ controls: { preset: resetLeaf } }));
    setViewerPersonProperties(analytics, { mousePreset: suggestion });
  };
  const chooseOrbitStyle = (next: OrbitStyleId): void => {
    onWrite(writeViewer({ controls: { orbitStyle: next } }));
  };
  const toggle = (leaf: 'zoomToCursor' | 'orbitAboutCursor' | 'invertZoom') => (checked: boolean) => {
    onWrite(writeViewer({ controls: { [leaf]: checked } }));
  };

  return (
    <SettingsGroup title='Navigation'>
      <SettingsRow
        settingId='viewer-mouse-controls'
        title={viewerControlCopy.mouseControls.title}
        description={viewerControlCopy.mouseControls.description}
        control={
          <>
            {controls.preset === undefined ? undefined : (
              <ModifiedIndicator
                tooltip={profile.tool === undefined ? resetToTauDefault : resetToSuggestion}
                onReset={resetPreset}
              />
            )}
            <SettingsChoice
              label={viewerControlCopy.mouseControls.title}
              description={viewerControlCopy.mouseControls.description}
              options={choiceOptions(mousePresetIds, mousePresetCopy, suggestion)}
              value={preset}
              triggerClassName={choiceTriggerClassName}
              onValueChange={choosePreset}
            />
          </>
        }
      >
        {preset === 'alt' && osClass() === 'linux' ? (
          <p className='text-xs text-muted-foreground' data-testid='viewer-linux-alt-note'>
            {linuxAltNote}
          </p>
        ) : undefined}
      </SettingsRow>
      <SettingsRow
        settingId='viewer-orbit-style'
        title={viewerControlCopy.orbitStyle.title}
        description={viewerControlCopy.orbitStyle.description}
        control={
          <>
            {controls.orbitStyle === undefined ? undefined : (
              <ModifiedIndicator
                tooltip={resetToTauDefault}
                onReset={() => {
                  onWrite(writeViewer({ controls: { orbitStyle: resetLeaf } }));
                }}
              />
            )}
            <SettingsChoice
              label={viewerControlCopy.orbitStyle.title}
              description={viewerControlCopy.orbitStyle.description}
              options={choiceOptions(orbitStyleIds, orbitStyleCopy)}
              value={controls.orbitStyle ?? 'turntable'}
              triggerClassName={choiceTriggerClassName}
              onValueChange={chooseOrbitStyle}
            />
          </>
        }
      />
      <SettingsRow
        settingId='viewer-zoom-to-cursor'
        title={viewerControlCopy.zoomToCursor.title}
        description={viewerControlCopy.zoomToCursor.description}
        control={
          <Switch
            aria-label={viewerControlCopy.zoomToCursor.title}
            checked={controls.zoomToCursor ?? true}
            onCheckedChange={toggle('zoomToCursor')}
          />
        }
      />
      <SettingsRow
        settingId='viewer-orbit-around-cursor'
        title={viewerControlCopy.orbitAroundCursor.title}
        description={viewerControlCopy.orbitAroundCursor.description}
        control={
          <Switch
            aria-label={viewerControlCopy.orbitAroundCursor.title}
            checked={controls.orbitAboutCursor ?? false}
            onCheckedChange={toggle('orbitAboutCursor')}
          />
        }
      />
      <SettingsRow
        settingId='viewer-invert-zoom'
        title={viewerControlCopy.invertZoom.title}
        description={viewerControlCopy.invertZoom.description}
        control={
          <Switch
            aria-label={viewerControlCopy.invertZoom.title}
            checked={controls.invertZoom ?? false}
            onCheckedChange={toggle('invertZoom')}
          />
        }
      />
    </SettingsGroup>
  );
}

/**
 * The Gizmo group.
 *
 * @param props - The records, their writers and where to report what each write did.
 * @returns The group.
 */
export function GizmoGroup({ profile, viewer, writeViewer, onWrite }: ViewerWrites): React.JSX.Element {
  const { telemetry, analytics } = usePersonSettings();
  const suggestion = suggestedGizmo(profile.tool);
  const style = effectiveGizmoStyle(viewer, profile);

  const chooseStyle = (next: GizmoStyleId): void => {
    onWrite(writeViewer({ gizmo: { style: next } }));
    telemetry.viewerGizmoSelected({ style: next, suggested: next === suggestion, source: 'settings' });
    setViewerPersonProperties(analytics, { gizmoStyle: next });
  };
  const resetStyle = (): void => {
    onWrite(writeViewer({ gizmo: { style: resetLeaf } }));
    setViewerPersonProperties(analytics, { gizmoStyle: suggestion });
  };

  return (
    <SettingsGroup title='Gizmo'>
      <SettingsRow
        settingId='viewer-gizmo-style'
        title={viewerControlCopy.gizmoStyle.title}
        description={viewerControlCopy.gizmoStyle.description}
        control={
          <>
            {viewer.gizmo.style === undefined ? undefined : (
              <ModifiedIndicator
                tooltip={profile.tool === undefined ? resetToTauDefault : resetToSuggestion}
                onReset={resetStyle}
              />
            )}
            <SettingsChoice
              label={viewerControlCopy.gizmoStyle.title}
              description={viewerControlCopy.gizmoStyle.description}
              options={choiceOptions(gizmoStyleIds, gizmoStyleCopy, suggestion)}
              value={style}
              triggerClassName={choiceTriggerClassName}
              onValueChange={chooseStyle}
            />
          </>
        }
      />
    </SettingsGroup>
  );
}
