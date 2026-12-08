---
viewer: minor
agent-plugin: patch
---

`ViewerControls` docks its bar beside a new always-present show and hide toggle in the stage's bottom-right corner ("Show viewer tools" / "Hide viewer tools", with `aria-expanded` and `aria-controls`). The bar opens out of that corner; a desktop bar starts open and a phone's closed, a new bar starts as the last choice on that kind of device, and each tool started from its key opens a closed bar. The toggle comes before the bar in the tab order. The bar is a capsule while it is one line, and a box concentric with its circles while rows stack above it; its tools, More tools, Viewer settings and Done are full circles or capsules at every width. A phone line now keeps all seven tools from a 414 px frame, five from 375 px and four below (`phoneLineToolCount`). The view cube sits 8 px in from the stage's edges instead of 24 px, and Viewer settings offers no Gizmo switch on a phone. The agent plugin's viewer tab draws no view cube on a phone either.
