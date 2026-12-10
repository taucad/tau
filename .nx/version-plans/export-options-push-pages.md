---
viewer: minor
workbench-panes: patch
---

On a phone inside a docked drawer, the Export pane's file, format and options are drawer rows in one card, and the export options open as a pushed page. In that page every choice and every nested group (an object, a discriminated union, a `oneOf`/`anyOf` choice or an array) is a card row that pushes its own page, to any depth, as viewer settings do. Desktop is unchanged.

New: `RJSFContext.groupNesting` (`'disclosure' | 'push'`) chooses how a parameter form's groups and choices open; `ParameterPushGroup`, `useCanPushParameterPages` and `parameterPushPageBodyClass` from `@taucad/viewer/parameters/parameter-group-card`, and `parameterFieldSurfaceClass` from `@taucad/viewer/parameters/parameter-select`. `ExportSchemaForm` takes `groupNesting`.
