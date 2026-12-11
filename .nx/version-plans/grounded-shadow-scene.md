---
viewer: minor
workbench: minor
types: minor
---

The viewer's default scene is grounded: the model casts a soft overhead shadow and a thin contact seam on an invisible floor, over a vertical gradient backdrop (dark mode adds a faint floor light under the part). A new Shadows switch in the viewer settings (on by default, for the session) turns the shadow off. The grid and axes stay available and are now off by default: `tauViewDefaults` (`@taucad/workbench`) sets `display.grid` and `display.axes` to `false`; the frozen `viewRecordV1Defaults` are unchanged, so a view file that holds `grid: true` inherits and shows no grid unless the person turns it on.

`viewerRenderProfile` (`@taucad/types/constants/viewer-render-profile`) gains the `backdrop` (gradient stops per colour scheme, dither) and `ground` (bake, contact seam, blur kernel, fades, ground occlusion and per-scheme shadow and floor-light tints) sections, shared with nanoraster for render parity.
