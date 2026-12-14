---
tscircuit: minor
---

Diodes and LEDs on the 3D board turn their KiCad pack model so the cathode band, or the LED's cathode marking, sits on the pad the netlist wires as cathode. KiCad numbers a diode's and an LED's cathode pad 1, while core makes pin 1 of a `<diode>` or `<led>` its anode, so `sod123`, `sod323`, `sod523`, `sma`, `smb`, `smc` and `minimelf` diodes and chip LEDs showed the band over the anode. A part whose port is hinted `cathode` now pairs the model's pad 1 with that pad; parts without role hints (a `<chip>`, a `kicad:` footprint) and polarised capacitors still pair by pin number. The KiCad pack is 2026.12.6, so cached board renders are converted again.
