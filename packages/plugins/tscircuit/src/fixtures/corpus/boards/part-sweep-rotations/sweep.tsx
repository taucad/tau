/* oxlint-disable typescript/explicit-module-boundary-types -- A corpus board is a tscircuit user project in tscircuit's own conventions (JSX typed by the engine); the kernel's bundler and engine check it, not Tau's library rules. */

/**
 * A part alignment sweep board (2026-12-15): through-hole and asymmetric parts, in `kicad:` and footprinter form, each
 * turned 90, 180 and 270 degrees on the top layer and placed on the bottom layer unturned and at 90 degrees. The
 * footprinter rows cover every string whose origin is not its pad centre and that takes a pack model: `to92`,
 * `to92_inline`, `to220` and `sot89` (`to92_p1.27mm` and `to220_3` draw the pads of `to92` and `to220`). The corpus
 * baseline records each part's alignment with its own copper.
 *
 * @returns The board.
 */
export function Rotations() {
  const placements = [
    { suffix: 'R90', rotation: 90, layer: 'top' },
    { suffix: 'R180', rotation: 180, layer: 'top' },
    { suffix: 'R270', rotation: 270, layer: 'top' },
    { suffix: 'B0', rotation: 0, layer: 'bottom' },
    { suffix: 'B90', rotation: 90, layer: 'bottom' },
  ] as const;
  const column = (index: number) => -48 + index * 24;
  const row = (index: number) => 114 - index * 19;
  return (
    <board width='124mm' height='252mm'>
      {placements.map(({ suffix, rotation, layer }, index) => {
        const at = { pcbX: column(index), pcbRotation: rotation, layer };
        return [
          <diode
            key={`D_DO41_${suffix}`}
            name={`D_DO41_${suffix}`}
            footprint='kicad:Diode_THT/D_DO-41_SOD81_P10.16mm_Horizontal'
            pcbY={row(0)}
            {...at}
          />,
          <resistor
            key={`R_DIN0207_${suffix}`}
            name={`R_DIN0207_${suffix}`}
            resistance='10k'
            footprint='kicad:Resistor_THT/R_Axial_DIN0207_L6.3mm_D2.5mm_P10.16mm_Horizontal'
            pcbY={row(1)}
            {...at}
          />,
          <chip
            key={`J_2X5_${suffix}`}
            name={`J_2X5_${suffix}`}
            footprint='kicad:Connector_PinHeader_2.54mm/PinHeader_2x05_P2.54mm_Vertical'
            pcbY={row(2)}
            {...at}
          />,
          <chip
            key={`J_XH_${suffix}`}
            name={`J_XH_${suffix}`}
            footprint='kicad:Connector_JST/JST_XH_B2B-XH-A_1x02_P2.50mm_Vertical'
            pcbY={row(3)}
            {...at}
          />,
          <chip
            key={`J_BARREL_${suffix}`}
            name={`J_BARREL_${suffix}`}
            footprint='kicad:Connector_BarrelJack/BarrelJack_Horizontal'
            pcbY={row(4)}
            {...at}
          />,
          <led
            key={`LED5MM_${suffix}`}
            name={`LED5MM_${suffix}`}
            color='red'
            footprint='kicad:LED_THT/LED_D5.0mm'
            pcbY={row(5)}
            {...at}
          />,
          <chip
            key={`TO92_INLINE_${suffix}`}
            name={`TO92_INLINE_${suffix}`}
            footprint='kicad:Package_TO_SOT_THT/TO-92_Inline'
            pcbY={row(6)}
            {...at}
          />,
          <transistor
            key={`Q_TO92_${suffix}`}
            name={`Q_TO92_${suffix}`}
            type='npn'
            footprint='to92'
            pcbY={row(7)}
            {...at}
          />,
          <chip key={`U_TO220_${suffix}`} name={`U_TO220_${suffix}`} footprint='to220' pcbY={row(8)} {...at} />,
          <transistor
            key={`Q_SOT89_${suffix}`}
            name={`Q_SOT89_${suffix}`}
            type='npn'
            footprint='sot89'
            pcbY={row(9)}
            {...at}
          />,
          <chip
            key={`J_USBMICRO_${suffix}`}
            name={`J_USBMICRO_${suffix}`}
            footprint='usbmicro'
            pcbY={row(10)}
            {...at}
          />,
          <potentiometer
            key={`RV_${suffix}`}
            name={`RV_${suffix}`}
            maxResistance='10k'
            footprint='potentiometer'
            pcbY={row(11)}
            {...at}
          />,
          <transistor
            key={`Q_TO92_INLINE_${suffix}`}
            name={`Q_TO92_INLINE_${suffix}`}
            type='npn'
            footprint='to92_inline'
            pcbY={row(12)}
            {...at}
          />,
        ];
      })}
    </board>
  );
}
