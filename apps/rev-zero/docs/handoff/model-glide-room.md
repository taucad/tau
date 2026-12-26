# Handoff: the glide between builds, in the room

A draft. **It has never been compiled or run.** It makes a model in AR glide from one build to the next, as the viewer does in #4059.

## What it is written on

- #4059 at `b8800703b8` (the glide in the viewer) and #4062 at `1484c9f9b3` (AR as a mode of the model's screen), merged by hand in `9c8fba65ea`. That merge is rough: `Demo.swift` was taken from #4062 whole and lost the `glide` view, and `screens.sh`, `charter.md` and the proofs were taken from #4059 whole. Do not merge this branch.
- The draft itself is `git diff 9c8fba65ea c72f80e061`, seven files. On 26 December it applied to the head of #4059 (`312d3d3d25`) with conflicts in `ModelView.swift` only. Applying cleanly says nothing about whether it still fits.

## What it does

- `Glider` (`Motion.swift`) holds the scene shown, the glide to it, and a newer scene that waits for a fade. The viewer's own copy of that logic moves there, and the room gets one too.
- `Bender` (`Bender.swift`) holds the two GPU kernels: `bend`, moved out of `Renderer`, and a new `settle`, which writes a mesh as it is on its way, because RealityKit cannot add offsets itself.
- `Room` gives each gliding mesh a temporary `LowLevelMesh`. The built mesh is never written to and returns when the glide ends. Parts that swing follow `Path`; parts with no match fade by opacity.
- `size` and the model's foot follow the box of the moment. `aside` carries a change of the middle, so the place it stands on should not jump.
- `RoomLight.light` takes parts with their present transform and vertices. It bakes from 8 directions for each step of a glide, and as before at the end. Above 250,000 triangles the shade waits for the end.

Decided: only exact meshes are picked or measured; without `RoomLight` there is no glide; Reduce Motion fades.

## Unchecked

- Everything: Swift, Metal, looks, memory, heat. 250,000 triangles and 8 directions are guesses.
- Whether `LowLevelMesh.replace` in the light's command buffer is in step with RealityKit's drawing.
- Transparency while two parts fade into each other. The viewer uses sample masks, which RealityKit does not offer here.
- That the foot holds still. `--demo room-check` should be extended to look in the middle of a glide.
- `Demo.view == "room-glide"` stops a glide half way for a photograph, but no such view exists in `Demo.swift` yet.

## Where #4059 stands

- `2a0f11d9fa` passed every check of the Rev0 workflow, photographs included. Later commits on that branch are other people's and were not checked here.
- In the simulator, glides of six examples ended on the build's own picture. An earlier run had more late frames while a slider is dragged (143 of 661 over 50 ms, against 13 to 72 of about 800 without it); the main thread was waiting for a drawable. No phone or tablet has been measured.
- Strong twists, new counts of flutes or teeth, and lattices dissolve instead of gliding.

## Next

1. Land #4059.
2. Apply the draft to the trunk, resolve `ModelView.swift`, and compile.
3. Add the `room-glide` view and the check of the foot, then look at the photographs.
4. Correct the line in the charter's known limits that says the room shows a new build at once.
5. Measure frame rate and heat on a device.

## Read for the method

- Progressive meshes and geomorphs: https://www.hhoppe.com/proj/efficientpm/
- Survey of mesh morphing: https://graphics.cmlab.csie.ntu.edu.tw/~robin/courses/gm13/note/morphing-prn.pdf
- Cross-parameterization: https://cs.ubc.ca/~vlady/cross/cross.htm
- Differentiable CAD programs: https://arxiv.org/abs/2110.01182
- Changing geometry in RealityKit: https://developer.apple.com/documentation/realitykit/generating-interactive-geometry-with-realitykit
