# Decisions: speed

## D150: The app counts its own speed on the device, in every build: builds by kernel, pictures that came late, memory, heat, and models on the device

A simulator on a shared Mac says nothing about a phone. The tally holds times and sizes and no names, words or models, has a fixed size, and starts again with a new version. It leaves the device only as a report that a person shares from Settings.

## D151: How late pictures and percentiles are counted is proved, in `core/src/measure.rs`

Choices between kernels and models rest on these figures, so a wrong count would mislead every one of them.

## D152: Settings can time every example: made, one slider moved, opened again from the disk

The same work on every device and version, so two reports can be compared. Each example has an engine and a store of its own, so nothing is used again by accident.

## The room is drawn at the screen's own pace, and the main thread never waits for the screen

The flag "Smoother room" and the system's `ARView` are gone since the owner tried it on a phone. The system hands `RoomScreen` a picture to draw on with each refresh (`CAMetalDisplayLink`). Asking for one can wait up to a second, and a menu that opens over the room is when the screen is busiest.

When pictures take longer than a refresh, the room gives up points and not pictures (`room_sharpness`, proved to settle). The report has the main thread's part of a refresh, to say on a phone whether anything there is still slow.
