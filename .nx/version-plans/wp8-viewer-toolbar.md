---
viewer: minor
workbench-panes: minor
---

The viewer bar's tools take the `toolbar` surface: 36 px round controls at phone width with a 44 px hit area from the line's 8 px gap, the active tool filled; desktop draws them as before. On a phone the line keeps all seven tools from a 390 px frame, five from 360 px and four below, in the order Fit view, Section view, Measure, Viewer settings, Comment, View in your space, Capture view to chat, and lists the rest as rows of a trailing ⋯ "More tools" drawer, filled while a tool in it is active.

New in `@taucad/viewer/cad/section-view-control`: `ViewerToolButton`, the bar's tool button, which a host uses for its own bar tools so a phone bar can move them into the drawer (it stays mounted there and lists itself as a row), and `useViewerToolPlacement`, which tells a tool whether it is overflowed and gives the ⋯ trigger its own popovers anchor to. `phoneLineToolCount` in `@taucad/viewer/cad/viewer-controls` gives the line's count for a frame width.

Viewer settings has one "Reset viewer settings" row at the end of its menu, always rendered and disabled while every setting has its default; it restores the view's leaves (through the host's view commands when given), the grid size lock, the render timeout and the kernel settings. The per-setting reset dots are gone: a leaf the view sets reads "Set in this view" as text. Inside viewer settings `KernelSettings` no longer renders its own Reset to defaults. In a phone or touch-tablet sheet, Field of view and each kernel number row take `ParametersNumberField`, a slider with a typed value and its unit, fitted to the row.

`ViewerControls`' `enableTouchTargets` is deprecated and does nothing. Under a coarse pointer the view cube's Home view button gets a 44 px hit area.

`CaptureViewControl` is a `ViewerToolButton`, so a phone bar can list it in its More tools drawer.
