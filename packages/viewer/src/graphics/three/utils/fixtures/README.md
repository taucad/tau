# Section fixture

`racing-drone-section-repro.glb` is the reduced conformance fixture from [NanoRaster commit 70c0097](https://github.com/taucad/nanoraster/blob/70c0097051967d438c3be2c6b5e59012fb82fd39/tests/fixtures/racing-drone-section-repro.glb). Copyright 2026 Richard Fontein; Apache-2.0, as retained in the workspace LICENSE. Bytes are unchanged.

SHA-256: `973b05e9fa8ee62387b3231d10cb43923a650bed4b7af8139517ee9bbd7a7b34`.

Keep this fixture with its owning test so checks run without optional dependency-source checkouts.

`box-meshopt.glb` is a 10 × 20 × 30 box and its twelve edges, written for these tests with glTF-Transform 4.5.1: positions quantized to normalized 16-bit integers (`KHR_mesh_quantization`) and every buffer view compressed (`EXT_meshopt_compression`).
