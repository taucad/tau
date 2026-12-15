---
taucad-ui: minor
workbench-panes: patch
agent-plugin: patch
---

Scroll fades no longer shade an edge with nothing beyond it. The workbench and Viewer tab strips restated the horizontal fade with a duration-less `animation` shorthand; an engine whose initial `animation-duration` is still `0s` pinned that scroll timeline to its last keyframe, so an overflowing strip faded its leading tab at rest and cut its trailing tab without a fade. A strip that overflowed by a rounding sliver also reached the full leading fade at the end of its 1px scroll range.

New: `@taucad/ui/styles/scroll-shadows.css`, the one definition of `scroll-shadows-x`, `scroll-shadows-y`, `scroll-shadows`, `scroll-shadow-bottom` and `scroll-shadow-right`. Import it after `tokens.css`. Every edge is its own animation written as longhands with `animation-duration: auto` and `animation-fill-mode: both`, ranged over the first or last `--scroll-fade-size` pixels of scroll. `--scroll-fade-keep` adds a mask layer that stays opaque under a faded edge, such as a strip's border.

The Dockview theme applies `scroll-shadows-x` to `.dv-tabs-container` and keeps its border through `--scroll-fade-keep`. The agent plugin's viewer imports the shared stylesheet, so its tab strip and `scroll-shadows-*` surfaces now fade as the app does; before, it had no scroll fades.
