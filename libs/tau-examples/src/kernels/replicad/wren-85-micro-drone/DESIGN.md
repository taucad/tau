# Wren 85 Micro Drone

## Design Brief

A ducted 85 mm brushed quadcopter designed from scratch as one project in four representations: a Replicad airframe, a tscircuit flight controller that drops into it, a Betaflight board config whose pins come from the same schematic, and a USD assembly that places every exported part. The board outline, its four mounting holes and its two tail connectors are read from one table by both the airframe and the circuit, so the two cannot drift apart.

It is meant to be built at home: a printed frame, a board ordered from a fab with assembly, and parts bought online. [BUILD.md](BUILD.md) is the build guide, with the fab and print files, the weight and thrust budget and the bench checks still needed. Nobody has built one yet; see [Known limits](#known-limits).

### Frame

- `+X` is the nose, `+Y` is the left side and `+Z` is up. `Z = 0` is the seam between the lower shell and the canopy. Dimensions are millimetres.
- Motor axes are at `(±23.7, ±35.3)`: a 47.4 × 70.6 mm wide-X layout with an 85.0 mm diagonal.
- Motor order is Betaflight's with props in: 1 rear-right (CW), 2 front-right (CCW), 3 rear-left (CCW), 4 front-left (CW).
- `lib/params.ts` holds every shared dimension and has no kernel import. The parts, the board and the tests read it.

### Files

| Path                         | Role                                                                                      |
| ---------------------------- | ----------------------------------------------------------------------------------------- |
| `main.ts`                    | Mechanical assembly, 30 named solids. `canopy` (boolean) hides the top shell.             |
| `lib/params.ts`              | Dimension tables and the fuselage, board and belly curves.                                |
| `lib/fuselage.ts`            | Fuselage cross-section, the lofted mould line and the sheer-line parting tool.            |
| `parts/*.ts`                 | One entry per part: frame, canopy, motor, propeller, battery, screw, board blank.         |
| `board.tsx`, `electronics/`  | The flight controller as a tscircuit board: 3D board, schematic and PCB views.            |
| `electronics/pin-map.ts`     | MCU pin to net table. The schematic's signal nets come from it.                           |
| `electronics/parts.ts`       | Every placed part with its manufacturer and LCSC numbers.                                 |
| `electronics/routes.json`    | Saved copper, replayed by default; `fab/build.sh route` routes again.                     |
| `fab/`                       | Gerbers, BOM and placement file for a fab with assembly, and the script that writes them. |
| `print/build.sh`             | Exports the frame and canopy as 3MF and STL, laid out for the build plate.                |
| `firmware/`                  | Betaflight board config (`betaflight/config.h`) and `build.sh`, which builds it.          |
| `BUILD.md`                   | Build guide: ordering, printing, assembly, flashing, binding, first flight.               |
| `assembly/wren-85.usda`      | USD assembly that references one USDC file per part and places it.                        |
| `assembly/wren-85-open.usda` | The same stage with the canopy deactivated, by a sublayer override.                       |
| `assembly/build.sh`          | Exports every part to USDC with the Tau CLI.                                              |
| `workbench/`                 | Four-view workbench layout: assembly, board in 3D, schematic and PCB.                     |
| `main.geospec.ts`            | Geometry checks: envelope, closure, hole pattern, tip clearance and collisions.           |

### Assembly Tree

- **Frame** (`parts/frame.ts`), one printed part:
  - **Fuselage tub.** Fourteen sections lofted into one B-spline body, then parted along the sheer line and hollowed by a second loft inset by the 1.2 mm wall. Each section is a vertical wall, a quarter-ellipse bilge 5.2 wide and 8 tall, a flat keel and a two-span Bezier arch. The sheer line is level to `x = 23` and then sweeps up over the bow, so the lower shell carries the whole nose.
  - **Four rotor mounts.** Each is a duct ring, a motor cup, three stator vanes and a pylon web.
    - The duct wall is an aerofoil section revolved about the motor axis: a bellmouth lip, a 2.6 mm parallel throat at Ø41.6 across the blade tips, and a 3.5° diffuser to a 0.6 mm trailing edge.
    - Each vane is a symmetric aerofoil lofted through five stations, deep at the cup and thick again at the duct wall, leaning with its propeller's rotation. One vane of each mount points at the lead hole, so the motor leads run along it.
    - The pylon web follows the fuselage on one side and the duct on the other, with a concave blend at each end.
  - **Electronics bay.** A deck at `z = −8` with four standoff bosses under the board holes, each with a blind Ø1.6 pilot, and two snap clips that latch over notches in the board edge.
  - **Battery tunnel** under the deck: two guide rails, a nose stop, a tail latch with a barb, a finger window in the belly and a slot through each side wall.
  - **Tail.** The cell slides in under the deck; the USB-C and battery connectors look out through a window above it.
- **Canopy** (`parts/canopy.ts`): the mould line above the sheer as a 1.2 mm shell, with a lip that registers inside the lower shell's rim, and vent slots.
- **Flight controller** (`board.tsx`): 67.6 × 20.9 × 1.0 mm, four layers (signals on top, ground on the inner layers and bottom), with an elliptical nose that follows the inner wall at 0.5 mm clearance. Four M2 holes on the standoff pattern in `lib/params.ts`. STM32F411, ICM-42688-P, SX1280 ExpressLRS receiver, four AO3400A low-side motor switches, USB-C, and solder pads for a BT2.0 cell pigtail.
- **Fasteners:** four M2 × 4 pan-head thread-forming screws.
- **Propulsion:** four 8.5 × 20 mm coreless motors pressed into their cups, and four three-blade 40 mm propellers, two of each hand. The blade is lofted through nine stations at a constant 25.4 mm geometric pitch.
- **Battery:** a 1S 450 mAh cell with its tab cover, two leads and a BT2.0 plug, which mates a pigtail soldered to the board.

## Purchased Parts

The airframe is sized around parts of these classes. Each row names what the model assumes and where the figure comes from.

| Part         | Model assumes                                         | Source                                                                                                                                                                                                                                                                                              |
| ------------ | ----------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Motor        | 8.5 × 20 mm coreless, 1.0 mm shaft, about 5 g         | [8520 motor listing](https://tinkersphere.com/motors-wheels/2892-1s-37v-8520-85x20mm-mini-coreless-motor-cw.html). The BETAFPV Beta85 is an 85 mm whoop on the same motor size ([propeller listing naming it](https://www.getfpv.com/betafpv-48mm-3-blade-whoop-propellers-1-0mm-shaft-blue.html)). |
| Propeller    | 45 mm, three blades, 1.0 mm bore                      | Gemfan 45mm-3 class; see BUILD.md                                                                                                                                                                                                                                                                   |
| Cell         | 1S 450 mAh LiHV, 62 × 15.5 × 6.7 mm, 12.7 g           | [Listing with these dimensions](https://hobbiesdirect.com.au/products/betafpv-38v-450mah-30c-hv-soft-case-lipo-batteries-4pcs-01030002-58260). [Another retailer](https://www.progressiverc.com/betafpv-1s-450mah-bt2-0-lihv-4-pack.html) gives 61 × 15 × 7.5 mm for the same cell.                 |
| MCU          | STM32F411CEU6, UFQFPN-48, 100 MHz Cortex-M4           | ST datasheet DS10314; [distributor summary](https://nl.rs-online.com/web/p/microcontrollers/1106616)                                                                                                                                                                                                |
| Gyro         | ICM-42688-P on SPI, `WHO_AM_I` 0x47                   | [TDK datasheet DS-000347](https://invensense.tdk.com/?p=9240)                                                                                                                                                                                                                                       |
| Receiver     | SX1280, 2.4 GHz, QFN-24 4 × 4 mm                      | Betaflight's ExpressLRS SPI receiver driver; layout after the ExpressLRS reference receiver                                                                                                                                                                                                         |
| Motor switch | AO3400A N-MOSFET, DSK24 2 A Schottky flyback          | Part numbers in `electronics/parts.ts`                                                                                                                                                                                                                                                              |
| Connectors   | USB4105-GF-A (USB-C), solder pads for a BT2.0 pigtail | Part numbers in `electronics/parts.ts`; body envelopes are `connectors` in `lib/params.ts`                                                                                                                                                                                                          |

Two choices differ from the Beta85 precedent. The propeller is 45 mm, not 48 mm, because four full ducts are what fit the motor layout with room between neighbouring lips. The duct is a closed aerofoil ring, not an open guard.

## Fit and Verification

`main.geospec.ts` holds five checks. Run them from the repository root:

```bash
node --import tsx packages/cli/scripts/geospec.mts run libs/tau-examples/src/kernels/replicad/wren-85-micro-drone --test-timeout 300000 --workers 1 --json
```

| Check                                                        | What it proves                                                                                                                                                         |
| ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Envelope is 98 × 115 mm in plan                              | Motor spacing and duct lip radius are the tabulated ones.                                                                                                              |
| Frame is watertight, one component, 24 600 ± 150 mm³         | No rotor mount, vane or cup was dropped by a boolean.                                                                                                                  |
| Board blank has four Ø2.2 holes on the standoff pattern      | The board is drilled where `board.holes` says. The frame has Ø1.6 cylindrical pilots.                                                                                  |
| Throat is a Ø41.6 cylinder and the blade tip reaches 20.0 mm | 0.8 mm of tip clearance.                                                                                                                                               |
| No shared material between the listed pairs, on exact BRep   | Screws clear the frame, so every pilot is under its board hole; connectors, cell, leads, plug and propellers clear the frame; the canopy clears the board and battery. |

Pairs that touch by design are left out of the last check, because a touching pair has no separation to certify: canopy on the sheer, board on its standoffs, screw heads on the board and motor cans in their cups. Each screw is drawn at its 1.5 mm thread root. Its 2.0 mm crests bite 0.2 mm into the 1.6 mm pilot wall, which is 0.8 of the nominal diameter, a usual starting point for thread-forming screws in unfilled thermoplastics. Confirm it with a print coupon.

`src/wren-85-pin-map.test.ts`, `src/wren-85-assembly.test.ts` and `src/wren-85-workbench.test.ts` in the examples library check the Betaflight config's pins against the schematic, the USD placements against `lib/params.ts`, and the workbench records against the files they open.

### Mass estimate

About 64 g all-up, with a PETG frame and the 450 mAh cell. The itemised budget and the thrust it is checked against are in [BUILD.md](BUILD.md#weight-and-thrust). The frame is about 19 g of it, the largest single item.

## Firmware

The board flies Betaflight. Its MCU pins are Betaflight's `BETAFPVF4SX1280` config pin for pin, so `firmware/betaflight/config.h` copies that config and changes only what the Wren board changes: the ICM-42688-P gyro driver, brushed motors as the default protocol, and no bind button, flash, OSD, beeper or current sensor. The SX1280 on SPI3 is Betaflight's own ExpressLRS receiver.

```bash
firmware/build.sh   # clones Betaflight 2026.12.1, adds the config as WREN85 and builds the hex
```

It builds; it has never run on hardware.

## USD Assembly

`assembly/wren-85.usda` is a Y-up stage in metres. Each part is a USDC file exported by the Tau CLI; the assembly references it under a placement `Xform` that carries the translation and rotation. An airframe point `(x, y, z)` in millimetres is the stage point `(x, z, −y) / 1000`. Motors and propellers are one file each, referenced four times.

```bash
assembly/build.sh   # writes assembly/*.usdc; set TAU to the CLI to use
```

The USDC files are exports and are not tracked, as the repository's `.gitignore` treats every geometry export beside an example. Run the script once before opening either `.usda` file. The flight controller is 15 MB at the circuit's own fidelity, which is the reason the parts do not ship inside the builtin example.

Three things about Tau's USD import shaped the files:

- References, payloads and sublayers to sibling USDC files resolve. `packages/plugins/assimp/src/assimp.integration.test.ts` pins this.
- Transform ops on a referencing prim replace the referenced file's root transform, which carries the unit scale. Every reference is therefore nested under its own placement `Xform`.
- `visibility = "invisible"` is not honoured. `wren-85-open.usda` hides the canopy with `active = false`.

## Workbench Layout

`workbench/layout.json` and `workbench/views/*.json` describe four panes: `assembly/wren-85-open.usda` in the large pane, and `board.tsx` as a 3D board, a schematic and a PCB layout stacked beside it. Tau reads these records from `.tau/workbench/`. A builtin example cannot carry that folder, because builtins open through the share codec and it accepts no `.tau` path except `.tau/parameters/*.json`. In an opened copy of the project:

```bash
mkdir -p .tau && cp -R workbench .tau/workbench
```

## Known Limits

- **Not flown, not built.** Thrust, current, flight time and stability are unmeasured; the gyro alignment and the starting tune are unverified. BUILD.md lists the bench checks.
- **Cell thickness.** The tunnel is 7.4 mm tall for a 6.7 mm cell. Retailers disagree on this cell's thickness (6.7 or 7.5 mm); measure the cell before printing.
- **Cell connector.** No BT2.0 socket is orderable for assembly, so the cell's BT2.0 plug mates a pigtail soldered to two pads.
- **Receiver.** The SX1280's matched filter is out of stock at JLCPCB (order it elsewhere), and the antenna feed is not a controlled-impedance line. Range is unmeasured.
- **Board.** The copper is saved in `electronics/routes.json` and passes tscircuit's design-rule checks. The circuit has had no power-integrity, RF or assembly review on hardware.
- **Process.** Every wall is a whole number of 0.4 mm lines for FDM printing. No draft, ribs or gate positions are modelled for injection moulding.
- **Nose.** The mould line ends in a 4 mm flat pad instead of a point, which keeps the loft free of a pole.
