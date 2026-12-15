---
viewer: minor
workbench-panes: minor
---

A field whose WGSL module declares a clock (`// @time`) can play in `CadViewer`. Play and Reset lead the viewport controls bar, and the Motion pane shows the clock's transport when the model has no mechanism; nothing plays until asked. The canvas draws new frames only while the clock plays, the page is visible and the view is on screen, and the clock wraps at its declared `loop`, or after an hour without one.

`@taucad/viewer/machines/field-clock.machine` exports the clock actor (`fieldClockMachine`), its selectors and `getFieldClockValue`. A graphics actor owns one as `fieldClockRef`, and `useFieldClockRef()` returns it.
