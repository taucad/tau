---
viewer: minor
---

A field is cut by the viewer's section like a mesh. The presenter reads the same pieces as the mesh clip, up to eight, each one or two half-spaces in the render frame, removes their spans from each ray and marches what is kept; where a ray leaves a removed span inside the solid it shows the cap, facing the eye, in the module's own material. Adding, moving or clearing a cut is a uniform write: no shader module or pipeline. `FieldPresenter.writeSection` takes the clip, and `FieldSectionClip` is its type.
