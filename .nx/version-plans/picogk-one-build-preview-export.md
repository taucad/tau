---
picogk: minor
native-process-core: minor
---

An export after a PicoGK view no longer runs the program a second time. The desktop worker keeps the last build's scene until the next build and, when the export asks for other meshing than the view (a Balanced view, then a uniform glTF or GLB export), meshes that scene's `Voxels` again at the export's meshing through the same capture a build makes. The bytes equal a fresh build at that meshing. The kernel asks only when the mirrored workspace, the entry and the parameters are unchanged since the view's build, and the worker refuses a scene whose shown `Voxels` changed or was disposed after it was shown; either way the export runs the program as before.

`@taucad/native-process-core`'s workspace mirror adds `revision()`, which advances whenever a sync writes or removes a file.

The worker protocol stays at version 8: a published layer that predates `remesh` answers it as an unknown method, and the kernel then builds. The layers pinned in `tau-plugin.json` keep running until a release rebuilds them and a follow-up re-pins them.
