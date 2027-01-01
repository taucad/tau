# The board's file

The install sheet of the app looks here for `rev0-pico-w.bin`, the image of `firmware/pico-w`. Every build that CI makes has it, TestFlight's too: the job "Board's file" builds it on Linux, and the Macs fetch it. It is not in git, so that a later change of mind about passing it on (ELC-Q8) leaves no copy in the history.

For a build of your own, `scripts/firmware.sh` builds it and puts it here. Without it the sheet says that this build of Rev0 has no file for a board. However it comes here, it is compared with `firmware/pico-w/image.sha256`, and the app looks at the same sum before it writes a file.
