---
field-core: minor
---

`@taucad/field-core/testing` exports `thinShellEar`, a thin-shell ellipsoid field (`FieldRender`) whose wall is thin compared with the march step, and `thinShellEarField`, its float64 reference. Both the image transcoder's march test and the viewer's `tau_trace` test use it, so the two renderers are held to one fixture.
