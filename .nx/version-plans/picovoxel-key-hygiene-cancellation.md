---
picovoxel: minor
---

`@taucad/picovoxel` declares `identityOptions`: an exact build reads no initialization option, so hosts on the serial and multi artifacts, with any heap policy or compute reuse setting, share its build, mesh and export keys; a fast build's keys read only `wasm`. Each build reports `nativeHandleBytes`, its parts' vertex and triangle bytes, so the runtime's publication guard charges it at its real size. Each build also opens its own PicoVoxel interrupt epoch, which its abort cancels: an interruptible call that the epoch stops is reported as a superseded build, and the operations the build finished stay reusable.
