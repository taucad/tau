# Building the Wren 85

This guide takes the Wren 85 from files to a first hover: order the board and the parts, print the frame, assemble, flash Betaflight, bind the radio and fly. Nobody has built one yet, so the last section lists the bench checks that stand between this design and a drone that is known to fly. `DESIGN.md` explains how the model is built; this file is about making it.

## What You Need

### Made for you

| Item                         | Where                                                    | Notes                                                                                                                                                              |
| ---------------------------- | -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Flight controller, assembled | Any fab with assembly. The files are written for JLCPCB. | `fab/wren-85-fc-gerbers.zip`, `fab/wren-85-fc-bom.csv`, `fab/wren-85-fc-cpl.csv`. 4 layers, 1.0 mm thick, all 61 parts on the top side, each with its LCSC number. |
| Frame and canopy             | Your printer                                             | `print/build.sh` writes them as 3MF and STL. See [Printing](#printing).                                                                                            |

### Bought

| Qty | Part                                       | What to look for                                                                                                             | Approx. mass |
| --- | ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------- | ------------ |
| 4   | 8520 coreless brushed motors, 2 CW + 2 CCW | 8.5 × 20 mm, 1.0 mm shaft, 1S. A 15 000 to 16 000 KV class motor (BETAFPV sells one). Bare leads or a plug you will cut off. | 5.2 g each   |
| 8   | 45 mm three-blade propellers, 1.0 mm bore  | Gemfan 45mm-3 or similar; four of each hand plus spares.                                                                     | 0.43 g each  |
| 1+  | 1S 450 mAh LiHV cell with a BT2.0 plug     | BETAFPV BT2.0 450 mAh 30C, 62 × 15.5 × 6.7 mm. Measure the cell: some retailers list it 7.5 mm thick.                        | 12.7 g       |
| 1   | BT2.0 pigtail                              | BETAFPV BT2.0 1S whoop pigtail, 22 AWG, 55 mm. Its two leads solder to the board's cell pads.                                | 0.9 g        |
| 1   | 2.4 GHz antenna with a U.FL plug           | A whoop receiver antenna (short dipole or T antenna, about 30 to 40 mm).                                                     | 0.4 g        |
| 4   | M2 × 4 thread-forming pan-head screws      | For plastic. They clamp the canopy and the board to the frame.                                                               | 0.5 g total  |
| 1   | 1S charger for BT2.0 cells                 | Must charge LiHV to 4.35 V.                                                                                                  |              |
| 1   | Radio with an ExpressLRS 2.4 GHz module    | On ExpressLRS 3.x, to match the stock Betaflight build (see [Binding](#binding)).                                            |              |

Tools: a fine-tip soldering iron, flux and thin solder, side cutters, a USB-C data cable, tweezers, and a multimeter.

## Ordering the Board

1. Upload `fab/wren-85-fc-gerbers.zip`. Choose 4 layers, 1.0 mm FR-4, 1 oz outer and 0.5 oz inner copper, any solder mask (the model is black). The board is 67.6 × 20.9 mm.
2. Turn on assembly for the top side and upload `fab/wren-85-fc-bom.csv` and `fab/wren-85-fc-cpl.csv`.
3. Check stock for every line. On the day this was written two parts needed attention:
   - **F1, the 2.4 GHz filter (Johanson 2450FM07D0034T, C2651081)** had no JLCPCB stock. Mouser and DigiKey carry it; use the fab's global sourcing, or have it shipped to them as a consigned part. The receiver does not work without it.
   - **U2, the ICM-42688-P gyro (C1850418)** is an Extended part at about USD 23. It is the gyro this build was asked for; a BMI270 would be about a tenth of the price but needs a different footprint.
4. Check the placement preview. Fabs read part rotation differently for some footprints; rotate any part whose pin 1 does not land on the board's pin-1 marking (watch U1, U2, U4, U5, Y1, Y2, the diodes and the LEDs).
5. Leave J2 (the cell pads), the four motor pad pairs and TP1 to TP4 unpopulated: they are solder pads.

`fab/build.sh` writes the three files again from `board.tsx` after any change to the circuit. `fab/build.sh route` autoroutes the board first and saves the copper to `electronics/routes.json`.

## Printing

`print/build.sh` writes `print/wren-85-frame.3mf` and `print/wren-85-canopy.3mf` (and STL copies). Both are already laid out: the frame upside down, seam face on the plate, with four twist-off posts that carry the motor sleeves; the canopy seam face down. Neither needs slicer supports.

| Setting      | Value                                                                                    |
| ------------ | ---------------------------------------------------------------------------------------- |
| Material     | PETG (tougher in a crash than PLA). PLA works for a test fit.                            |
| Nozzle       | 0.4 mm                                                                                   |
| Line width   | 0.4 mm. Every wall in the model is a whole number of lines: ducts and canopy 2, shell 3. |
| Layer height | 0.2 mm                                                                                   |
| Walls        | At least 3, so every wall prints solid                                                   |
| Infill       | 100 % (there is almost nothing to infill)                                                |
| Supports     | Off                                                                                      |
| Bridging     | Part cooling on full for bridges: the deck spans up to 22 mm between walls               |
| Brim         | None needed; add one if your PETG lifts at the duct lips                                 |

Expected print mass: frame about 19 g, canopy about 3 g in PETG (15.1 and 2.3 cm³). After printing, twist the four posts off the motor sleeves. The slot down each sleeve lets it clamp the motor can without an exact bore.

## Assembly

1. **Inspect the board.** Check for bridges on U1, U2 and U4 under a loupe. Measure resistance from VBAT to GND (should not be a short) and from 3V3 to GND.
2. **First power on USB only.** Hold the BOOT button (SW1) and plug in USB-C with nothing else attached. The computer should find "STM32 BOOTLOADER". The LEDs stay dark until Betaflight runs. Leave motors and cell off until it is flashed.
3. **Flash Betaflight** (next section) before fitting motors.
4. **Cell pigtail.** Solder the BT2.0 pigtail to the two large cell pads at the tail, on the right side: red to the pad nearer the board's centreline (VBAT), black to the pad nearer the edge (GND). Check polarity with the multimeter before the first cell goes in.
5. **Motors.** Press each motor into its sleeve from below, leads toward the lead hole, and route the leads through the hole and the deck slot. Motor 1 is rear-right, 2 front-right, 3 rear-left, 4 front-left (Betaflight order, seen from above). Motors 1 and 4 spin clockwise, 2 and 3 counter-clockwise (props in). Solder each motor's two leads to its pad pair under the board. A brushed motor's direction follows its polarity: if the Motors tab later shows one spinning the wrong way, swap its two leads.
6. **Antenna.** Snap the U.FL plug onto J3 and lead the antenna out through a canopy vent, away from the propellers.
7. **Board in.** Lay the board on its rails; the two snap clips latch over the notches in its edge. Fit the canopy and drive the four M2 screws through the canopy posts and board into the rail pilots. Stop when the head seats.
8. **Props.** Fit them last, after the motor direction check in Betaflight. CW props on motors 1 and 4.

## Flashing

The board has no SWD header (that pin carries the radio's BUSY line), so it is flashed over USB in DFU mode.

1. Build the firmware: `firmware/build.sh` clones Betaflight 2026.12.1, adds `firmware/betaflight/config.h` as the `WREN85` config and builds `betaflight_2026.12.1_STM32F411_WREN85.hex`. It needs `git`, `make` and about 2 GB for the toolchain it downloads.
2. Hold the **BOOT** button (SW1) and plug in USB-C. The board enumerates as "STM32 BOOTLOADER".
3. In Betaflight Configurator open the Firmware Flasher, choose **Load Firmware [Local]**, pick the hex, enable **Full chip erase** and flash.
4. Reconnect. The Setup tab should show the model moving with the board. Tilt the nose down: the model's nose must go down; roll right: the right side must go down. If it moves the wrong way, set `align_gyro` in the CLI and check again.

The config sets brushed motors at 16 kHz, the on-board ExpressLRS receiver, voltage sensing on PA1 (scale 110) and no current sensor. Recommended CLI after the first flash, all with props off:

```text
set pid_process_denom = 2
set vbat_min_cell_voltage = 330
set vbat_warning_cell_voltage = 350
set vbat_max_cell_voltage = 440
set small_angle = 180
save
```

`pid_process_denom = 2` runs the PID loop at 4 kHz; 8 kHz can starve the SPI receiver on an F411. A brushed starting tune is NewBeeDrone's BeeBrain Brushed V2 ELRS defaults (roll 42/83/25, pitch 35/70/30, yaw 38/20/18): a start, not a finished tune for this frame.

In the Motors tab, with the cell in and props off, spin each motor at low throttle and check its position and direction against step 5 above.

## Binding

The receiver is the SX1280 on the board, driven by Betaflight itself; it is updated by flashing Betaflight, not with the ExpressLRS Configurator.

- **Version.** The stock build speaks ExpressLRS 3.x. Keep the radio's module on 3.x, or rebuild Betaflight with ExpressLRS 4 support (`make CONFIG=WREN85 EXTRA_FLAGS=-DUSE_ELRSV4 hex`) to match a 4.x module. Mismatched major versions do not bind. On-board SPI receivers are deprecated upstream and are not expected to follow to ExpressLRS 5.
- **Binding phrase.** There is no bind button. In the Configurator's Receiver tab, enter the same binding phrase as the radio's module and save. Or run `bind_rx` in the CLI and then start binding from the radio's ExpressLRS script.
- **Region.** Use the 2.4 GHz ISM domain allowed where you fly. This is a home-built radio, not a certified one.

## First Flight

1. Range-check on the ground: walk 30 m away with the craft disarmed and watch link quality in the radio's telemetry.
2. Set an arm switch and Angle mode on a switch in the Modes tab.
3. Hover in Angle mode in an open room, at low height, for 30 seconds. Land and feel the motors and the four MOSFETs (Q1 to Q4): warm is fine, too hot to touch is not.
4. Check flight time against the cell voltage alarm before longer flights.

## Weight and Thrust

| Item                         | Mass (g) | Basis                                      |
| ---------------------------- | -------: | ------------------------------------------ |
| Frame, PETG                  |     19.2 | 15.13 cm³ from the model at 1.27 g/cm³     |
| Canopy, PETG                 |      2.9 | 2.30 cm³ from the model                    |
| Motors                       |     20.8 | 4 × 5.2 g (BETAFPV 8520 listing)           |
| Propellers                   |      1.7 | 4 × 0.43 g (Gemfan listing)                |
| Flight controller, assembled |      4.0 | Estimate: 14 cm² of 1.0 mm FR-4 plus parts |
| Cell                         |     12.7 | BETAFPV listing                            |
| Pigtail, antenna, screws     |      1.8 | Listings and estimate                      |
| Solder and lead offcuts      |      0.5 | Estimate                                   |
| **All-up mass**              | **63.6** |                                            |

Static thrust, from a published thrust-stand test of 8520 motors with 45 mm three-blade props (Not Black Magic's motor test stand), four motors, open props:

| Cell at the motor | Generic 8520 | Thrust : weight | Higher-output 8520 | Thrust : weight |
| ----------------- | -----------: | --------------: | -----------------: | --------------: |
| 4.2 V (full)      |        138 g |            2.17 |              168 g |            2.64 |
| 3.8 V (nominal)   |  about 121 g |            1.90 |        about 141 g |            2.22 |
| 3.5 V (sagging)   |        108 g |            1.70 |              120 g |            1.89 |

The 3.8 V row is interpolated between the two measured points. With the motors this guide asks for, the Wren clears 2 : 1 on a full cell and sits just under it at nominal voltage; a higher-output 8520 clears it at nominal. The ducts are not counted: a duct with 0.6 mm tip clearance usually adds static thrust, but by how much here is unmeasured. Two cheap ways to add margin if the scale says so: fly without the canopy (−2.9 g, 2.0 : 1 at nominal with generic motors), or a 300 mAh cell (about −4.4 g, but at 67 mm it is longer than the 62 mm tunnel and stands 5 mm proud of the tail).

At full throttle four motors draw about 9 to 11.5 A, more than the BT2.0 plug's 9 A continuous rating and close to the cell's 13.5 A. Expect sag on punch-outs; hover draws a fraction of that.

## Bench Checks Still Needed

Nothing below has been done. In rough order of how likely each is to stop a first build:

1. **RF.** The receiver's matched filter and antenna feed are copied from the ExpressLRS reference receiver but not measured; the 2.4 GHz feed is not a controlled-impedance line. Range-test against a known-good receiver.
2. **Gyro detection and alignment.** Confirm the ICM-42688-P is found (`status` in the CLI) and that `CW0_DEG` is right in the Setup tab's 3D view.
3. **USB and DFU.** The only way to flash. Check that the board enumerates in DFU with SW1 held, and as a serial port afterwards.
4. **Motors off in reset.** Gate pull-downs should keep all motors still while the MCU boots or sits in DFU. Check with the cell in and props off.
5. **MOSFET and diode heat** at sustained full throttle (estimate: about 0.4 W per AO3400A at 2.9 A).
6. **3.3 V rail under sag.** The LDO drops out below about 3.4 V on the cell; watch the rail during punch-outs for gyro or radio brown-outs.
7. **Voltage reading.** Compare Betaflight's VBAT with a multimeter and adjust `vbat_scale`.
8. **Timers and CPU.** `timer` and `resource` show the motors on TIM2 and TIM4 and nothing else on TIM5; `tasks` shows CPU load at 4 kHz.
9. **Brush noise** in the gyro (Blackbox or the Configurator's sensor plots) and in receiver link quality with motors running.
10. **Fit.** Board on its rails and clips, cell in its tunnel and latch, motors in their sleeves, props on 1.0 mm shafts, screws biting the pilots. Print the frame once in PLA first.
11. **Weight and thrust.** Weigh the built craft and compare with the table above; measure hover throttle and flight time.
12. **Radio rules.** The receiver transmits telemetry; set the domain for your region.
