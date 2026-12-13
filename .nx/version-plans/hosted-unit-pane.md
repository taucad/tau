---
taucad-ui: minor
viewer: minor
workbench-panes: minor
---

Every phone pane that shows one model at a time shares one hosted-unit pane (`HostedUnitPane`): Parameters, the Model tree and Kinematics fill the drawer with one model and never stack a section per model. The pane shows the model on screen, or the one picked from the title pill until the stage shows another view; with several models the pill shows the model's file icon and name and pushes a "Models" page of rows (icon, name, folder, a check on the shown one), and with one the title stays the pane's name. Under a hosted header the Model tree has no Properties section: a part's ⋯ menu pushes a Properties page (`ModelComponentPropertiesPageContext` from `@taucad/workbench-panes/component-menu/component-action-menu`), so a tap on a part still selects it, and its parts with unknown weight are a pushed list of rows. `WorkbenchPanesHost` gains `useStageEntryPath` and `renderUnitIcon`, and `PaneHeaderTitleProperties` gains `leading`. Desktop panes are unchanged.
