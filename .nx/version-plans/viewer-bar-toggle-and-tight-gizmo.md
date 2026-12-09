---
viewer: minor
agent-plugin: minor
---

On a phone, `ViewerControls` docks its bar beside a new always-present show and hide toggle in the stage's bottom-right corner ("Show viewer tools" / "Hide viewer tools", with `aria-expanded` and `aria-controls`). The corner is inset 16 px (12 px from the right under 330 px), so the toggle centres over a drawer header's Close, and the bar sits 4 px from it. The bar starts closed, a new bar starts as the last choice, and each tool started from its key opens a closed bar; the toggle comes before the bar in the tab order. A desktop bar keeps its place and is always shown, with no toggle. The bar is a capsule while it is one line, and a box concentric with its circles while rows stack above it; its tools, More tools, Viewer settings and Done are full circles or capsules at every width. A phone line now keeps all seven tools from a 414 px frame, five from 375 px and four below (`phoneLineToolCount`). The view cube sits 8 px in from the stage's edges instead of 24 px, and Viewer settings offers no Gizmo switch on a phone. The agent plugin's viewer tab draws no view cube on a phone either.
