# @taucad/workbench-panes

Tau workbench panes (parameters, model, motion, export, share) shared by the Tau app and the agent plugin viewer

## Pane settings

A pane keeps a setting for the person, across projects, by declaring it next to its own code with `definePaneSetting` from `@taucad/workbench-panes/host/pane-settings`, and reading it during render through the host's `usePaneSetting`:

```typescript
import { definePaneSetting } from '@taucad/workbench-panes/host/pane-settings';

export const layerHeight = definePaneSetting({
  pane: 'plugin.slicer',
  key: 'layerHeight',
  parse: (value) => (typeof value === 'number' && value > 0 ? value : undefined),
});

// In the pane: const usePaneSetting = host.usePaneSetting ?? useMountedPaneSetting;
// const [height, setHeight] = usePaneSetting(layerHeight);
```

- The pane id is lowercase words joined by hyphens, namespaced with dots (`paneIdPattern`); the key is camel case (`settingKeyPattern`). `definePaneSetting` throws a `TypeError` for any other id, so a bad id fails where it is declared.
- `parse` is the only reader of a stored value and its migration point: it returns `undefined` for anything this build does not accept, and an unset setting reads as `undefined`. Values are plain JSON without `null`; writing `undefined` resets the setting.
- A host that keeps the person's settings passes `usePaneSetting` on `WorkbenchPanesHost`. The Tau app stores them in the person record's `workbench-preferences` section and passes the hook only on the mounts whose panes declare a setting. Without it, `useMountedPaneSetting` keeps a setting for as long as the pane is mounted.
- Keep a pane's `*-settings.ts` module free of component imports: the Tau app's Settings page imports it to list the setting, and must not load the pane with it.

The Export pane declares `exportPaneSettings.preferredFormat` (chosen in Settings) and `exportPaneSettings.lastFormat` (written by the pane on each pick and each export). A project's own choice wins over both; `resolveInitialExportFormat` gives the order.

## Viewer shell

The viewer chrome around the panes is shared too, so the Tau app's viewer and the agent plugin viewer page draw the same composites and cannot drift. Each host keeps only its model source, its layout container (dockview or `PaneLane`) and its app-only slot content. None of these modules loads dockview at runtime.

| Subpath                                                       | Exports                                                                                                                                      | What it draws                                                                                                                                                                                                                                                                                                                                     |
| ------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@taucad/workbench-panes/shell/viewer-stage`                  | `ViewerStage`, `ViewerStageProps`, `ViewerStageCanvasProps`, `ViewerStageStatus`                                                             | The focusable canvas region, the hover label, the status pill or failure overlay, and the bottom controls slot. The host draws `CadViewer` or `ModelViewer` through `renderCanvas`, passing the stage's `eventSource`, `gizmoContainer` and `onComponentSecondaryPointerCandidate`.                                                               |
| `@taucad/workbench-panes/component-menu/use-viewer-part-menu` | `useViewerPartMenu`, `UseViewerPartMenuOptions`, `ViewerPartMenu`, `ViewerPartMenuRegionProps`, `ViewerPartMenuDecorator`                    | The canvas part menu: a right press within 4 px opens it and a longer one pans, Shift+F10 or the Menu key opens it for the selected part, and a new model closes it. Pass the result to `ViewerStage` as `partMenu`; `selectedMenu` feeds a header dropdown and `openMenuData` names the open menu's part.                                        |
| `@taucad/workbench-panes/shell/viewer-status`                 | `ViewerStatusPill`, `ViewerStatusPillProps`                                                                                                  | The running-work pill the stage places: centred before a model is drawn, in the upper sixth over one.                                                                                                                                                                                                                                             |
| `@taucad/workbench-panes/shell/viewer-issues`                 | `ViewerIssues`, `ViewerIssuesProps`, `ViewerIssue`, `ViewerIssueStackFrame`, `ViewerNotice`, `ViewerIssueAction`, `ViewerIssueFileLinkProps` | The bar's issues: a segment with "Build failed" and the counts per severity, and the list it opens above the controls, notices first, each issue with its location, its stack trace and the host's action (Fix in chat in the app, Add to chat in the plugin). The host passes the issues and injects its file link, message renderer and action. |
| `@taucad/workbench-panes/shell/viewer-header-actions`         | `ViewerHeaderActions`, `ViewerHeaderActionsProps`, `ViewerHeaderPane`                                                                        | The header cluster: host `leading` actions, Share and Export (folding to icons below `@xl/viewer`), then a hairline and the `trailing` control.                                                                                                                                                                                                   |
| `@taucad/workbench-panes/components/workbench-tab`            | `WorkbenchTab`, `WorkbenchTabProps`                                                                                                          | One tab: glyph, fading title, close glyph and full-title tooltip. `as: 'button'` is a complete `role="tab"` that shrinks to 48 px with its siblings; `as: 'div'` is content inside a tab dockview owns.                                                                                                                                           |

`@taucad/workbench-panes/components/format-badge` re-exports `FormatBadge` and `FormatFileIcon` from `@taucad/ui/components/format-badge`, where they now live. Import them from `@taucad/ui`; the Export pane draws `FormatFileIcon` when its host passes no `FileIcon`.

The selected part is the model interaction machine's first selected component; a host keeps no copy of it. Render the stage inside the host's `GraphicsProvider`, `KeyboardProvider` and `TooltipProvider`.

```tsx
const partMenu = useViewerPartMenu({ graphicsRef, actions });

<ViewerStage
  graphicsRef={graphicsRef}
  regionId='tau-viewer-canvas'
  partMenu={partMenu}
  status={status}
  controls={<ViewerControls />}
  renderCanvas={({ eventSource, gizmoContainer, onComponentSecondaryPointerCandidate }) => (
    <CadViewer
      eventSource={eventSource}
      gizmoContainer={gizmoContainer}
      onModelComponentSecondaryPointerCandidate={onComponentSecondaryPointerCandidate}
    />
  )}
/>;
```
