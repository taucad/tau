# The board's file

The install sheet of the app looks here for `rev0-pico-w.bin`, the image of `firmware/pico-w`. It is not in this repository, not in a build that CI makes and not in any Release build: the firmware of the radio's chip is inside it, and nobody has yet said that it may be passed on in an app (ELC-Q8). Without it the sheet says that this build of Rev0 has no file for a board.

For a Debug build of your own, `scripts/firmware.sh` builds it, compares it with `firmware/pico-w/image.sha256` and puts it here. The app looks at the same sum before it writes a file.

Once ELC-Q8 is answered with yes: take `firmware` out of `EXCLUDED_SOURCE_FILE_NAMES` in `project.yml`, and have the build of the app run `scripts/firmware.sh`.
