---
viewer: minor
workbench-panes: minor
---

A board can be inspected on the 3D model as it is in the PCB drawing. Hovering or clicking the board's copper finds the pad, trace, via or pour there from the board's document: the point on the board goes back through the board's binding into board millimetres, its height says which side it is on, and the copper on that side's outer layer is searched. A pad names its part. A point on the board's edge wall is the board itself. The hovered and selected copper and a highlighted net are tinted on each outer face of the board, and the rest of the board is dimmed while a net is highlighted; a part standing on the board hides the tint under it. A part, pad or net selected or highlighted in one view of a file shows in its others.

- **`@taucad/viewer`**: the glTF mesh resolves board picks and draws the board's inspect overlay when its GLB carries a bound electrical document. The graphics machine takes `frameModelSelection`, which frames the unit's selection in the pane (the camera in a 3D view, the drawing in a PCB view), now or once the pane's next drawing is shown (`afterArtifact`). The SVG view adapter takes `frameBoard`.
- **`@taucad/workbench-panes`**: `ModelComponentHostActions` takes `showInView` (`ModelComponentShowInView`, with `ModelComponentViewOffer`), and the part menu offers "Show in ‹view›" for each of the file's other views.
