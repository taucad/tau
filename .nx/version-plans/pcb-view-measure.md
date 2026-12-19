---
viewer: minor
---

Measure between two points in the PCB view (electronics viewer charter W8).

- `@taucad/viewer`: a drawing that declares its board frame (`data-real-to-screen-transform`) gets Measure in the bar and on `M`. Two clicks place the points (no drag); with an electrical document they snap to pad centres, via centres and trace ends on the shown layers. The measure row reads the board Δx, Δy and distance in the display unit (mm, mil or in, to 1 µm) and announces each point and result; `Esc` drops a half-placed point, then the finished measurement. While measuring, clicks place points and do not select. A drawing without a board frame keeps Measure off. The graphics machine holds the measurement as `svgMeasurement` (events `svgMeasurePointPlaced`, `svgMeasurementCleared`; outcome `measurementCleared`). `ToolToggle` takes an optional `isAvailable`.
