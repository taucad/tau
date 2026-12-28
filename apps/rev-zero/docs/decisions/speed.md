# Decisions: speed

## D150: The app counts its own speed on the device, in every build: builds by kernel, pictures that came late, memory, heat, and models on the device

A simulator on a shared Mac says nothing about a phone. The tally holds times and sizes and no names, words or models, has a fixed size, and starts again with a new version. It leaves the device only as a report that a person shares from Settings.

## D151: How late pictures and percentiles are counted is proved, in `core/src/measure.rs`

Choices between kernels and models rest on these figures, so a wrong count would mislead every one of them.

## D152: Settings can time every example: made, one slider moved, opened again from the disk

The same work on every device and version, so two reports can be compared. Each example has an engine and a store of its own, so nothing is used again by accident.

## D153: OpenCascade is made faster by a patch that changes no triangle, and an example is not made simpler to be quick

The first report from a phone had a bench vise at 7.6 s, a helical gear at 1.9 s and a copper lamp at 1.2 s, all in OpenCascade itself: hash maps that grew long on narrow faces, and lengths, outlines and spline spans worked out over and over. `core/replicad/occt/speed.patch` says what each part does. Because results stay the same bit for bit, what is kept on people's disks stays valid, and `core/replicad/examples/run.rs` prints a sum of all triangles that shows it. In the vise the thread was joined to its shank last, which cut its long flanks twice; now the plain round bodies are joined first.

## D154: Working out a glide holds a finished build back for an eighth of the time it took, at least 40 ms and at most 100

The limit was checked only before each part, so one large part could take 100 to 300 ms on a phone, and a change was slower than the first build. Now the matching itself stops in time. It shows the best match it has, and only without one does the model fade (`glide_patience` in `core/src/protocol/glide.rs`, proved).
