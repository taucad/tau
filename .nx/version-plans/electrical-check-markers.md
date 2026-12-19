---
runtime: minor
viewer: minor
workbench-panes: minor
tscircuit: minor
agent-plugin: minor
---

A board's checks appear on the PCB view and are reachable from the issues list (electronics viewer charter W6). Each check the kernel reports at a board position is a marker of the board's electrical document, drawn as a glyph at that position: an error is a red circle with a cross, a warning an amber triangle with a bar, a note a circle with an `i`. An issue that names a marker the view draws offers Show on board, which frames the marker and marks it with a ring; the Layers section's Check markers switch hides them all.

- **`@taucad/runtime`**: `IssueMarkerDetails` (`{ marker: string }`) is a kernel-neutral issue detail naming the marker a view's document draws for the issue, beside `ResourceLimitDetails`.
- **`@taucad/viewer`**: a new `./graphics/metadata/issue-marker` export reads that detail from untrusted issue details (`readIssueMarker`) as an `IssueMarkerId` (`issueMarkerIdSchema`). The SVG inspect layer draws the document's markers at a constant size on screen. The graphics machine holds the drawing's markers (`svgMarkers`, `selectSvgMarkers`, and `selectSvgMarkerIds` for a host's issues dock), whether the pane shows them (`isSvgMarkersShown`, event `setSvgMarkersShown`) and the marker an issue revealed (`revealedSvgMarkerId`, event `revealSvgMarker`, which frames it). `electricalMarkerRect` gives the box a reveal frames; the live region says which check is shown.
- **`@taucad/workbench-panes`**: `ViewerIssues` takes `markerIds` and `onShowMarker` and offers Show on board on each issue whose details name one of those markers, in the bar's list and on a phone's issue page. The Layers section shows a Check markers switch with the count when the drawing has markers.
- **`@taucad/agent-plugin`**: the page's issues offer Show on board on the PCB view.
- **`@taucad/tscircuit`**: every check with a board position, the silkscreen checks included, is a marker of the electrical document, and on a board its issue names the marker in `details.marker`. Kernel version 1.24.4.
