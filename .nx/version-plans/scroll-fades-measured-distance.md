---
taucad-ui: patch
---

Scroll fades no longer stay on an edge after the box stops overflowing. A strip scrolled to its active tab while its pane was narrow kept its leading tab faded at `scrollLeft` 0 once the pane widened and nothing was left to scroll: in Chromium a finished scroll-driven animation holds its last value after its timeline goes inactive, and the leading-edge animation finished as soon as the strip was scrolled past `--scroll-fade-size`.

`scroll-shadows-x`, `scroll-shadows-y` and `scroll-shadows` now measure how far the box is scrolled from each edge into four registered lengths (`--scroll-before-x`, `--scroll-after-x`, `--scroll-before-y`, `--scroll-after-y`) and place each mask stop at `min(distance, --scroll-fade-size)` from its edge. The tracking animations overshoot the scroll range by 1px at both ends and fill `none`, so none of them ever finishes: an inactive timeline, a box with nothing to scroll and an engine without scroll timelines all leave every distance at `0px`, which draws no fade. The `--scroll-fade-left`, `-right`, `-top` and `-bottom` colour properties and their keyframes are removed; `--scroll-fade-size`, `--scroll-fade-end` and `--scroll-fade-keep` are unchanged.
