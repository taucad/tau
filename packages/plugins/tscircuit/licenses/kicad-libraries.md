# KiCad libraries

The footprints in `src/assets/kicad/`, and its 3D models except those named below, are derived from the official KiCad libraries
(<https://gitlab.com/kicad/libraries>), as mirrored by `kicad-mod-cache.tscircuit.com`. The footprints were
converted to circuit JSON and the STEP models tessellated to GLB by `build-kicad-pack.ts`.

The 3D models of two-terminal chip parts (`Capacitor_SMD_C_*`, `Inductor_SMD_L_0402` to `L_1206`, `Resistor_SMD_R_*`,
`Fuse_Fuse_1206` and `LED_SMD_LED_0402` to `LED_1206`) are not KiCad's. Tau generates them from package dimensions
(`src/chip-bodies.ts`), and they carry this package's own licence.

The rest is © KiCad library contributors. Licensed under the Creative Commons Attribution-ShareAlike 4.0
International licence (CC-BY-SA-4.0, <https://creativecommons.org/licenses/by-sa/4.0/legalcode>), with
the KiCad libraries exception:

> To the extent that the creation of electronic designs that use 'Licensed Material' can be considered to
> be 'Adapted Material', then the copyright holder waives article 3 of the license with respect to these
> designs and any generated files which use data provided as part of the 'Licensed Material'.

See <https://www.kicad.org/libraries/license/>. Boards, renders and exports made with these parts may
therefore use any licence; the pack files themselves remain under CC-BY-SA-4.0.
