# Decisions: glides

## D100: A new build is reached by a glide from what is on screen, for every kernel, worked out from the two finished meshes alone

No kernel has to know about it. Asking a kernel for shapes in between would cost a build for each frame, and names of faces differ between kernels or do not exist.

## D101: Faces are matched by their normal, place, size and neighbours, then corners with corners, edges with edges and insides with insides (`core/src/morph.rs`). A face with no partner grows out of the edge it took the place of

Nearest points alone would pull an edge across a face. This keeps edges sharp and lets a hole or a fillet appear and go.

## D102: Meshes whose match would start more than 6 % off in volume or 12 % in area, or above 150,000 triangles or 1,200 faces, dissolve into each other

A wrong match folds and tears. A fade never does.

## D103: The exact new mesh is what is drawn, plus an offset for each point that the GPU keeps and that ends at zero. Picking, measuring, sharing and the assistant's pictures never see it

The end of a glide is the build itself, not something close to it. In the room RealityKit takes meshes and no offsets, so there the GPU writes the points on the way into meshes that last as long as the glide, and the exact ones follow.

## D104: A glide lasts twice the time between two builds, from 33 to 320 ms, and a build that arrives during one is taken up from the present place and speed; one that arrives during a fade waits for its end. Reduce Motion fades instead

Under a finger the shape is always on its way and never stops between two builds. A single change is over before it is waited for.

## D225: What did not change is paired with itself first, so only what a change touched moves

Parts were paired by their place among those of one statement. A part that came or went moved all after it up by one, and each glided out of its neighbour. Now a part with the same shape in the same place is itself (`core/src/protocol/partners.rs`, proved), then one that fills the same box. The rest go by their number when as many parts were built, and otherwise to the nearest of their kind, or fade.

The solids inside one mesh follow the same rule before their faces are matched. When solids only came or only went, the two meshes dissolve: the others are the same in both, so only the new or old one is seen to fade. `cargo run --release --example glide -- <folder> <name>=<before>:<after>` says what would move.
