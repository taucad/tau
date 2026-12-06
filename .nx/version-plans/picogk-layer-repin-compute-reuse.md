---
picogk: minor
---

`@taucad/picogk`'s `tau-plugin.json` pins the Tau PicoGK layers built after #3326, so a prepared native worker carries the compute-reuse worker changes (#3307, #3313, #3316, #3326): resident ranked records, lazy hydration by reference, a held scene for a re-meshed export, and bounded held records. darwin-arm64 sha256 `ed1647310be41500569146da31ada224c0163f0a93d9803e5b3aac50faf6a36d` (release `picogk-layer-ed1647310be41500`) and linux-x64 on glibc 2.28 or later sha256 `867b096efb7fc4593792a10a6029e2f31bc7c96f24b9e95fe74ab02cd6864814` (release `picogk-layer-867b096efb7fc459`), both first published by desktop-staging 2137 from `da10aaa350` and rebuilt with the same bytes by 2144 and 2153.
