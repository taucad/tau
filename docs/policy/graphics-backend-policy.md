---
title: 'Graphics Backend Policy'
description: 'Dual WebGL/WebGPU Three.js rendering, portable shaders, resource ownership, interaction, backend evidence, and kernel mesh resolution'
status: active
created: '2026-05-07'
updated: '2026-12-22'
related:
  - docs/policy/compatibility-policy.md
  - docs/research/viewer-webgpu-selector-removal.md
  - docs/research/webgpu-migration-graphics-stack.md
  - docs/research/screenshot-viewport-shared-material-state-bleed.md
  - docs/research/webgpu-gltf-edge-near-orthographic-occlusion.md
  - docs/research/viewer-edge-end-bleed-blueprint.md
  - docs/policy/webgpu-rendering-pipeline.md
  - docs/research/threejs-shader-foundation-and-testing-blueprint.md
  - docs/research/viewer-section-view-performance.md
  - docs/research/kernel-tessellation-policy-blueprint.md
  - docs/research/brep-wgsl-field-rendering-blueprint.md
---

# Graphics Backend Policy

Tau prefers native WebGPU for interactive CAD on supported devices and uses the shared node renderer on WebGL2 when WebGPU is unavailable or initialization fails. PBR remains the default material model; post-processing and AO are on by default and AO stays visible during motion. The viewer settings do not expose a post-processing switch. The visible, default-on `webGpu` feature flag selects the backend preference. Rollout qualification is owned by the [high-resolution rendering blueprint](../research/high-resolution-rendering-blueprint.md).

Rules 15 to 17 govern the meshes kernels hand the viewer, captures and exports: how their resolution is named, bounded and reported. The [kernel tessellation blueprint](../research/kernel-tessellation-policy-blueprint.md) holds the rulings (R1, R2) and the measurements behind them.

## Rules

### 1. Resolve the backend once

Resolve interactive viewers through `resolveViewerGraphicsBackend` in `apps/libs/ui-core/src/utils/graphics-backend-override.ts`: the `webGpu` feature flag prefers WebGPU when an adapter is available, otherwise WebGL. Keep persisted per-view preferences normalized to WebGL; the application flag owns the user-facing preference. The internal `?graphicsBackend=` override takes precedence for manual and e2e evidence.

If WebGPU initialization fails, mount the node WebGL2 pipeline on a fresh canvas. Do not mistake Three's node renderer with its WebGL2 backend for native WebGPU, and do not route arbitrary scene or shader errors through an initialization fallback. Dispose a partially allocated owned device; never call Three's normal renderer disposal before initialization completes.

Record the initialized renderer's effective backend in validation evidence. API presence, adapter-probe success and requested preferences are not proof of the selected backend. The operator authorized node WebGL2 fallback and always-on post-processing on 2026-10-25, with broader qualification deferred in the [rollout register](../research/artifacts/high-resolution-rendering-audit/runs/2026-10-18-implementation/node-consolidation/default-rollout.md). Do not portray that product decision as completed cross-device qualification. Retain classic WebGL for explicit reference/offscreen consumers, not automatic interactive fallback. Attribute whole-pipeline comparisons to those pipelines, not to the graphics API or later fixes.

Key `ThreeCanvasInstance` by backend as `ThreeProvider` does. A backend switch must recreate renderer-owned state rather than reusing an incompatible canvas, material graph, controls instance, or post-processing pipeline.

During consolidation, distinguish renderer family (classic or node) from the initialized execution backend (WebGPU or WebGL2). The node renderer class name and adapter availability alone cannot establish execution. Share definitions and contracts across node backends, never incompatible live GPU resources. Preserve one material, frame, depth and lifecycle contract; admit a small backend-specific implementation only when capability or measurements justify it. The destination is two qualified execution backends of one node architecture, not three permanent competing pipelines.

### 2. Create renderers through the shared factory

Use `createRenderer` in `graphics/three/renderer.ts`. The `viewport` preset with `nodePipeline: true` owns interactive antialiasing and backend depth/post-processing choices; the performance-first node candidate uses single-sample scene/frame targets while classic WebGL retains its existing MSAA; `offscreen` owns bitmap-transfer choices; `showcase` owns brand surfaces built on TSL node materials (the metal morph loader), always returning Three's node renderer so one graph serves WebGPU and its WebGL 2 backend. Await `WebGPURenderer.init()` before use, and call WebGL-only methods only after narrowing the renderer. A browser can give a canvas no WebGL 2 context at all (hardware acceleration off, a blocklisted GPU): `createRenderer` then rejects with `GraphicsContextUnavailableError` on every preset, never with three's null-context `TypeError`. A `null` context right after this page's WebGPU device was destroyed by a canvas loss is not that: Chromium tears the GPU channel down with the device and rebuilds it within tens of milliseconds, so `createRenderer` asks again on the same canvas until the channel answers, within `webGlContextRecoveryTimeout`, and only then rejects. Nothing falls back from it, so it is not a WebGPU initialization error: the viewport shows its failure screen with the error's message, a showcase start remembers it for the page (`showcase-backend.ts`) and keeps its stand-in, and Sentry groups it apart at warning level (`graphics-context-failure.lib.ts`). A caller that starts a renderer without awaiting it still handles the rejection.

A showcase surface is not an interactive viewer: it may prefer WebGPU when an adapter exists because Three falls back to the WebGL 2 backend on its own, and it must pause while offscreen, hidden, or under reduced motion. An adapter is not a canvas that presents: Chromium on a software adapter destroys a WebGPU canvas's device at its first presented frame. A surface whose canvas is shown, or copied from, creates its renderer with `presented: true`, which runs the viewport's first-frame check and reports such a canvas as a canvas loss (`reportWebGpuCanvasLoss`); the surface then starts once more on a fresh canvas with the backend resolved again, which lands on WebGL (`showcase-backend.ts`). It scales its own cost to the device: tessellation, post-processing, thin-film shading and frame rate follow a quality tier, and a frame-time governor steps pixel ratio, bloom and frame rate down under load.

The glass prism loader is the second showcase surface and shares the engine: the frame loop and governor (`showcase-frame-loop.ts`), the bloom and capture pipelines (`showcase-post.ts`, `showcase-capture.ts`), the studio prefilter, the radial morph sampler and the React lifecycle (`showcase-loader.tsx`). What it adds is a light sheet: the beam is ray-traced on the CPU through the body's cross-section each frame (`glass-prism-light-field.ts`, pure and unit-tested) and drawn as ribbons the GPU never has to trace. The body is image-based glass, transparent and premultiplied, so the page shows through it; on a dark page the traced light is added, on a light page it is printed, because light added to white is invisible. A new showcase surface reuses these modules rather than growing a loop, a governor or a capture path of its own.

Inline spinners do not each get a renderer. A browser allows a page sixteen live WebGL 2 contexts and evicts the oldest without warning, and every spinner draws the same animation, so one page-level service owns a single inline-tier controller and copies each frame it draws into the plain 2D canvas each spinner holds (`metal-morph-spinner-service.ts`, `MetalMorphSpinner`). A product surface mounts `MetalMorphSpinner`, never a dedicated loader per row; `MetalMorphLoader` stays for a surface large enough to justify its own context, such as the showcase stage. The service holds the same playback gates as a dedicated loader and releases its renderer once the page has gone without spinners. It reads the renderer's drawing buffer once per frame into a 2D snapshot and fans that out, so the GPU surface is read once however many spinners there are; a paint that throws costs only that canvas its frame, never the others; and its diagnostics count the spinners that missed the latest frame, which a showcase or a test reads as the unison invariant.

Do not instantiate a renderer in a consumer unless that file is an established shared factory with an explicit use case.

### 3. Maintain portable shader paths

Viewport-visible custom materials require a TSL/NodeMaterial WebGPU path alongside any WebGL GLSL material still in service. Keep one semantic parameter contract across both implementations.

The field presenter and the BRep table presenter are the two exceptions. The field presenter draws project-authored WGSL and has no WebGL path. On WebGL2 the viewer shows the kernel's meshed view, or a stated "needs WebGPU" condition when the kernel offers none. Host-owned inputs of the field presenter (section planes, lights, step cap) keep one semantic contract with the mesh materials.

The BRep table presenter draws the `brep` view of a `brep-table` artifact with static Tau programs ([shader policy rule 10](webgpu-shader-and-pipeline-policy.md#10-test-shaders-as-a-layered-executable-contract)) and has no WebGL path. The `brep` view is WebGPU-only: WebGL2 sessions keep the kernel's mesh view (`model`). Its section planes, lights and picking keep the mesh view's contract, and its face and edge ids equal the mesh view's for the same build. One exception: during an unconfirmed preview of a tree-drawn part, a pick reports the component and face highlight pauses until the commit.

The next three sentences adopt the [BRep blueprint](../research/brep-wgsl-field-rendering-blueprint.md)'s recommended D24 and D25 as policy; hardware qualification for a device class may change them. Until hardware qualification passes for a device class, `brep` is not the default there: it is listed after `model` and shown only when chosen. Software adapters are such a class, where the mesh view was measured faster: `model` stays the default and `brep` is listed after it, reachable by choice. Captures, thumbnails, GeoSpec, AR and print read the mesh view of the committed build, whatever the adapter.

Inside a reusable `Fn`, call `.toVar()` without an explicit name; an immediately invoked one-use `Fn(...)()` may use a name. Reused declaration names collide when TSL inlines the function.

Custom WebGL `ShaderMaterial` output must apply the same color-management transform as built-in materials. Do not calibrate source colors against a known broken color or blend path.

### 4. Declare transparency and depth behavior explicitly

When opacity is below one, set `transparent: true` on both backends. Library wrappers such as Drei lines do not supply a portable default.

Highlights, ghosts, labels, contours, gizmos, and other overlays must state `depthTest` and `depthWrite` deliberately. Preserve opaque focused-surface depth writes; dimmed/ghost surfaces and overlay outlines must not occlude later geometry unless their contract explicitly requires it.

Overlays retain the same CAD semantics on both backends; final appearance parity remains a qualification gate. The node candidate blends transparent lines and grid in linear light and performs one final shader output conversion. For Neutral tone mapping, its bounded composed color uses hardware-sRGB RGBA8 storage (automatic decode/encode around linear blending); HDR scene radiance stays RGBA16F. Both node backends compose AO once and apply surface FXAA from this composed storage into reused scene RGBA16F color, before analytic lines and overlays. Keep this as the sole AO-on surface-composition path; historical fused comparisons belong to source revisions and research artifacts. Other tone mappings retain a linear RGBA16F frame. Do not confuse storage encoding with shader output encoding or reduce depth precision when changing color storage. Do not add viewport-copy gamma compensation to that path. Keep the classic reference unchanged and measure coverage, blending and final encoding separately.

### 5. Preserve depth ordering

The native WebGPU viewport enables reversed floating-point depth. Node WebGL2 uses logarithmic perspective depth and linear orthographic depth; select the convention from the current camera without specializing a shared shader to its first camera. AO reconstruction, copied depth and cap crossings must consume the same convention. Keep the geometric clipping interval unchanged when adapting AO reconstruction.

Register `reversedDepthTransparentSort` so transparent objects remain back-to-front under reversed clip-space Z.

GLTF lines retain their geometric depth. Resolve coplanar separation on the owning triangle material with bounded polygon offset; never pull a line toward the camera in view, clip, or depth space. Size the slope term to half the drawn edge stroke in device pixels, plus half a pixel where the depth is evaluated at fragment centres: the off-spine fragments of a coplanar edge need nothing more, and any larger margin shows hidden edges that end on a face boundary as ticks past its contour. On WebGL the shader term is the whole separation; leave the rasterizer offset at zero, because the orthographic log-depth path writes `gl_FragCoord.z`, which can already carry it.

A shadow a model casts on itself compares the caster with the drawn surface texel by texel, so bake it from the drawn surface alone: a mesh's own triangles, or a traced presenter's own march. A simplified or sampled caster serves only shadows that fall on something else and are blurred wider than its error, such as the floor's. When the drawn surface is too costly to bake, or has changed since the bake, show no self-shadow. `KeyLight.bake` takes only `SurfaceCaster` meshes and fields that draw themselves.

### 6. Separate base capability from exact diagnostics

Synchronous render decisions may use manifest and broad-phase capability data. Exact section intersections and overlap diagnostics remain asynchronous and may refine diagnostic output. Do not block ordinary rendering on exact analysis or present a broad-phase candidate as an exact result.

Draw section caps with the stencil buffer (`graphics/three/utils/section-stencil-caps.ts`), never with per-frame CPU slicing, polygon booleans or triangulation. A cut is never refused: it commits as soon as it is made, and each source is capped as well as its surface allows.

- **Exact**: a source whose welded edge census balances (every edge, once coincident vertices are welded, is used as often in each direction) and that is shown whole. Its meshes count their crossings of the cut in the stencil (nonzero), a polygon on the cut plane fills where the count is non-zero, and a stencil overlap bit marks the pixels where two owners' solids hold the cut, so overlap equals what the exact boolean would find. The cap's main-thread cost follows the cut pieces and the sources' meshes, never their triangles. Slivers with three distinct indices are faces like any other.
- **Per loop**: any other source (an open or non-manifold surface, or one shown in part). A worker slices its shown triangles when a face's plane changes, and fans over the closed loops it finds count into the stencil **even-odd**; the same cap polygon, stripes, overlap and outline then draw. Open chains are outlined in `sectionCapOpenChainColor` (`--destructive`) at the outline's width, open regions stay unfilled, and the source's materials draw both sides while it is cut, so its inside shows through them. The last landed slice stays drawn until the next lands. Overlapping shells inside one such source cancel, as even-odd does.
- **Pending**: a source whose census has not landed is cut and outlined, uncapped, until it does.

Node cap outlines and their padded clipping masks use analytic triangle-plane world-position differentials. Do not derive those footprints from neighboring fragment values: cross-primitive derivatives reproduced unstable contour coverage under unchanged inputs. The cap owner caches an outline-only triangle stream with constant geometric normals per source revision; original surface geometry and stencil draws remain unchanged. This one-time preprocessing may visit triangles, but ordinary camera/transform updates must reuse the buffers and preserve mesh-level batching. Invalidate changed source attributes/indices, retire unused derived buffers and dispose them with the cap owner. Keep geometric depth and hidden-line semantics unchanged; qualify coverage under primitive regrouping and subpixel motion on both node backends. This requirement does not prohibit appropriate derivatives elsewhere.

The grade is diagnostics, never interface text: it is published on the section helper's `userData`, in Tau debug, and as `renderer.section-cap-graded` spans. A census above `maxSynchronousBvhTriangles` runs in the section worker and never falls back to the main thread; a worker failure caps that source per loop. Stencil operations live only in the cap owners that `section-view-cleanup.ratchet.test.ts` names. On node WebGL2, the post owner shares one D24S8 attachment between the scene and composed frame; initialize or resize both targets before the authoritative scene write, clear depth/stencil for that write, and preserve them during the color-only composite. Native WebGPU retains separate scene depth and frame depth/stencil with composite depth installation. The owner retires both targets together; no independent consumer owns the shared attachment. Caps draw into the composed frame after its scene color/depth are ready. Classic caps draw on the canvas after its depth bridge. Caps are not tone-mapped or ambient-occluded. Later grid/highlight draws retain cap depth, and node output encoding occurs only after all overlays.

### 7. Preserve one viewport lifecycle

Keep one camera, controls, gizmo, and renderer lifecycle per canvas. Camera replacement, fit-to-view, controls listeners, and gizmo synchronization must use the owning graphics state and clean up the prior instance.

Interactive viewers use `frameloop="demand"`. Call `invalidate()` after every visible user-state change and while damping or animation still needs frames.

### 8. Treat cloned render state as explicit ownership

`scene.clone()` is shallow for materials. Clone-and-render code may dispose only resources it allocated. Allocators return an explicit material set; teardown passes that set to the current disposal helper. Never infer ownership by traversing `isMesh`, because line objects can share live viewport materials.

A TSL graph or `onBeforeCompile` material that depends on renderer flags must not be shared between renderers with different reversed-depth, log-depth, sample-count, or output-color-space settings. Allocate a fresh secondary-renderer material.

### 9. Bound geometry and material caches

Factory-produced derived geometry uses a bounded module-scope LRU keyed by stable parameters. Eviction disposes the entry; callers treat returned geometry as non-owned and immutable.

Resources allocated with `useMemo` require matching effect cleanup. Dispose only resources marked as internally owned; never dispose caller-supplied resources.

### 10. Keep picking local and clipping-aware

Answer pointer hover and click on the model from the GPU pick in `graphics/three/utils/model-gpu-pick.ts`. Its pass draws what the viewport draws (transforms, visibility, layers, face side and the section clip) into an ID and world-position target, only when its inputs changed and the camera is still, and reads it back asynchronously. A pick is answered synchronously from the read-back copy; while the copy is stale the pick is pending: hover stays as it is, a click is neither a selection nor a miss, and the pointer is resolved again once through R3F `events.update()` when the pass lands.

Rays the pick cannot answer (not through a camera pixel, or a renderer that cannot read the pass back) and exact consumers such as measurement and section topology use `raycastFirstVisibleMeshHit` in `graphics/three/utils/bvh-raycast.ts`. Pass the active clipping state so a clipped first triangle cannot hide a farther visible hit. A tree above `maxSynchronousBvhTriangles` is built in the BVH worker on demand; until it lands its mesh is pending, never a miss.

Do not patch `Mesh.prototype.raycast`. Section handles and the plane picker may use the stock raycaster only on their own subtrees.

Coalesce high-frequency pointer work through `createRafCoalescer`, with the latest event winning once per animation frame.

### 11. Model gesture state explicitly

Send measurement and overlay pointer events to their owning XState machine. Use the view camera's `input.dragging` state, entered only by a pose the person made while the controls adapter's gesture is held, to discard camera drags. Do not infer orbiting from camera position or quaternion deltas.

### 12. Validate behavior, not only graph shape

Shader graph snapshots and source fingerprints are supplementary. Pair them with focused runtime assertions. For user-visible parity, use the backend e2e harness and remote-canvas screenshots with deterministic pixel characteristics. Where a headless adapter cannot present frames, read an offscreen render target back through the renderer so the backend still yields pixel evidence; keep presented-canvas screenshots wherever the canvas does present.

The render tier (`@taucad/viewer/graphics/three/render-tier`) drops ambient occlusion, FXAA and speculative camera preparation on a software rasterizer, and shrinks the environment cubemap. A test that asserts one of those passes declares it: it runs under the tier's test-only override with the features it asserts (`HardwareComposition` in `packages/viewer/src/test/hardware-composition.test-utils.tsx` for the composition) and asserts the tier the canvas resolved, so it never passes or fails on whichever adapter it got. Override only what the row asserts: SwiftShader filters a hardware-size environment for minutes. Frame-time claims are hardware claims and run on a real GPU.

Test backend construction, WebGPU initialization, reversed-depth transparent ordering, alpha/depth state, clone ownership, cross-renderer material isolation, demand-frame invalidation, cache eviction, clipping-aware picking, and gesture cancellation.

Apply [shader/pipeline policy rules 14–15](webgpu-shader-and-pipeline-policy.md) to optimization acceptance: distinguish functional correctness, appearance investigation, measured benefit and rollout qualification. Backend parity does not require byte-identical antialiasing from different rasterization algorithms. Preserve CAD semantics and qualify boundary/temporal appearance explicitly.

### 13. Change pointer-rate scene objects in place

Pointer-rate updates change existing scene objects in place. A drag, scrub or hover step writes positions, draw ranges and uniforms into the materials, textures and geometry already in the scene, and rebuilds an object only when its structure changes, such as a handle's kind or selection. It never rebuilds and disposes materials, textures or geometry per step: three r184 `WebGLPrograms.releaseProgram` deletes a program when its last material is disposed, so the next frame links it again, and new textures and geometry upload again. Building the replacement before disposing the old one does not help, because a material takes its program only at its first render. When a transparent object's geometry is written in place, park vertices past its draw range inside the drawn shape: three sorts transparent objects by their bounding-sphere centre.

The one exception is a reused fat line that must grow. WebGL caps an instanced geometry's draws at the instance count its buffer held at its first draw until the geometry is disposed, so a `LineSegmentsGeometry` that must grow past its first-draw segment count is recreated. While its segments fit, it is written in place.

### 14. Return early from unchanged per-frame work

Per-frame work returns early when its inputs are unchanged. A `useFrame` callback or render-loop task derives a key from everything that changes its output, including a result that lands later such as a worker response, and does nothing while the key matches the last one it applied. Key a plane, matrix or other object that changes in place by its values, not its identity. A demand frame loop still renders for orbit, damping and every other `invalidate()`, so per-frame work without a key repeats on each of those frames.

### 15. Name mesh resolution with one tessellation vocabulary

A kernel view or export option `tessellation` is a quality preset or the kernel's explicit object, never both (ruling R1). The TypeScript type is the union, the Zod schema is a union of the preset enum and a strict object, and the JSON Schema is a `oneOf`; a value carrying a preset and a tolerance together is a type error and a `VALIDATION_ERROR` naming both forms. The OCCT kernels (replicad, opencascade, build123d) share `occtTessellationSchema` in `@taucad/occt-core`.

| Preset       | Linear tolerance (D = bounding-box diagonal) | Angular tolerance | Use                                                                                         |
| ------------ | -------------------------------------------- | ----------------- | ------------------------------------------------------------------------------------------- |
| `low`        | D / 500                                      | 30°               | First look, thumbnails, large assemblies                                                    |
| `medium`     | D / 2000                                     | 20°               | Quicker look at a heavy model                                                               |
| `high`       | D / 8000                                     | 12°               | Viewer preview, `evaluate_model`, `screenshot` and `export_model` default, GeoSpec evidence |
| `extra-high` | D / 32000                                    | 6°                | Explicit request only                                                                       |

Preset linear tolerances are clamped to 0.001–50 mm. The explicit object is absolute: `linearTolerance` is millimetres and `angularTolerance` degrees in every kernel, and OCCT always meshes in absolute mode, so a plugin that needs another representation converts inside itself. An explicit object that omits a field takes the kernel's absolute default for it (0.02 mm and 20° to view, 0.01 mm and 20° to export).

Precedence replaces and never merges: a per-call option wins whole over the stored viewer record, which wins whole over the kernel default. No level combines its fields with another level's, and an explicit object never rides beside a preset. Model-declared hints are not implemented; until they are, models keep tessellation out of their parameters.

The kernel-settings pane renders such a union as two modes, Preset (one segmented control of the presets) and Custom (the explicit fields in their `x-tau-unit` units). Switching modes replaces the stored value; it carries nothing across.

**Why**: agents and people need a one-word choice that means the same in every kernel, manufacturing exports need exact values, and a merged form would have two sources of truth.

CORRECT (`options` on `evaluate_model`, `screenshot` or `export_model`):

```text
{ "tessellation": "low" }
{ "tessellation": { "linearTolerance": 0.01, "angularTolerance": 12 } }
```

INCORRECT (a `VALIDATION_ERROR`):

```json
{ "tessellation": { "quality": "high", "linearTolerance": 0.01 } }
```

### 16. Mesh at the requested resolution and report what was delivered

No lane has a triangle budget. A preview, capture or export meshes once at the requested tessellation (a preset or explicit values) on every device, and is never coarsened or refused for its triangle count. The fallback `gltfEdgeDetection` middleware draws edges at any size. A host may still refuse a load against its own admission limits, such as GeoSpec's subject size, with `RESOURCE_LIMIT`; that limit belongs to the consumer, not the mesher.

Every render reports its effective resolution on the result's `tessellation`: triangles, vertices and elapsed time. Tolerance-meshed kernels add the requested form and the `linearTolerance` and `angularTolerance` the mesh was produced at. Voxel kernels add `voxelSize`, `activeVoxels` and `memoryBytes`. A kernel that changes its mesh output reports it here and moves its kernel version, so the geometry cache does not serve meshes from before the change. `TESSELLATION_DOWNGRADED` stays declared for stored results and telemetry, and no kernel emits it.

**Why**: a coarsened preview showed a different part from the one the author asked for, and a refused export blocked a legitimate print. The cost of a fine mesh is the author's to choose, and the report shows it to them: the triangle count, the elapsed time and the resolution. The viewer's cost scales with triangles, so a coarser preset or explicit tolerance is how an author lightens a heavy preview (kernel budget program D1 to D3, 2026-11-05).

### 17. Keep a voxel model's grid; lighten only its display mesh

In voxel kernels (PicoVoxel, PicoGK) the voxel size is the model (ruling R2). No lane of the harness changes `voxelSize`; it is a model parameter, never a tessellation option, and iteration goes through per-call `parameters`. Choose it from the thinnest feature, about one third of the thinnest wall or strut: field evaluation time scales with 1/h³, and memory and triangles with 1/h².

A voxel view lightens its display mesh in the kernel, through OpenVDB mesh adaptivity: an unset view `meshAdaptivity` resolves to 0.25 (Balanced) where the kernel can mesh adaptively (PicoVoxel's default `fast` lane, a PicoGK runtime that meshes adaptively), and the tessellation report carries `adaptivity` when the delivered mesh is adaptive. Exports and GeoSpec subjects mesh uniformly unless the caller asks otherwise. No host middleware simplifies a delivered mesh (display simplification was removed on 2026-11-02); a heavy voxel preview is delivered as produced, and `meshAdaptivity` or a coarser per-call `voxelSize` lightens it.

**Why**: coarsening the grid changes the part (thin walls vanish, volumes move, tests flip), while adaptive meshing changes only the picture. Meshing coarser at the source is cheaper than simplifying a finished mesh, which delayed the first preview more than it saved downstream.

## Ownership

- Backend resolution: `packages/viewer/src/graphics/graphics-backend.ts`
- Canvas lifecycle: `packages/viewer/src/graphics/three/three-context.tsx`
- Renderer presets: `packages/viewer/src/graphics/three/renderer.ts`
- Transparent ordering: `packages/viewer/src/graphics/three/reversed-depth-transparent-sort.ts`
- Materials: `packages/viewer/src/graphics/three/materials`
- Picking and scheduling: `packages/viewer/src/graphics/three/utils`
- Graphics state: `packages/viewer/src/machines/graphics.machine.ts`
- Tessellation vocabulary and presets: `packages/core/occt/src/occt-schemas.ts`, `packages/core/occt/src/occt-tessellation.ts`
- Kernel-settings pane: `packages/viewer/src/cad/kernel-settings.tsx`
- Voxel view adaptivity: `packages/plugins/picovoxel/src/picovoxel-meshing.ts`, `packages/plugins/picogk/src/picogk-render.schemas.ts`
- Tessellation report on `evaluate_model`: `libs/chat/src/schemas/tools/evaluate-model.tool.schema.ts`
