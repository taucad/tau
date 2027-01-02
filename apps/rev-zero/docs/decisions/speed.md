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

## The room is drawn at the screen's own pace, and the main thread never waits for the screen

The flag "Smoother room" and the system's `ARView` are gone since the owner tried it on a phone. The system hands `RoomScreen` a picture to draw on with each refresh (`CAMetalDisplayLink`). Asking for one can wait up to a second, and a menu that opens over the room is when the screen is busiest.

An iPhone 14 Pro took 11 ms for a picture of the room, a refresh is 8.3 ms, and it was hot after two minutes. So the room gives up points and not pictures (`room_sharpness`, proved to settle), and takes them back when they buy no time. The camera's own picture has 1,920 points along its long side, so a phone's screen shows it whole down to 75 %. The report has the main thread's part of a refresh, to say on a phone whether anything there is still slow.

## A tap on the model selects at once, and a second tap takes that back

The owner found selecting a part far too slow. The tap waited for the double tap to fail, which takes the system about a third of a second, and only then looked for the part. Now one recognizer takes both, and `tap_step` in the core says what each tap does (proved): the first selects as the finger leaves, and a second one right after it takes that back and shows the whole model. The system still says which taps belong together. The price is that a double tap on a part marks it for a moment.

Looking for the part went through every triangle of every part whose box the finger's ray met. It now starts at the nearest box and stops once the next box begins behind what was met.

## D1120: Settings can build every exact example with both kernels, step by step

Whether SolidGrad and the rates of sliders can be switched on for everybody rests on figures from a phone, and there were none. “Compare both kernels” on the Speed page builds each exact example with OpenCascade and with SolidGrad, from nothing and after one slider moved. The report says what the script took, each kind of step, how large the model is, the triangles and the volumes, and names the longest step, because nothing can be stopped or shown before a step ends. Then it times the rates of sliders in both ways: with SolidGrad, which works them out beside each step, and with OpenCascade, which builds the model again about a dozen times for each slider. Memory and heat stand beside each line.

- **The core does all of it** (`core/src/kernel_trial.rs`), so `core/examples/kernel_trial.rs` prints the same lines on a computer, and CI does in the simulator.
- **The rates are checked while they are timed.** Every length in a model is made to grow together, and then each volume has to grow by three times itself, whatever the model is. CI fails when one does not.
- **A kernel that fails or takes longer than a minute still says what it did until then.**
- **Each line is kept as it comes.** If the app closes by itself, the report still has every line before that, says so, and the next line in order is what closed it.
- **How times are added up is proved** in `core/src/kernel_times.rs`: each step is counted once, in the row of its kind, and the script, the steps and what was measured come to the whole.

## D1121: In ordinary use the app counts what the exact kernels wait for

The report has how long a call to OpenCascade waited for its turn and how long it worked, how long it went on after it was told to stop, the longest step of each build with SolidGrad, how many builds a target took, and how long claims took and how many stayed open. These are times and counts under words of ours (`core/src/kernel_news.rs`). Builds with SolidGrad have rows of their own; before, they were counted as Replicad's.

## D1122: A timed engine has nothing in memory that another one made

The steps of OpenCascade are kept once for the whole app. So “Time every example” could find the steps of a project that was open, and the time for opening an example again was too short, because the engine that had just made it was still there. Timing now uses an engine that shares nothing (`Engine.alone`). Times of opening again from before this change cannot be compared with later ones.
