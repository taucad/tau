---
viewer: minor
workbench-panes: minor
workbench: minor
taucad-ui: minor
tscircuit: minor
---

Choose which PCB layers a pane draws (electronics viewer charter W9).

- `@taucad/viewer`: a new `./graphics/svg/svg-layer-style` export, typed with `ElectricalLayerId`, reads the layers an SVG drawing holds (`readSvgDrawnLayers`) and writes the shadow-root stylesheet that hides and dims them (`svgLayerStyleSheet`), with the All, Front, Back and Copper presets. The graphics machine keeps each pane's layer choice (`svgLayers`, `svgLayerView`; events `svgLayersRead`, `setSvgLayerView`, `adoptSvgLayerView`) and `selectSvgVisibleLayers` gives a hit test the layers that are drawn and shown. The viewer bar shows the active copper layer and, when the host passes `onFlipBoard`, a Flip button. `findBoardSideOption` finds a view's board-side option by its `x-tau-role: 'board-side'` annotation, and `kernelSettingsGroups` lists a deprecated option only while the view sets it.
- `@taucad/workbench-panes`: the Model pane has a Layers section for the panes a host lists through `ModelSource.useLayerViews` (each a `ModelLayerView`: a title and the pane's graphics actor): a preset, one labelled checkbox and colour swatch per layer, and Dim others.
- `@taucad/workbench`: a view record keeps its pane's layer choice in an optional `layers` field, whose layer ids parse as `@taucad/electrical` layer ids (`layer:top`); the package now depends on `@taucad/electrical`. A build without this field refuses a record that sets it.
- `@taucad/ui`: a new `--opacity-dimmed` design token (0.25).
- `@taucad/tscircuit`: the PCB and assembly views' `side` option carries `x-tau-role: 'board-side'`. The PCB view's `layer` option is deprecated in favour of the Layers section; it still renders, and is removed in the next major version. Kernel version 1.24.1.
