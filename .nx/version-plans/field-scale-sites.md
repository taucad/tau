---
taucad-ui: minor
viewer: minor
workbench-panes: minor
---

Pickers drawn as fields use `FieldTrigger`, and sites read the field scale instead of writing field heights. `FieldTrigger` gains `isReadOnly`, a field that names a fixed value with no chevron and no press. The Export pane's File to export and Export format triggers, its single-file box, and the Share pane's "Share with" trigger are `FieldTrigger`s: a bordered field with a chevron under either pointer, never a card's fill. The phone and sheet searches in `ComboBoxSearch` read `--field-search-size`, and `SidebarInput` and `StringColorPicker`'s hex field are `fieldSize='dense'`. The model, kinematics and measure-tool fields drop their fill and height overrides and take the field scale.
