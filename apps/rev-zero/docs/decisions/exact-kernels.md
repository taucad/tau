# Decisions: two kernels for exact shapes

## D477: SolidGrad is a second kernel for exact shapes, beside Replicad

The owner approved it on 2026-12-30, after a trial in which it gave no wrong number. It is written in Rust, compiles for every system without a build of its own, and can say how a volume changes with a size. Replicad stays the main kernel: it can do more and is faster on most models.

- **It is a copy of one revision**, in `core/solidgrad/kernel`, which we made faster (D1340). Its README says which revision, what we changed and how to bring in a newer one. The kernel is young and its results change between versions.
- **Both run the same scripts.** `core/replicad/js/solidgrad` has Replicad's functions under Replicad's names, and hands each step to `core/solidgrad`. So an assistant that can write a Replicad model can write one for SolidGrad, and a model can be moved between them to compare.
- **What it cannot do it says**, and the model does not build. Text, faces beside a face, solids from faces, sweeps of an open outline and flat patterns are missing. It never hands a step to Replicad, because a result would then not say who made it.
- **Compared on 14 of our examples**, 181 parts: the volumes that both work out from the exact shape agree to within 0.005%, and to 0.015% for the twisted vase. Four examples do not build with it: the bottle and the storage box use steps that it does not have, and it refuses a sweep of the bench vise and a chamfer of the helical gear.
- **Tau's own 52 Replicad examples** were tried on Linux too. Of the 38 that both kernels had time to try, 25 agree to within 0.02%, and SolidGrad refuses 12. The chair differs, because SolidGrad refuses its rounding and the model goes on without it, with a warning. Four more were not done in a minute, and ten need files or parts of Replicad that are not here. `core/examples/kernels.rs` makes this comparison, and CI runs it in the iPhone simulator.
- **In an iPhone simulator** on a busy Mac, seven examples with 173 parts gave the same volumes to within 0.005%. Scripts ran without being compiled, as on a phone. Six of them took 0.7 to 1.9 times as long as with Replicad, and the duct 12 times (10 seconds). It adds about 2.5 MB to the packed app. A real phone has not been timed.
- **It was slower and could not stop in the middle of a step.** Both changed with D1340 and D1341.

## D478: A model's first line names its kernel, and the setting only decides for new models

`// @kernel solidgrad`. A model without such a line is Replicad's, so models from before are built as they were.

If the setting decided at each build, the same model would have another shape on another device, and a change in the settings would change every model a person has. So the setting, “Kernel for exact shapes”, is only what a new model gets; one that is written again keeps its own. A person can also ask for a kernel by name, and the assistant writes the line. Because it is part of the text, it goes with a copy, a share, a step back and an export to GitHub.

The rules are in `core/src/protocol/maker.rs`. Proved: a model is built by the kernel that its line names, whatever follows it; one without a line is Replicad's; and the setting never changes a model that has a kernel.

## D479: The second kernel checks the volumes of the first, when somebody asks

Nothing else in Rev0 can tell that a kernel made a wrong solid with clean triangles. Two kernels that share no code are unlikely to be wrong in the same way. So the assistant's `measure_model` can build an exact model with the other kernel too (`second_kernel`) and compare the volume of every part.

- **Only on request.** It builds the model twice, and the second kernel can be slow. It gets 45 seconds, and a step of SolidGrad gives up soon after that (D1341). Other models go on meanwhile.
- **The volumes come from the exact surfaces**, not from the triangles. OpenCascade works them out to an accuracy of 1e-5. With 1e-3 it was 0.03% off on a lamp shade, and with 1e-7 it said the same as with 1e-5.
- **Two volumes are the same when they are within 0.05%** of the larger one. On our examples that both kernels build, the widest gap is 0.015%. On a spur gear from Tau's examples it is 0.019%, and OpenCascade alone gives volumes 0.024% apart for that gear, depending on how it works them out. A finer limit would blame a model for that. A missing detail smaller than this limit is not noticed.
- **What the second kernel cannot build is not held against the model.** The answer then says why there is nothing to compare. The same goes for parts that do not pair up, because the comparison would mean nothing.
- **It says that the kernels agree, not that the script is right.** Both read the same script, and a mistake in it is in both.

It works for a model that is one script. An assembly of several files is not compared yet.

The rules are in `core/src/protocol/agree.rs`. Proved: it does not matter which kernel is asked first; “the same” is never said of two volumes further apart than that, nor of a number that no volume can have; and a whole model is the same only if every part is.

## D1340: We change SolidGrad's code to make it faster

A copy that nobody touches is easier to replace, but what made it slow was inside: the same search made thousands of times, and one processor used of several. So the copy is ours to change. Each change keeps the decisions of the kernel: what is refused, and what a shape is. Three checks hold that: all 267 of its authors' tests pass, the volumes of the examples are the same as before in every digit we print, and rates are still right for every solid.

Times on Linux with four threads, for all steps and triangles of a model, in milliseconds:

| Example       | Before       | Now   | OpenCascade |
| ------------- | ------------ | ----- | ----------- |
| Bearing block | 115          | 39    | 142         |
| Bike stem     | 486          | 160   | 548         |
| Control box   | 748          | 158   | 461         |
| Copper lamp   | 541          | 211   | 548         |
| Dive light    | 1,778        | 492   | 831         |
| Grab handle   | 160          | 73    | 184         |
| V8 engine     | 3,051        | 494   | 940         |
| Duct          | 7,606        | 3,037 | 605         |
| Twisted vase  | about 36,000 | 7,461 | 980         |

The times of OpenCascade are those of a whole build, with the script. Built whole in the same way, SolidGrad takes half as long as OpenCascade to the same time for the first seven, and 7 and 12 times as long for the duct and the vase.

- **What is left is free-form faces.** Where two of them cross, the kernel proves that it found every curve, box by box. OpenCascade does not. That is why the duct and the vase stay slow.
- **The bench vise and the helical gear still do not build**, but it takes 2.6 and 6.2 seconds to say so instead of 16.5 and 17.
- **Triangles are as fine as each surface needs**, and no longer as fine as the largest one on the part does.
- **How large a model is, for how fine it is drawn, comes from a box that may be too large.** The exact one took longer than all the steps of the V8 engine.

## D1341: A step of SolidGrad gives up when nobody waits for it

The kernel asks in each of its long loops, on every thread. It gave up within 10 milliseconds wherever we stopped the vase. What a step came to that gave up is not kept, so the next build makes it again, and the model is told to be stopped and not to be at fault.

## D1342: Triangles of SolidGrad keep no record of how they move

With rates, the kernel writes down for each point of a mesh how it depends on every number of its surface. A fitted surface has thousands of them, and with rates it also has more pieces, each with points of its own. The twisted vase came to 1.4 million triangles and 10 gigabytes of memory, which closed the app on an iPhone. Nobody reads that record, so the app now asks for a mesh without it (`mesh_still`). The vase takes 0.1 million triangles and less than half a gigabyte, and its triangles are made in 1.7 instead of 16.2 seconds. Without rates every triangle stays as it was. Volumes and the surfaces themselves still have their rates.

If a slider is to move the triangles by their rates one day, those have to be worked out for that slider alone and not recorded for all numbers.
