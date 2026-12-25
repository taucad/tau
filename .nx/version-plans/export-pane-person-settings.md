---
workbench-panes: minor
---

The Export pane starts a project that has not chosen a format on the person's preferred format, else the format they last used, through settings a host keeps across projects. A project's own choice still wins, and the last-used format is read once, when the project's choice has loaded, so a pick in another tab never changes an open pane. A successful export records its format as the last used.

- `./host/pane-settings` exports `definePaneSetting({ pane, key, parse })`, which declares one setting a pane keeps for the person and throws a `TypeError` when the pane id or key breaks its rule; the rules as `paneIdPattern` and `settingKeyPattern`; the `PaneSetting`, `PaneSettingValue`, `PaneSettingState` and `UsePaneSetting` types; and `useMountedPaneSetting`, which keeps a setting for as long as the pane is mounted.
- `WorkbenchPanesHost` takes an optional `usePaneSetting`. Without it a pane keeps its settings only while mounted.
- `./export/export-settings` exports `exportPaneSettings` (`preferredFormat`, `lastFormat`), `commonExportFormats` and `resolveInitialExportFormat`.
- `ExportPreferencesState`'s health takes an optional `isLoading`. While it is set the pane offers no person-level format, so a project that chose its own format never shows another one first.
