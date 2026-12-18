---
viewer: minor
tscircuit: minor
---

A drawing that declares a board frame (`data-real-to-screen-transform`), such as a tscircuit PCB view, now shows where the pointer is in board units.

- The viewer reads the whole transform, translation and mirror included, not only its scale. The axes start at the board's origin and point along the board's +X and +Y (a bottom view's +X points left), an origin marker sits at the readout's zero, and the grid draws over the opaque board from that origin, at the pitch the 3D grid uses.
- The viewer bar shows the pointer's board X and Y, the board's size and the zoom, in the display unit. Its menu sets the pane's origin at the position shown ("Set origin here") and resets it. A drawing without a declared transform shows no readout and draws as before.
- New display unit `mil` (UCUM `[mil_i]`) in the viewer's units list.
- The graphics machine gains `svgBoard`, `svgPointer` and `svgOrigin` in its context and the `svgBoardChanged`, `svgPointerMoved` and `setSvgOrigin` events.
- The tscircuit PCB view declares its board's extent as `data-tau-board-extent="minX minY maxX maxY"` (millimetres), so the bar shows the board's size rather than the padded drawing's.
