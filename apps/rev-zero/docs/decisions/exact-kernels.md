# Decisions: two kernels for exact shapes

## D477: SolidGrad is a second kernel for exact shapes, beside Replicad

The owner approved it on 2026-12-30, after a trial in which it gave no wrong number. It is written in Rust, compiles for every system without a build of its own, and can say how a volume changes with a size. Replicad stays the main kernel: it can do more and is faster on most models.

- **It is a fixed copy**, in `core/solidgrad/kernel`, unchanged. Its README says which revision and how to bring in a newer one. The kernel is young and its results change between versions.
- **Both run the same scripts.** `core/replicad/js/solidgrad` has Replicad's functions under Replicad's names, and hands each step to `core/solidgrad`. So an assistant that can write a Replicad model can write one for SolidGrad, and a model can be moved between them to compare.
- **What it cannot do it says**, and the model does not build. Text, faces beside a face, solids from faces, sweeps of an open outline and flat patterns are missing. It never hands a step to Replicad, because a result would then not say who made it.
- **Compared on 14 of our examples**, 181 parts: the volumes that both work out from the exact shape agree to within 0.005%, and to 0.015% for the twisted vase. Four examples do not build with it: the bottle and the storage box use steps that it does not have, and it refuses a sweep of the bench vise and a chamfer of the helical gear.
- **Tau's own 52 Replicad examples** were tried on Linux too. Of the 38 that both kernels had time to try, 25 agree to within 0.02%, and SolidGrad refuses 12. The chair differs, because SolidGrad refuses its rounding and the model goes on without it, with a warning. Four more were not done in a minute, and ten need files or parts of Replicad that are not here. `core/examples/kernels.rs` makes this comparison, and CI runs it in the iPhone simulator.
- **In an iPhone simulator** on a busy Mac, seven examples with 173 parts gave the same volumes to within 0.005%. Scripts ran without being compiled, as on a phone. Six of them took 0.7 to 1.9 times as long as with Replicad, and the duct 12 times (10 seconds). It adds about 2.5 MB to the packed app. A real phone has not been timed.
- **It is slower and cannot stop in the middle of a step.** On Linux most of those examples take one to five times as long as with Replicad, the duct 8, the light bracket 15 and the twisted vase 28 times. A stop counts from the next step on. While it works, Replicad and other models go on.

## D478: A model's first line names its kernel, and the setting only decides for new models

`// @kernel solidgrad`. A model without such a line is Replicad's, so models from before are built as they were.

If the setting decided at each build, the same model would have another shape on another device, and a change in the settings would change every model a person has. So the setting, “Kernel for exact shapes”, is only what a new model gets; one that is written again keeps its own. A person can also ask for a kernel by name, and the assistant writes the line. Because it is part of the text, it goes with a copy, a share, a step back and an export to GitHub.

The rules are in `core/src/protocol/maker.rs`. Proved: a model is built by the kernel that its line names, whatever follows it; one without a line is Replicad's; and the setting never changes a model that has a kernel.

## D479: The second kernel checks the volumes of the first, when somebody asks

Nothing else in Rev0 can tell that a kernel made a wrong solid with clean triangles. Two kernels that share no code are unlikely to be wrong in the same way. So the assistant's `measure_model` can build an exact model with the other kernel too (`second_kernel`) and compare the volume of every part.

- **Only on request.** It builds the model twice, and the second kernel can be slow. It gets 45 seconds, but a step of SolidGrad cannot be stopped halfway. Other models go on meanwhile.
- **The volumes come from the exact surfaces**, not from the triangles. OpenCascade works them out to an accuracy of 1e-5. With 1e-3 it was 0.03% off on a lamp shade, and with 1e-7 it said the same as with 1e-5.
- **Two volumes are the same when they are within 0.05%** of the larger one. On our examples that both kernels build, the widest gap is 0.015%. On a spur gear from Tau's examples it is 0.019%, and OpenCascade alone gives volumes 0.024% apart for that gear, depending on how it works them out. A finer limit would blame a model for that. A missing detail smaller than this limit is not noticed.
- **What the second kernel cannot build is not held against the model.** The answer then says why there is nothing to compare. The same goes for parts that do not pair up, because the comparison would mean nothing.
- **It says that the kernels agree, not that the script is right.** Both read the same script, and a mistake in it is in both.

It works for a model that is one script. An assembly of several files is not compared yet.

The rules are in `core/src/protocol/agree.rs`. Proved: it does not matter which kernel is asked first; “the same” is never said of two volumes further apart than that, nor of a number that no volume can have; and a whole model is the same only if every part is.
